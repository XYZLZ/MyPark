package analytics

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// Deps are the collaborators of a Service.
type Deps struct {
	Tx    database.TxRunnerPort
	Pool  *pgxpool.Pool
	Audit audit.Recorder
	Clock clock.Clock
}

// Service answers the admin analytics reads of the pilot lot.
type Service struct {
	tx    database.TxRunnerPort
	pool  *pgxpool.Pool
	audit audit.Recorder
	clk   clock.Clock
}

// New returns a Service.
func New(d Deps) *Service {
	return &Service{tx: d.Tx, pool: d.Pool, audit: d.Audit, clk: d.Clock}
}

// read runs fn for an admin inside one transaction bounded by the admin
// statement timeout (A12), against the pilot lot.
func (s *Service) read(ctx context.Context, p authz.Principal, fn func(ctx context.Context, q *dbgen.Queries, lot admin.Lot) error) error {
	if err := admin.Require(p); err != nil {
		return err
	}
	return s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		q := dbgen.New(database.Conn(ctx, s.pool))
		lot, err := admin.PilotLot(ctx, q)
		if err != nil {
			return err
		}
		return fn(ctx, q, lot)
	})
}

// Occupancy returns the occupancy history of the range, bucketed by its
// resolution (A3).
func (s *Service) Occupancy(ctx context.Context, p authz.Principal, r Range, f Filters) (OccupancyHistory, error) {
	var out OccupancyHistory
	err := s.read(ctx, p, func(ctx context.Context, q *dbgen.Queries, lot admin.Lot) (err error) {
		out, err = loadOccupancy(ctx, q, lot, r, f)
		return err
	})
	return out, err
}

// Heatmap returns the 168 weekday-by-hour cells of the range (A5).
func (s *Service) Heatmap(ctx context.Context, p authz.Principal, r Range, f Filters) (Heatmap, error) {
	var out Heatmap
	err := s.read(ctx, p, func(ctx context.Context, q *dbgen.Queries, lot admin.Lot) (err error) {
		out, err = loadHeatmap(ctx, q, lot, r, f)
		return err
	})
	return out, err
}

// Peaks returns the n busiest heatmap cells and how many times the lot filled
// up in the range (A5, A6).
func (s *Service) Peaks(ctx context.Context, p authz.Principal, r Range, f Filters) (Peaks, error) {
	var out Peaks
	err := s.read(ctx, p, func(ctx context.Context, q *dbgen.Queries, lot admin.Lot) (err error) {
		out, err = loadPeaks(ctx, q, lot, r, f)
		return err
	})
	return out, err
}

// Reservations returns the reservation cohort metrics of the range (A7).
func (s *Service) Reservations(ctx context.Context, p authz.Principal, r Range, f Filters) (ReservationMetrics, error) {
	var out ReservationMetrics
	err := s.read(ctx, p, func(ctx context.Context, q *dbgen.Queries, lot admin.Lot) (err error) {
		out, err = loadReservations(ctx, q, lot, r, f)
		return err
	})
	return out, err
}

// ReservationPeriods returns the grouped reservation report (D8). f.Group is
// day, week or month; an empty group reads as day.
func (s *Service) ReservationPeriods(ctx context.Context, p authz.Principal, r Range, f Filters) (ReservationPeriods, error) {
	var out ReservationPeriods
	err := s.read(ctx, p, func(ctx context.Context, q *dbgen.Queries, lot admin.Lot) (err error) {
		out, err = loadReservationPeriods(ctx, q, lot, r, f)
		return err
	})
	return out, err
}

// Revenue returns the cash-basis revenue summary of the range (A8, A9, U2): the
// M4 shape, with the source and method filters applied.
func (s *Service) Revenue(ctx context.Context, p authz.Principal, r Range, f Filters) (RevenueSummary, error) {
	v, err := s.RevenueReport(ctx, p, r, f)
	return v.Legacy(), err
}

// RevenueReport returns the revenue with its periods (D9). Without a group it
// is one period, the range.
func (s *Service) RevenueReport(ctx context.Context, p authz.Principal, r Range, f Filters) (RevenueReport, error) {
	var out RevenueReport
	err := s.read(ctx, p, func(ctx context.Context, q *dbgen.Queries, lot admin.Lot) (err error) {
		out, err = loadRevenueReport(ctx, q, lot, r, f)
		return err
	})
	return out, err
}
