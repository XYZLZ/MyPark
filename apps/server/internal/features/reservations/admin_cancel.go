package reservations

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// cancelledByAdmin is the cancelled_by value of an admin cancel.
const cancelledByAdmin = "admin"

// RefundChoice is the admin's refund decision on a cancel (M4-15): the paid
// fee in full or nothing, never part of it.
type RefundChoice string

// The refund choices.
const (
	RefundFull RefundChoice = "full"
	RefundNone RefundChoice = "none"
)

// AdminCancelInput is the admin cancel request. Reason is checked by
// admin.ParseReason.
type AdminCancelInput struct {
	Reason string
	Refund RefundChoice
}

// AdminCancel cancels a pending_payment or confirmed reservation of the lot as
// staff (design 10 rule 1) and answers with its detail, read without a second
// audit row (F13). It takes the driver cancel's locks in the same order: an
// unlocked read decides the lot lock (the window never changes), then the
// reservation is locked by lot and public id.
//
// A pending_payment reservation has no fee to refund, so the choice is
// ignored and refund_reason stays null; a fee charge in flight is 409
// payment.in_progress. A confirmed one follows adminCancelSpec. Either way
// the driver gets the cancel email (F18), and one
// reservation.cancelled_by_admin row is written.
func (s *Service) AdminCancel(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, in AdminCancelInput) (AdminReservationDetail, error) {
	if err := admin.Require(p); err != nil {
		return AdminReservationDetail{}, err
	}
	reason, err := admin.ParseReason(in.Reason)
	if err != nil {
		return AdminReservationDetail{}, err
	}
	switch in.Refund {
	case RefundFull, RefundNone:
	case "":
		return AdminReservationDetail{}, keyset.FieldError("refund", "required", "")
	default:
		return AdminReservationDetail{}, keyset.FieldError("refund", "oneof", "full none")
	}

	var out AdminReservationDetail
	err = s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		pre, err := s.repo.InLot(ctx, lotID, id)
		if errors.Is(err, ErrNotFound) {
			return apperr.NotFound(errcodes.ReservationNotFound)
		}
		if err != nil {
			return err
		}
		inWindow := pre.Window.Contains(s.clock.Now())
		if inWindow {
			if err := s.repo.LockLot(ctx, lotID); err != nil {
				return err
			}
		}
		rsv, err := s.repo.LockInLot(ctx, lotID, id)
		if err != nil {
			return err
		}
		// The refund rule reads the time the locks were won, as Cancel does.
		now := s.clock.Now()
		var spec cancelSpec
		switch rsv.Status {
		case StatusPendingPayment:
			spec = cancelSpec{By: cancelledByAdmin, Notify: true}
		case StatusConfirmed:
			spec = adminCancelSpec(in.Refund, now.Before(rsv.ArrivalAt))
		default:
			return apperr.Conflict(errcodes.ReservationNotCancellable).WithDetails(map[string]any{"status": string(rsv.Status)})
		}
		refundID, err := s.cancelLocked(ctx, rsv, spec, inWindow, now)
		if err != nil {
			return err
		}
		if err := s.auditAdminCancel(ctx, p, rsv, spec, refundID, reason); err != nil {
			return err
		}
		out, err = s.adminDetail(ctx, lotID, id)
		return err
	})
	return out, err
}

// adminCancelSpec is how an admin cancels a confirmed reservation (M4-37).
// rule is the driver rule's answer, a refund before arrival_at. A choice that
// matches it stores the driver rule's reason (cancelled_before_arrival,
// none_after_arrival); one that deviates either way stores admin_override.
// A full refund is queued under that same reason (P13).
func adminCancelSpec(choice RefundChoice, rule bool) cancelSpec {
	full := choice == RefundFull
	spec := cancelSpec{By: cancelledByAdmin, Refund: full, Notify: true}
	switch {
	case full != rule:
		spec.RefundReason = payments.RefundAdminOverride
	case full:
		spec.RefundReason = payments.RefundCancelledBeforeArrival
	default:
		spec.RefundReason = payments.ReasonNoneAfterArrival
	}
	return spec
}

// auditAdminCancel writes the reservation.cancelled_by_admin row: the status
// before, the outcome after (refund_id only when a refund was queued), and
// the reason.
func (s *Service) auditAdminCancel(ctx context.Context, p authz.Principal, rsv ApplyRow, spec cancelSpec, refundID uuid.UUID, reason string) error {
	refund := RefundNone
	if spec.Refund {
		refund = RefundFull
	}
	after := map[string]any{"status": string(StatusCancelled), "refund": string(refund), "refund_reason": nil}
	if spec.RefundReason != "" {
		after["refund_reason"] = spec.RefundReason
	}
	if refundID != uuid.Nil {
		after["refund_id"] = refundID.String()
	}
	uid := p.UserID
	return s.audit.Record(ctx, audit.Entry{
		Action: audit.ReservationCancelledByAdmin, Actor: audit.ActorAdmin, ActorUserID: &uid,
		EntityType: "reservation", EntityID: rsv.PublicID.String(),
		Before: map[string]any{"status": string(rsv.Status)}, After: after, Reason: reason,
	})
}
