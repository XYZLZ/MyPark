package reservations

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
)

// SuspensionCancel is what a suspension did to the driver's live reservation
// (M4-30, C13). The zero value means there was none to cancel.
type SuspensionCancel struct {
	ReservationID uuid.UUID // uuid.Nil when nothing was cancelled
	RefundID      uuid.UUID // uuid.Nil when no refund was queued
	Status        Status    // the status before the cancel
}

// CancelForSuspension cancels the user's pending_payment or confirmed
// reservation as part of a suspension, in the caller's transaction. It takes
// the admin cancel's locks in the same order: an unlocked read decides the
// lot lock from the window (which never changes), then the reservation is
// locked and its status read again. A reservation that ended or was checked
// in meanwhile is left alone.
//
// A confirmed reservation is cancelled by admin with a full refund under
// admin_override, whatever the arrival time (user Q2). A pending_payment one
// is cancelled with no charge, and a fee charge in flight is 409
// payment.in_progress (U8). The driver gets the cancel email either way. It
// writes no audit row: the suspension's user.suspended row records it.
func (s *Service) CancelForSuspension(ctx context.Context, userID int64, now time.Time) (SuspensionCancel, error) {
	if _, err := database.MustTx(ctx); err != nil {
		return SuspensionCancel{}, fmt.Errorf("reservations: cancel for suspension: %w", err)
	}
	pre, err := s.repo.LiveOfUser(ctx, userID)
	if errors.Is(err, ErrNotFound) {
		return SuspensionCancel{}, nil
	}
	if err != nil {
		return SuspensionCancel{}, err
	}
	inWindow := pre.Window.Contains(now)
	if inWindow {
		if err := s.repo.LockLot(ctx, pre.LotID); err != nil {
			return SuspensionCancel{}, err
		}
	}
	rsv, err := s.repo.LockInLot(ctx, pre.LotID, pre.PublicID)
	if err != nil {
		return SuspensionCancel{}, err
	}
	var spec cancelSpec
	switch rsv.Status {
	case StatusConfirmed:
		spec = cancelSpec{By: cancelledByAdmin, RefundReason: payments.RefundAdminOverride, Refund: true, Notify: true}
	case StatusPendingPayment:
		spec = cancelSpec{By: cancelledByAdmin, Notify: true}
	default:
		return SuspensionCancel{}, nil
	}
	refundID, err := s.cancelLocked(ctx, rsv, spec, inWindow, now)
	if err != nil {
		return SuspensionCancel{}, err
	}
	return SuspensionCancel{ReservationID: rsv.PublicID, RefundID: refundID, Status: rsv.Status}, nil
}

// HasLiveReservation reports a pending_payment or confirmed reservation of
// the user, read as a new statement in the caller's transaction: after the
// suspension locks the user row, it sees a create that committed meanwhile
// (C14).
func (s *Service) HasLiveReservation(ctx context.Context, userID int64) (bool, error) {
	return s.repo.HasActive(ctx, userID)
}
