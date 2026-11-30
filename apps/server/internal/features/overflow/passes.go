package overflow

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/notifications"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// Pass statuses as stored in overflow_passes.status.
const (
	passIssued = "issued"
	passInside = "inside"
	passVoid   = "void"
)

// NameRef is a user as a pass shows them.
type NameRef struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

// Pass is the admin view of an overflow pass. The code is never part of it:
// only its hash is stored.
type Pass struct {
	ID           uuid.UUID  `json:"id"`
	PlaceID      uuid.UUID  `json:"place_id"`
	PlateDisplay string     `json:"plate_display"`
	Delivery     string     `json:"delivery"`
	Status       string     `json:"status"`
	IssuedAt     time.Time  `json:"issued_at"`
	ExpiresAt    time.Time  `json:"expires_at"`
	CheckedInAt  *time.Time `json:"checked_in_at"`
	CheckedOutAt *time.Time `json:"checked_out_at"`
	VoidedAt     *time.Time `json:"voided_at"`
	IssuedBy     NameRef    `json:"issued_by"`
}

// IssueInput is a pass request. Email is read only with Delivery "email"; with
// "print" it is dropped before anything is written. Reason is the raw text.
type IssueInput struct {
	PlaceID                                uuid.UUID
	Plate, Email, Locale, Delivery, Reason string
}

// IssueResult is the issue answer. PassCode is the 16-character code (the
// contract: clients group it for display), returned this
// once and never stored or logged.
type IssueResult struct {
	Pass     Pass   `json:"pass"`
	PassCode string `json:"pass_code"`
	Place    Place  `json:"place"`
}

// PassFilter is the query of a place's passes list. Status is "" or one pass
// status; Cursor is the opaque cursor of the previous page.
type PassFilter struct {
	Status, Cursor string
	Limit          int
}

// Passes issues, voids and lists overflow passes. Every transition locks the
// pass row, and an issue also locks the place row, so the capacity check and
// the insert are one step per place.
type Passes struct {
	tx     database.TxRunnerPort
	pool   *pgxpool.Pool
	audit  audit.Recorder
	notify notifications.Notifier
	clk    clock.Clock
	rand   io.Reader
}

// NewPasses returns Passes that read through pool and write in tx. r is the
// source of the pass codes (crypto/rand in production).
func NewPasses(tx database.TxRunnerPort, pool *pgxpool.Pool, rec audit.Recorder, n notifications.Notifier, clk clock.Clock, r io.Reader) *Passes {
	return &Passes{tx: tx, pool: pool, audit: rec, notify: n, clk: clk, rand: r}
}

func passNotFound() error { return apperr.NotFound(errcodes.OverflowPassNotFound) }

func (s *Passes) now() time.Time { return s.clk.Now().Truncate(time.Microsecond) }

func stamp(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

func optTime(t pgtype.Timestamptz) *time.Time {
	if !t.Valid {
		return nil
	}
	u := t.Time.UTC()
	return &u
}

func passOf(r dbgen.ListOverflowPassesRow) Pass {
	return Pass{
		ID: r.PublicID, PlaceID: r.PlacePublicID, PlateDisplay: r.PlateDisplay, Delivery: r.Delivery, Status: r.Status,
		IssuedAt: r.IssuedAt.Time.UTC(), ExpiresAt: r.ExpiresAt.Time.UTC(),
		CheckedInAt: optTime(r.CheckedInAt), CheckedOutAt: optTime(r.CheckedOutAt), VoidedAt: optTime(r.VoidedAt),
		IssuedBy: NameRef{ID: r.IssuedByPublicID, Name: r.IssuedByName},
	}
}

// passByID reads one pass with its issuer.
func passByID(ctx context.Context, q *dbgen.Queries, id int64) (Pass, error) {
	rows, err := q.ListOverflowPasses(ctx, dbgen.ListOverflowPassesParams{PassID: pgInt8(id), Lim: 1})
	if err != nil {
		return Pass{}, fmt.Errorf("overflow: read pass: %w", err)
	}
	if len(rows) != 1 {
		return Pass{}, fmt.Errorf("overflow: read pass %d: %w", id, pgx.ErrNoRows)
	}
	return passOf(rows[0]), nil
}

func (s *Passes) record(ctx context.Context, p authz.Principal, action string, id uuid.UUID, reason string, before, after map[string]any) error {
	uid := p.UserID
	return s.audit.Record(ctx, audit.Entry{
		Action: action, Actor: audit.ActorAdmin, ActorUserID: &uid,
		EntityType: "overflow_pass", EntityID: id.String(), Reason: reason, Before: before, After: after,
	})
}

// Issue sends a driver to an overflow place with a pass (D11). The place row
// is locked FOR UPDATE first, and the passes that count against the capacity
// (inside, or issued and not expired) are counted after the lock, so two
// issues for the last slot take it one after the other. A retired or inactive
// place, or one at capacity, is refused. The email of a walk-in lives only in
// the outbox payload.
func (s *Passes) Issue(ctx context.Context, p authz.Principal, in IssueInput) (IssueResult, error) {
	if err := admin.Require(p); err != nil {
		return IssueResult{}, err
	}
	plate, email, locale, reason, err := gate.ParseDesk(gate.DeskAdmitInput{
		Plate: in.Plate, Email: in.Email, Locale: in.Locale, Delivery: in.Delivery, Reason: in.Reason,
	})
	if err != nil {
		return IssueResult{}, err
	}
	code, err := gate.NewTicketCode(s.rand)
	if err != nil {
		return IssueResult{}, err
	}
	var out IssueResult
	err = s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		q := dbgen.New(database.Conn(ctx, s.pool))
		pilot, err := admin.PilotLot(ctx, q)
		if err != nil {
			return err
		}
		row, err := lock(ctx, q, pilot.ID, in.PlaceID)
		if err != nil {
			return err
		}
		if row.RetiredAt.Valid || !row.Active {
			return apperr.Conflict(errcodes.OverflowPassPlaceUnavailable)
		}
		now := s.now()
		counts, err := placeCounts(ctx, q, now, row.ID)
		if err != nil {
			return err
		}
		if counts[row.ID].IssuedToday >= row.Capacity {
			return apperr.Conflict(errcodes.OverflowPassPlaceFull).WithDetails(map[string]any{"capacity": int(row.Capacity)})
		}
		expires := endOfLotDay(now)
		ins, err := q.InsertOverflowPass(ctx, dbgen.InsertOverflowPassParams{
			PlaceID: row.ID, LotID: pilot.ID, PlateDisplay: plate, CodeHash: HashPassCode(code), Delivery: in.Delivery,
			IssuedBy: p.UserID, Now: stamp(now), ExpiresAt: stamp(expires),
		})
		if err != nil {
			return fmt.Errorf("overflow: insert pass: %w", err)
		}
		pass, err := passByID(ctx, q, ins.ID)
		if err != nil {
			return err
		}
		place, err := withCounts(ctx, q, now, row)
		if err != nil {
			return err
		}
		if err := s.record(ctx, p, audit.OverflowPassIssued, pass.ID, reason, nil,
			map[string]any{"place_id": row.PublicID, "delivery": in.Delivery, "status": passIssued, "expires_at": expires.UTC()}); err != nil {
			return err
		}
		if in.Delivery == gate.DeliveryEmail {
			if err := s.notify.Enqueue(ctx, notifications.Email{
				Template: notifications.TplOverflowPass, Locale: locale, To: email,
				Data: map[string]string{
					"code": gate.GroupCode(code), "qr_token": passQRPrefix + code,
					"place_name": place.Name, "place_address": place.Address, "place_map_url": place.MapURL,
					"plate_display": plate, "expires_at": expires.Add(-time.Minute).In(lotZone).Format("2006-01-02 15:04"),
				},
				DedupeKey: string(notifications.TplOverflowPass) + ":" + pass.ID.String(),
			}); err != nil {
				return err
			}
		}
		out = IssueResult{Pass: pass, PassCode: code, Place: place}
		return nil
	})
	if err != nil {
		return IssueResult{}, err
	}
	return out, nil
}

// Void cancels an issued or inside pass with a reason (D13). The pass row is
// locked and its status re-read, so a void and a check-in of the same pass
// run one after the other; any other status is 409 invalid_state.
func (s *Passes) Void(ctx context.Context, p authz.Principal, id uuid.UUID, rawReason string) (Pass, error) {
	if err := admin.Require(p); err != nil {
		return Pass{}, err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return Pass{}, err
	}
	var out Pass
	err = s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		q := dbgen.New(database.Conn(ctx, s.pool))
		pilot, err := admin.PilotLot(ctx, q)
		if err != nil {
			return err
		}
		cur, err := q.LockOverflowPass(ctx, dbgen.LockOverflowPassParams{PublicID: id, LotID: pilot.ID})
		if errors.Is(err, pgx.ErrNoRows) {
			return passNotFound()
		}
		if err != nil {
			return fmt.Errorf("overflow: lock pass: %w", err)
		}
		if cur.Status != passIssued && cur.Status != passInside {
			return apperr.Conflict(errcodes.OverflowPassInvalidState).WithDetails(map[string]any{"status": cur.Status})
		}
		if err := q.VoidOverflowPass(ctx, dbgen.VoidOverflowPassParams{ID: cur.ID, Now: stamp(s.now()), VoidedBy: pgInt8(p.UserID)}); err != nil {
			return fmt.Errorf("overflow: void pass: %w", err)
		}
		if out, err = passByID(ctx, q, cur.ID); err != nil {
			return err
		}
		return s.record(ctx, p, audit.OverflowPassVoided, out.ID, reason,
			map[string]any{"status": cur.Status}, map[string]any{"status": passVoid})
	})
	if err != nil {
		return Pass{}, err
	}
	return out, nil
}

// ListForPlace returns one page of a place's passes, newest first, and the
// cursor of the next page ("" at the end). A retired place still lists its
// passes.
func (s *Passes) ListForPlace(ctx context.Context, p authz.Principal, placeID uuid.UUID, f PassFilter) ([]Pass, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	if f.Limit < 1 {
		return nil, "", keyset.FieldError("limit", "min", "1")
	}
	if f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "max", strconv.Itoa(keyset.AdminMaxLimit))
	}
	params := dbgen.ListOverflowPassesParams{Lim: int32(f.Limit + 1)}
	switch f.Status {
	case "":
	case passIssued, passInside, "exited", passVoid:
		params.Status = pgtype.Text{String: f.Status, Valid: true}
	default:
		return nil, "", keyset.FieldError("status", "oneof", "issued inside exited void")
	}
	if f.Cursor != "" {
		at, id, err := keyset.DecodeIDField(f.Cursor)
		if err != nil {
			return nil, "", err
		}
		params.AfterIssued, params.AfterID = stamp(at), pgInt8(id)
	}
	q := dbgen.New(database.Conn(ctx, s.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, "", err
	}
	place, err := q.GetOverflowPlace(ctx, dbgen.GetOverflowPlaceParams{PublicID: placeID, LotID: pilot.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, "", notFound()
	}
	if err != nil {
		return nil, "", fmt.Errorf("overflow: read place: %w", err)
	}
	params.PlaceID = pgInt8(place.ID)
	rows, err := q.ListOverflowPasses(ctx, params)
	if err != nil {
		return nil, "", fmt.Errorf("overflow: list passes: %w", err)
	}
	next := ""
	if len(rows) > f.Limit {
		rows = rows[:f.Limit]
		last := rows[f.Limit-1]
		next = keyset.EncodeID(last.IssuedAt.Time, last.ID)
	}
	out := make([]Pass, len(rows))
	for i, r := range rows {
		out[i] = passOf(r)
	}
	return out, next, nil
}
