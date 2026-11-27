package monitoring

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// refundLiveKey is the unique index that allows one pending or succeeded
// refund per payment.
const refundLiveKey = "refunds_payment_live_key"

// RefundInput is the admin refund body (contract AdminRefundRequest).
type RefundInput struct {
	Reason  string
	AlertID *uuid.UUID
}

// RefundRow is the refund the admin refund queued.
type RefundRow struct {
	ID          uuid.UUID `json:"id"`
	Status      string    `json:"status"`
	AmountCents int64     `json:"amount_cents"`
	Reason      string    `json:"reason"`
}

// RefundResult answers an admin refund (contract AdminRefundResult).
type RefundResult struct {
	PaymentID        uuid.UUID   `json:"payment_id"`
	Refund           RefundRow   `json:"refund"`
	ResolvedAlertIDs []uuid.UUID `json:"resolved_alert_ids"`
}

// RefundPayment queues a full admin_override refund of a payment of the lot
// that an open refund_failed alert says can be settled, and resolves every
// open refund_failed alert of that payment (M4-16, N6, N7).
//
// Lock order (design 8.1): the reservation row, then the payment row, then the
// payment's open refund_failed alert rows. The cancel flow takes reservation
// before payment too, the refund processor locks only the payment, and
// ResolveAlert locks only one alert
// row (or the reconciliation_state row, then a sensor_drift alert), so none of
// them can deadlock with this.
//
// Steps, in one transaction bounded by admin.SetTxLimits:
//
//  1. an unlocked, lot-scoped read of the payment: unknown or another lot's
//     is 404 payment.not_found;
//  2. a parking fee (not_gateway) or a seeded history row (history) is refused
//     before any lock: those facts never change, and a parking fee has no
//     reservation to lock (preflight F5);
//  3. the reservation and payment locks;
//  4. the live refund and the open alerts are read, the alerts FOR UPDATE, and
//     the eligibility is computed from that locked set with the locked status.
//     A resolve that committed while this waited has dropped out of the set
//     (preflight F6). Not eligible is 409 payment.not_refundable {reason};
//  5. alert_id, when sent, must be one of the locked alerts: a resolved
//     refund_failed alert of the payment is 409 alert.already_resolved, any
//     other id 404 alert.not_found;
//  6. QueueRefund (full amount, admin_override, now);
//  7. exactly the locked alerts are resolved with the reason as the note;
//  8. one payment.refunded_by_admin audit row.
func (s *Service) RefundPayment(ctx context.Context, p authz.Principal, lotID int64, paymentID uuid.UUID, in RefundInput) (RefundResult, error) {
	if err := admin.Require(p); err != nil {
		return RefundResult{}, err
	}
	reason, err := admin.ParseReason(in.Reason)
	if err != nil {
		return RefundResult{}, err
	}
	var out RefundResult
	err = s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		q := dbgen.New(database.Conn(ctx, s.pool))

		// 1. Scope.
		pay, err := q.GetPaymentForRefund(ctx, dbgen.GetPaymentForRefundParams{PublicID: paymentID, LotID: lotID})
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound(errcodes.PaymentNotFound)
		}
		if err != nil {
			return wrap(err, "get payment for refund")
		}

		// 2. Refusals that never change, through the same rule (F5).
		head := payments.RefundEligibility(payments.EligibilityInput{
			Kind: pay.Kind, Status: pay.Status, IdempotencyKey: pay.IdempotencyKey, ProviderRef: pay.ProviderRef})
		if r := head.Reason; r == payments.NotRefundableNotGateway || r == payments.NotRefundableHistory {
			return errNotRefundable(r)
		}

		// 3. Locks: reservation, then payment.
		if _, err := q.LockReservationOfFee(ctx, pay.ID); err != nil {
			return wrap(err, "lock reservation of fee")
		}
		locked, err := q.LockPaymentForRefund(ctx, pay.ID)
		if err != nil {
			return wrap(err, "lock payment")
		}

		// 4. Re-read under the locks; the alerts are locked last.
		live, err := q.GetLiveRefundStatus(ctx, pay.ID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return wrap(err, "get live refund status")
		}
		open, err := q.LockOpenRefundAlertsForPayment(ctx, dbgen.LockOpenRefundAlertsForPaymentParams{
			LotID: lotID, PaymentPublicID: paymentID.String()})
		if err != nil {
			return wrap(err, "lock open refund alerts")
		}
		ids := make([]int64, len(open))
		openIDs := make([]uuid.UUID, len(open))
		reasons := make([]string, len(open))
		for i, a := range open {
			ids[i], openIDs[i], reasons[i] = a.ID, a.PublicID, a.Reason
		}
		e := payments.RefundEligibility(payments.EligibilityInput{
			Kind: pay.Kind, Status: locked.Status, IdempotencyKey: pay.IdempotencyKey, ProviderRef: pay.ProviderRef,
			LiveRefund: live, OpenAlertReasons: reasons,
		})
		if !e.Eligible {
			return errNotRefundable(e.Reason)
		}

		// 5. The named alert.
		if in.AlertID != nil && !slices.Contains(openIDs, *in.AlertID) {
			return alertNotOpen(ctx, q, lotID, paymentID, *in.AlertID)
		}

		// 6. Queue. The locks above already serialize two refunds of one
		// payment; the unique index is the defense behind them (F13).
		now := s.clk.Now()
		refund, err := s.fees.QueueRefund(ctx, pay.ID, pay.AmountCents, payments.RefundAdminOverride, now)
		if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23505" && pgErr.ConstraintName == refundLiveKey {
			return errNotRefundable(payments.NotRefundableInProgress)
		}
		if err != nil {
			return err
		}

		// 7. Resolve exactly the locked alerts.
		resolved, err := q.ResolveOpenRefundAlertsForPayment(ctx, dbgen.ResolveOpenRefundAlertsForPaymentParams{
			LotID: lotID, Ids: ids, PaymentPublicID: paymentID.String(),
			ResolvedBy: pgtype.Int8{Int64: p.UserID, Valid: true},
			Note:       pgtype.Text{String: reason, Valid: true},
			Now:        pgtype.Timestamptz{Time: now, Valid: true},
		})
		if err != nil {
			return wrap(err, "resolve refund alerts")
		}
		if len(resolved) != len(open) {
			return fmt.Errorf("monitoring: resolved %d of %d locked alerts of payment %s", len(resolved), len(open), paymentID)
		}
		if resolved == nil {
			resolved = []uuid.UUID{}
		}

		// 8. Audit.
		uid := p.UserID
		if err := s.audit.Record(ctx, audit.Entry{
			Action: audit.PaymentRefundedByAdmin, Actor: audit.ActorAdmin, ActorUserID: &uid,
			EntityType: "payment", EntityID: paymentID.String(),
			Before: map[string]any{"status": locked.Status, "open_alert_ids": openIDs},
			After: map[string]any{
				"refund_id": refund.PublicID, "amount_cents": refund.AmountCents,
				"refund_reason": refund.Reason, "resolved_alert_ids": resolved,
			},
			Reason: reason,
		}); err != nil {
			return err
		}
		out = RefundResult{
			PaymentID:        pay.PublicID,
			Refund:           RefundRow{ID: refund.PublicID, Status: refund.Status, AmountCents: refund.AmountCents, Reason: refund.Reason},
			ResolvedAlertIDs: resolved,
		}
		return nil
	})
	return out, err
}

func errNotRefundable(r payments.NotRefundableReason) error {
	return apperr.Conflict(errcodes.PaymentNotRefundable).WithDetails(map[string]any{"reason": r})
}

// alertNotOpen answers an alert_id that is not among the payment's open
// refund_failed alerts: 409 when it is one of them that was resolved, else 404.
func alertNotOpen(ctx context.Context, q *dbgen.Queries, lotID int64, paymentID, alertID uuid.UUID) error {
	at, err := q.GetRefundAlertOfPayment(ctx, dbgen.GetRefundAlertOfPaymentParams{
		LotID: lotID, PublicID: alertID, PaymentPublicID: paymentID.String()})
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !at.Valid) {
		// No such alert of this payment, or one opened after the lock: it
		// was not part of the eligibility, so it is not this refund's.
		return notFound()
	}
	if err != nil {
		return wrap(err, "get refund alert of payment")
	}
	return apperr.Conflict(errcodes.AlertAlreadyResolved).
		WithDetails(map[string]any{"resolved_at": at.Time.UTC().Format(time.RFC3339)})
}
