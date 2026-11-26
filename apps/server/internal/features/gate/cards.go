package gate

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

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
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

// Employee card field bounds, in runes, after trimming (the table checks them).
const (
	holderNameMax   = 80
	employeeCodeMax = 20
	cardSearchMax   = 100
)

// Card statuses of the admin filter and body.
const (
	cardActive  = "active"
	cardRevoked = "revoked"
)

// cardUIDKey is the unique constraint on the card UID hash, across lots.
const cardUIDKey = "employee_cards_card_uid_hash_key"

// EmployeeCard is a card as staff see it (contract EmployeeCard). It never
// carries the UID or its hash: neither is read from the database.
type EmployeeCard struct {
	ID           uuid.UUID  `json:"id"`
	HolderName   string     `json:"holder_name"`
	EmployeeCode string     `json:"employee_code"`
	Status       string     `json:"status"`
	CreatedAt    time.Time  `json:"created_at"`
	RevokedAt    *time.Time `json:"revoked_at"`
	OpenStayID   *uuid.UUID `json:"open_stay_id"`
}

// CardFilter narrows and pages List. Status and Q are "" for any. Cursor is the
// opaque cursor of the previous page, "" for the first.
type CardFilter struct {
	Status, Q string
	Cursor    string
	Limit     int
}

// RegisterInput is a card registration, as the admin typed it.
type RegisterInput struct {
	CardUID, HolderName, EmployeeCode, Reason string
}

// Cards registers, lists and revokes the pilot lot's employee cards (M4-29).
// The UID is hashed with the pepper before anything is stored; it is never
// returned, audited, logged or put in an error.
type Cards struct {
	tx     database.TxRunnerPort
	pool   *pgxpool.Pool
	admin  *Admin
	pepper []byte
	audit  audit.Recorder
	clk    clock.Clock
}

// NewCards returns Cards. adm serves the stays of a card.
func NewCards(tx database.TxRunnerPort, pool *pgxpool.Pool, adm *Admin, pepper []byte, rec audit.Recorder, clk clock.Clock) *Cards {
	return &Cards{tx: tx, pool: pool, admin: adm, pepper: pepper, audit: rec, clk: clk}
}

func (c *Cards) now() time.Time { return c.clk.Now().Truncate(time.Microsecond) }

// List returns one page of the pilot lot's cards, newest registered first, and
// the next cursor ("" at the end). A search is audited as admin.searched with
// a hash of what was typed, never the text.
func (c *Cards) List(ctx context.Context, p authz.Principal, f CardFilter) ([]EmployeeCard, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	if f.Limit < 1 {
		return nil, "", keyset.FieldError("limit", "min", "1")
	}
	if f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "max", strconv.Itoa(keyset.AdminMaxLimit))
	}
	params := dbgen.ListEmployeeCardsParams{PageSize: int32(f.Limit + 1)}
	switch f.Status {
	case "":
	case cardActive, cardRevoked:
		params.Status = pgtype.Text{String: f.Status, Valid: true}
	default:
		return nil, "", keyset.FieldError("status", "oneof", cardActive+" "+cardRevoked)
	}
	q := strings.TrimFunc(f.Q, unicode.IsSpace)
	if utf8.RuneCountInString(q) > cardSearchMax || strings.ContainsFunc(q, unicode.IsControl) {
		return nil, "", keyset.FieldError("q", "pattern", "")
	}
	if q != "" {
		params.Q = pgtype.Text{String: q, Valid: true}
	}
	if f.Cursor != "" {
		at, id, err := keyset.DecodeField(f.Cursor)
		if err != nil {
			return nil, "", err
		}
		params.AfterAt = pgtype.Timestamptz{Time: at, Valid: true}
		params.AfterID = pgtype.UUID{Bytes: id, Valid: true}
	}
	var rows []dbgen.ListEmployeeCardsRow
	read := func(ctx context.Context) error {
		dq := dbgen.New(database.Conn(ctx, c.pool))
		pilot, err := admin.PilotLot(ctx, dq)
		if err != nil {
			return err
		}
		params.LotID = pilot.ID
		if rows, err = dq.ListEmployeeCards(ctx, params); err != nil {
			return fmt.Errorf("gate: list employee cards: %w", err)
		}
		if q == "" {
			return nil
		}
		uid := p.UserID
		return c.audit.Record(ctx, audit.Entry{
			Action: audit.AdminSearched, Actor: audit.ActorAdmin, ActorUserID: &uid, EntityType: "employee_card",
			After: map[string]any{"query_hash": admin.QueryHash(q), "filter": "q"},
		})
	}
	var err error
	if q == "" {
		err = read(ctx)
	} else {
		err = c.tx.InTx(ctx, func(ctx context.Context) error {
			if err := admin.SetTxLimits(ctx); err != nil {
				return err
			}
			return read(ctx)
		})
	}
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(rows) > f.Limit {
		rows = rows[:f.Limit]
		last := rows[f.Limit-1]
		next = keyset.Encode(last.CreatedAt.Time, last.PublicID)
	}
	out := make([]EmployeeCard, len(rows))
	for i, r := range rows {
		out[i] = cardView(r.PublicID, r.HolderName, r.EmployeeCode, r.Status, r.CreatedAt, r.RevokedAt, r.OpenStayID)
	}
	return out, next, nil
}

// Register adds an active card to the pilot lot. A UID already registered, in
// any lot and revoked or not, is 409 card.uid_taken.
func (c *Cards) Register(ctx context.Context, p authz.Principal, in RegisterInput) (EmployeeCard, error) {
	if err := admin.Require(p); err != nil {
		return EmployeeCard{}, err
	}
	reason, err := admin.ParseReason(in.Reason)
	if err != nil {
		return EmployeeCard{}, err
	}
	holder := strings.TrimFunc(in.HolderName, unicode.IsSpace)
	code := strings.TrimFunc(in.EmployeeCode, unicode.IsSpace)
	uid, uidOK := NormalizeCardUID(in.CardUID)
	if err := checkRegister(uidOK, holder, code); err != nil {
		return EmployeeCard{}, err
	}
	hash := HashCardUID(c.pepper, uid)
	var out EmployeeCard
	err = c.tx.InTx(ctx, func(ctx context.Context) error {
		q, lotID, err := c.txStart(ctx)
		if err != nil {
			return err
		}
		row, err := q.InsertAdminEmployeeCard(ctx, dbgen.InsertAdminEmployeeCardParams{
			LotID: lotID, CardUidHash: hash, HolderName: holder, EmployeeCode: code,
			CreatedBy: pgtype.Int8{Int64: p.UserID, Valid: true}, Now: pgtype.Timestamptz{Time: c.now(), Valid: true},
		})
		if err != nil {
			// The database error carries the stored hash in its detail: it is
			// mapped, never wrapped.
			if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23505" && pgErr.ConstraintName == cardUIDKey {
				return apperr.Conflict(errcodes.CardUIDTaken)
			}
			return errors.New("gate: insert employee card failed")
		}
		out = cardView(row.PublicID, holder, code, cardActive, row.CreatedAt, pgtype.Timestamptz{}, uuid.Nil)
		return c.audit.Record(ctx, audit.Entry{
			Action: audit.CardRegistered, Actor: audit.ActorAdmin, ActorUserID: &p.UserID,
			EntityType: "employee_card", EntityID: row.PublicID.String(), Reason: reason,
			After: map[string]any{"card_id": row.PublicID.String(), "employee_code": code},
		})
	})
	if err != nil {
		return EmployeeCard{}, err
	}
	return out, nil
}

// Revoke stops a card from entering. A stay already open keeps going and may
// exit (M2C-21). Revoking a revoked card is a success that changes and audits
// nothing.
func (c *Cards) Revoke(ctx context.Context, p authz.Principal, id uuid.UUID, rawReason string) (EmployeeCard, error) {
	if err := admin.Require(p); err != nil {
		return EmployeeCard{}, err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return EmployeeCard{}, err
	}
	var out EmployeeCard
	err = c.tx.InTx(ctx, func(ctx context.Context) error {
		q, lotID, err := c.txStart(ctx)
		if err != nil {
			return err
		}
		row, err := q.GetCardForUpdate(ctx, dbgen.GetCardForUpdateParams{LotID: lotID, PublicID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound(errcodes.CardNotFound)
		}
		if err != nil {
			return fmt.Errorf("gate: lock employee card: %w", err)
		}
		// A separate statement after the lock: it sees every stay an entry
		// committed while this revoke waited for the card.
		open := uuid.Nil
		switch pub, err := q.GetCardOpenStay(ctx, pgtype.Int8{Int64: row.ID, Valid: true}); {
		case err == nil:
			open = pub
		case !errors.Is(err, pgx.ErrNoRows):
			return fmt.Errorf("gate: read open stay of employee card: %w", err)
		}
		out = cardView(row.PublicID, row.HolderName, row.EmployeeCode, row.Status, row.CreatedAt, row.RevokedAt, open)
		if row.Status != cardActive {
			return nil
		}
		now := c.now()
		n, err := q.RevokeEmployeeCard(ctx, dbgen.RevokeEmployeeCardParams{ID: row.ID, Now: pgtype.Timestamptz{Time: now, Valid: true}})
		if err != nil {
			return fmt.Errorf("gate: revoke employee card: %w", err)
		}
		if n != 1 {
			return fmt.Errorf("gate: revoke employee card %s: %d rows changed", id, n)
		}
		out.Status, out.RevokedAt = cardRevoked, &now
		return c.audit.Record(ctx, audit.Entry{
			Action: audit.CardRevoked, Actor: audit.ActorAdmin, ActorUserID: &p.UserID,
			EntityType: "employee_card", EntityID: id.String(), Reason: reason,
			Before: map[string]any{"status": cardActive},
			After:  map[string]any{"status": cardRevoked, "open_stay": open != uuid.Nil},
		})
	})
	if err != nil {
		return EmployeeCard{}, err
	}
	return out, nil
}

// Stays returns one page of the card's stays, newest accepted first, through
// the admin stay list. An unknown card is 404 card.not_found. It is not audited.
func (c *Cards) Stays(ctx context.Context, p authz.Principal, id uuid.UUID, after *Cursor, limit int) ([]AdminStay, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	dq := dbgen.New(database.Conn(ctx, c.pool))
	pilot, err := admin.PilotLot(ctx, dq)
	if err != nil {
		return nil, "", err
	}
	cardID, err := dq.GetAdminCardID(ctx, dbgen.GetAdminCardIDParams{LotID: pilot.ID, PublicID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, "", apperr.NotFound(errcodes.CardNotFound)
	}
	if err != nil {
		return nil, "", fmt.Errorf("gate: find employee card: %w", err)
	}
	return c.admin.List(ctx, p, pilot.ID, StayFilter{CardID: cardID, After: after, Limit: limit})
}

// txStart applies the admin transaction limits and resolves the pilot lot.
func (c *Cards) txStart(ctx context.Context) (*dbgen.Queries, int64, error) {
	if err := admin.SetTxLimits(ctx); err != nil {
		return nil, 0, err
	}
	q := dbgen.New(database.Conn(ctx, c.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, 0, err
	}
	return q, pilot.ID, nil
}

// checkRegister reports every bad field at once. It never echoes the UID.
func checkRegister(uidOK bool, holder, code string) error {
	var fields []validation.FieldError
	if !uidOK {
		fields = append(fields, validation.FieldError{Field: "card_uid", Rule: "pattern", Param: "hex8-20"})
	}
	fields = appendRuneBounds(fields, "holder_name", holder, holderNameMax)
	fields = appendRuneBounds(fields, "employee_code", code, employeeCodeMax)
	if len(fields) == 0 {
		return nil
	}
	return apperr.Invalid(errcodes.ValidationFailed).
		WithDetails(map[string]any{"fields": fields}).Wrap(&validation.Error{Fields: fields})
}

func appendRuneBounds(fields []validation.FieldError, name, v string, limit int) []validation.FieldError {
	switch n := utf8.RuneCountInString(v); {
	case n < 1:
		return append(fields, validation.FieldError{Field: name, Rule: "min", Param: "1"})
	case n > limit:
		return append(fields, validation.FieldError{Field: name, Rule: "max", Param: strconv.Itoa(limit)})
	}
	return fields
}

// cardView builds the body. A card with no open stay arrives with uuid.Nil.
func cardView(id uuid.UUID, holder, code, status string, created, revoked pgtype.Timestamptz, open uuid.UUID) EmployeeCard {
	v := EmployeeCard{ID: id, HolderName: holder, EmployeeCode: code, Status: status, CreatedAt: created.Time}
	if revoked.Valid {
		t := revoked.Time
		v.RevokedAt = &t
	}
	if open != uuid.Nil {
		v.OpenStayID = &open
	}
	return v
}
