package lots

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// AdminLot is the admin view of the pilot lot (design 6.1).
type AdminLot struct {
	ID            uuid.UUID    `json:"id"`
	Name          string       `json:"name"`
	Address       string       `json:"address"`
	Latitude      *float64     `json:"latitude"`
	Longitude     *float64     `json:"longitude"`
	Timezone      string       `json:"timezone"`
	Capacity      int          `json:"capacity"`
	Status        string       `json:"status"`
	OpeningHours  OpeningHours `json:"opening_hours"`
	ActiveClosure *Closure     `json:"active_closure"`
	NextClosure   *Closure     `json:"next_closure"`
}

// LotUpdate is the full replacement of the editable fields of the pilot lot.
// Name and Address are already trimmed; Reason is the raw admin text.
type LotUpdate struct {
	Name, Address       string
	Latitude, Longitude *float64
	OpeningHours        OpeningHours
	Reason              string
}

// Admin reads and edits the pilot lot for staff.
type Admin struct {
	tx    database.TxRunnerPort
	pool  *pgxpool.Pool
	audit audit.Recorder
	clk   clock.Clock
}

// NewAdmin returns an Admin that reads through pool and writes in tx.
func NewAdmin(tx database.TxRunnerPort, pool *pgxpool.Pool, rec audit.Recorder, clk clock.Clock) *Admin {
	return &Admin{tx: tx, pool: pool, audit: rec, clk: clk}
}

// Get returns the pilot lot.
func (a *Admin) Get(ctx context.Context, p authz.Principal) (AdminLot, error) {
	if err := admin.Require(p); err != nil {
		return AdminLot{}, err
	}
	q := dbgen.New(database.Conn(ctx, a.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return AdminLot{}, err
	}
	row, err := q.GetAdminLot(ctx, pilot.ID)
	if err != nil {
		return AdminLot{}, fmt.Errorf("lots: admin get: %w", err)
	}
	out, err := adminLot(dbgen.GetAdminLotForUpdateRow(row))
	if err != nil {
		return AdminLot{}, err
	}
	out.ActiveClosure, out.NextClosure, err = closuresAt(ctx, q, pilot.ID, a.clk.Now().Truncate(time.Microsecond))
	return out, err
}

// Update replaces the editable fields of the pilot lot and audits it as
// lot.updated with the names of the fields that changed, never their values.
// An unchanged form still writes the audit row: it is an explicit staff action.
func (a *Admin) Update(ctx context.Context, p authz.Principal, in LotUpdate) (AdminLot, error) {
	if err := admin.Require(p); err != nil {
		return AdminLot{}, err
	}
	if err := ValidateOpeningHours(in.OpeningHours); err != nil {
		return AdminLot{}, err
	}
	reason, err := admin.ParseReason(in.Reason)
	if err != nil {
		return AdminLot{}, err
	}
	hours, err := json.Marshal(in.OpeningHours)
	if err != nil {
		return AdminLot{}, fmt.Errorf("lots: encode opening hours: %w", err)
	}
	lat, err := numeric(in.Latitude)
	if err != nil {
		return AdminLot{}, err
	}
	lng, err := numeric(in.Longitude)
	if err != nil {
		return AdminLot{}, err
	}

	var out AdminLot
	err = a.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		q := dbgen.New(database.Conn(ctx, a.pool))
		pilot, err := admin.PilotLot(ctx, q)
		if err != nil {
			return err
		}
		beforeRow, err := q.GetAdminLotForUpdate(ctx, pilot.ID)
		if err != nil {
			return fmt.Errorf("lots: admin lock: %w", err)
		}
		before, err := adminLot(beforeRow)
		if err != nil {
			return err
		}
		if err := q.UpdateLotDetails(ctx, dbgen.UpdateLotDetailsParams{
			ID: pilot.ID, Name: in.Name, Address: in.Address, Latitude: lat, Longitude: lng,
			OpeningHours: hours, Now: pgtype.Timestamptz{Time: a.clk.Now(), Valid: true},
		}); err != nil {
			return fmt.Errorf("lots: admin update: %w", err)
		}
		afterRow, err := q.GetAdminLot(ctx, pilot.ID)
		if err != nil {
			return fmt.Errorf("lots: admin reread: %w", err)
		}
		if out, err = adminLot(dbgen.GetAdminLotForUpdateRow(afterRow)); err != nil {
			return err
		}
		if out.ActiveClosure, out.NextClosure, err = closuresAt(ctx, q, pilot.ID, a.clk.Now().Truncate(time.Microsecond)); err != nil {
			return err
		}
		changed := changedFields(before, out)
		uid := p.UserID
		return a.audit.Record(ctx, audit.Entry{
			Action: audit.LotUpdated, Actor: audit.ActorAdmin, ActorUserID: &uid,
			EntityType: "lot", EntityID: out.ID.String(), Reason: reason,
			Before: map[string]any{"changed": changed}, After: map[string]any{"changed": changed},
		})
	})
	if err != nil {
		return AdminLot{}, err
	}
	return out, nil
}

// changedFields names the editable fields whose stored value differs. The
// list is never nil, so the audit row holds [] for an unchanged form.
func changedFields(before, after AdminLot) []string {
	changed := []string{}
	if before.Name != after.Name {
		changed = append(changed, "name")
	}
	if before.Address != after.Address {
		changed = append(changed, "address")
	}
	if !samePtr(before.Latitude, after.Latitude) {
		changed = append(changed, "latitude")
	}
	if !samePtr(before.Longitude, after.Longitude) {
		changed = append(changed, "longitude")
	}
	// Maps marshal with sorted keys, so equal hours encode to equal bytes.
	b, _ := json.Marshal(before.OpeningHours)
	a, _ := json.Marshal(after.OpeningHours)
	if string(b) != string(a) {
		changed = append(changed, "opening_hours")
	}
	return changed
}

func samePtr(a, b *float64) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// adminLot maps a lot row. GetAdminLot and GetAdminLotForUpdate return the
// same columns, so the one row type serves both.
func adminLot(row dbgen.GetAdminLotForUpdateRow) (AdminLot, error) {
	var hours OpeningHours
	if err := json.Unmarshal(row.OpeningHours, &hours); err != nil {
		return AdminLot{}, fmt.Errorf("lots: decode opening hours: %w", err)
	}
	return AdminLot{
		ID: row.PublicID, Name: row.Name, Address: row.Address,
		Latitude: float(row.Latitude), Longitude: float(row.Longitude),
		Timezone: row.Timezone, Capacity: int(row.Capacity), Status: row.Status, OpeningHours: hours,
	}, nil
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
		return n, fmt.Errorf("lots: coordinate %v: %w", *f, err)
	}
	return n, nil
}
