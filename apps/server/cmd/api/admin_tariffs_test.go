package main

import (
	"net/http"
	"os"
	"reflect"
	"strconv"
	"sync"
	"testing"

	"gopkg.in/yaml.v3"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// The test clock reads 2026-11-20T12:00:00Z; the seeded versions start 2026-11-01.
const (
	tariffLater  = "2026-11-25T12:00:00Z"
	tariffReason = "Holiday pricing"
)

type adminTariffEnv struct {
	*lotEnv
	admin, driver principal
}

func newAdminTariffEnv(t *testing.T) *adminTariffEnv {
	t.Helper()
	e := &adminTariffEnv{lotEnv: newLotEnv(t)}
	// The seed stamps created_at with the wall clock; date it to its start so
	// the newest-saved-first order does not depend on today's date.
	if _, err := e.db.Super.Exec(t.Context(),
		`update tariff_versions set created_at = effective_from; update policy_versions set created_at = effective_from`); err != nil {
		t.Fatal(err)
	}
	e.admin = e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	e.driver = e.mint(userSpec{role: authz.RoleDriver, status: "active", legalOK: true})
	return e
}

func (e *adminTariffEnv) send(method, path, token string, body any) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq(method, path, body), token)
	return rec.Code, decodeBody(e.t, rec)
}

// tariffBody is a valid POST body; mutate adjusts it.
func tariffBody(mutate func(map[string]any)) map[string]any {
	b := map[string]any{
		"first_hour_cents": 15000, "additional_hour_cents": 10000, "daily_cap_cents": 60000,
		"lost_ticket_cents": 50000, "reservation_fee_cents": 5000,
		"exit_grace_minutes": 15, "post_payment_exit_minutes": 15, "reason": tariffReason,
	}
	if mutate != nil {
		mutate(b)
	}
	return b
}

// policyBody is a valid policy POST body; mutate adjusts it.
func policyBody(mutate func(map[string]any)) map[string]any {
	b := map[string]any{
		"max_reservable_pct": 30, "booking_horizon_days": 7, "arrival_grace_min": 15, "early_arrival_min": 15,
		"payment_timeout_min": 10, "max_active_per_user": 1, "slot_min": 5,
		"noshow_block_threshold": 3, "noshow_window_days": 30, "noshow_block_days": 7, "reason": "Tighter no-show rule",
	}
	if mutate != nil {
		mutate(b)
	}
	return b
}

func listData(t *testing.T, body map[string]any) []any {
	t.Helper()
	d, ok := body["data"].([]any)
	if !ok {
		t.Fatalf("data = %v, want a list", body["data"])
	}
	return d
}

func TestAdminTariffs_CreateAndList(t *testing.T) {
	e := newAdminTariffEnv(t)
	code, body := e.send(http.MethodPost, "/v1/admin/tariffs", e.admin.token, tariffBody(func(b map[string]any) {
		b["effective_from"] = tariffLater
	}))
	if code != http.StatusCreated {
		t.Fatalf("status = %d %v", code, body)
	}
	data, _ := body["data"].(map[string]any)
	if data["state"] != "scheduled" || data["first_hour_cents"] != 15000.0 || data["effective_from"] != tariffLater {
		t.Errorf("data = %v", data)
	}
	author, _ := data["created_by"].(map[string]any)
	if author["email"] != e.admin.email {
		t.Errorf("created_by = %v, want %s", data["created_by"], e.admin.email)
	}
	if _, ok := data["id"].(float64); !ok {
		t.Errorf("id = %v, want an integer", data["id"])
	}
	id := int64(data["id"].(float64))
	row := testsupport.AssertAudited(t, e.db.Super, "tariff.version_created", strconv.FormatInt(id, 10))
	if row.ActorKind != "admin" || row.Reason != tariffReason {
		t.Errorf("audit = %+v", row)
	}

	code, body = e.send(http.MethodGet, "/v1/admin/tariffs", e.admin.token, nil)
	if code != http.StatusOK {
		t.Fatalf("list status = %d %v", code, body)
	}
	rows := listData(t, body)
	if len(rows) != 2 {
		t.Fatalf("%d versions, want 2 (seed + new)", len(rows))
	}
	first, _ := rows[0].(map[string]any)
	second, _ := rows[1].(map[string]any)
	if first["id"] != data["id"] || first["state"] != "scheduled" || second["state"] != "current" || second["created_by"] != nil {
		t.Errorf("list = %v", rows)
	}
}

func TestAdminTariffs_ListPagesAndEnvelope(t *testing.T) {
	e := newAdminTariffEnv(t)
	if code, body := e.send(http.MethodPost, "/v1/admin/tariffs", e.admin.token, tariffBody(nil)); code != http.StatusCreated {
		t.Fatalf("create = %d %v", code, body)
	}
	code, body := e.send(http.MethodGet, "/v1/admin/tariffs?limit=1", e.admin.token, nil)
	if code != http.StatusOK || len(listData(t, body)) != 1 {
		t.Fatalf("page 1 = %d %v", code, body)
	}
	meta, _ := body["meta"].(map[string]any)
	page, _ := meta["page"].(map[string]any)
	next, _ := page["next_cursor"].(string)
	if meta["request_id"] == nil || page["limit"] != 1.0 || next == "" {
		t.Fatalf("meta = %v, want request_id, limit 1 and a cursor", meta)
	}
	code, body = e.send(http.MethodGet, "/v1/admin/tariffs?limit=1&cursor="+next, e.admin.token, nil)
	if code != http.StatusOK || len(listData(t, body)) != 1 {
		t.Fatalf("page 2 = %d %v", code, body)
	}
	meta, _ = body["meta"].(map[string]any)
	page, _ = meta["page"].(map[string]any)
	if v, ok := page["next_cursor"]; !ok || v != nil {
		t.Errorf("last page meta.page = %v, want next_cursor null", page)
	}
	for _, q := range []string{"?limit=0", "?limit=101", "?cursor=nope"} {
		if code, body := e.send(http.MethodGet, "/v1/admin/tariffs"+q, e.admin.token, nil); code != http.StatusUnprocessableEntity {
			t.Errorf("%s = %d %v, want 422", q, code, body)
		}
	}
}

func TestAdminTariffs_Errors(t *testing.T) {
	e := newAdminTariffEnv(t)
	tests := []struct {
		name   string
		token  string
		body   any
		status int
		code   errcodes.Code
		field  string // "field:rule" in details.fields
	}{
		{"missing reason", e.admin.token, tariffBody(func(b map[string]any) { delete(b, "reason") }),
			http.StatusUnprocessableEntity, errcodes.AdminReasonRequired, ""},
		{"unknown field", e.admin.token, tariffBody(func(b map[string]any) { b["currency"] = "USD" }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "currency:unknown_field"},
		{"missing value", e.admin.token, tariffBody(func(b map[string]any) { delete(b, "lost_ticket_cents") }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "lost_ticket_cents:required"},
		{"cap below first hour", e.admin.token, tariffBody(func(b map[string]any) { b["daily_cap_cents"] = 100 }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "daily_cap_cents:gte_field"},
		{"fee below minimum", e.admin.token, tariffBody(func(b map[string]any) { b["reservation_fee_cents"] = 99 }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "reservation_fee_cents:min"},
		{"huge minutes", e.admin.token, tariffBody(func(b map[string]any) { b["exit_grace_minutes"] = int64(9e18) }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "exit_grace_minutes:max"},
		{"start in the past", e.admin.token, tariffBody(func(b map[string]any) { b["effective_from"] = "2026-11-02T00:00:00Z" }),
			http.StatusUnprocessableEntity, errcodes.TariffEffectiveFromInvalid, ""},
		{"driver", e.driver.token, tariffBody(nil), http.StatusForbidden, errcodes.AuthForbidden, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			code, body := e.send(http.MethodPost, "/v1/admin/tariffs", tt.token, tt.body)
			if code != tt.status || errCode(body) != string(tt.code) {
				t.Fatalf("got %d %q (%v), want %d %q", code, errCode(body), body, tt.status, tt.code)
			}
			if tt.field != "" && !hasFieldError(body, tt.field) {
				t.Errorf("details.fields %v lacks %s", body["error"], tt.field)
			}
		})
	}
	if code, _ := e.send(http.MethodGet, "/v1/admin/tariffs", e.driver.token, nil); code != http.StatusForbidden {
		t.Errorf("driver GET = %d, want 403", code)
	}
	if n := countAudit(t, e.lotEnv, "tariff.version_created"); n != 0 {
		t.Errorf("%d audit rows after rejected saves, want 0", n)
	}
}

func TestAdminTariffs_SameStartIsTaken(t *testing.T) {
	e := newAdminTariffEnv(t)
	save := func() (int, map[string]any) {
		return e.send(http.MethodPost, "/v1/admin/tariffs", e.admin.token, tariffBody(func(b map[string]any) {
			b["effective_from"] = tariffLater
		}))
	}
	if code, body := save(); code != http.StatusCreated {
		t.Fatalf("first = %d %v", code, body)
	}
	code, body := save()
	if code != http.StatusUnprocessableEntity || errCode(body) != string(errcodes.TariffEffectiveFromInvalid) {
		t.Fatalf("second = %d %v, want 422 effective_from_invalid", code, body)
	}
	details, _ := body["error"].(map[string]any)["details"].(map[string]any)
	if details["reason"] != "taken" || details["field"] != "effective_from" {
		t.Errorf("details = %v, want taken", details)
	}
}

// Two saves of the same start race: one wins, one is 422 taken, and only the
// winner is audited.
func TestAdminTariffs_ConcurrentSameStart(t *testing.T) {
	e := newAdminTariffEnv(t)
	codes := make([]int, 2)
	bodies := make([]map[string]any, 2)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := e.serve(jsonReq(http.MethodPost, "/v1/admin/tariffs", tariffBody(func(b map[string]any) {
				b["effective_from"] = tariffLater
			})), e.admin.token)
			codes[i] = rec.Code
			bodies[i] = decodeBody(t, rec)
		}()
	}
	wg.Wait()
	created, taken := 0, 0
	for i, c := range codes {
		switch {
		case c == http.StatusCreated:
			created++
		case c == http.StatusUnprocessableEntity && errCode(bodies[i]) == string(errcodes.TariffEffectiveFromInvalid):
			taken++
		default:
			t.Errorf("save %d = %d %v", i, c, bodies[i])
		}
	}
	if created != 1 || taken != 1 {
		t.Errorf("created %d, taken %d, want 1 and 1", created, taken)
	}
	if n := countAudit(t, e.lotEnv, "tariff.version_created"); n != 1 {
		t.Errorf("%d audit rows, want 1", n)
	}
}

func TestAdminPolicies_CreateAndList(t *testing.T) {
	e := newAdminTariffEnv(t)
	code, body := e.send(http.MethodPost, "/v1/admin/policies", e.admin.token, policyBody(nil))
	if code != http.StatusCreated {
		t.Fatalf("status = %d %v", code, body)
	}
	data, _ := body["data"].(map[string]any)
	if data["state"] != "current" || data["max_reservable_pct"] != 30.0 || data["noshow_block_threshold"] != 3.0 {
		t.Errorf("data = %v", data)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "policy.version_created", strconv.FormatInt(int64(data["id"].(float64)), 10))
	if row.Reason != "Tighter no-show rule" {
		t.Errorf("audit reason = %q", row.Reason)
	}
	code, body = e.send(http.MethodGet, "/v1/admin/policies?limit=1", e.admin.token, nil)
	rows := listData(t, body)
	meta, _ := body["meta"].(map[string]any)
	page, _ := meta["page"].(map[string]any)
	if code != http.StatusOK || len(rows) != 1 || rows[0].(map[string]any)["id"] != data["id"] || page["next_cursor"] == nil {
		t.Errorf("list = %d %v meta %v", code, rows, meta)
	}
}

func TestAdminPolicies_Errors(t *testing.T) {
	e := newAdminTariffEnv(t)
	tests := []struct {
		name   string
		token  string
		body   any
		status int
		code   errcodes.Code
		field  string
	}{
		{"unknown field", e.admin.token, policyBody(func(b map[string]any) { b["x"] = 1 }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "x:unknown_field"},
		{"missing value", e.admin.token, policyBody(func(b map[string]any) { delete(b, "slot_min") }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "slot_min:required"},
		{"two active", e.admin.token, policyBody(func(b map[string]any) { b["max_active_per_user"] = 2 }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "max_active_per_user:oneof"},
		{"grace not a multiple", e.admin.token, policyBody(func(b map[string]any) { b["arrival_grace_min"] = 17 }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "arrival_grace_min:multiple_of"},
		{"short reason", e.admin.token, policyBody(func(b map[string]any) { b["reason"] = "x" }),
			http.StatusUnprocessableEntity, errcodes.AdminReasonRequired, ""},
		{"driver", e.driver.token, policyBody(nil), http.StatusForbidden, errcodes.AuthForbidden, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			code, body := e.send(http.MethodPost, "/v1/admin/policies", tt.token, tt.body)
			if code != tt.status || errCode(body) != string(tt.code) {
				t.Fatalf("got %d %q (%v), want %d %q", code, errCode(body), body, tt.status, tt.code)
			}
			if tt.field != "" && !hasFieldError(body, tt.field) {
				t.Errorf("details.fields %v lacks %s", body["error"], tt.field)
			}
		})
	}
	if n := countAudit(t, e.lotEnv, "policy.version_created"); n != 0 {
		t.Errorf("%d audit rows after rejected saves, want 0", n)
	}
}

func countAudit(t *testing.T, e *lotEnv, action string) int {
	t.Helper()
	var n int
	if err := e.db.Super.QueryRow(t.Context(), `select count(*) from audit_log where action = $1`, action).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// The bounds live in openapi.yaml, the zod schemas and the tariffs package
// (preflight F9). This pins the yaml to the Go constants.
func TestOpenAPI_ConfigBoundsMatchValidator(t *testing.T) {
	raw, err := os.ReadFile("../../api/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Components struct {
			Schemas map[string]struct {
				Properties map[string]struct {
					Minimum    *int64 `yaml:"minimum"`
					Maximum    *int64 `yaml:"maximum"`
					MultipleOf *int64 `yaml:"multipleOf"`
				} `yaml:"properties"`
			} `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	type bound struct{ min, max, step int64 }
	const m = tariffs.MaxMoneyCents
	want := map[string]map[string]bound{
		"TariffValues": {
			"first_hour_cents": {0, m, 0}, "additional_hour_cents": {0, m, 0}, "daily_cap_cents": {0, m, 0},
			"lost_ticket_cents": {0, m, 0}, "reservation_fee_cents": {tariffs.MinReservationFeeCents, m, 0},
			"exit_grace_minutes":        {0, tariffs.MaxExitGraceMin, 0},
			"post_payment_exit_minutes": {tariffs.MinPostPaymentExitMin, tariffs.MaxPostPaymentExitMin, 0},
		},
		"PolicyValues": {
			"max_reservable_pct":     {0, tariffs.MaxReservablePctCap, 0},
			"booking_horizon_days":   {tariffs.MinBookingHorizonDays, tariffs.MaxBookingHorizonDays, 0},
			"arrival_grace_min":      {tariffs.MinArrivalMin, tariffs.MaxArrivalMin, tariffs.ArrivalStepMin},
			"early_arrival_min":      {tariffs.MinArrivalMin, tariffs.MaxArrivalMin, tariffs.ArrivalStepMin},
			"payment_timeout_min":    {tariffs.MinPaymentTimeoutMin, tariffs.MaxPaymentTimeoutMin, 0},
			"max_active_per_user":    {tariffs.FixedMaxActivePerUser, tariffs.FixedMaxActivePerUser, 0},
			"slot_min":               {tariffs.FixedSlotMin, tariffs.FixedSlotMin, 0},
			"noshow_block_threshold": {tariffs.MinNoShowThreshold, tariffs.MaxNoShowThreshold, 0},
			"noshow_window_days":     {tariffs.MinNoShowDays, tariffs.MaxNoShowDays, 0},
			"noshow_block_days":      {tariffs.MinNoShowDays, tariffs.MaxNoShowDays, 0},
		},
	}
	for schema, fields := range want {
		for name, w := range fields {
			p, ok := doc.Components.Schemas[schema].Properties[name]
			if !ok || p.Minimum == nil || p.Maximum == nil {
				t.Errorf("%s.%s: missing or unbounded in openapi.yaml", schema, name)
				continue
			}
			got := bound{*p.Minimum, *p.Maximum, 0}
			if p.MultipleOf != nil {
				got.step = *p.MultipleOf
			}
			if !reflect.DeepEqual(got, w) {
				t.Errorf("%s.%s = %+v in openapi.yaml, want %+v from the validator", schema, name, got, w)
			}
		}
	}
}
