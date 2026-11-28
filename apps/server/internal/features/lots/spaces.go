package lots

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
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
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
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

// SpaceFilter is the query of the admin spaces list. Status and Q are
// optional; Cursor is the opaque cursor of the previous page.
type SpaceFilter struct {
	Status, Q, Cursor string
	Limit             int
}

// spaceCodePattern is a code or a code prefix: letters, digits and hyphens.
var spaceCodePattern = regexp.MustCompile(`^[A-Za-z0-9-]{1,10}$`)

const spaceStatusList = "free occupied " + statusOutOfService

// ListSpaces returns one page of the pilot lot's spaces ordered by code and the
// cursor of the next page ("" at the end).
func (a *Admin) ListSpaces(ctx context.Context, p authz.Principal, f SpaceFilter) ([]AdminSpace, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	if f.Limit < 1 {
		return nil, "", keyset.FieldError("limit", "min", "1")
	}
	if f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "max", strconv.Itoa(keyset.AdminMaxLimit))
	}
	var params dbgen.ListAdminSpacesParams
	switch f.Status {
	case "":
	case "free", "occupied", statusOutOfService:
		params.Status = pgtype.Text{String: f.Status, Valid: true}
	default:
		return nil, "", keyset.FieldError("status", "oneof", spaceStatusList)
	}
	if f.Q != "" {
		if !spaceCodePattern.MatchString(f.Q) {
			return nil, "", keyset.FieldError("q", "pattern", spaceCodePattern.String())
		}
		params.Prefix = pgtype.Text{String: strings.ToUpper(f.Q), Valid: true}
	}
	if f.Cursor != "" {
		after, err := keyset.DecodeKeyField(f.Cursor, spaceCodePattern)
		if err != nil {
			return nil, "", err
		}
		params.AfterCode = pgtype.Text{String: after, Valid: true}
	}
	params.PageSize = int32(f.Limit + 1)
	q := dbgen.New(database.Conn(ctx, a.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, "", err
	}
	params.LotID = pilot.ID
	rows, err := q.ListAdminSpaces(ctx, params)
	if err != nil {
		return nil, "", fmt.Errorf("lots: list spaces: %w", err)
	}
	next := ""
	if len(rows) > f.Limit {
		rows = rows[:f.Limit]
		next = keyset.EncodeKey(rows[f.Limit-1].Code)
	}
	out := make([]AdminSpace, len(rows))
	for i, r := range rows {
		out[i] = adminSpace(r.Code, r.Kind, r.Status, r.SensorState, r.SensorUpdatedAt)
	}
	return out, next, nil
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
		if row.RetiredAt.Valid {
			return apperr.Conflict(errcodes.SpaceRetired)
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
