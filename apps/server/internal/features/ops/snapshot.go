package ops

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/availability"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// SnapshotEvery is the width of one occupancy bucket (M4-22).
const SnapshotEvery = 5 * time.Minute

// SnapshotBucket returns the start of the wall-aligned 5-minute bucket of now.
func SnapshotBucket(now time.Time) time.Time { return now.UTC().Truncate(SnapshotEvery) }

// Snapshotter records one occupancy row per lot and bucket.
type Snapshotter struct {
	pool  *pgxpool.Pool
	avail *availability.Service
	clk   clock.Clock
}

// NewSnapshotter returns a Snapshotter. avail supplies the same numbers the
// public availability shows.
func NewSnapshotter(pool *pgxpool.Pool, avail *availability.Service, clk clock.Clock) *Snapshotter {
	return &Snapshotter{pool: pool, avail: avail, clk: clk}
}

// Run inserts the current bucket's row for every lot. The job ticks more often
// than the bucket and every replica runs it, so the insert does nothing when
// the row exists (P16). A failing lot does not hold back the others.
func (s *Snapshotter) Run(ctx context.Context) error {
	q := dbgen.New(s.pool)
	lots, err := q.ListLotIDs(ctx)
	if err != nil {
		return fmt.Errorf("ops: list lots: %w", err)
	}
	bucket := pgtype.Timestamptz{Time: SnapshotBucket(s.clk.Now()), Valid: true}
	var errs []error
	for _, lot := range lots {
		if err := s.snapshotLot(ctx, q, lot.LotID, bucket); err != nil {
			errs = append(errs, fmt.Errorf("lot %d: %w", lot.LotID, err))
		}
	}
	return errors.Join(errs...)
}

func (s *Snapshotter) snapshotLot(ctx context.Context, q *dbgen.Queries, lotID int64, bucket pgtype.Timestamptz) error {
	snap, err := s.avail.Snapshot(ctx, lotID)
	if err != nil {
		return err
	}
	sensors, err := q.CountSensorOccupied(ctx, lotID)
	if err != nil {
		return fmt.Errorf("count sensor occupied: %w", err)
	}
	if _, err := q.InsertOccupancySnapshot(ctx, dbgen.InsertOccupancySnapshotParams{
		LotID: lotID, CapturedAt: bucket,
		Occupied: int32(snap.Occupied), Available: int32(snap.Available),
		EffectiveHolds: int32(snap.EffectiveHolds), SensorOccupied: sensors,
		Capacity: int32(snap.Capacity), EffectiveCapacity: int32(snap.EffectiveCapacity),
	}); err != nil {
		return fmt.Errorf("insert snapshot: %w", err)
	}
	return nil
}
