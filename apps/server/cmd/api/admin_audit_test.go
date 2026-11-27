package main

import (
	"net/http"
	"testing"
	"time"
)

func mustLotLoc(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("America/Santo_Domingo")
	if err != nil {
		t.Fatal(err)
	}
	return loc
}

func auditActions(body map[string]any) []string {
	var out []string
	rows, _ := body["data"].([]any)
	for _, r := range rows {
		m, _ := r.(map[string]any)
		out = append(out, m["action"].(string))
	}
	return out
}

func TestAdminAudit_Endpoint(t *testing.T) {
	e := newMonitoringEnv(t)
	payment, alert := e.refundableAlert()
	overrun := e.openAlert("stay_overrun", `{}`)
	if code, b := e.call(http.MethodPost, "/v1/admin/reconciliation/"+overrun+"/resolve", map[string]any{"note": monitoringNote}); code != http.StatusOK {
		t.Fatalf("resolve = %d %v", code, b)
	}
	if code, b := e.call(http.MethodPost, "/v1/admin/payments/"+payment+"/refund",
		map[string]any{"reason": refundNote, "alert_id": alert}); code != http.StatusOK {
		t.Fatalf("refund = %d %v", code, b)
	}

	code, body := e.call(http.MethodGet, "/v1/admin/audit?action=alert.", nil)
	if acts := auditActions(body); code != http.StatusOK || len(acts) != 1 || acts[0] != "alert.resolved" {
		t.Fatalf("action=alert. = %d %v, want one alert.resolved", code, body)
	}
	if field(body, "meta.page.limit") != 50.0 {
		t.Errorf("meta.page = %v, want limit 50", field(body, "meta.page"))
	}

	code, body = e.call(http.MethodGet, "/v1/admin/audit?entity_type=payment&entity_id="+payment, nil)
	if acts := auditActions(body); code != http.StatusOK || len(acts) != 1 || acts[0] != "payment.refunded_by_admin" {
		t.Fatalf("entity filter = %d %v, want one payment.refunded_by_admin", code, body)
	}

	code, body = e.call(http.MethodGet, "/v1/admin/audit?from=2026-11-24&to=2026-11-23", nil)
	wantValidationField(t, code, body, "to", "after")
}
