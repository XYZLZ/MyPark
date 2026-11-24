package admin

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// Lot is the pilot lot every slice-1 admin endpoint acts on (P10).
type Lot struct {
	ID       int64
	PublicID uuid.UUID
	Timezone *time.Location
}

// PilotLot returns the lot with the lowest id. With no lot or an unloadable
// time zone it fails with an internal error: the seed guarantees both.
func PilotLot(ctx context.Context, q *dbgen.Queries) (Lot, error) {
	row, err := q.GetPilotLot(ctx)
	if err != nil {
		return Lot{}, apperr.New(apperr.KindInternal, errcodes.InternalUnexpected).
			Wrap(fmt.Errorf("admin: pilot lot: %w", err))
	}
	loc, err := time.LoadLocation(row.Timezone)
	if err != nil {
		return Lot{}, apperr.New(apperr.KindInternal, errcodes.InternalUnexpected).
			Wrap(fmt.Errorf("admin: pilot lot time zone %q: %w", row.Timezone, err))
	}
	return Lot{ID: row.ID, PublicID: row.PublicID, Timezone: loc}, nil
}
