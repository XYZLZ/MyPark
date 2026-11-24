package reservations

import (
	"context"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
)

// cancelledBySystem is the cancelled_by value of the physically-full cancel
// and of a lot closure.
const cancelledBySystem = "system"

// CancelForClosure cancels every pending_payment and confirmed reservation of
// the lot whose hold window overlaps [start, end), open-ended when end is nil
// (M4-38, design 10 rule 3). It runs in the caller's transaction, which
// already holds the lots row (FOR NO KEY UPDATE) and the lot_occupancy row,
// so no booking or confirm-in-window can slip in. Lock order (plan P2): the
// reservations by ascending id, then one lock over the union of their slot
// rows, then per reservation its payment, refund and outbox rows.
//
// A confirmed reservation is refunded in full (facility_closed) and emailed.
// A pending_payment one is cancelled with no refund reason and no email, even
// with a fee charge in flight (P14): Apply refunds a later success. It
// returns how many of each it cancelled.
func (s *Service) CancelForClosure(ctx context.Context, lotID int64, start time.Time, end *time.Time, now time.Time) (confirmed, pending int, err error) {
	ids, err := s.repo.OverlappingLive(ctx, lotID, start, end)
	if err != nil {
		return 0, 0, err
	}
	var rows []ApplyRow
	for _, id := range ids {
		rsv, err := s.repo.LockForApply(ctx, id)
		if err != nil {
			return 0, 0, err
		}
		// The list was unlocked: a row may have been cancelled, expired or
		// checked in since. Only what is still live is cancelled.
		if rsv.Status == StatusPendingPayment || rsv.Status == StatusConfirmed {
			rows = append(rows, rsv)
		}
	}
	if len(rows) == 0 {
		return 0, 0, nil
	}
	if _, err := s.repo.EnsureAndLockSlots(ctx, lotID, span(rows)); err != nil {
		return 0, 0, err
	}
	bump := false
	for _, rsv := range rows {
		if rsv.Status == StatusConfirmed {
			confirmed++
		} else {
			pending++
		}
		if _, err := s.cancelOne(ctx, rsv, closureCancel(rsv.Status), now); err != nil {
			return 0, 0, err
		}
		bump = bump || rsv.Window.Contains(now)
	}
	if bump {
		if err := s.repo.BumpLot(ctx, lotID, now); err != nil {
			return 0, 0, err
		}
	}
	return confirmed, pending, nil
}

// closureCancel is how a lot closure cancels a reservation in status st
// (M4-38): by system; a confirmed one is refunded in full as facility_closed
// and emailed, a pending_payment one is not, even with its charge in flight
// (P14). CancelForClosure and the void restore (RestoreAfterVoid) share it.
func closureCancel(st Status) cancelSpec {
	spec := cancelSpec{By: cancelledBySystem, PendingFee: true}
	if st == StatusConfirmed {
		spec.RefundReason, spec.Refund, spec.Notify = payments.RefundFacilityClosed, true, true
	}
	return spec
}

// span is the smallest window covering every row's hold window.
func span(rows []ApplyRow) Window {
	w := rows[0].Window
	for _, r := range rows[1:] {
		if r.Window.Start.Before(w.Start) {
			w.Start = r.Window.Start
		}
		if r.Window.End.After(w.End) {
			w.End = r.Window.End
		}
	}
	return w
}

// closureRefundable reports a reservation a lot closure cancelled whose fee
// may still be charged (plan P14, preflight F5): cancelled by system with no
// refund reason yet (it was unpaid) or facility_closed. The physically-full
// cancel (facility_unavailable) is not one.
func closureRefundable(rsv ApplyRow) bool {
	return rsv.Status == StatusCancelled && rsv.CancelledBy == cancelledBySystem &&
		(rsv.RefundReason == "" || rsv.RefundReason == payments.RefundFacilityClosed)
}

// recordClosureReason gives a closure-cancelled reservation without a refund
// reason the facility_closed one its late refund carries (P13). It runs under
// the reservation lock, before the payment rows (design 8.1).
func (s *Service) recordClosureReason(ctx context.Context, rsv ApplyRow, now time.Time) error {
	if rsv.RefundReason != "" {
		return nil
	}
	return s.repo.SetClosureRefundReason(ctx, rsv.ID, now)
}
