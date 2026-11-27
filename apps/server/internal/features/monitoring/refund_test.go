package monitoring

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/alerts"
	auditpg "github.com/XYZLZ/MyPark/apps/server/internal/features/audit/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
	paymentspg "github.com/XYZLZ/MyPark/apps/server/internal/features/payments/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// refundFixture is the alert fixture with the payments repo wired in and the
// service log captured.
type refundFixture struct {
	fixture
	log *bytes.Buffer
}

func newRefundFixture(t *testing.T) refundFixture {
	t.Helper()
	f := newFixture(t)
	buf := &bytes.Buffer{}
	f.svc = New(Deps{
		Tx: database.NewTxRunner(f.db.App), Pool: f.db.App, Audit: auditpg.NewRecorder(),
		Fees: paymentspg.NewRepo(f.db.App), Clock: testsupport.NewFakeClock(testNow),
		Log: slog.New(slog.NewTextHandler(buf, nil)),
	})
	return refundFixture{fixture: f, log: buf}
}

// pay is a seeded reservation fee.
type pay struct {
	id, resID int64
	public    uuid.UUID
	resPublic uuid.UUID
}

// payment seeds a 15000 reservation fee in the status (succeeded, failed,
// pending or refunded) on a new reservation.
func (f refundFixture) payment(t *testing.T, status string) pay {
	t.Helper()
	resID, resPublic, userID := f.reservation(t)
	seed := status
	if status == payments.StatusRefunded {
		seed = payments.StatusSucceeded
	}
	public := f.fee(t, resID, userID, seed)
	var id int64
	if err := f.db.Super.QueryRow(t.Context(), `select id from payments where public_id = $1`, public).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if status == payments.StatusRefunded {
		if _, err := f.db.Super.Exec(t.Context(),
			`update payments set status = 'refunded', refunded_at = $2 where id = $1`, id, testNow); err != nil {
			t.Fatal(err)
		}
	}
	return pay{id: id, resID: resID, public: public, resPublic: resPublic}
}

// refundRow inserts a refund of the payment in the status.
func (f refundFixture) refundRow(t *testing.T, paymentID int64, status, reason string) {
	t.Helper()
	if _, err := f.db.Super.Exec(t.Context(),
		`insert into refunds (payment_id, amount_cents, reason, status, idempotency_key, attempts, next_attempt_at, created_at,
		                      succeeded_at, failed_at, provider_ref)
		 values ($1, 15000, $2, $3::text, 'refund:' || gen_random_uuid(), 10, $4, $4,
		         case when $3::text = 'succeeded' then $4::timestamptz end,
		         case when $3::text = 'failed' then $4::timestamptz end,
		         case when $3::text = 'succeeded' then 'rf-' || gen_random_uuid() end)`,
		paymentID, reason, status, testNow.Add(-2*time.Hour)); err != nil {
		t.Fatalf("insert %s refund: %v", status, err)
	}
}

// payAlert opens a refund_failed alert naming the payment with the real
// details shape.
func (f refundFixture) payAlert(t *testing.T, p pay, reason string, openedAt time.Time) uuid.UUID {
	t.Helper()
	return f.alert(t, f.lotID, alerts.KindRefundFailed, map[string]string{
		"reservation_id": p.resPublic.String(), "payment_id": p.public.String(), "reason": reason}, openedAt)
}

type sideEffects struct{ refunds, resolved, audits int }

func (f refundFixture) effects(t *testing.T) sideEffects {
	t.Helper()
	var s sideEffects
	if err := f.db.Super.QueryRow(t.Context(),
		`select (select count(*) from refunds where status = 'pending'),
		        (select count(*) from reconciliation_alerts where resolved_at is not null),
		        (select count(*) from audit_log where action = 'payment.refunded_by_admin')`).
		Scan(&s.refunds, &s.resolved, &s.audits); err != nil {
		t.Fatal(err)
	}
	return s
}

func notRefundable(t *testing.T, err error, want payments.NotRefundableReason) {
	t.Helper()
	ae := wantCode(t, err, errcodes.PaymentNotRefundable)
	if ae.Kind != apperr.KindConflict || ae.Details["reason"] != want {
		t.Fatalf("err = %v kind %v details %v, want reason %s", err, ae.Kind, ae.Details, want)
	}
}

const refundReason = "Late charge returned to the driver"

func TestAdminRefund_SettlesDuplicateCharge(t *testing.T) {
	f := newRefundFixture(t)
	adm := f.admin(t)
	a := f.payment(t, payments.StatusFailed)
	alert := f.payAlert(t, a, "duplicate_charge", testNow.Add(-time.Hour))

	got, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, a.public, RefundInput{Reason: "  " + refundReason + " ", AlertID: &alert})
	if err != nil {
		t.Fatalf("refund: %v", err)
	}
	if got.PaymentID != a.public || got.Refund.Status != "pending" || got.Refund.AmountCents != 15000 ||
		got.Refund.Reason != payments.RefundAdminOverride || !slices.Equal(got.ResolvedAlertIDs, []uuid.UUID{alert}) {
		t.Fatalf("result = %+v", got)
	}

	var refundPublic uuid.UUID
	var status, reason, key string
	var amount int64
	var next time.Time
	if err := f.db.Super.QueryRow(t.Context(),
		`select public_id, status, amount_cents, reason, idempotency_key, next_attempt_at from refunds where payment_id = $1`, a.id).
		Scan(&refundPublic, &status, &amount, &reason, &key, &next); err != nil {
		t.Fatalf("refund row: %v", err)
	}
	if refundPublic != got.Refund.ID || status != "pending" || amount != 15000 || reason != "admin_override" ||
		key != "refund:"+refundPublic.String() || !next.Equal(testNow) {
		t.Errorf("refund row = %s %s %d %s %s %v", refundPublic, status, amount, reason, key, next)
	}
	var payStatus string
	if err := f.db.Super.QueryRow(t.Context(), `select status from payments where id = $1`, a.id).Scan(&payStatus); err != nil || payStatus != "failed" {
		t.Errorf("payment status = %q, %v", payStatus, err)
	}

	var by *int64
	var note *string
	var at *time.Time
	if err := f.db.Super.QueryRow(t.Context(),
		`select resolved_by, resolution_note, resolved_at from reconciliation_alerts where public_id = $1`, alert).Scan(&by, &note, &at); err != nil {
		t.Fatal(err)
	}
	if by == nil || *by != adm.UserID || note == nil || *note != refundReason || at == nil || !at.Equal(testNow) {
		t.Errorf("alert = %v %v %v", by, note, at)
	}

	var entityType, entityID, auditReason string
	var actor int64
	var before, after []byte
	if err := f.db.Super.QueryRow(t.Context(),
		`select entity_type, entity_id, actor_user_id, before, after, reason from audit_log where action = 'payment.refunded_by_admin'`).
		Scan(&entityType, &entityID, &actor, &before, &after, &auditReason); err != nil {
		t.Fatalf("audit row: %v", err)
	}
	if entityType != "payment" || entityID != a.public.String() || actor != adm.UserID || auditReason != refundReason {
		t.Errorf("audit = %s %s %d %q", entityType, entityID, actor, auditReason)
	}
	var b struct {
		Status       string   `json:"status"`
		OpenAlertIDs []string `json:"open_alert_ids"`
	}
	var af struct {
		RefundID         string   `json:"refund_id"`
		AmountCents      int64    `json:"amount_cents"`
		RefundReason     string   `json:"refund_reason"`
		ResolvedAlertIDs []string `json:"resolved_alert_ids"`
	}
	if err := json.Unmarshal(before, &b); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(after, &af); err != nil {
		t.Fatal(err)
	}
	if b.Status != "failed" || !slices.Equal(b.OpenAlertIDs, []string{alert.String()}) {
		t.Errorf("before = %s", before)
	}
	if af.RefundID != refundPublic.String() || af.AmountCents != 15000 || af.RefundReason != "admin_override" ||
		!slices.Equal(af.ResolvedAlertIDs, []string{alert.String()}) {
		t.Errorf("after = %s", after)
	}
	if s := f.effects(t); s.audits != 1 || s.refunds != 1 {
		t.Errorf("effects = %+v", s)
	}
}

func TestAdminRefund_SettlesMaxAttempts(t *testing.T) {
	f := newRefundFixture(t)
	adm := f.admin(t)
	a := f.payment(t, payments.StatusSucceeded)
	f.refundRow(t, a.id, "failed", payments.RefundCancelledBeforeArrival)
	alert := f.payAlert(t, a, "max_attempts", testNow.Add(-time.Hour))

	got, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, a.public, RefundInput{Reason: refundReason})
	if err != nil {
		t.Fatalf("refund: %v", err)
	}
	if got.Refund.Status != "pending" || !slices.Equal(got.ResolvedAlertIDs, []uuid.UUID{alert}) {
		t.Fatalf("result = %+v", got)
	}
	var n int
	if err := f.db.Super.QueryRow(t.Context(),
		`select count(*) from refunds where payment_id = $1 and status = 'pending' and reason = 'admin_override'`, a.id).Scan(&n); err != nil || n != 1 {
		t.Errorf("pending admin refunds = %d, %v", n, err)
	}
}

// F4: an admin refund of a late charge that failed for good opened a new
// max_attempts alert on the failed payment; it can be refunded again.
func TestAdminRefund_SettlesMaxAttemptsOnLateCharge(t *testing.T) {
	f := newRefundFixture(t)
	adm := f.admin(t)
	a := f.payment(t, payments.StatusFailed)
	f.refundRow(t, a.id, "failed", payments.RefundAdminOverride)
	alert := f.payAlert(t, a, "max_attempts", testNow.Add(-time.Hour))

	got, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, a.public, RefundInput{Reason: refundReason, AlertID: &alert})
	if err != nil {
		t.Fatalf("refund: %v", err)
	}
	if got.Refund.Status != "pending" || !slices.Equal(got.ResolvedAlertIDs, []uuid.UUID{alert}) {
		t.Fatalf("result = %+v", got)
	}
}

func TestAdminRefund_ResolvesEveryOpenAlertOfThePayment(t *testing.T) {
	f := newRefundFixture(t)
	adm := f.admin(t)
	a := f.payment(t, payments.StatusFailed)
	other := f.payment(t, payments.StatusFailed)
	second := f.payAlert(t, a, "duplicate_charge", testNow.Add(-time.Hour))
	first := f.payAlert(t, a, "duplicate_charge", testNow.Add(-2*time.Hour))
	untouched := f.payAlert(t, other, "duplicate_charge", testNow.Add(-time.Hour))

	got, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, a.public, RefundInput{Reason: refundReason})
	if err != nil {
		t.Fatalf("refund: %v", err)
	}
	if !slices.Equal(got.ResolvedAlertIDs, []uuid.UUID{first, second}) {
		t.Fatalf("resolved = %v, want %v (oldest opened first)", got.ResolvedAlertIDs, []uuid.UUID{first, second})
	}
	var open bool
	if err := f.db.Super.QueryRow(t.Context(),
		`select resolved_at is null from reconciliation_alerts where public_id = $1`, untouched).Scan(&open); err != nil || !open {
		t.Errorf("another payment's alert resolved: open = %v, %v", open, err)
	}
	if s := f.effects(t); s.resolved != 2 || s.audits != 1 {
		t.Errorf("effects = %+v", s)
	}
}

func TestAdminRefund_Refusals(t *testing.T) {
	f := newRefundFixture(t)
	adm := f.admin(t)

	parking := f.parkingFee(t)
	f.alert(t, f.lotID, alerts.KindRefundFailed, map[string]string{"payment_id": parking.String(), "reason": "max_attempts"}, testNow)

	hist := f.payment(t, payments.StatusSucceeded)
	if _, err := f.db.Super.Exec(t.Context(),
		`update payments set idempotency_key = 'hist:fee:1', provider_ref = 'hist:1' where id = $1`, hist.id); err != nil {
		t.Fatal(err)
	}
	f.payAlert(t, hist, "max_attempts", testNow)

	pending := f.payment(t, payments.StatusPending)
	f.payAlert(t, pending, "apply_failed", testNow)

	returned := f.payment(t, payments.StatusSucceeded)
	f.payAlert(t, returned, "finalize_failed", testNow)

	inProgress := f.payment(t, payments.StatusSucceeded)
	f.refundRow(t, inProgress.id, "pending", payments.RefundCancelledBeforeArrival)
	f.payAlert(t, inProgress, "max_attempts", testNow)

	refunded := f.payment(t, payments.StatusRefunded)
	f.payAlert(t, refunded, "max_attempts", testNow)

	noAlert := f.payment(t, payments.StatusSucceeded)

	for _, tc := range []struct {
		name string
		id   uuid.UUID
		want payments.NotRefundableReason
	}{
		{"parking fee", parking, payments.NotRefundableNotGateway},
		{"seeded history", hist.public, payments.NotRefundableHistory},
		{"pending apply_failed", pending.public, payments.NotRefundablePending},
		{"finalize_failed", returned.public, payments.NotRefundableAlreadyReturned},
		{"pending refund", inProgress.public, payments.NotRefundableInProgress},
		{"refunded", refunded.public, payments.NotRefundableAlreadyRefunded},
		{"no open alert", noAlert.public, payments.NotRefundableNoOpenAlert},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := f.effects(t)
			_, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, tc.id, RefundInput{Reason: refundReason})
			notRefundable(t, err, tc.want)
			if after := f.effects(t); after != before {
				t.Errorf("side effects %+v -> %+v", before, after)
			}
		})
	}
	if f.log.Len() != 0 {
		t.Errorf("unexpected log output: %s", f.log.String())
	}

	t.Run("not found", func(t *testing.T) {
		before := f.effects(t)
		other := f.otherLot(t)
		// A payment of another lot: its stay belongs to that lot.
		var foreign uuid.UUID
		if err := f.db.Super.QueryRow(t.Context(),
			`with s as (update stays set lot_id = $1 where id = (select stay_id from payments where public_id = $2) returning id)
			 select $2::uuid from s`, other, f.parkingFee(t)).Scan(&foreign); err != nil {
			t.Fatal(err)
		}
		for _, id := range []uuid.UUID{foreign, uuid.New(), uuid.Nil} {
			_, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, id, RefundInput{Reason: refundReason})
			if ae := wantCode(t, err, errcodes.PaymentNotFound); ae.Kind != apperr.KindNotFound {
				t.Errorf("kind = %v", ae.Kind)
			}
		}
		if after := f.effects(t); after != before {
			t.Errorf("side effects %+v -> %+v", before, after)
		}
	})
}

func TestAdminRefund_AlertIDChecks(t *testing.T) {
	f := newRefundFixture(t)
	adm := f.admin(t)
	a := f.payment(t, payments.StatusFailed)
	other := f.payment(t, payments.StatusFailed)
	f.payAlert(t, a, "duplicate_charge", testNow.Add(-time.Hour))
	resolved := f.payAlert(t, a, "duplicate_charge", testNow.Add(-2*time.Hour))
	f.resolve(t, resolved, testNow.Add(-30*time.Minute), nil, "")
	othersAlert := f.payAlert(t, other, "duplicate_charge", testNow)
	drift := f.alert(t, f.lotID, alerts.KindSensorDrift, map[string]string{"payment_id": a.public.String()}, testNow)

	before := f.effects(t)
	for _, id := range []uuid.UUID{uuid.New(), othersAlert, drift} {
		_, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, a.public, RefundInput{Reason: refundReason, AlertID: &id})
		_ = wantCode(t, err, errcodes.AlertNotFound)
	}
	_, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, a.public, RefundInput{Reason: refundReason, AlertID: &resolved})
	ae := wantCode(t, err, errcodes.AlertAlreadyResolved)
	if ae.Details["resolved_at"] != testNow.Add(-30*time.Minute).Format(time.RFC3339) {
		t.Errorf("details = %v", ae.Details)
	}
	if after := f.effects(t); after != before {
		t.Errorf("side effects %+v -> %+v", before, after)
	}
}

func TestAdminRefund_ReasonRequired(t *testing.T) {
	f := newRefundFixture(t)
	adm := f.admin(t)
	// An unknown payment: a read would answer 404, so 422 proves none ran.
	_, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, uuid.New(), RefundInput{Reason: "ab"})
	ae := wantCode(t, err, errcodes.AdminReasonRequired)
	if ae.Details["min"] != 3 || ae.Details["max"] != 500 {
		t.Errorf("details = %v", ae.Details)
	}
}

func TestAdminRefund_DriverForbidden(t *testing.T) {
	f := newRefundFixture(t)
	a := f.payment(t, payments.StatusFailed)
	f.payAlert(t, a, "duplicate_charge", testNow)
	_, err := f.svc.RefundPayment(t.Context(), driverP, f.lotID, a.public, RefundInput{Reason: refundReason})
	_ = wantCode(t, err, errcodes.AuthForbidden)
	if s := f.effects(t); s != (sideEffects{}) {
		t.Errorf("effects = %+v", s)
	}
}

func TestAdminRefund_ConcurrentOnlyOneRefund(t *testing.T) {
	f := newRefundFixture(t)
	adm := f.admin(t)
	a := f.payment(t, payments.StatusFailed)
	f.payAlert(t, a, "duplicate_charge", testNow)

	errs := make([]error, 2)
	var wg sync.WaitGroup
	for i := range errs {
		wg.Go(func() {
			_, errs[i] = f.svc.RefundPayment(t.Context(), adm, f.lotID, a.public, RefundInput{Reason: refundReason})
		})
	}
	wg.Wait()
	ok, conflict := 0, 0
	for _, err := range errs {
		ae, isApp := errors.AsType[*apperr.Error](err)
		switch {
		case err == nil:
			ok++
		case isApp && ae.Code == errcodes.PaymentNotRefundable && ae.Details["reason"] == payments.NotRefundableInProgress:
			conflict++
		default:
			t.Errorf("unexpected error: %v", err)
		}
	}
	if ok != 1 || conflict != 1 {
		t.Errorf("ok = %d, conflict = %d", ok, conflict)
	}
	if s := f.effects(t); s.refunds != 1 || s.audits != 1 {
		t.Errorf("effects = %+v", s)
	}
}

// waitForLock polls (as superuser: the App role cannot see other backends'
// wait events) until some backend waits on a lock.
func (f refundFixture) waitForLock(t *testing.T) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var waiting int
		if err := f.db.Super.QueryRow(t.Context(),
			`select count(*) from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting > 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the refund never waited on a lock")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (f refundFixture) holdRow(t *testing.T, sql string, args ...any) pgx.Tx {
	t.Helper()
	tx, err := f.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
	if _, err := tx.Exec(t.Context(), sql, args...); err != nil {
		t.Fatalf("hold row: %v", err)
	}
	return tx
}

// The refund locks the reservation before the payment (design 8.1): while the
// reservation row is held, the refund waits and the payment row stays free.
func TestAdminRefund_LockOrder(t *testing.T) {
	f := newRefundFixture(t)
	adm := f.admin(t)
	a := f.payment(t, payments.StatusFailed)
	f.payAlert(t, a, "duplicate_charge", testNow)

	holder := f.holdRow(t, `select 1 from reservations where id = $1 for update`, a.resID)
	done := make(chan error, 1)
	go func() {
		_, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, a.public, RefundInput{Reason: refundReason})
		done <- err
	}()
	f.waitForLock(t)

	// The payment is not locked yet: a third transaction gets it at once.
	probe, err := f.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	_, probeErr := probe.Exec(t.Context(), `select 1 from payments where id = $1 for update nowait`, a.id)
	_ = probe.Rollback(context.Background())
	if probeErr != nil {
		// Release the reservation so the refund goroutine ends before cleanup.
		_ = holder.Rollback(context.Background())
		if err := <-done; err != nil {
			t.Logf("refund after the release: %v", err)
		}
		t.Fatalf("payment row locked while the refund waits on the reservation: %v", probeErr)
	}

	select {
	case err := <-done:
		t.Fatalf("refund finished while the reservation lock was held: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	if err := holder.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("refund after the lock was released: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("refund did not finish after the lock was released")
	}
	if s := f.effects(t); s.refunds != 1 || s.audits != 1 {
		t.Errorf("effects = %+v", s)
	}
}

// F6: a resolve that commits while the refund waits on the alert row leaves
// the refund with no open alert, so exactly one of the two succeeds.
func TestAdminRefund_RaceWithResolve(t *testing.T) {
	resolveHeld := func(t *testing.T, f refundFixture, alert uuid.UUID, a pay, in RefundInput) error {
		t.Helper()
		adm := f.admin(t)
		holder := f.holdRow(t,
			`update reconciliation_alerts set resolved_at = $2, resolution_note = 'resolved by staff' where public_id = $1`,
			alert, testNow)
		done := make(chan error, 1)
		go func() {
			_, err := f.svc.RefundPayment(t.Context(), adm, f.lotID, a.public, in)
			done <- err
		}()
		f.waitForLock(t)
		select {
		case err := <-done:
			t.Fatalf("refund finished while the alert row was held: %v", err)
		case <-time.After(300 * time.Millisecond):
		}
		if err := holder.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
		select {
		case err := <-done:
			return err
		case <-time.After(5 * time.Second):
			t.Fatal("refund did not finish after the resolve committed")
			return nil
		}
	}

	t.Run("only alert resolved first", func(t *testing.T) {
		f := newRefundFixture(t)
		a := f.payment(t, payments.StatusFailed)
		alert := f.payAlert(t, a, "duplicate_charge", testNow)
		err := resolveHeld(t, f, alert, a, RefundInput{Reason: refundReason})
		notRefundable(t, err, payments.NotRefundableNoOpenAlert)
		if s := f.effects(t); s.refunds != 0 || s.audits != 0 || s.resolved != 1 {
			t.Errorf("effects = %+v", s)
		}
	})

	t.Run("named alert resolved first", func(t *testing.T) {
		f := newRefundFixture(t)
		a := f.payment(t, payments.StatusFailed)
		f.payAlert(t, a, "duplicate_charge", testNow.Add(-time.Hour))
		named := f.payAlert(t, a, "duplicate_charge", testNow)
		err := resolveHeld(t, f, named, a, RefundInput{Reason: refundReason, AlertID: &named})
		_ = wantCode(t, err, errcodes.AlertAlreadyResolved)
		if s := f.effects(t); s.refunds != 0 || s.audits != 0 || s.resolved != 1 {
			t.Errorf("effects = %+v", s)
		}
	})

	t.Run("refund against the resolve service", func(t *testing.T) {
		f := newRefundFixture(t)
		adm := f.admin(t)
		a := f.payment(t, payments.StatusFailed)
		alert := f.payAlert(t, a, "duplicate_charge", testNow)
		var refundErr, resolveErr error
		var wg sync.WaitGroup
		wg.Go(func() {
			_, refundErr = f.svc.RefundPayment(t.Context(), adm, f.lotID, a.public, RefundInput{Reason: refundReason})
		})
		wg.Go(func() { _, resolveErr = f.svc.ResolveAlert(t.Context(), adm, f.lotID, alert, "Settled at the bank") })
		wg.Wait()
		switch {
		case refundErr == nil && resolveErr != nil:
			_ = wantCode(t, resolveErr, errcodes.AlertAlreadyResolved)
		case refundErr != nil && resolveErr == nil:
			notRefundable(t, refundErr, payments.NotRefundableNoOpenAlert)
		default:
			t.Fatalf("refund %v, resolve %v: want exactly one success", refundErr, resolveErr)
		}
		var audits int
		if err := f.db.Super.QueryRow(t.Context(),
			`select count(*) from audit_log where action in ('payment.refunded_by_admin', 'alert.resolved')`).Scan(&audits); err != nil || audits != 1 {
			t.Errorf("audit rows = %d, %v", audits, err)
		}
	})
}
