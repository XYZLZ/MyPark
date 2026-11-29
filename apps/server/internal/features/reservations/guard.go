package reservations

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/notifications"
)

const (
	// assignedSpaceDebounce is how long a space must have been occupied before
	// the guard moves the reservation off it (D7 e): a car that parks for a few
	// seconds changes nothing.
	assignedSpaceDebounce = 30 * time.Second
	// reassignMinGap is the least time between two occupied-reason reassignments
	// of one reservation, counted from any assignment, the one at confirmation
	// included (D7 e, preflight F2).
	reassignMinGap = time.Minute

	guardBatch = 200
)

// Reasons the guard writes into the audit row (D9) and the candidate query
// returns (LockGuardCandidate).
const (
	reasonInitial   = "initial"
	reasonSpaceFree = "space_freed"
)

// noteSpaceAssigned is the note of a space_unassigned alert the guard resolves
// by assigning a space (D10).
const noteSpaceAssigned = "space_assigned"

// GuardCutoffs returns the two instants the candidate queries compare with
// (D7 e): a space occupied since before debounce, and a last assignment before
// gap, qualify. They are computed in Go from the injected clock's now.
func GuardCutoffs(now time.Time) (debounce, gap time.Time) {
	return now.Add(-assignedSpaceDebounce), now.Add(-reassignMinGap)
}

// GuardResult counts what one Tick did.
type GuardResult struct {
	// Assigned got a space and had none; Reassigned moved from one space to
	// another; Waiting entered the waiting state; Resolved is the alerts closed.
	Assigned, Reassigned, Waiting, Resolved int
}

func (r *GuardResult) add(o GuardResult) {
	r.Assigned += o.Assigned
	r.Reassigned += o.Reassigned
	r.Waiting += o.Waiting
	r.Resolved += o.Resolved
}

// Guard keeps every confirmed reservation on a usable space (design 6.2, D7
// to D10): it moves one whose space is taken, out of service, retired or of the
// wrong kind, gives a waiting one the first space that frees up, and backfills
// rows an old API confirmed without a space.
//
// Per candidate the order is the lock order of design 8.1 and apply.go:
//
//	unlocked read -> lot_occupancy (only when the window is open) -> the
//	reservation row -> the lot's advisory lock -> spaces -> alerts -> audit -> outbox
//
// The lot decision follows apply.go:74-79 (preflight F7): the window never
// changes, so whether the lot is locked, and later bumped, comes from the
// unlocked read and the one instant read for the candidate, never from a clock
// read taken after the locks. The same instant feeds the free-now test, the
// cutoffs and every timestamp.
type Guard struct{ s *Service }

// NewGuard returns the guard over the Service's dependencies (Tx, Repo, Clock,
// Log, Notify, Alerts and Audit).
func NewGuard(d Deps) *Guard { return &Guard{s: NewService(d)} }

// Tick runs the guard once at now: every candidate in its own transaction (a
// failing row is logged and does not stop the others, as the expiry sweeps do),
// then the stale alerts. The errors are joined.
func (g *Guard) Tick(ctx context.Context, now time.Time) (GuardResult, error) {
	var res GuardResult
	var errs []error
	var after int64
	for {
		ids, err := g.s.repo.ListGuardCandidates(ctx, now, after, guardBatch)
		if err != nil {
			// The stale-alert sweep below still runs: it does not depend on the list.
			errs = append(errs, err)
			break
		}
		r, err := g.each(ctx, ids, now)
		res.add(r)
		if err != nil {
			errs = append(errs, err)
		}
		if ctx.Err() != nil {
			return res, errors.Join(append(errs, ctx.Err())...)
		}
		if len(ids) < guardBatch {
			break
		}
		after = ids[len(ids)-1]
	}
	var resolved int
	err := g.s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := g.s.repo.SetTxLimits(ctx); err != nil {
			return err
		}
		n, err := g.s.repo.ResolveStaleSpaceAlerts(ctx, now)
		resolved = n
		return err
	})
	if err != nil {
		errs = append(errs, err)
	} else {
		res.Resolved += resolved
	}
	return res, errors.Join(errs...)
}

// SpaceChanged is the post-commit hook of the sensor and admin paths (D12): it
// runs the guard for the reservations on that space plus the lot's waiting and
// unassigned ones. It reads the clock once.
//
// It first takes the lot's assignment lock in a short transaction and lists the
// candidates inside it. A confirm that picked the space before a concurrent
// retire committed holds that lock until it commits, so the list below sees its
// row; one that starts later sees the retire. Without this the hook could run
// too early and leave the row to the next 30 s tick.
func (g *Guard) SpaceChanged(ctx context.Context, lotID int64, code string) error {
	now := g.s.clock.Now()
	var ids []int64
	err := g.s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := g.s.repo.SetTxLimits(ctx); err != nil {
			return err
		}
		if err := g.s.repo.LockSpaceAssignment(ctx, lotID); err != nil {
			return err
		}
		var err error
		ids, err = g.s.repo.ListGuardCandidatesForSpace(ctx, lotID, code, now)
		return err
	})
	if err != nil {
		return err
	}
	_, err = g.each(ctx, ids, now)
	return err
}

// each runs one candidate after another and joins their errors.
func (g *Guard) each(ctx context.Context, ids []int64, now time.Time) (GuardResult, error) {
	var res GuardResult
	var errs []error
	for _, id := range ids {
		if err := ctx.Err(); err != nil {
			return res, errors.Join(append(errs, err)...)
		}
		r, err := g.one(ctx, id, now)
		if err != nil {
			g.s.log.ErrorContext(ctx, "reservations: space guard failed", "reservation_row", id, "err", err)
			errs = append(errs, err)
			continue
		}
		res.add(r)
	}
	return res, errors.Join(errs...)
}

// one is design D8 for a candidate, in its own transaction.
func (g *Guard) one(ctx context.Context, id int64, now time.Time) (GuardResult, error) {
	var res GuardResult
	err := g.s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := g.s.repo.SetTxLimits(ctx); err != nil {
			return err
		}
		pre, err := g.s.repo.ForApply(ctx, id)
		if errors.Is(err, ErrNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		if pre.Status != StatusConfirmed {
			return nil
		}
		open := pre.Window.Contains(now)
		if open {
			if err := g.s.repo.LockLot(ctx, pre.LotID); err != nil {
				return err
			}
		}
		row, ok, err := g.s.repo.LockGuardCandidate(ctx, id, now)
		if err != nil || !ok {
			return err
		}
		res, err = g.apply(ctx, row, open, now)
		return err
	})
	if err != nil {
		return GuardResult{}, err
	}
	return res, nil
}

// apply picks a space for the locked candidate (the current one excluded) and
// writes the outcome: a space, the waiting state, or nothing.
func (g *Guard) apply(ctx context.Context, row GuardRow, open bool, now time.Time) (GuardResult, error) {
	in := PickInput{
		LotID: row.LotID, ReservationID: row.ID, Accessible: row.Accessible, Window: row.Window, FreeNow: open,
	}
	if row.SpaceID != nil {
		in.ExcludeSpaceID = *row.SpaceID
	}
	asg, found, err := g.s.pick(ctx, in)
	if err != nil {
		return GuardResult{}, err
	}
	switch {
	case found:
		return g.assign(ctx, row, asg, open, now)
	case row.Reason == reasonSpaceFree:
		// Already waiting (F5): keep waiting_since and send no email. The alert
		// call is idempotent and re-opens one a check-in sweep closed before the
		// stay was voided back to confirmed.
		return GuardResult{}, g.s.repo.OpenSpaceUnassignedAlert(ctx, row.LotID, row.PublicID, noSpaceReason(row.Accessible), now)
	case row.SpaceID == nil && !open:
		// Unassigned with a future window: the guard keeps trying (D4).
		return GuardResult{}, nil
	}
	return g.wait(ctx, row, open, now)
}

// assign gives the row the chosen space (D8 "space found").
func (g *Guard) assign(ctx context.Context, row GuardRow, asg Assignment, open bool, now time.Time) (GuardResult, error) {
	var res GuardResult
	if err := g.s.repo.SetSpace(ctx, row.ID, &asg.SpaceID, nil, &now, now); err != nil {
		return res, err
	}
	if row.SpaceWaitingSince != nil {
		ok, err := g.s.repo.ResolveSpaceUnassignedAlert(ctx, row.PublicID, noteSpaceAssigned, now)
		if err != nil {
			return res, err
		}
		if ok {
			res.Resolved++
		}
	}
	if err := g.record(ctx, row, asg.Code, row.Reason); err != nil {
		return res, err
	}
	// A backfill is silent: the driver was told "se asignará" or nothing at all.
	if row.Reason != reasonInitial {
		data := map[string]string{
			"reservation_id": row.PublicID.String(),
			"from_code":      row.SpaceCode,
			"to_code":        asg.Code,
			"space_code":     asg.Code,
			"level_code":     asg.LevelCode,
			"level_name":     asg.LevelName,
			"block_name":     asg.BlockName,
			"arrival_at":     lotTime(row.ArrivalAt),
			"window":         lotTime(row.Window.Start) + " - " + lotTime(row.Window.End),
		}
		if err := g.s.send(ctx, row.ApplyRow, notifications.TplReservationSpaceChanged, data, dedupeKey(notifications.TplReservationSpaceChanged, row, now)); err != nil {
			return res, err
		}
	}
	if open {
		if err := g.s.repo.BumpLot(ctx, row.LotID, now); err != nil {
			return res, err
		}
	}
	if row.SpaceID == nil {
		res.Assigned++
	} else {
		res.Reassigned++
	}
	return res, nil
}

// wait handles "none found" (D8): the space, if any, is cleared; with the
// window open the row enters the waiting state, the driver is told and staff
// get the alert.
func (g *Guard) wait(ctx context.Context, row GuardRow, open bool, now time.Time) (GuardResult, error) {
	var res GuardResult
	var waitingSince *time.Time
	if open {
		waitingSince = &now
	}
	if err := g.s.repo.SetSpace(ctx, row.ID, nil, waitingSince, row.SpaceAssignedAt, now); err != nil {
		return res, err
	}
	if open {
		if err := g.s.repo.OpenSpaceUnassignedAlert(ctx, row.LotID, row.PublicID, noSpaceReason(row.Accessible), now); err != nil {
			return res, err
		}
	}
	if row.SpaceID != nil {
		if err := g.record(ctx, row, "", row.Reason); err != nil {
			return res, err
		}
	}
	if open {
		data := map[string]string{
			"reservation_id": row.PublicID.String(),
			"arrival_at":     lotTime(row.ArrivalAt),
			"window":         lotTime(row.Window.Start) + " - " + lotTime(row.Window.End),
		}
		if row.Accessible {
			data["accessible"] = "1"
		}
		key := dedupeKey(notifications.TplReservationSpacePending, row, now)
		if err := g.s.send(ctx, row.ApplyRow, notifications.TplReservationSpacePending, data, key); err != nil {
			return res, err
		}
		res.Waiting++
		if row.SpaceID != nil {
			// The space stops being reserved: a full frame, under the lot lock taken above.
			if err := g.s.repo.BumpLot(ctx, row.LotID, now); err != nil {
				return res, err
			}
		}
	}
	return res, nil
}

// record writes the audit row of a change (D9): actor system, before the space
// code (null for none), after the new code (null for none) and the reason.
func (g *Guard) record(ctx context.Context, row GuardRow, to, reason string) error {
	return g.s.audit.Record(ctx, audit.Entry{
		Action: audit.ReservationSpaceReassigned, Actor: audit.ActorSystem,
		EntityType: "reservation", EntityID: row.PublicID.String(),
		Before: map[string]any{"space": nullable(row.SpaceCode)},
		After:  map[string]any{"space": nullable(to), "reason": reason},
	})
}

// nullable maps "" to a JSON null.
func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// dedupeKey is the outbox key of a space email: one per template, reservation
// and assignment instant, so a second reassignment is not dropped (D13).
func dedupeKey(tpl notifications.Template, row GuardRow, assignedAt time.Time) string {
	return string(tpl) + ":" + row.PublicID.String() + ":" + strconv.FormatInt(assignedAt.UnixMilli(), 10)
}
