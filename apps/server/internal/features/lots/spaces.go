package lots

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

const statusOutOfService = "out_of_service"

// AdminSpace is the admin view of one space.
type AdminSpace struct {
	Code            string     `json:"code"`
	Kind            string     `json:"kind"`
	Status          string     `json:"status"`
	SensorState     *string    `json:"sensor_state"`
	SensorUpdatedAt *time.Time `json:"sensor_updated_at"`
}

func adminSpace(code, kind, status string, sensor pgtype.Text, at pgtype.Timestamptz) AdminSpace {
	s := AdminSpace{Code: code, Kind: kind, Status: status}
	if sensor.Valid {
		s.SensorState = &sensor.String
	}
	if at.Valid {
		t := at.Time.UTC()
		s.SensorUpdatedAt = &t
	}
	return s
}

// ListSpaces returns every space of the pilot lot ordered by code.
func (a *Admin) ListSpaces(ctx context.Context, p authz.Principal) ([]AdminSpace, error) {
	if err := admin.Require(p); err != nil {
		return nil, err
	}
	q := dbgen.New(database.Conn(ctx, a.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, err
	}
	rows, err := q.ListAdminSpaces(ctx, pilot.ID)
	if err != nil {
		return nil, fmt.Errorf("lots: list spaces: %w", err)
	}
	out := make([]AdminSpace, len(rows))
	for i, r := range rows {
		out[i] = adminSpace(r.Code, r.Kind, r.Status, r.SensorState, r.SensorUpdatedAt)
	}
	return out, nil
}

// SetSpaceService takes a space out of service or returns it to service. The
// effective capacity follows from the space statuses, so the occupancy
// version is bumped (delta 0) and the lot and space changes are notified on
// commit (plan P6). Returning to service restores the sensor's last reading
// (M4-10). A repeat is a 200 with no audit row and no bump. No reservation is
// cancelled (design section 10, rule 4).
func (a *Admin) SetSpaceService(ctx context.Context, p authz.Principal, code string, inService bool, reason string) (AdminSpace, error) {
	if err := admin.Require(p); err != nil {
		return AdminSpace{}, err
	}
	reason, err := admin.ParseReason(reason)
	if err != nil {
		return AdminSpace{}, err
	}
	var out AdminSpace
	err = a.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		q := dbgen.New(database.Conn(ctx, a.pool))
		pilot, err := admin.PilotLot(ctx, q)
		if err != nil {
			return err
		}
		now := a.clk.Now()
		if _, err := q.LockLotOccupancy(ctx, pilot.ID); err != nil {
			return fmt.Errorf("lots: lock occupancy: %w", err)
		}
		row, err := q.GetSpaceForUpdate(ctx, dbgen.GetSpaceForUpdateParams{LotID: pilot.ID, Code: code})
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound(errcodes.SpaceNotFound)
		}
		if err != nil {
			return fmt.Errorf("lots: lock space: %w", err)
		}
		want, action := statusOutOfService, audit.SpaceOutOfService
		if inService {
			want, action = "free", audit.SpaceInService
			if row.SensorState.Valid {
				want = row.SensorState.String
			}
		}
		out = adminSpace(row.Code, row.Kind, row.Status, row.SensorState, row.SensorUpdatedAt)
		if row.Status == want || (inService && row.Status != statusOutOfService) {
			return nil
		}
		if err := q.SetSpaceStatus(ctx, dbgen.SetSpaceStatusParams{LotID: pilot.ID, Code: code, Status: want}); err != nil {
			return fmt.Errorf("lots: set space status: %w", err)
		}
		out.Status = want
		version, err := q.BumpOccupancy(ctx, dbgen.BumpOccupancyParams{
			LotID: pilot.ID, Delta: 0, Now: pgtype.Timestamptz{Time: now, Valid: true},
		})
		if err != nil {
			return fmt.Errorf("lots: bump occupancy: %w", err)
		}
		if err := q.NotifyLotChanged(ctx, dbgen.NotifyLotChangedParams{LotID: pilot.ID, Version: version}); err != nil {
			return fmt.Errorf("lots: notify lot: %w", err)
		}
		if err := q.NotifySpaceChanged(ctx, strconv.FormatInt(pilot.ID, 10)+":"+code+":"+want); err != nil {
			return fmt.Errorf("lots: notify space: %w", err)
		}
		uid := p.UserID
		return a.audit.Record(ctx, audit.Entry{
			Action: action, Actor: audit.ActorAdmin, ActorUserID: &uid,
			EntityType: "space", EntityID: code, Reason: reason,
			Before: map[string]any{"status": row.Status}, After: map[string]any{"status": want},
		})
	})
	if err != nil {
		return AdminSpace{}, err
	}
	return out, nil
}
