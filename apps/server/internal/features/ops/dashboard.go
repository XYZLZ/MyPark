package ops

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/availability"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/lots"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// recentReservations is how many reservations the dashboard lists.
const recentReservations = 8

// Deps are the collaborators of Ops.
type Deps struct {
	Pool         *pgxpool.Pool
	Clock        clock.Clock
	Avail        *availability.Service
	Lots         *lots.Admin
	Reservations *reservations.Service
}

// Ops serves the admin dashboard and the system status.
type Ops struct {
	pool  *pgxpool.Pool
	clk   clock.Clock
	avail *availability.Service
	lots  *lots.Admin
	rsv   *reservations.Service
}

// New returns an Ops.
func New(d Deps) *Ops {
	return &Ops{pool: d.Pool, clk: d.Clock, avail: d.Avail, lots: d.Lots, rsv: d.Reservations}
}

// OccupancyPoint is one 5-minute point of today's chart.
type OccupancyPoint struct {
	At                time.Time `json:"at"`
	Occupied          int       `json:"occupied"`
	Available         int       `json:"available"`
	EffectiveCapacity int       `json:"effective_capacity"`
}

// Dashboard is the GET /v1/admin/dashboard payload.
type Dashboard struct {
	Lot                lots.AdminLot                   `json:"lot"`
	Availability       availability.Snapshot           `json:"availability"`
	ActiveReservations int                             `json:"active_reservations"`
	RecentReservations []reservations.AdminReservation `json:"recent_reservations"`
	HistoryToday       []OccupancyPoint                `json:"history_today"`
	System             SystemStatus                    `json:"system"`
	OpenAlerts         int                             `json:"open_alerts"`
}

// Dashboard gathers the dashboard of the pilot lot in one call.
func (o *Ops) Dashboard(ctx context.Context, p authz.Principal) (Dashboard, error) {
	if err := admin.Require(p); err != nil {
		return Dashboard{}, err
	}
	q := dbgen.New(o.pool)
	lot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return Dashboard{}, err
	}
	var out Dashboard
	if out.Lot, err = o.lots.Get(ctx, p); err != nil {
		return Dashboard{}, err
	}
	if out.Availability, err = o.avail.Snapshot(ctx, lot.ID); err != nil {
		return Dashboard{}, err
	}
	active, err := q.CountActiveReservations(ctx, lot.ID)
	if err != nil {
		return Dashboard{}, fmt.Errorf("ops: count active reservations: %w", err)
	}
	out.ActiveReservations = int(active)
	if out.RecentReservations, err = o.rsv.AdminRecent(ctx, lot.ID, recentReservations); err != nil {
		return Dashboard{}, err
	}
	if out.RecentReservations == nil {
		out.RecentReservations = []reservations.AdminReservation{}
	}
	if out.HistoryToday, err = o.historyToday(ctx, q, lot); err != nil {
		return Dashboard{}, err
	}
	if out.System, err = o.Status(ctx, lot.ID); err != nil {
		return Dashboard{}, err
	}
	open, err := q.CountOpenAlerts(ctx, lot.ID)
	if err != nil {
		return Dashboard{}, fmt.Errorf("ops: count open alerts: %w", err)
	}
	out.OpenAlerts = int(open)
	return out, nil
}

// historyToday lists the snapshots from the lot's local midnight to now.
func (o *Ops) historyToday(ctx context.Context, q *dbgen.Queries, lot admin.Lot) ([]OccupancyPoint, error) {
	now := o.clk.Now()
	local := now.In(lot.Timezone)
	midnight := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, lot.Timezone)
	rows, err := q.ListSnapshotsBetween(ctx, dbgen.ListSnapshotsBetweenParams{
		LotID:  lot.ID,
		FromAt: pgtype.Timestamptz{Time: midnight, Valid: true},
		ToAt:   pgtype.Timestamptz{Time: now, Valid: true},
	})
	if err != nil {
		return nil, fmt.Errorf("ops: list snapshots: %w", err)
	}
	points := make([]OccupancyPoint, len(rows))
	for i, r := range rows {
		points[i] = OccupancyPoint{
			At: r.CapturedAt.Time.UTC(), Occupied: int(r.Occupied),
			Available: int(r.Available), EffectiveCapacity: int(r.EffectiveCapacity),
		}
	}
	return points, nil
}
