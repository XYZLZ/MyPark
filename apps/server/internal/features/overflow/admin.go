// Package overflow serves the staff-managed overflow places: nearby lots the
// driver is pointed to when the pilot lot is full (design 6.3, U-7).
package overflow

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/lots"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// nameKey is the unique index on the live place names of a lot.
const nameKey = "overflow_places_live_name_key"

// Place is the admin view of an overflow place. MapURL is built by the server:
// the allow-listed MapsURL when set, otherwise a link from the coordinates or
// the address. A pasted link is never echoed as anything else.
type Place struct {
	ID        uuid.UUID  `json:"id"`
	Name      string     `json:"name"`
	Address   string     `json:"address"`
	MapsURL   *string    `json:"maps_url"`
	Latitude  *float64   `json:"latitude"`
	Longitude *float64   `json:"longitude"`
	MapURL    string     `json:"map_url"`
	Capacity  int        `json:"capacity"`
	Active    bool       `json:"active"`
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
	RetiredAt *time.Time `json:"retired_at"`
	// Inside and IssuedToday are the live counts: passes inside, and passes
	// inside or issued and not expired (the number that counts against Capacity).
	Inside      int `json:"inside"`
	IssuedToday int `json:"issued_today"`
}

// PlaceInput is a create or a full-replacement edit. Name and Address are
// already trimmed and the numbers range-checked by the handler; Reason is the
// raw text.
type PlaceInput struct {
	Name, Address       string
	MapsURL             *string
	Latitude, Longitude *float64
	Capacity            int
	Active              bool
	Reason              string
}

// Filter is the query of the places list. State is "" or "live" (live places),
// or "retired"; Cursor is the opaque cursor of the previous page.
type Filter struct {
	State, Cursor string
	Limit         int
}

// Admin reads and edits the overflow places for staff.
type Admin struct {
	tx    database.TxRunnerPort
	pool  *pgxpool.Pool
	audit audit.Recorder
	clk   clock.Clock
	// inviter creates attendant invitees through auth. Revoke needs no port: it
	// updates the users row directly.
	inviter AttendantInviter
}

// NewAdmin returns an Admin that reads through pool and writes in tx. inviter
// serves the attendant invite.
func NewAdmin(tx database.TxRunnerPort, pool *pgxpool.Pool, rec audit.Recorder, clk clock.Clock, inviter AttendantInviter) *Admin {
	return &Admin{tx: tx, pool: pool, audit: rec, clk: clk, inviter: inviter}
}

func notFound() error { return apperr.NotFound(errcodes.OverflowPlaceNotFound) }

func place(r dbgen.OverflowPlace) Place {
	p := Place{
		ID: r.PublicID, Name: r.Name, Address: r.Address,
		Latitude: float(r.Latitude), Longitude: float(r.Longitude),
		Capacity: int(r.Capacity), Active: r.Active,
		CreatedAt: r.CreatedAt.Time.UTC(), UpdatedAt: r.UpdatedAt.Time.UTC(),
	}
	if r.MapsUrl.Valid {
		s := r.MapsUrl.String
		p.MapsURL = &s
	}
	if r.RetiredAt.Valid {
		t := r.RetiredAt.Time.UTC()
		p.RetiredAt = &t
	}
	if p.MapsURL != nil {
		p.MapURL = *p.MapsURL
	} else {
		p.MapURL = lots.MapURL(p.Latitude, p.Longitude, p.Address)
	}
	return p
}

// List returns one page of places, newest first, and the cursor of the next
// page ("" at the end).
func (a *Admin) List(ctx context.Context, p authz.Principal, f Filter) ([]Place, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	if f.Limit < 1 {
		return nil, "", keyset.FieldError("limit", "min", "1")
	}
	if f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "max", strconv.Itoa(keyset.AdminMaxLimit))
	}
	var params dbgen.ListOverflowPlacesParams
	switch f.State {
	case "", "live":
	case "retired":
		params.Retired = true
	default:
		return nil, "", keyset.FieldError("state", "oneof", "live retired")
	}
	if f.Cursor != "" {
		at, id, err := keyset.DecodeField(f.Cursor)
		if err != nil {
			return nil, "", err
		}
		params.AfterCreated = pgtype.Timestamptz{Time: at, Valid: true}
		params.AfterID = pgtype.UUID{Bytes: id, Valid: true}
	}
	params.Lim = int32(f.Limit + 1)
	q := dbgen.New(database.Conn(ctx, a.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, "", err
	}
	params.LotID = pilot.ID
	rows, err := q.ListOverflowPlaces(ctx, params)
	if err != nil {
		return nil, "", fmt.Errorf("overflow: list: %w", err)
	}
	next := ""
	if len(rows) > f.Limit {
		rows = rows[:f.Limit]
		last := rows[f.Limit-1]
		next = keyset.Encode(last.CreatedAt.Time, last.PublicID)
	}
	ids := make([]int64, len(rows))
	for i, r := range rows {
		ids[i] = r.ID
	}
	counts, err := placeCounts(ctx, q, a.clk.Now(), ids...)
	if err != nil {
		return nil, "", err
	}
	out := make([]Place, len(rows))
	for i, r := range rows {
		out[i] = place(r).counted(counts[r.ID])
	}
	return out, next, nil
}

// checked validates what the handler does not, the maps link, and replaces it
// with its normalized form.
func (in PlaceInput) checked() (PlaceInput, error) {
	if in.MapsURL != nil {
		link, ok := normalizeMapsURL(*in.MapsURL)
		if !ok {
			return in, mapsURLError()
		}
		in.MapsURL = &link
	}
	return in, nil
}

// stored is the input in column form.
type stored struct {
	maps     pgtype.Text
	lat, lng pgtype.Numeric
}

func (in PlaceInput) stored() (stored, error) {
	var s stored
	if in.MapsURL != nil {
		s.maps = pgtype.Text{String: *in.MapsURL, Valid: true}
	}
	var err error
	if s.lat, err = numeric(in.Latitude); err != nil {
		return s, err
	}
	s.lng, err = numeric(in.Longitude)
	return s, err
}

func values(p Place) map[string]any {
	return map[string]any{
		"name": p.Name, "address": p.Address, "maps_url": p.MapsURL,
		"latitude": p.Latitude, "longitude": p.Longitude,
		"capacity": p.Capacity, "active": p.Active, "retired": p.RetiredAt != nil,
	}
}

func (a *Admin) record(ctx context.Context, p authz.Principal, action string, id uuid.UUID, reason string, before, after map[string]any) error {
	uid := p.UserID
	return a.audit.Record(ctx, audit.Entry{
		Action: action, Actor: audit.ActorAdmin, ActorUserID: &uid,
		EntityType: "overflow_place", EntityID: id.String(), Reason: reason, Before: before, After: after,
	})
}

func (a *Admin) now() pgtype.Timestamptz {
	return pgtype.Timestamptz{Time: a.clk.Now().Truncate(time.Microsecond), Valid: true}
}

// write runs fn in one transaction on the pilot lot.
func (a *Admin) write(ctx context.Context, fn func(ctx context.Context, q *dbgen.Queries, lotID int64) error) error {
	return a.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		q := dbgen.New(database.Conn(ctx, a.pool))
		pilot, err := admin.PilotLot(ctx, q)
		if err != nil {
			return err
		}
		return fn(ctx, q, pilot.ID)
	})
}

// Create adds a live place. A name already used by a live place (any case) is
// 409 overflow_place.name_taken.
func (a *Admin) Create(ctx context.Context, p authz.Principal, in PlaceInput) (Place, error) {
	if err := admin.Require(p); err != nil {
		return Place{}, err
	}
	in, err := in.checked()
	if err != nil {
		return Place{}, err
	}
	reason, err := admin.ParseReason(in.Reason)
	if err != nil {
		return Place{}, err
	}
	s, err := in.stored()
	if err != nil {
		return Place{}, err
	}
	var out Place
	err = a.write(ctx, func(ctx context.Context, q *dbgen.Queries, lotID int64) error {
		row, err := q.CreateOverflowPlace(ctx, dbgen.CreateOverflowPlaceParams{
			LotID: lotID, Name: in.Name, Address: in.Address, MapsUrl: s.maps, Latitude: s.lat, Longitude: s.lng,
			Capacity: int32(in.Capacity), Active: in.Active, Now: a.now(),
		})
		if isNameTaken(err) {
			return apperr.Conflict(errcodes.OverflowPlaceNameTaken)
		}
		if err != nil {
			return fmt.Errorf("overflow: create: %w", err)
		}
		out = place(row)
		return a.record(ctx, p, audit.OverflowPlaceCreated, out.ID, reason, nil, values(out))
	})
	if err != nil {
		return Place{}, err
	}
	return out, nil
}

// lock reads and locks a place of the pilot lot (404 when unknown).
func lock(ctx context.Context, q *dbgen.Queries, lotID int64, id uuid.UUID) (dbgen.OverflowPlace, error) {
	row, err := q.LockOverflowPlace(ctx, dbgen.LockOverflowPlaceParams{PublicID: id, LotID: lotID})
	if errors.Is(err, pgx.ErrNoRows) {
		return dbgen.OverflowPlace{}, notFound()
	}
	if err != nil {
		return dbgen.OverflowPlace{}, fmt.Errorf("overflow: lock: %w", err)
	}
	return row, nil
}

// Update replaces the editable fields of a live place; an omitted optional
// field clears. An edit that changes nothing returns the place with no write
// and no audit row. A retired place is 409 overflow_place.retired.
func (a *Admin) Update(ctx context.Context, p authz.Principal, id uuid.UUID, in PlaceInput) (Place, error) {
	if err := admin.Require(p); err != nil {
		return Place{}, err
	}
	in, err := in.checked()
	if err != nil {
		return Place{}, err
	}
	reason, err := admin.ParseReason(in.Reason)
	if err != nil {
		return Place{}, err
	}
	s, err := in.stored()
	if err != nil {
		return Place{}, err
	}
	var out Place
	err = a.write(ctx, func(ctx context.Context, q *dbgen.Queries, lotID int64) error {
		cur, err := lock(ctx, q, lotID, id)
		if err != nil {
			return err
		}
		if cur.RetiredAt.Valid {
			return apperr.Conflict(errcodes.OverflowPlaceRetired)
		}
		before, err := withCounts(ctx, q, a.clk.Now(), cur)
		if err != nil {
			return err
		}
		if sameFields(before, in, s) {
			out = before
			return nil
		}
		row, err := q.UpdateOverflowPlace(ctx, dbgen.UpdateOverflowPlaceParams{
			ID: cur.ID, Name: in.Name, Address: in.Address, MapsUrl: s.maps, Latitude: s.lat, Longitude: s.lng,
			Capacity: int32(in.Capacity), Active: in.Active, Now: a.now(),
		})
		if isNameTaken(err) {
			return apperr.Conflict(errcodes.OverflowPlaceNameTaken)
		}
		if err != nil {
			return fmt.Errorf("overflow: update: %w", err)
		}
		if out, err = withCounts(ctx, q, a.clk.Now(), row); err != nil {
			return err
		}
		return a.record(ctx, p, audit.OverflowPlaceUpdated, out.ID, reason, values(before), values(out))
	})
	if err != nil {
		return Place{}, err
	}
	return out, nil
}

// sameFields reports whether in leaves the stored place unchanged. The
// coordinates are compared as stored (six decimals).
func sameFields(cur Place, in PlaceInput, s stored) bool {
	return cur.Name == in.Name && cur.Address == in.Address &&
		equalPtr(cur.MapsURL, in.MapsURL) &&
		equalPtr(cur.Latitude, float(s.lat)) && equalPtr(cur.Longitude, float(s.lng)) &&
		cur.Capacity == in.Capacity && cur.Active == in.Active
}

func equalPtr[T comparable](a, b *T) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// Retire hides a place and keeps its history; its name is free again. A place
// that is already retired is 409 overflow_place.retired.
func (a *Admin) Retire(ctx context.Context, p authz.Principal, id uuid.UUID, rawReason string) (Place, error) {
	if err := admin.Require(p); err != nil {
		return Place{}, err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return Place{}, err
	}
	var out Place
	err = a.write(ctx, func(ctx context.Context, q *dbgen.Queries, lotID int64) error {
		cur, err := lock(ctx, q, lotID, id)
		if err != nil {
			return err
		}
		if cur.RetiredAt.Valid {
			return apperr.Conflict(errcodes.OverflowPlaceRetired)
		}
		row, err := q.RetireOverflowPlace(ctx, dbgen.RetireOverflowPlaceParams{ID: cur.ID, Now: a.now()})
		if err != nil {
			return fmt.Errorf("overflow: retire: %w", err)
		}
		if out, err = withCounts(ctx, q, a.clk.Now(), row); err != nil {
			return err
		}
		return a.record(ctx, p, audit.OverflowPlaceRetired, out.ID, reason, values(place(cur)), values(out))
	})
	if err != nil {
		return Place{}, err
	}
	return out, nil
}

func isNameTaken(err error) bool {
	pgErr, ok := errors.AsType[*pgconn.PgError](err)
	return ok && pgErr.Code == "23505" && pgErr.ConstraintName == nameKey
}

// float converts a nullable numeric to *float64.
func float(n pgtype.Numeric) *float64 {
	f, err := n.Float64Value()
	if err != nil || !f.Valid {
		return nil
	}
	return &f.Float64
}

// numeric converts a coordinate to the numeric(9,6) the column stores: six
// decimals, so a value read back compares equal to the one written.
func numeric(f *float64) (pgtype.Numeric, error) {
	var n pgtype.Numeric
	if f == nil {
		return n, nil
	}
	if err := n.Scan(strconv.FormatFloat(*f, 'f', 6, 64)); err != nil {
		return n, fmt.Errorf("overflow: coordinate %v: %w", *f, err)
	}
	return n, nil
}

func pgInt8(v int64) pgtype.Int8 { return pgtype.Int8{Int64: v, Valid: true} }

// placeCounts reads the counts of the given places in one query, by the one
// predicate every place answer and the capacity check share. A place with no
// open pass has no entry (the zero value).
func placeCounts(ctx context.Context, q *dbgen.Queries, now time.Time, ids ...int64) (map[int64]dbgen.OverflowPlaceCountsRow, error) {
	rows, err := q.OverflowPlaceCounts(ctx, dbgen.OverflowPlaceCountsParams{
		Now: pgtype.Timestamptz{Time: now, Valid: true}, PlaceIds: ids,
	})
	if err != nil {
		return nil, fmt.Errorf("overflow: place counts: %w", err)
	}
	out := make(map[int64]dbgen.OverflowPlaceCountsRow, len(rows))
	for _, r := range rows {
		out[r.PlaceID] = r
	}
	return out, nil
}

// withCounts is the place answer with its live counts.
func withCounts(ctx context.Context, q *dbgen.Queries, now time.Time, r dbgen.OverflowPlace) (Place, error) {
	c, err := placeCounts(ctx, q, now, r.ID)
	if err != nil {
		return Place{}, err
	}
	return place(r).counted(c[r.ID]), nil
}

func (p Place) counted(c dbgen.OverflowPlaceCountsRow) Place {
	p.Inside, p.IssuedToday = int(c.Inside), int(c.IssuedToday)
	return p
}
