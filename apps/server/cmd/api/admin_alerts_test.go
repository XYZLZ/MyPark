package main

import (
	"net/http"
	"testing"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
)

const monitoringNote = "Checked the gate log and cleared it"

// monitoringEnv is the admin stream environment with one admin, so the alert,
// refund and audit endpoints can be driven and watched on one stack.
type monitoringEnv struct {
	*adminStreamEnv
	admin principal
}

func newMonitoringEnv(t *testing.T, mods ...func(*deps)) *monitoringEnv {
	t.Helper()
	e := &monitoringEnv{adminStreamEnv: newAdminStreamEnv(t, mods...)}
	e.admin = e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	return e
}

func (e *monitoringEnv) call(method, path string, body any) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq(method, path, body), e.admin.token)
	return rec.Code, decodeBody(e.t, rec)
}

// openAlert inserts an open alert of the kind with the details and returns its
// public id.
func (e *monitoringEnv) openAlert(kind, details string) string {
	e.t.Helper()
	var id string
	if err := e.db.Super.QueryRow(e.t.Context(),
		`insert into reconciliation_alerts (lot_id, kind, details, opened_at)
		 values ($1, $2, $3::jsonb, $4) returning public_id::text`,
		e.lotID, kind, details, e.clk.Now()).Scan(&id); err != nil {
		e.t.Fatalf("insert %s alert: %v", kind, err)
	}
	return id
}

// refundableAlert seeds a succeeded reservation fee with an open max_attempts
// refund_failed alert and returns the payment and alert public ids.
func (e *monitoringEnv) refundableAlert() (payment, alert string) {
	e.t.Helper()
	f := e.newFixture()
	f.seedPayment()
	payment = f.paymentID.String()
	alert = e.openAlert("refund_failed",
		`{"reservation_id":"`+f.reservationID.String()+`","payment_id":"`+payment+`","reason":"max_attempts"}`)
	return payment, alert
}

func wantValidationField(t *testing.T, code int, body map[string]any, fieldName, rule string) {
	t.Helper()
	fields, _ := field(body, "error.details.fields").([]any)
	if code != http.StatusUnprocessableEntity || errCode(body) != "validation.failed" || len(fields) == 0 {
		t.Fatalf("got %d %v, want 422 validation.failed with fields", code, body)
	}
	first, _ := fields[0].(map[string]any)
	if first["field"] != fieldName || first["rule"] != rule {
		t.Fatalf("fields[0] = %v, want field %s rule %s", first, fieldName, rule)
	}
}

func TestAdminAlerts_ListDetailResolve(t *testing.T) {
	e := newMonitoringEnv(t)
	payment, refundAlert := e.refundableAlert()
	overrun := e.openAlert("stay_overrun", `{}`)

	code, body := e.call(http.MethodGet, "/v1/admin/reconciliation", nil)
	if code != http.StatusOK {
		t.Fatalf("list = %d %v, want 200", code, body)
	}
	if rows, _ := body["data"].([]any); len(rows) != 2 {
		t.Fatalf("list data = %v, want 2 open alerts", body["data"])
	}
	if field(body, "meta.page.limit") != 50.0 || field(body, "meta.page.next_cursor") != nil {
		t.Errorf("meta.page = %v, want limit 50 and a null cursor", field(body, "meta.page"))
	}
	code, body = e.call(http.MethodGet, "/v1/admin/reconciliation?state=bogus", nil)
	wantValidationField(t, code, body, "state", "oneof")

	code, body = e.call(http.MethodGet, "/v1/admin/reconciliation/"+refundAlert, nil)
	if code != http.StatusOK || field(body, "data.refund.eligible") != true || field(body, "data.refund.payment_id") != payment {
		t.Fatalf("detail = %d %v, want 200 with an eligible refund of %s", code, body, payment)
	}

	for _, id := range []string{uuid.NewString(), "not-a-uuid"} {
		code, body = e.call(http.MethodGet, "/v1/admin/reconciliation/"+id, nil)
		if code != http.StatusNotFound || errCode(body) != "alert.not_found" {
			t.Errorf("detail %s = %d %v, want 404 alert.not_found", id, code, body)
		}
	}

	path := "/v1/admin/reconciliation/" + overrun + "/resolve"
	code, body = e.call(http.MethodPost, path, map[string]any{"note": monitoringNote})
	if code != http.StatusOK || field(body, "data.state") != "resolved" || field(body, "data.resolution_note") != monitoringNote {
		t.Fatalf("resolve = %d %v, want 200 resolved with the note", code, body)
	}
	code, body = e.call(http.MethodPost, path, map[string]any{"note": monitoringNote})
	if code != http.StatusConflict || errCode(body) != "alert.already_resolved" {
		t.Errorf("second resolve = %d %v, want 409 alert.already_resolved", code, body)
	}

	// F7: DecodeJSONStrict answers an unknown key with 422, not 400.
	code, body = e.call(http.MethodPost, "/v1/admin/reconciliation/"+refundAlert+"/resolve",
		map[string]any{"note": monitoringNote, "bogus": 1})
	wantValidationField(t, code, body, "bogus", "unknown_field")

	code, body = e.call(http.MethodPost, "/v1/admin/reconciliation/not-a-uuid/resolve", map[string]any{"note": monitoringNote})
	if code != http.StatusNotFound || errCode(body) != "alert.not_found" {
		t.Errorf("resolve malformed id = %d %v, want 404 alert.not_found", code, body)
	}
	code, body = e.call(http.MethodPost, "/v1/admin/reconciliation/"+refundAlert+"/resolve", map[string]any{"note": "x"})
	if code != http.StatusUnprocessableEntity || errCode(body) != "admin.reason_required" {
		t.Errorf("short note = %d %v, want 422 admin.reason_required", code, body)
	}
}

func TestAdminAlerts_StreamSeesResolve(t *testing.T) {
	e := newMonitoringEnv(t)
	_, frames, _ := e.openOK(e.admin.token)

	alertID := e.openAlert("stay_overrun", `{}`)
	if got := nextEvent(t, frames, "alerts", func(m map[string]any) bool { return m["open_count"] == 1.0 }); field(got, "latest.id") != alertID {
		t.Fatalf("alerts = %v, want latest %s", got, alertID)
	}
	code, body := e.call(http.MethodPost, "/v1/admin/reconciliation/"+alertID+"/resolve", map[string]any{"note": monitoringNote})
	if code != http.StatusOK {
		t.Fatalf("resolve = %d %v", code, body)
	}
	if got := nextEvent(t, frames, "alerts", func(m map[string]any) bool { return m["open_count"] == 0.0 }); got["latest"] != nil {
		t.Fatalf("alerts after resolve = %v, want open_count 0 and latest null", got)
	}
}

// A bucket already holding 60 admin writes answers the next resolve with the
// 429 envelope and Retry-After (F16: the per-route limit itself is proven by
// specPolicy, so one request is enough here).
func TestAdminMonitoring_RateLimit(t *testing.T) {
	var lim ratelimit.Limiter
	e := newMonitoringEnv(t, func(d *deps) {
		lim = ratelimit.NewPostgres(d.pool, d.clock, d.keys)
		d.limiter = lim
	})
	id := e.openAlert("stay_overrun", `{}`)
	key := e.admin.public.String()
	for i := range ratelimit.AdminWriteUser.Limit {
		if d, err := lim.Allow(t.Context(), ratelimit.AdminWriteUser, key); err != nil || !d.Allowed {
			t.Fatalf("prefill %d = %+v %v, want allowed", i+1, d, err)
		}
	}
	rec := e.serve(jsonReq(http.MethodPost, "/v1/admin/reconciliation/"+id+"/resolve",
		map[string]any{"note": monitoringNote}), e.admin.token)
	body := decodeBody(t, rec)
	if rec.Code != http.StatusTooManyRequests || errCode(body) != "rate_limit.exceeded" || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("resolve = %d %v retry-after %q, want 429 rate_limit.exceeded with Retry-After",
			rec.Code, body, rec.Header().Get("Retry-After"))
	}
}

func TestAdminAlerts_ListsSpaceUnassigned(t *testing.T) {
	e := newMonitoringEnv(t)
	f := e.newFixture()
	e.openAlert("stay_overrun", `{}`)
	alert := e.openAlert("space_unassigned", `{"reservation_id":"`+f.reservationID.String()+`","reason":"no_space"}`)

	code, body := e.call(http.MethodGet, "/v1/admin/reconciliation?kind=space_unassigned", nil)
	rows, _ := body["data"].([]any)
	if code != http.StatusOK || len(rows) != 1 {
		t.Fatalf("list = %d %v, want 200 with the one space_unassigned alert", code, body)
	}
	row, _ := rows[0].(map[string]any)
	if row["id"] != alert || row["kind"] != "space_unassigned" || row["reason"] != "no_space" ||
		row["reservation_id"] != f.reservationID.String() || row["state"] != "open" {
		t.Errorf("row = %v, want the open alert, reason no_space, reservation_id lifted", row)
	}
}
