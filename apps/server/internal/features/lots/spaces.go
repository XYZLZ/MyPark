package lots

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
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

const (
	statusOutOfService = "out_of_service"
	statusOccupied     = "occupied"
	statusRetired      = "retired"
)

// maxLiveSpaces bounds the live spaces of a lot (design D9).
const maxLiveSpaces = 1000

// spaceCodeKey is the unique key of spaces; it covers retired rows too, so a
// retired code is never reused (D7).
const spaceCodeKey = "spaces_lot_id_code_key"

// LayoutRef names the level or block a space belongs to.
type LayoutRef struct {
	ID   uuid.UUID `json:"id"`
	Code string    `json:"code"`
	Name string    `json:"name"`
}

// AdminSpace is the admin view of one space.
type AdminSpace struct {
	Code            string     `json:"code"`
	Kind            string     `json:"kind"`
	Status          string     `json:"status"`
	SensorState     *string    `json:"sensor_state"`
	SensorUpdatedAt *time.Time `json:"sensor_updated_at"`
	Level           LayoutRef  `json:"level"`
	Block           LayoutRef  `json:"block"`
	RetiredAt       *time.Time `json:"retired_at"`
}

func adminSpace(r dbgen.ListAdminSpacesRow) AdminSpace {
	s := AdminSpace{
		Code: r.Code, Kind: r.Kind, Status: r.Status,
		Level:     LayoutRef{ID: r.LevelPublicID, Code: r.LevelCode, Name: r.LevelName},
		Block:     LayoutRef{ID: r.BlockPublicID, Code: r.BlockCode, Name: r.BlockName},
		RetiredAt: layoutTime(r.RetiredAt),
	}
	if r.SensorState.Valid {
		s.SensorState = &r.SensorState.String
	}
	s.SensorUpdatedAt = layoutTime(r.SensorUpdatedAt)
	return s
}

// getAdminSpace reads one space, live or retired, in the admin shape.
func getAdminSpace(ctx context.Context, q *dbgen.Queries, lotID int64, code string) (AdminSpace, error) {
	row, err := q.GetAdminSpace(ctx, dbgen.GetAdminSpaceParams{LotID: lotID, Code: code})
	if err != nil {
		return AdminSpace{}, fmt.Errorf("lots: read space %s: %w", code, err)
	}
	return adminSpace(dbgen.ListAdminSpacesRow(row)), nil
}

// SpaceFilter is the query of the admin spaces list. Status ("retired" lists
// retired spaces only; anything else lists live ones), Q, Level and Block are
// optional; Cursor is the opaque cursor of the previous page.
type SpaceFilter struct {
	Status, Q, Cursor string
	Level, Block      uuid.NullUUID
	Limit             int
}

// spaceCodePattern is a code or a code prefix: letters, digits and hyphens.
var spaceCodePattern = regexp.MustCompile(`^[A-Za-z0-9-]{1,10}$`)

const spaceStatusList = "free occupied " + statusOutOfService + " " + statusRetired

// ListSpaces returns one page of the pilot lot's spaces ordered by code and the
// cursor of the next page ("" at the end). With no status it lists live
// spaces; status=retired lists retired spaces only (D10).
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
	case statusRetired:
		params.Retired = true
	case "free", statusOccupied, statusOutOfService:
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
	params.LevelID = pgtype.UUID{Bytes: f.Level.UUID, Valid: f.Level.Valid}
	params.BlockID = pgtype.UUID{Bytes: f.Block.UUID, Valid: f.Block.Valid}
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
		out[i] = adminSpace(r)
	}
	return out, next, nil
}

// SpaceInput is a space create or edit. Code is ignored on update; Kind is
// already checked by the handler; Reason is the raw text.
type SpaceInput struct {
	Code    string
	BlockID uuid.UUID
	Kind    string
	Reason  string
}

// syncCapacity recomputes lots.capacity from the live spaces after a create
// or retire (D4), then bumps the occupancy version (delta 0) and notifies the
// lot on commit, so the public numbers refresh. It returns the new capacity.
// The caller holds the lot and occupancy locks.
func syncCapacity(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time) (int, error) {
	ts := pgtype.Timestamptz{Time: now, Valid: true}
	capacity, err := q.SyncLotCapacity(ctx, dbgen.SyncLotCapacityParams{LotID: lotID, Now: ts})
	if err != nil {
		return 0, fmt.Errorf("lots: sync capacity: %w", err)
	}
	version, err := q.BumpOccupancy(ctx, dbgen.BumpOccupancyParams{LotID: lotID, Delta: 0, Now: ts})
	if err != nil {
		return 0, fmt.Errorf("lots: bump occupancy: %w", err)
	}
	if err := q.NotifyLotChanged(ctx, dbgen.NotifyLotChangedParams{LotID: lotID, Version: version}); err != nil {
		return 0, fmt.Errorf("lots: notify lot: %w", err)
	}
	return int(capacity), nil
}

// CreateSpace adds a free space to a live block of the pilot lot (design
// section 6.1). The code is trimmed and upper-cased (422 pattern); a code
// that exists, retired or not, is 409 space.code_taken; an unknown block or
// one of another lot is 404 block.not_found, a retired one 409
// block.retired; a 1001st live space is 409 layout.limit_reached.
//
// Lock order (D5): lot row FOR NO KEY UPDATE, lot_occupancy, the block's
// level row, the block row; then the space insert. The block and level
// retired_at are read after their locks, so a block retire that commits
// first is seen, and one that comes second finds this space and refuses.
func (a *Admin) CreateSpace(ctx context.Context, p authz.Principal, in SpaceInput) (AdminSpace, error) {
	if err := admin.Require(p); err != nil {
		return AdminSpace{}, err
	}
	code, err := normalizeCode(in.Code)
	if err != nil {
		return AdminSpace{}, err
	}
	var out AdminSpace
	err = a.layoutWrite(ctx, p, in.Reason, func(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, reason string) (bool, error) {
		bl, levelCode, err := lockBlock(ctx, q, lotID, in.BlockID)
		if err != nil {
			return false, err
		}
		counts, err := q.GetSpaceCapacityInputs(ctx, lotID)
		if err != nil {
			return false, fmt.Errorf("lots: count spaces: %w", err)
		}
		if counts.Live >= maxLiveSpaces {
			return false, limitReached(maxLiveSpaces)
		}
		_, err = q.CreateSpace(ctx, dbgen.CreateSpaceParams{LotID: lotID, Code: code, BlockID: bl.ID, Kind: in.Kind})
		if isUniqueViolation(err, spaceCodeKey) {
			return false, apperr.Conflict(errcodes.SpaceCodeTaken)
		}
		if err != nil {
			return false, fmt.Errorf("lots: insert space: %w", err)
		}
		capacity, err := syncCapacity(ctx, q, lotID, now)
		if err != nil {
			return false, err
		}
		if out, err = getAdminSpace(ctx, q, lotID, code); err != nil {
			return false, err
		}
		return true, a.recordLayout(ctx, p, audit.SpaceCreated, "space", code, reason, nil, map[string]any{
			"code": code, "level": levelCode, "block": bl.Code, "kind": in.Kind, "capacity": capacity,
		})
	})
	if err != nil {
		return AdminSpace{}, err
	}
	return out, nil
}

// UpdateSpace moves a live space to another live block and sets its kind; the
// code never changes (developer call 1). An out-of-service space may change
// its kind (preflight F27). An edit that changes nothing is a 200 with no
// audit row and no notification; a block or kind change notifies the layout,
// since the snapshot carries both. The capacity is unchanged.
//
// Lock order (D5): lot row FOR NO KEY UPDATE, lot_occupancy, the target
// block's level row, the target block row, then the space row. The space is
// first read without a lock so an unknown or retired space is refused before
// any block is locked.
func (a *Admin) UpdateSpace(ctx context.Context, p authz.Principal, code string, in SpaceInput) (AdminSpace, error) {
	var out AdminSpace
	err := a.layoutWrite(ctx, p, in.Reason, func(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, reason string) (bool, error) {
		retired, err := q.FindSpace(ctx, dbgen.FindSpaceParams{LotID: lotID, Code: code})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, apperr.NotFound(errcodes.SpaceNotFound)
		}
		if err != nil {
			return false, fmt.Errorf("lots: find space: %w", err)
		}
		if retired.Valid {
			return false, apperr.Conflict(errcodes.SpaceRetired)
		}
		bl, levelCode, err := lockBlock(ctx, q, lotID, in.BlockID)
		if err != nil {
			return false, err
		}
		row, err := q.GetSpaceForUpdate(ctx, dbgen.GetSpaceForUpdateParams{LotID: lotID, Code: code})
		if err != nil {
			return false, fmt.Errorf("lots: lock space: %w", err)
		}
		if row.RetiredAt.Valid {
			return false, apperr.Conflict(errcodes.SpaceRetired)
		}
		changed := row.BlockID != bl.ID || row.Kind != in.Kind
		if changed {
			if err := q.UpdateSpaceLayout(ctx, dbgen.UpdateSpaceLayoutParams{
				LotID: lotID, Code: code, BlockID: bl.ID, Kind: in.Kind,
			}); err != nil {
				return false, fmt.Errorf("lots: update space: %w", err)
			}
		}
		if out, err = getAdminSpace(ctx, q, lotID, code); err != nil || !changed {
			return false, err
		}
		return true, a.recordLayout(ctx, p, audit.SpaceUpdated, "space", code, reason,
			map[string]any{"level": row.LevelCode, "block": row.BlockCode, "kind": row.Kind},
			map[string]any{"level": levelCode, "block": bl.Code, "kind": in.Kind})
	})
	if err != nil {
		return AdminSpace{}, err
	}
	return out, nil
}

// RetireSpace retires a space (plan D6). The row and its history stay; the
// code is never reused. Refusals, in order: 404 space.not_found; 409
// space.retired; 409 space.occupied (status or sensor occupied); 409
// space.last_space; 409 space.retire_over_cap when the retire lowers the
// reservation cap below what a slot from now on already holds. Otherwise the
// capacity is recomputed, the occupancy version bumped and the lot and the
// layout notified on commit.
//
// Lock order (D5): lot row FOR NO KEY UPDATE, lot_occupancy, then the space
// row; the slot loads and the policy are read without a lock. The lot lock
// conflicts with a booking's FOR SHARE on the same row, so no hold can be
// added between the cap check and the commit, and a booking that waited
// re-reads the lowered capacity. The sensor path updates the space row
// alone, so the FOR UPDATE here orders it: a reading that committed first
// makes the space occupied, one that comes second finds it retired.
func (a *Admin) RetireSpace(ctx context.Context, p authz.Principal, code, reason string) (AdminSpace, error) {
	var out AdminSpace
	err := a.layoutWrite(ctx, p, reason, func(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, reason string) (bool, error) {
		row, err := q.GetSpaceForUpdate(ctx, dbgen.GetSpaceForUpdateParams{LotID: lotID, Code: code})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, apperr.NotFound(errcodes.SpaceNotFound)
		}
		if err != nil {
			return false, fmt.Errorf("lots: lock space: %w", err)
		}
		if row.RetiredAt.Valid {
			return false, apperr.Conflict(errcodes.SpaceRetired)
		}
		if row.Status == statusOccupied || (row.SensorState.Valid && row.SensorState.String == statusOccupied) {
			return false, apperr.Conflict(errcodes.SpaceOccupied)
		}
		counts, err := q.GetSpaceCapacityInputs(ctx, lotID)
		if err != nil {
			return false, fmt.Errorf("lots: count spaces: %w", err)
		}
		if counts.Live <= 1 {
			return false, apperr.Conflict(errcodes.SpaceLastSpace)
		}
		if err := checkRetireCap(ctx, q, lotID, now, counts, row.Status == statusOutOfService); err != nil {
			return false, err
		}
		if err := q.RetireSpace(ctx, dbgen.RetireSpaceParams{
			LotID: lotID, Code: code, Now: pgtype.Timestamptz{Time: now, Valid: true},
		}); err != nil {
			return false, fmt.Errorf("lots: retire space: %w", err)
		}
		capacity, err := syncCapacity(ctx, q, lotID, now)
		if err != nil {
			return false, err
		}
		if out, err = getAdminSpace(ctx, q, lotID, code); err != nil {
			return false, err
		}
		return true, a.recordLayout(ctx, p, audit.SpaceRetired, "space", code, reason,
			map[string]any{"retired": false, "capacity": int(counts.Capacity)},
			map[string]any{"retired": true, "capacity": capacity})
	})
	if err != nil {
		return AdminSpace{}, err
	}
	return out, nil
}

// checkRetireCap is rule 4 of D6. The percentage is the policy in force now,
// the one a new booking would use; with no policy in force yet the cap is 0
// and nothing can be over it (preflight F20). The capacity inputs are the
// ones a booking reads (lots.capacity and the live out-of-service count).
// RetireCap makes the decision: the query only finds the first slot over the
// new cap, and RetireCap refuses it only when the retire lowers the cap.
func checkRetireCap(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time,
	counts dbgen.GetSpaceCapacityInputsRow, wasOutOfService bool) error {
	pct := 0
	policy, err := q.GetPolicyVersionAt(ctx, dbgen.GetPolicyVersionAtParams{LotID: lotID, At: pgtype.Timestamptz{Time: now, Valid: true}})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return fmt.Errorf("lots: policy in force: %w", err)
	default:
		pct = int(policy.MaxReservablePct)
	}
	capacity, oos := int(counts.Capacity), int(counts.OutOfService)
	_, newCap, _ := RetireCap(pct, capacity, oos, wasOutOfService, nil)
	slot, err := q.FirstSlotOverCap(ctx, dbgen.FirstSlotOverCapParams{
		LotID:    lotID,
		FromSlot: pgtype.Timestamptz{Time: now.UTC().Truncate(5 * time.Minute), Valid: true},
		Cap:      int32(newCap),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("lots: slot loads: %w", err)
	}
	first, newCap, blocked := RetireCap(pct, capacity, oos, wasOutOfService,
		[]SlotLoad{{Start: slot.SlotStart.Time.UTC(), Held: int(slot.Held)}})
	if !blocked {
		return nil
	}
	return apperr.Conflict(errcodes.SpaceRetireOverCap).WithDetails(map[string]any{
		"slot_start": first.Start.Format(time.RFC3339), "held": first.Held, "cap": newCap,
	})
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
		if row.Status == want || (inService && row.Status != statusOutOfService) {
			out, err = getAdminSpace(ctx, q, pilot.ID, code)
			return err
		}
		if err := q.SetSpaceStatus(ctx, dbgen.SetSpaceStatusParams{LotID: pilot.ID, Code: code, Status: want}); err != nil {
			return fmt.Errorf("lots: set space status: %w", err)
		}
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
		if out, err = getAdminSpace(ctx, q, pilot.ID, code); err != nil {
			return err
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

// PilotLotID returns the pilot lot's id, for the post-commit guard hooks.
func (a *Admin) PilotLotID(ctx context.Context) (int64, error) {
	pilot, err := admin.PilotLot(ctx, dbgen.New(database.Conn(ctx, a.pool)))
	if err != nil {
		return 0, err
	}
	return pilot.ID, nil
}
