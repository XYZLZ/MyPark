package ops

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// The reconciliation thresholds (M4-20, M4-21).
const (
	// DriftThreshold is the gap between the stay counter and the sensors that
	// counts as drift, in either direction.
	DriftThreshold = 3
	// DriftHold is how long the drift must last before an alert opens.
	DriftHold = 10 * time.Minute
	// OverrunActive is how long an active stay may stay inside.
	OverrunActive = 24 * time.Hour
	// OverrunPastDeadline is how long a paid stay may stay past its exit deadline.
	OverrunPastDeadline = 60 * time.Minute
)

// NextDriftSince returns the lot's new drift start: while |gap| reaches the
// threshold it keeps since, or starts at now; below it, nil.
func NextDriftSince(gap int, since *time.Time, now time.Time) *time.Time {
	if gap < 0 {
		gap = -gap
	}
	if gap < DriftThreshold {
		return nil
	}
	if since != nil {
		return since
	}
	return &now
}

// DriftDue reports whether a drift that started at since has lasted DriftHold.
func DriftDue(since *time.Time, now time.Time) bool {
	return since != nil && now.Sub(*since) >= DriftHold
}

// Reconciler opens the sensor_drift and stay_overrun alerts. Every replica runs
// it: the drift row lock and the open-alert unique indexes keep one alert per
// incident.
type Reconciler struct {
	pool *pgxpool.Pool
	clk  clock.Clock
	log  *slog.Logger
}

// NewReconciler returns a Reconciler.
func NewReconciler(pool *pgxpool.Pool, clk clock.Clock, log *slog.Logger) *Reconciler {
	return &Reconciler{pool: pool, clk: clk, log: log}
}

// Run checks every lot for drift, each in its own transaction, then opens the
// stay_overrun alerts in one statement. A failing lot does not hold back the
// others. The alert_changed trigger notifies each opened alert.
func (r *Reconciler) Run(ctx context.Context) error {
	now := r.clk.Now()
	lots, err := dbgen.New(r.pool).ListLotIDs(ctx)
	if err != nil {
		return fmt.Errorf("ops: list lots: %w", err)
	}
	var errs []error
	for _, lot := range lots {
		if err := r.driftLot(ctx, lot.LotID, now); err != nil {
			errs = append(errs, fmt.Errorf("ops: drift of lot %d: %w", lot.LotID, err))
		}
	}
	opened, err := dbgen.New(r.pool).OpenStayOverrunAlerts(ctx, dbgen.OpenStayOverrunAlertsParams{
		Now:            ts(now),
		ActiveCutoff:   ts(now.Add(-OverrunActive)),
		DeadlineCutoff: ts(now.Add(-OverrunPastDeadline)),
	})
	if err != nil {
		errs = append(errs, fmt.Errorf("ops: open stay overrun alerts: %w", err))
	} else if opened > 0 {
		r.log.Info("stay_overrun alerts opened", "count", opened)
	}
	return errors.Join(errs...)
}

// driftLot updates the lot's drift_since and opens its alert when due. The
// state row is locked first, so two replicas take turns on the same lot.
func (r *Reconciler) driftLot(ctx context.Context, lotID int64, now time.Time) error {
	var opened int64
	var occupied, sensors int32
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		q := dbgen.New(tx)
		prev, err := q.LockReconciliationState(ctx, lotID)
		if err != nil {
			return fmt.Errorf("lock state: %w", err)
		}
		if occupied, err = q.GetLotOccupied(ctx, lotID); err != nil {
			return fmt.Errorf("read occupied: %w", err)
		}
		if sensors, err = q.CountSensorOccupied(ctx, lotID); err != nil {
			return fmt.Errorf("count sensor occupied: %w", err)
		}
		var since *time.Time
		if prev.Valid {
			since = &prev.Time
		}
		since = NextDriftSince(int(occupied)-int(sensors), since, now)
		state := pgtype.Timestamptz{}
		if since != nil {
			state = ts(*since)
		}
		if err := q.UpsertReconciliationState(ctx, dbgen.UpsertReconciliationStateParams{LotID: lotID, DriftSince: state}); err != nil {
			return fmt.Errorf("save state: %w", err)
		}
		if !DriftDue(since, now) {
			return nil
		}
		opened, err = q.OpenSensorDriftAlert(ctx, dbgen.OpenSensorDriftAlertParams{
			LotID: lotID, Occupied: strconv.Itoa(int(occupied)), SensorOccupied: strconv.Itoa(int(sensors)),
			Since: since.UTC().Format(time.RFC3339), Now: ts(now),
		})
		if err != nil {
			return fmt.Errorf("open alert: %w", err)
		}
		return nil
	})
	if err == nil && opened > 0 {
		r.log.Info("sensor_drift alert opened", "lot_id", lotID, "occupied", occupied, "sensor_occupied", sensors)
	}
	return err
}

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }
