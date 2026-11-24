package reservations

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/notifications"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
)

// cancelledByDriver is the cancelled_by value of a driver cancel.
const cancelledByDriver = "driver"

// Cancel cancels the driver's reservation (FR-RES-11, design 7.8, M3B-34).
// Cancelling twice is a 200 with the stored state. It never acts while a fee
// payment is pending (M3B-10). When the hold window contains now it takes the
// lot lock first, whatever the status read before locking says: a concurrent
// confirm takes the same lock first (design 8.1), so the order cannot invert.
// Then it locks the reservation and its slots, reads the payment, and inserts
// the refund and the email.
func (s *Service) Cancel(ctx context.Context, userID int64, id uuid.UUID) (View, error) {
	var out View
	err := s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := s.repo.SetTxLimits(ctx); err != nil {
			return err
		}
		// Unlocked reads decide the lot lock; the window never changes. This
		// early time serves only that decision.
		pre, err := s.repo.Get(ctx, userID, id)
		if errors.Is(err, ErrNotFound) {
			return apperr.NotFound(errcodes.ReservationNotFound)
		}
		if err != nil {
			return err
		}
		ap, err := s.repo.ForApply(ctx, pre.RowID)
		if err != nil {
			return err
		}
		inWindow := ap.Window.Contains(s.clock.Now())
		if inWindow {
			if err := s.repo.LockLot(ctx, ap.LotID); err != nil {
				return err
			}
		}
		rec, err := s.repo.Lock(ctx, userID, id)
		if err != nil {
			return err
		}
		// The refund decision and the timestamps use the time the locks were
		// won: a cancel that waited across arrival_at must not be refunded.
		now := s.clock.Now()
		switch rec.Status {
		case StatusPendingPayment, StatusConfirmed:
			if err := s.cancelLive(ctx, rec, ap, inWindow, now); err != nil {
				return err
			}
		case StatusCancelled:
			if rec.CancelledBy == nil || *rec.CancelledBy != cancelledByDriver {
				return invalidState(rec.Status)
			}
		default:
			return invalidState(rec.Status)
		}
		stored, err := s.repo.Get(ctx, userID, id)
		if err != nil {
			return err
		}
		out = stored.View
		return s.withLatestPayment(ctx, stored.RowID, &out)
	})
	return out, err
}

func invalidState(st Status) error {
	return apperr.Conflict(errcodes.ReservationInvalidState).WithDetails(map[string]any{"status": string(st)})
}

// cancelSpec is how one reservation is cancelled (preflight F10): who
// cancels, the refund_reason stored ("" stores null), whether the succeeded
// fee is refunded in full under that same reason (plan P13), and whether the
// driver gets the reservation_cancelled email.
type cancelSpec struct {
	By           string
	RefundReason string
	Refund       bool
	Notify       bool
	// PendingFee lets an unpaid reservation be cancelled while its fee charge
	// is in flight (the closure path, plan P14). A later success lands in
	// Apply, which refunds it. Every other path answers payment.in_progress.
	PendingFee bool
}

// cancelLive is the driver cancel of a locked pending_payment or confirmed
// reservation: a refund before arrival, none at or after (FR-RES-11). rsv
// carries the lot and window; inWindow means the lot lock is held.
func (s *Service) cancelLive(ctx context.Context, rec Record, rsv ApplyRow, inWindow bool, now time.Time) error {
	confirmed := rec.Status == StatusConfirmed
	spec := cancelSpec{By: cancelledByDriver, Notify: confirmed}
	if confirmed {
		spec.Refund = now.Before(rec.ArrivalAt)
		spec.RefundReason = payments.ReasonNoneAfterArrival
		if spec.Refund {
			spec.RefundReason = payments.RefundCancelledBeforeArrival
		}
	}
	rsv.Status, rsv.ArrivalAt, rsv.FeeCents = rec.Status, rec.ArrivalAt, rec.FeeCents
	_, err := s.cancelLocked(ctx, rsv, spec, inWindow, now)
	return err
}

// cancelLocked cancels one locked pending_payment or confirmed reservation
// on its own (driver and admin cancel): it locks the slots of rsv.Window,
// runs cancelOne, and bumps the lot version when a confirmed hold ends inside
// its window. inWindow means the caller holds the lot lock. It returns the
// public id of the queued refund, uuid.Nil when none.
func (s *Service) cancelLocked(ctx context.Context, rsv ApplyRow, spec cancelSpec, inWindow bool, now time.Time) (uuid.UUID, error) {
	if _, err := s.repo.EnsureAndLockSlots(ctx, rsv.LotID, rsv.Window); err != nil {
		return uuid.Nil, err
	}
	refundID, err := s.cancelOne(ctx, rsv, spec, now)
	if err != nil {
		return uuid.Nil, err
	}
	if rsv.Status == StatusConfirmed && inWindow {
		if err := s.repo.BumpLot(ctx, rsv.LotID, now); err != nil {
			return uuid.Nil, err
		}
	}
	return refundID, nil
}

// cancelOne cancels one locked pending_payment or confirmed reservation. It
// holds the M3 money rules every cancel path shares (driver, admin, closure):
// an unpaid reservation has no settled fee, a confirmed one has a succeeded
// fee, and only that fee is ever refunded. rsv carries Status, ArrivalAt and
// FeeCents. The caller holds the slot locks of rsv.Window and bumps the lot
// version when the window holds now. It returns the public id of the queued
// refund, uuid.Nil when none.
func (s *Service) cancelOne(ctx context.Context, rsv ApplyRow, spec cancelSpec, now time.Time) (uuid.UUID, error) {
	fee, live, err := s.fees.LiveFee(ctx, rsv.ID)
	if err != nil {
		return uuid.Nil, err
	}
	confirmed := rsv.Status == StatusConfirmed
	switch {
	case !confirmed && live && fee.Status == payments.StatusPending && !spec.PendingFee:
		return uuid.Nil, apperr.Conflict(errcodes.PaymentInProgress)
	case !confirmed && live && fee.Status != payments.StatusPending:
		return uuid.Nil, fmt.Errorf("reservations: pending_payment reservation %s has a %s fee", rsv.PublicID, fee.Status)
	case confirmed && (!live || fee.Status != payments.StatusSucceeded):
		return uuid.Nil, fmt.Errorf("reservations: confirmed reservation %s has no succeeded fee", rsv.PublicID)
	case spec.Refund && !confirmed:
		return uuid.Nil, fmt.Errorf("reservations: refund asked for unpaid reservation %s", rsv.PublicID)
	}

	if err := s.repo.Cancel(ctx, rsv.ID, spec.By, spec.RefundReason, now); err != nil {
		return uuid.Nil, err
	}
	if err := s.repo.DecSlots(ctx, rsv.LotID, rsv.Window); err != nil {
		return uuid.Nil, err
	}
	status, refundID := refundNone, uuid.Nil
	if spec.Refund {
		refund, err := s.fees.QueueRefund(ctx, fee.ID, fee.AmountCents, spec.RefundReason, now)
		if err != nil {
			return uuid.Nil, err
		}
		status, refundID = refundPending, refund.PublicID
	}
	if spec.Notify {
		if err := s.enqueueCancelled(ctx, rsv, status, spec.RefundReason, spec.By); err != nil {
			return uuid.Nil, err
		}
	}
	return refundID, nil
}

var _ payments.RefundNotifier = (*Service)(nil)

// RefundSucceeded queues the refund_succeeded email (design 12.5, 12.6). It
// runs in the refund job's success transaction, deduplicated per refund. The
// email stands alone: a driver whose late charge was refunded never got a
// cancellation email, so it states the amount and that the fee was returned.
func (s *Service) RefundSucceeded(ctx context.Context, r payments.RefundDone) error {
	rsv, err := s.repo.ForApply(ctx, r.ReservationID)
	if err != nil {
		return err
	}
	return s.send(ctx, rsv, notifications.TplRefundSucceeded, map[string]string{
		"reservation_id": rsv.PublicID.String(),
		"amount_cents":   strconv.FormatInt(r.AmountCents, 10),
		"amount_display": fmt.Sprintf("RD$%d.%02d", r.AmountCents/100, r.AmountCents%100),
	}, string(notifications.TplRefundSucceeded)+":"+r.RefundPublicID.String())
}
