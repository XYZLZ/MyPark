package desk

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// Entry kinds of the history filter and answer.
const (
	KindTicket = "ticket"
	KindPass   = "pass"
)

// NameRef is a place or a user as the history shows them.
type NameRef struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

// Entry is one desk ticket or overflow pass. It never carries a code, a hash
// or an email.
type Entry struct {
	Kind         string    `json:"kind"`
	ID           uuid.UUID `json:"id"`
	At           time.Time `json:"at"`
	PlateDisplay string    `json:"plate_display"`
	Delivery     string    `json:"delivery"`
	Status       string    `json:"status"`
	Place        *NameRef  `json:"place"`
	IssuedBy     NameRef   `json:"issued_by"`
}

// History reads what the desk has issued: tickets and passes in one list.
type History struct {
	pool *pgxpool.Pool
}

// NewHistory returns a History.
func NewHistory(pool *pgxpool.Pool) *History { return &History{pool: pool} }

// List returns one page of the lot's desk entries, newest first, and the
// cursor of the next page ("" on the last one). Ids are uuidv7 public ids of
// two tables, so (at desc, id desc) is a total order (preflight F17). It is
// not audited.
func (h *History) List(ctx context.Context, p authz.Principal, lotID int64, kind string, limit int, cursor string) ([]Entry, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	if limit < 1 {
		return nil, "", keyset.FieldError("limit", "min", "1")
	}
	if limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "max", fmt.Sprint(keyset.AdminMaxLimit))
	}
	params := dbgen.ListDeskHistoryParams{LotID: lotID, Lim: int32(limit + 1)}
	switch kind {
	case "":
	case KindTicket, KindPass:
		params.Kind = pgtype.Text{String: kind, Valid: true}
	default:
		return nil, "", keyset.FieldError("kind", "oneof", KindTicket+" "+KindPass)
	}
	if cursor != "" {
		at, id, err := keyset.DecodeField(cursor)
		if err != nil {
			return nil, "", err
		}
		params.AfterAt = pgtype.Timestamptz{Time: at, Valid: true}
		params.AfterID = pgtype.UUID{Bytes: id, Valid: true}
	}
	rows, err := dbgen.New(database.Conn(ctx, h.pool)).ListDeskHistory(ctx, params)
	if err != nil {
		return nil, "", fmt.Errorf("desk: list history: %w", err)
	}
	next := ""
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1]
		next = keyset.Encode(last.At.Time, last.PublicID)
	}
	out := make([]Entry, len(rows))
	for i, r := range rows {
		e := Entry{
			Kind: r.Kind, ID: r.PublicID, At: r.At.Time.UTC(), PlateDisplay: r.PlateDisplay,
			Delivery: r.Delivery, Status: r.Status,
			IssuedBy: NameRef{ID: r.IssuedByPublicID, Name: r.IssuedByName},
		}
		if r.PlacePublicID.Valid {
			e.Place = &NameRef{ID: r.PlacePublicID.Bytes, Name: r.PlaceName.String}
		}
		out[i] = e
	}
	return out, next, nil
}
