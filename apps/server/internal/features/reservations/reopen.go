package reservations

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/notifications"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

const (
	// reopenMaxDelay is how long after arrival_at an exception can still be
	// logged (D1).
	reopenMaxDelay = 2 * time.Hour
	// defaultReopenMinutes is the reopen length when the request names none.
	defaultReopenMinutes = 15
)

// The details.reason values of 409 arrival_exception.not_eligible (D1).
const (
	notEligibleStatus     = "status"
	notEligibleWindowOpen = "window_open"
	notEligibleTooLate    = "too_late"
	notEligibleAccount    = "account"
)

// ReopenInput is the arrival exception request. Reason is checked by
// admin.ParseReason; a nil ReopenMinutes means the default, and any given value
// must be 5 to 30 in steps of 5 (an explicit 0 is 422).
type ReopenInput struct {
	Reason        string
	ReopenMinutes *int
}

// ReopenWindow is D3: it starts on the current 5-minute slot and ends on the
// first boundary at or after now + minutes, so the driver gets at least that
// long. Slot loads are 5-minute rows, hence the alignment.
func ReopenWindow(now time.Time, minutes int) Window {
	return Window{
		Start: now.UTC().Truncate(slotStep),
		End:   Ceil5(now.Add(time.Duration(minutes) * time.Minute)),
	}
}

// lotClock is a time of day in lot time, as the emails show it.
func lotClock(t time.Time) string { return t.In(lotZone).Format("15:04") }

// reopenEligibility is D1's status, window and delay rules on the locked row;
// it returns the not_eligible reason, "" when they hold. The account rule
// follows, from the driver's own row.
func reopenEligibility(rsv ReopenRow, now time.Time) string {
	switch {
	case rsv.Status == StatusExpiredNoShow:
	case rsv.Status == StatusConfirmed && !rsv.Window.End.After(now):
	case rsv.Status == StatusConfirmed:
		return notEligibleWindowOpen
	default:
		return notEligibleStatus
	}
	if now.After(rsv.ArrivalAt.Add(reopenMaxDelay)) {
		return notEligibleTooLate
	}
	return ""
}

func notEligible(reason string) error {
	return apperr.Conflict(errcodes.ArrivalExceptionNotEligible).WithDetails(map[string]any{"reason": reason})
}

// ReopenArrival excuses a late arrival (D1 to D6): the reservation returns to
// confirmed with a new window of the next reopen_minutes, so the same QR works
// again, and the answer is its detail. It is one transaction in this lock
// order (preflight F4), which is the global one (docs/architecture.md section
// 7) with the driver's users row last:
//
//	lots (FOR SHARE) -> lot_occupancy -> the reservation (FOR UPDATE, re-read)
//	-> the driver's users row (FOR NO KEY UPDATE, so the block undo needs no
//	share-to-exclusive upgrade and a create of the same driver queues behind it) -> the status update (before any slot
//	lock, so a concurrent create of the driver collides on the unique index and
//	not on the slots) -> slot loads, ascending -> the space assignment lock ->
//	spaces -> the users UPDATE of the block undo (the row already held) ->
//	alerts -> arrival_exceptions -> audit_log -> outbox_messages.
//
// The no-show job takes the reservation, then slots, then users, in the same
// direction, and skips a reservation this holds (SKIP LOCKED); one it already
// holds is waited for here, and the re-read then sees expired_no_show.
//
// Two reopens of one driver are serialized by the lot_occupancy lock, which
// both take before the users row.
func (s *Service) ReopenArrival(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, in ReopenInput) (AdminReservationDetail, error) {
	if err := admin.Require(p); err != nil {
		return AdminReservationDetail{}, err
	}
	reason, err := admin.ParseReason(in.Reason)
	if err != nil {
		return AdminReservationDetail{}, err
	}
	minutes := defaultReopenMinutes
	if in.ReopenMinutes != nil {
		minutes = *in.ReopenMinutes
	}
	if minutes < 5 || minutes > 30 || minutes%5 != 0 {
		return AdminReservationDetail{}, keyset.FieldError("reopen_minutes", "oneof", "5 10 15 20 25 30")
	}

	var out AdminReservationDetail
	err = s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		if err := s.reopenLocked(ctx, p, lotID, id, reason, minutes); err != nil {
			return err
		}
		out, err = s.adminDetail(ctx, lotID, id)
		return err
	})
	return out, err
}

func (s *Service) reopenLocked(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, reason string, minutes int) error {
	lot, err := s.repo.LockLotForBookingByID(ctx, lotID)
	if errors.Is(err, ErrNotFound) {
		return apperr.NotFound(errcodes.ReservationNotFound)
	}
	if err != nil {
		return err
	}
	// The new window contains now, so the lot lock is always taken (design 8.1).
	if err := s.repo.LockLot(ctx, lotID); err != nil {
		return err
	}
	rsv, err := s.repo.LockForReopen(ctx, lotID, id)
	if errors.Is(err, ErrNotFound) {
		return apperr.NotFound(errcodes.ReservationNotFound)
	}
	if err != nil {
		return err
	}
	// Every decision below reads the locked row and the time the locks were won.
	now := s.clock.Now()
	// The exception check comes first: two admins at once, and a reservation
	// expired again after its reopen, both end at "exists".
	if exists, err := s.repo.ArrivalExceptionExists(ctx, rsv.ID); err != nil {
		return err
	} else if exists {
		return apperr.Conflict(errcodes.ArrivalExceptionExists)
	}
	if why := reopenEligibility(rsv, now); why != "" {
		return notEligible(why)
	}
	user, err := s.repo.UserForReopen(ctx, rsv.UserID)
	switch {
	case errors.Is(err, ErrNotFound):
		return notEligible(notEligibleAccount)
	case err != nil:
		return err
	case user.Deleted || user.Status != userStatusActive:
		return notEligible(notEligibleAccount)
	}
	if other, err := s.repo.HasOtherActive(ctx, rsv.UserID, rsv.ID); err != nil {
		return err
	} else if other {
		return apperr.Conflict(errcodes.ReservationActiveExists)
	}

	w := ReopenWindow(now, minutes)
	if err := s.repo.Reopen(ctx, rsv.ID, w, now); errors.Is(err, ErrActiveExists) {
		return apperr.Conflict(errcodes.ReservationActiveExists)
	} else if err != nil {
		return err
	}
	if err := s.reopenSlots(ctx, lot, rsv, w, now); err != nil {
		return err
	}

	asg, found, err := s.pick(ctx, PickInput{
		LotID: lotID, ReservationID: rsv.ID, Accessible: rsv.Accessible, Window: w, FreeNow: true,
	})
	if err != nil {
		return err
	}
	if err := s.reopenSpace(ctx, rsv, asg, found, now); err != nil {
		return err
	}
	lifted, err := s.liftBlock(ctx, rsv, now)
	if err != nil {
		return err
	}
	return s.reopenRecord(ctx, p, rsv, user, reopenFacts{
		reason: reason, minutes: minutes, window: w, asg: asg, found: found, lifted: lifted, now: now,
	})
}

// reopenSlots moves the reservation's slot loads: it releases the old window of
// a confirmed reservation the job has not expired yet (an expired one was
// released by the job), then holds the new window like a new booking, which
// the cap, a closure or a closed lot can refuse. A refusal rolls everything back.
func (s *Service) reopenSlots(ctx context.Context, lot Lot, rsv ReopenRow, w Window, now time.Time) error {
	if rsv.Status == StatusConfirmed {
		if _, err := s.repo.EnsureAndLockSlots(ctx, rsv.LotID, rsv.Window); err != nil {
			return err
		}
		if err := s.repo.DecSlots(ctx, rsv.LotID, rsv.Window); err != nil {
			return err
		}
	}
	held, err := s.repo.EnsureAndLockSlots(ctx, rsv.LotID, w)
	if err != nil {
		return err
	}
	policy, err := s.repo.PolicyAt(ctx, rsv.LotID, now)
	if err != nil {
		return err
	}
	if CapReached(held, Cap(policy.MaxReservablePct, lot.Capacity-lot.OutOfService)) {
		return apperr.Conflict(errcodes.ReservationCapacityReached)
	}
	if lot.Closed {
		return apperr.Conflict(errcodes.ReservationLotClosed)
	}
	closed, err := s.repo.ClosureOverlaps(ctx, rsv.LotID, w)
	if err != nil {
		return err
	}
	if closed {
		return apperr.Conflict(errcodes.ReservationFacilityClosed)
	}
	return s.repo.IncSlots(ctx, rsv.LotID, w)
}

// reopenSpace writes the chosen space (assigned now), or the waiting state and
// its alert when none is free: the money is paid, so a missing space waits
// like a confirm inside its window (slice 2 D4). A space the exclusion
// constraint refuses anyway is a conflict, never a 500. That backstop is
// believed unreachable: the advisory lock held here through SetSpace is the
// only way to choose a space, so 23P01 needs a writer that bypasses it. The
// error aborts the transaction, so the refusal rolls the whole reopen back.
func (s *Service) reopenSpace(ctx context.Context, rsv ReopenRow, asg Assignment, found bool, now time.Time) error {
	if !found {
		if err := s.repo.SetSpace(ctx, rsv.ID, nil, &now, nil, now); err != nil {
			return err
		}
		return s.repo.OpenSpaceUnassignedAlert(ctx, rsv.LotID, rsv.PublicID, noSpaceReason(rsv.Accessible), now)
	}
	if err := s.repo.SetSpace(ctx, rsv.ID, &asg.SpaceID, nil, &now, now); errors.Is(err, ErrSpaceTaken) {
		return apperr.Conflict(errcodes.ReservationCapacityReached)
	} else if err != nil {
		return err
	}
	// An alert left from before the no-show is over now.
	_, err := s.repo.ResolveSpaceUnassignedAlert(ctx, rsv.PublicID, "space_assigned", now)
	return err
}

// liftBlock is D5: when the reservation was expired_no_show, the count of
// no-shows without it is below the threshold of the policy captured at
// booking, and the driver's block is exactly the one this expiry set, the
// block is cleared. A later block of another no-show stays.
func (s *Service) liftBlock(ctx context.Context, rsv ReopenRow, now time.Time) (bool, error) {
	if rsv.Status != StatusExpiredNoShow || rsv.ExpiredAt == nil {
		return false, nil
	}
	pol, err := s.repo.PolicyByID(ctx, rsv.PolicyVersionID)
	if err != nil {
		return false, err
	}
	n, err := s.repo.CountNoShows(ctx, rsv.UserID, now, pol.NoShowWindowDays)
	if err != nil || n >= pol.NoShowThreshold {
		return false, err
	}
	return s.repo.LiftBlockIfSetAt(ctx, rsv.UserID, *rsv.ExpiredAt, pol.NoShowBlockDays)
}

// reopenFacts is what the row, the audit and the email of a reopen need.
type reopenFacts struct {
	reason  string
	minutes int
	window  Window
	asg     Assignment
	found   bool
	lifted  bool
	now     time.Time
}

// reopenRecord writes the exception row, the audit row, the email and the lot
// bump. The bump also sends the full layout frame, because the window holds now.
func (s *Service) reopenRecord(ctx context.Context, p authz.Principal, rsv ReopenRow, user ReopenUser, r reopenFacts) error {
	exID, err := s.repo.InsertArrivalException(ctx, NewArrivalException{
		LotID: rsv.LotID, ReservationID: rsv.ID, CreatedBy: p.UserID, Reason: r.reason, ReopenMinutes: r.minutes,
		PreviousStatus: rsv.Status, PreviousWindow: rsv.Window, ReopenedWindow: r.window,
		PreviousExpiredAt: rsv.ExpiredAt, PreviousBlockedUntil: user.BlockedUntil, Now: r.now,
	})
	if err != nil {
		return err
	}
	before := map[string]any{"status": string(rsv.Status), "window": windowJSON(rsv.Window), "expired_at": nil}
	if rsv.Status == StatusConfirmed && rsv.SpaceCode != "" {
		before["space"] = rsv.SpaceCode // released by the reopen
	}
	if rsv.ExpiredAt != nil {
		before["expired_at"] = rsv.ExpiredAt.UTC().Format(time.RFC3339)
	}
	after := map[string]any{
		"status": string(StatusConfirmed), "window": windowJSON(r.window), "space": nil,
		"block_lifted": r.lifted, "exception_id": exID.String(),
	}
	if r.found {
		after["space"] = r.asg.Code
	}
	uid := p.UserID
	if err := s.audit.Record(ctx, audit.Entry{
		Action: audit.ReservationArrivalException, Actor: audit.ActorAdmin, ActorUserID: &uid,
		EntityType: "reservation", EntityID: rsv.PublicID.String(), Before: before, After: after, Reason: r.reason,
	}); err != nil {
		return err
	}
	data := map[string]string{
		"reservation_id": rsv.PublicID.String(),
		"window_end":     lotClock(r.window.End),
		"window":         lotClock(r.window.Start) + " - " + lotClock(r.window.End),
	}
	addSpaceData(data, r.asg, r.found)
	if err := s.enqueue(ctx, rsv.ApplyRow, notifications.TplReservationReopened, data); err != nil {
		return err
	}
	return s.repo.BumpLot(ctx, rsv.LotID, r.now)
}

// windowJSON is a window as the audit row stores it: its bounds in UTC.
func windowJSON(w Window) []string {
	return []string{w.Start.UTC().Format(time.RFC3339), w.End.UTC().Format(time.RFC3339)}
}
