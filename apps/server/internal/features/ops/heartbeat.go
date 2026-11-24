// Package ops holds the worker's operations jobs: the liveness heartbeat and
// the occupancy snapshots the admin dashboard charts.
package ops

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// HeartbeatName is the service_heartbeats row the worker writes (M4-12).
const HeartbeatName = "worker"

// Beat records that the worker is alive at now (the injected clock). It is an
// upsert, so any number of replicas share one row.
func Beat(ctx context.Context, pool *pgxpool.Pool, now time.Time) error {
	err := dbgen.New(pool).UpsertServiceHeartbeat(ctx, dbgen.UpsertServiceHeartbeatParams{
		Name: HeartbeatName, Now: pgtype.Timestamptz{Time: now, Valid: true},
	})
	if err != nil {
		return fmt.Errorf("ops: heartbeat: %w", err)
	}
	return nil
}
