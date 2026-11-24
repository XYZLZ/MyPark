package lots

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// ClosureState is where a closure stands at now.
type ClosureState string

const (
	ClosureUpcoming  ClosureState = "upcoming"
	ClosureActive    ClosureState = "active"
	ClosurePast      ClosureState = "past"
	ClosureCancelled ClosureState = "cancelled"
)

// startGrace is how far in the past a starts_at still counts as now: the form
// sends the current minute and the request lands a little after it.
const startGrace = 60 * time.Second

const (
	lotOpen   = "open"
	lotClosed = "closed"
)

// Closure is a scheduled, active, ended or cancelled closure of the lot.
type Closure struct {
	ID          uuid.UUID    `json:"id"`
	StartsAt    time.Time    `json:"starts_at"`
	EndsAt      *time.Time   `json:"ends_at"`
	Reason      string       `json:"reason"`
	State       ClosureState `json:"state"`
	CreatedAt   time.Time    `json:"created_at"`
	CancelledAt *time.Time   `json:"cancelled_at"`
}

// ScheduleInput is a closure request: [StartsAt, EndsAt), open-ended when
// EndsAt is nil. Reason is the raw admin text.
type ScheduleInput struct {
	StartsAt time.Time
	EndsAt   *time.Time
	Reason   string
}

// ScheduleResult is the new closure and the reservations it cancelled.
type ScheduleResult struct {
	Closure            Closure `json:"closure"`
	CancelledConfirmed int     `json:"cancelled_confirmed"`
	CancelledPending   int     `json:"cancelled_pending"`
}

// ReservationCanceller cancels the live reservations a closure overlaps, in
// the caller's transaction (reservations.Service).
type ReservationCanceller interface {
	CancelForClosure(ctx context.Context, lotID int64, start time.Time, end *time.Time, now time.Time) (confirmed, pending int, err error)
}

// Closures schedules, ends and cancels the pilot lot's closures, and keeps
// lots.status in step with them (design 6.1, 10 rule 3, M4-38).
type Closures struct {
	tx     database.TxRunnerPort
	pool   *pgxpool.Pool
	audit  audit.Recorder
	cancel ReservationCanceller
	clk    clock.Clock
}

// NewClosures returns Closures. The boundary job needs neither rec nor cancel.
func NewClosures(tx database.TxRunnerPort, pool *pgxpool.Pool, rec audit.Recorder, cancel ReservationCanceller, clk clock.Clock) *Closures {
	return &Closures{tx: tx, pool: pool, audit: rec, cancel: cancel, clk: clk}
}

// now is the clock at the database's microsecond precision, so a range bound
// compares equal to the instant it was written from.
func (c *Closures) now() time.Time { return c.clk.Now().Truncate(time.Microsecond) }

// List returns one page of the pilot lot's closures in state ("" for all):
// upcoming soonest first, the others newest start first.
func (c *Closures) List(ctx context.Context, p authz.Principal, state ClosureState, cursor string, limit int) ([]Closure, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	var after pgtype.Timestamptz
	var afterID pgtype.UUID
	if cursor != "" {
		at, id, err := keyset.DecodeField(cursor)
		if err != nil {
			return nil, "", err
		}
		after, afterID = ts(at), pgtype.UUID{Bytes: id, Valid: true}
	}
	q := dbgen.New(database.Conn(ctx, c.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, "", err
	}
	now := c.now()
	var rows []dbgen.ActiveClosureRow
	if state == ClosureUpcoming {
		got, err := q.ListUpcomingClosures(ctx, dbgen.ListUpcomingClosuresParams{
			LotID: pilot.ID, Now: ts(now), AfterStart: after, AfterID: afterID, Lim: int32(limit + 1),
		})
		if err != nil {
			return nil, "", fmt.Errorf("lots: list upcoming closures: %w", err)
		}
		for _, r := range got {
			rows = append(rows, dbgen.ActiveClosureRow(r))
		}
	} else {
		got, err := q.ListClosuresNewestFirst(ctx, dbgen.ListClosuresNewestFirstParams{
			LotID: pilot.ID, State: pgtype.Text{String: string(state), Valid: state != ""}, Now: ts(now),
			AfterStart: after, AfterID: afterID, Lim: int32(limit + 1),
		})
		if err != nil {
			return nil, "", fmt.Errorf("lots: list closures: %w", err)
		}
		for _, r := range got {
			rows = append(rows, dbgen.ActiveClosureRow(r))
		}
	}
	next := ""
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1]
		next = keyset.Encode(last.StartsAt.Time, last.PublicID)
	}
	out := make([]Closure, len(rows))
	for i, r := range rows {
		out[i] = closureOf(r, now)
	}
	return out, next, nil
}

// Schedule creates a closure of the pilot lot and cancels the reservations it
// overlaps, in one transaction under the plan P2 lock order: the lot row, its
// occupancy, the closure insert, then the reservations. A closure starting
// now closes the lot at once.
func (c *Closures) Schedule(ctx context.Context, p authz.Principal, in ScheduleInput) (ScheduleResult, error) {
	if err := admin.Require(p); err != nil {
		return ScheduleResult{}, err
	}
	reason, err := admin.ParseReason(in.Reason)
	if err != nil {
		return ScheduleResult{}, err
	}
	now := c.now()
	start := in.StartsAt.Truncate(time.Microsecond)
	switch {
	case start.Before(now.Add(-startGrace)):
		return ScheduleResult{}, closureInvalid("starts_at")
	case !start.After(now):
		start = now
	}
	var end *time.Time
	if in.EndsAt != nil {
		e := in.EndsAt.Truncate(time.Microsecond)
		if !e.After(start) {
			return ScheduleResult{}, closureInvalid("ends_at")
		}
		end = &e
	}

	var out ScheduleResult
	err = c.tx.InTx(ctx, func(ctx context.Context) error {
		q, pilot, err := c.lockPilot(ctx)
		if err != nil {
			return err
		}
		endsAt := pgtype.Timestamptz{}
		if end != nil {
			endsAt = ts(*end)
		}
		row, err := q.InsertLotClosure(ctx, dbgen.InsertLotClosureParams{
			LotID: pilot.ID, StartsAt: ts(start), EndsAt: endsAt, Reason: reason, CreatedBy: p.UserID,
		})
		if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23P01" {
			return apperr.Conflict(errcodes.LotClosureOverlaps)
		}
		if err != nil {
			return fmt.Errorf("lots: insert closure: %w", err)
		}
		confirmed, pending, err := c.cancel.CancelForClosure(ctx, pilot.ID, start, end, now)
		if err != nil {
			return err
		}
		if !start.After(now) {
			if err := setLotStatus(ctx, q, pilot.ID, lotClosed, now); err != nil {
				return err
			}
		}
		out = ScheduleResult{Closure: closureOf(dbgen.ActiveClosureRow(row), now), CancelledConfirmed: confirmed, CancelledPending: pending}
		uid := p.UserID
		return c.audit.Record(ctx, audit.Entry{
			Action: audit.LotClosureScheduled, Actor: audit.ActorAdmin, ActorUserID: &uid,
			EntityType: "lot_closure", EntityID: row.PublicID.String(), Reason: reason,
			After: map[string]any{
				"closure_id": row.PublicID.String(), "starts_at": start.UTC().Format(time.RFC3339Nano), "ends_at": rfc(end),
				"cancelled_confirmed": confirmed, "cancelled_pending": pending,
			},
		})
	})
	if err != nil {
		return ScheduleResult{}, err
	}
	return out, nil
}

// End ends an active closure now and reopens the lot. A closure that started
// at this very instant would leave the empty range [now, now): it is
// cancelled instead, and the lot still reopens.
func (c *Closures) End(ctx context.Context, p authz.Principal, id uuid.UUID, reason string) (Closure, error) {
	return c.settle(ctx, p, id, reason, ClosureActive)
}

// Cancel cancels an upcoming closure. The reservations it cancelled when it
// was scheduled stay cancelled.
func (c *Closures) Cancel(ctx context.Context, p authz.Principal, id uuid.UUID, reason string) (Closure, error) {
	return c.settle(ctx, p, id, reason, ClosureUpcoming)
}

// settle ends (from active) or cancels (from upcoming) one closure.
func (c *Closures) settle(ctx context.Context, p authz.Principal, id uuid.UUID, reason string, from ClosureState) (Closure, error) {
	if err := admin.Require(p); err != nil {
		return Closure{}, err
	}
	reason, err := admin.ParseReason(reason)
	if err != nil {
		return Closure{}, err
	}
	var out Closure
	err = c.tx.InTx(ctx, func(ctx context.Context) error {
		q, pilot, err := c.lockPilot(ctx)
		if err != nil {
			return err
		}
		row, err := q.GetLotClosureForUpdate(ctx, dbgen.GetLotClosureForUpdateParams{LotID: pilot.ID, PublicID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound(errcodes.LotClosureNotFound)
		}
		if err != nil {
			return fmt.Errorf("lots: lock closure: %w", err)
		}
		now := c.now()
		cl := closureOf(dbgen.ActiveClosureRow(row), now)
		if cl.State != from {
			code := errcodes.LotClosureNotActive
			if from == ClosureUpcoming {
				code = errcodes.LotClosureNotUpcoming
			}
			return apperr.Conflict(code).WithDetails(map[string]any{"state": string(cl.State)})
		}
		before := map[string]any{"state": string(cl.State), "ends_at": rfc(cl.EndsAt)}
		action := audit.LotClosureCancelled
		if from == ClosureActive {
			action = audit.LotClosureEnded
		}
		uid := p.UserID
		if from == ClosureActive && cl.StartsAt.Before(now) {
			if err := q.EndLotClosure(ctx, dbgen.EndLotClosureParams{ID: row.ID, Now: ts(now)}); err != nil {
				return fmt.Errorf("lots: end closure: %w", err)
			}
			cl.EndsAt, cl.State = &now, ClosurePast
		} else {
			if err := q.CancelLotClosure(ctx, dbgen.CancelLotClosureParams{
				ID: row.ID, Now: ts(now), CancelledBy: pgtype.Int8{Int64: uid, Valid: true},
			}); err != nil {
				return fmt.Errorf("lots: cancel closure: %w", err)
			}
			cl.CancelledAt, cl.State = &now, ClosureCancelled
		}
		if from == ClosureActive {
			if err := setLotStatus(ctx, q, pilot.ID, lotOpen, now); err != nil {
				return err
			}
		}
		out = cl
		return c.audit.Record(ctx, audit.Entry{
			Action: action, Actor: audit.ActorAdmin, ActorUserID: &uid,
			EntityType: "lot_closure", EntityID: cl.ID.String(), Reason: reason,
			Before: before, After: map[string]any{"state": string(cl.State), "ends_at": rfc(cl.EndsAt)},
		})
	})
	if err != nil {
		return Closure{}, err
	}
	return out, nil
}

// SyncLotStatus is the lot_closure_boundary job: each lot is closed exactly
// while a live closure holds now. An unlocked read finds a mismatch; only a
// mismatch takes the lot lock, and the state is read again under it, so an
// admin end that committed meanwhile wins.
func (c *Closures) SyncLotStatus(ctx context.Context) error {
	q := dbgen.New(c.pool)
	lotIDs, err := q.ListLotIDs(ctx)
	if err != nil {
		return fmt.Errorf("lots: list lots: %w", err)
	}
	now := c.now()
	var errs []error
	for _, l := range lotIDs {
		st, err := q.GetLotClosureState(ctx, dbgen.GetLotClosureStateParams{ID: l.LotID, Now: ts(now)})
		if err != nil {
			errs = append(errs, fmt.Errorf("lots: closure state of lot %d: %w", l.LotID, err))
			continue
		}
		if st.Status == wantStatus(st.ClosedNow) {
			continue
		}
		if err := c.tx.InTx(ctx, func(ctx context.Context) error {
			if err := admin.SetTxLimits(ctx); err != nil {
				return err
			}
			q := dbgen.New(database.Conn(ctx, c.pool))
			if _, err := q.LockLotForClosure(ctx, l.LotID); err != nil {
				return fmt.Errorf("lots: lock lot: %w", err)
			}
			st, err := q.GetLotClosureState(ctx, dbgen.GetLotClosureStateParams{ID: l.LotID, Now: ts(now)})
			if err != nil {
				return fmt.Errorf("lots: closure state: %w", err)
			}
			return setLotStatus(ctx, q, l.LotID, wantStatus(st.ClosedNow), now)
		}); err != nil {
			errs = append(errs, fmt.Errorf("lots: sync lot %d: %w", l.LotID, err))
		}
	}
	return errors.Join(errs...)
}

func wantStatus(closed bool) string {
	if closed {
		return lotClosed
	}
	return lotOpen
}

// lockPilot starts an admin closure transaction: the limits, then the pilot
// lot row FOR NO KEY UPDATE and its occupancy row (plan P2).
func (c *Closures) lockPilot(ctx context.Context) (*dbgen.Queries, admin.Lot, error) {
	if err := admin.SetTxLimits(ctx); err != nil {
		return nil, admin.Lot{}, err
	}
	q := dbgen.New(database.Conn(ctx, c.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, admin.Lot{}, err
	}
	if _, err := q.LockLotForClosure(ctx, pilot.ID); err != nil {
		return nil, admin.Lot{}, fmt.Errorf("lots: lock lot: %w", err)
	}
	if _, err := q.LockLotOccupancy(ctx, pilot.ID); err != nil {
		return nil, admin.Lot{}, fmt.Errorf("lots: lock occupancy: %w", err)
	}
	return q, pilot, nil
}

// setLotStatus opens or closes the lot. A real change bumps the occupancy
// version (delta 0) and notifies it, so the availability stream publishes it
// (P6). The caller holds the lot row lock.
func setLotStatus(ctx context.Context, q *dbgen.Queries, lotID int64, status string, now time.Time) error {
	n, err := q.SetLotStatus(ctx, dbgen.SetLotStatusParams{ID: lotID, Status: status, Now: ts(now)})
	if err != nil {
		return fmt.Errorf("lots: set lot status: %w", err)
	}
	if n == 0 {
		return nil
	}
	version, err := q.BumpOccupancy(ctx, dbgen.BumpOccupancyParams{LotID: lotID, Delta: 0, Now: ts(now)})
	if err != nil {
		return fmt.Errorf("lots: bump occupancy: %w", err)
	}
	if err := q.NotifyLotChanged(ctx, dbgen.NotifyLotChangedParams{LotID: lotID, Version: version}); err != nil {
		return fmt.Errorf("lots: notify lot: %w", err)
	}
	return nil
}

// closuresAt returns the lot's active and next closures at now (nil for none).
func closuresAt(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time) (active, next *Closure, err error) {
	a, err := q.ActiveClosure(ctx, dbgen.ActiveClosureParams{LotID: lotID, Now: ts(now)})
	switch {
	case err == nil:
		cl := closureOf(a, now)
		active = &cl
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, nil, fmt.Errorf("lots: active closure: %w", err)
	}
	n, err := q.NextClosure(ctx, dbgen.NextClosureParams{LotID: lotID, Now: ts(now)})
	switch {
	case err == nil:
		cl := closureOf(dbgen.ActiveClosureRow(n), now)
		next = &cl
	case !errors.Is(err, pgx.ErrNoRows):
		return nil, nil, fmt.Errorf("lots: next closure: %w", err)
	}
	return active, next, nil
}

// closureOf maps a closure row and derives its state at now.
func closureOf(r dbgen.ActiveClosureRow, now time.Time) Closure {
	cl := Closure{ID: r.PublicID, StartsAt: r.StartsAt.Time.UTC(), Reason: r.Reason, CreatedAt: r.CreatedAt.Time.UTC()}
	if r.EndsAt.Valid {
		e := r.EndsAt.Time.UTC()
		cl.EndsAt = &e
	}
	switch {
	case r.CancelledAt.Valid:
		at := r.CancelledAt.Time.UTC()
		cl.CancelledAt, cl.State = &at, ClosureCancelled
	case cl.StartsAt.After(now):
		cl.State = ClosureUpcoming
	case cl.EndsAt == nil || cl.EndsAt.After(now):
		cl.State = ClosureActive
	default:
		cl.State = ClosurePast
	}
	return cl
}

func closureInvalid(field string) error {
	return apperr.Invalid(errcodes.LotClosureInvalid).WithDetails(map[string]any{"field": field})
}

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

// rfc formats an optional instant for an audit row; nil stays null.
func rfc(t *time.Time) any {
	if t == nil {
		return nil
	}
	return t.UTC().Format(time.RFC3339Nano)
}
