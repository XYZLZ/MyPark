package main

import (
	"net/http"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/analytics/seedhistory"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
)

const refundNote = "Late charge returned to the driver"

func TestAdminRefund_Endpoint(t *testing.T) {
	e := newMonitoringEnv(t)
	payment, alert := e.refundableAlert()

	code, body := e.call(http.MethodPost, "/v1/admin/payments/"+payment+"/refund",
		map[string]any{"reason": refundNote, "alert_id": alert})
	if code != http.StatusOK || field(body, "data.payment_id") != payment ||
		field(body, "data.refund.status") != "pending" || field(body, "data.refund.amount_cents") != 15000.0 {
		t.Fatalf("refund = %d %v, want 200 with a pending 15000 refund of %s", code, body, payment)
	}
	if ids, _ := field(body, "data.resolved_alert_ids").([]any); len(ids) != 1 || ids[0] != alert {
		t.Errorf("resolved_alert_ids = %v, want [%s]", ids, alert)
	}

	code, body = e.call(http.MethodGet, "/v1/admin/reconciliation/"+alert, nil)
	if code != http.StatusOK || field(body, "data.state") != "resolved" ||
		field(body, "data.refund.eligible") != false || field(body, "data.refund.reason") != "refund_in_progress" {
		t.Fatalf("detail after refund = %d %v, want resolved with refund_in_progress", code, body)
	}

	// Ledger ruling: the only open alert is gone, so the refund is no longer eligible.
	code, body = e.call(http.MethodPost, "/v1/admin/payments/"+payment+"/refund", map[string]any{"reason": refundNote})
	if code != http.StatusConflict || errCode(body) != "payment.not_refundable" {
		t.Errorf("second refund = %d %v, want 409 payment.not_refundable", code, body)
	}

	for _, id := range []string{"not-a-uuid", "00000000-0000-4000-8000-000000000001"} {
		code, body = e.call(http.MethodPost, "/v1/admin/payments/"+id+"/refund", map[string]any{"reason": refundNote})
		if code != http.StatusNotFound || errCode(body) != "payment.not_found" {
			t.Errorf("refund %s = %d %v, want 404 payment.not_found", id, code, body)
		}
	}
	code, body = e.call(http.MethodPost, "/v1/admin/payments/"+payment+"/refund",
		map[string]any{"reason": refundNote, "bogus": true})
	wantValidationField(t, code, body, "bogus", "unknown_field")
	code, body = e.call(http.MethodPost, "/v1/admin/payments/"+payment+"/refund",
		map[string]any{"reason": refundNote, "alert_id": "nope"})
	wantValidationField(t, code, body, "alert_id", "uuid")
}

func TestAdminRefund_HistoryPaymentRefused(t *testing.T) {
	e := newMonitoringEnv(t)
	if _, err := seedhistory.Seed(t.Context(), database.NewTxRunner(e.db.App), e.lotID, 1, e.clk.Now(), mustLotLoc(t)); err != nil {
		t.Fatalf("Seed: %v", err)
	}
	var hist string
	if err := e.db.Super.QueryRow(t.Context(),
		`select public_id::text from payments where idempotency_key like 'hist:fee:%' order by id limit 1`).Scan(&hist); err != nil {
		t.Fatalf("find history fee: %v", err)
	}
	code, body := e.call(http.MethodPost, "/v1/admin/payments/"+hist+"/refund", map[string]any{"reason": refundNote})
	if code != http.StatusConflict || errCode(body) != "payment.not_refundable" || field(body, "error.details.reason") != "history" {
		t.Fatalf("history refund = %d %v, want 409 payment.not_refundable reason history", code, body)
	}
}

// The late-charge path: a duplicate_charge alert on a failed payment is settled.
func TestAdminRefund_LateChargeFailedPayment(t *testing.T) {
	e := newMonitoringEnv(t)
	f := e.newFixture()
	f.seedPayment()
	payment := f.paymentID.String()
	if _, err := e.db.Super.Exec(t.Context(),
		`update payments set status = 'failed', succeeded_at = null, provider_ref = null, failed_at = $2, failure_code = 'not_submitted'
		 where public_id = $1`, payment, e.clk.Now()); err != nil {
		t.Fatalf("fail the payment: %v", err)
	}
	alert := e.openAlert("refund_failed",
		`{"reservation_id":"`+f.reservationID.String()+`","payment_id":"`+payment+`","reason":"duplicate_charge"}`)

	code, body := e.call(http.MethodPost, "/v1/admin/payments/"+payment+"/refund",
		map[string]any{"reason": refundNote, "alert_id": alert})
	if code != http.StatusOK || field(body, "data.refund.status") != "pending" {
		t.Fatalf("late-charge refund = %d %v, want 200 pending", code, body)
	}
	if code, body = e.call(http.MethodGet, "/v1/admin/reconciliation/"+alert, nil); code != http.StatusOK || field(body, "data.state") != "resolved" {
		t.Errorf("alert after refund = %d %v, want resolved", code, body)
	}
}
