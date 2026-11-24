package ops

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// How recent a sign of life must be for a service to count as up (M4-12).
const (
	WorkerFreshFor    = 45 * time.Second
	SimulatorFreshFor = 60 * time.Second
)

// The values of SystemHealth.Status.
const (
	HealthOK      = "ok"
	HealthDown    = "down"
	HealthUnknown = "unknown"
)

// SystemHealth is a service's state and the last time it was seen.
type SystemHealth struct {
	Status   string     `json:"status"`
	LastSeen *time.Time `json:"last_seen_at"`
}

// SystemStatus is the `system` part of the dashboard and the `system` SSE event.
type SystemStatus struct {
	API             string       `json:"api"`
	Worker          SystemHealth `json:"worker"`
	Simulator       SystemHealth `json:"simulator"`
	EventLatencyP50 *int64       `json:"event_latency_p50_ms"`
	AsOf            time.Time    `json:"as_of"`
}

// Health judges a last-seen time: never seen is unknown, seen within fresh of
// now is ok, anything older is down.
func Health(lastSeen *time.Time, now time.Time, fresh time.Duration) SystemHealth {
	if lastSeen == nil {
		return SystemHealth{Status: HealthUnknown}
	}
	seen := lastSeen.UTC()
	status := HealthDown
	if now.Sub(seen) <= fresh {
		status = HealthOK
	}
	return SystemHealth{Status: status, LastSeen: &seen}
}

// Status computes the system status of a lot at the injected clock's now.
func (o *Ops) Status(ctx context.Context, lotID int64) (SystemStatus, error) {
	now := o.clk.Now()
	q := dbgen.New(o.pool)

	var worker *time.Time
	switch seen, err := q.GetServiceHeartbeat(ctx, HeartbeatName); {
	case err == nil:
		worker = &seen.Time
	case !errors.Is(err, pgx.ErrNoRows):
		return SystemStatus{}, fmt.Errorf("ops: worker heartbeat: %w", err)
	}

	var sim *time.Time
	seen, err := q.LatestSimulatorDeviceSeen(ctx, lotID)
	if err != nil {
		return SystemStatus{}, fmt.Errorf("ops: simulator last seen: %w", err)
	}
	if seen.Valid {
		sim = &seen.Time
	}

	lat, err := q.EventLatencyP50(ctx, lotID)
	if err != nil {
		return SystemStatus{}, fmt.Errorf("ops: event latency: %w", err)
	}
	var p50 *int64
	if lat.Events > 0 {
		v := int64(math.Round(lat.P50Ms))
		p50 = &v
	}
	return SystemStatus{
		API:             "ok",
		Worker:          Health(worker, now, WorkerFreshFor),
		Simulator:       Health(sim, now, SimulatorFreshFor),
		EventLatencyP50: p50,
		AsOf:            now.UTC(),
	}, nil
}
