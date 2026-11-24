package main

import (
	"net/http"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/ops"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

func (c adminRsvCalls) dashboard() map[string]any {
	c.e.t.Helper()
	code, body := c.get("/v1/admin/dashboard")
	if code != http.StatusOK {
		c.e.t.Fatalf("dashboard = %d %v, want 200", code, body)
	}
	return body["data"].(map[string]any)
}

func TestDashboard_Shape(t *testing.T) {
	e := newFeeEnv(t) // now = 2026-12-01 13:58:10Z = 09:58 in the lot (UTC-4)
	c := newAdminRsvCalls(e)

	// Snapshots: one at 23:55 yesterday (local), two today, one after now.
	for _, at := range []string{"2026-12-01T03:55:00Z", "2026-12-01T05:00:00Z", "2026-12-01T13:55:00Z", "2026-12-01T14:00:00Z"} {
		if _, err := e.db.Super.Exec(t.Context(),
			`insert into occupancy_snapshots (lot_id, captured_at, occupied, available, effective_holds, sensor_occupied, capacity, effective_capacity)
			 values ($1, $2, 4, 6, 0, 4, 10, 10)`, e.lotID, at); err != nil {
			t.Fatal(err)
		}
	}
	// One open alert and one resolved.
	for _, resolvedAt := range []any{nil, rsvNow} {
		if _, err := e.db.Super.Exec(t.Context(),
			`insert into reconciliation_alerts (lot_id, kind, details, opened_at, resolved_at)
			 values ($1, 'sensor_drift', '{}'::jsonb, $2, $3)`, e.lotID, rsvNow.Add(-time.Hour), resolvedAt); err != nil {
			t.Fatal(err)
		}
	}

	drivers := testsupport.SeedDrivers(t, e.db, 9)
	created := make([]string, len(drivers))
	for i, d := range drivers {
		created[i] = e.reserve(d, arrivalDec2)
	}
	if code, body, _ := e.pay(e.token(drivers[0]), created[0], "key-dash-1", goodCard()); code != http.StatusOK {
		t.Fatalf("pay = %d %v", code, body)
	}
	// 8 live (7 pending, 1 confirmed); a finished one does not count.
	if _, err := e.db.Super.Exec(t.Context(),
		`update reservations set status = 'expired_unpaid', expired_at = $2 where public_id = $1`, created[8], rsvNow); err != nil {
		t.Fatal(err)
	}

	d := c.dashboard()
	if got := field(d, "active_reservations"); got != float64(8) {
		t.Errorf("active_reservations = %v, want 8", got)
	}
	if got := field(d, "open_alerts"); got != float64(1) {
		t.Errorf("open_alerts = %v, want 1", got)
	}
	history, _ := d["history_today"].([]any)
	var at []any
	for _, p := range history {
		at = append(at, p.(map[string]any)["at"])
	}
	if want := []any{"2026-12-01T05:00:00Z", "2026-12-01T13:55:00Z"}; !reflect.DeepEqual(at, want) {
		t.Fatalf("history_today = %v, want %v", at, want)
	}
	if p := history[0].(map[string]any); p["occupied"] != float64(4) || p["available"] != float64(6) || p["effective_capacity"] != float64(10) {
		t.Errorf("history point = %v", p)
	}
	recent := ids(map[string]any{"data": d["recent_reservations"]})
	want := slices.Clone(created[1:])
	slices.Reverse(want)
	if !reflect.DeepEqual(recent, want) {
		t.Errorf("recent = %v, want the 8 newest first %v", recent, want)
	}
	if field(d, "lot.name") == nil || field(d, "availability.capacity") == nil || field(d, "system.api") != "ok" {
		t.Errorf("lot, availability or system missing: %v", d)
	}
}

func TestDashboard_EmptyArrays(t *testing.T) {
	e := newFeeEnv(t)
	d := newAdminRsvCalls(e).dashboard()
	for _, k := range []string{"recent_reservations", "history_today"} {
		if got, ok := d[k].([]any); !ok || len(got) != 0 {
			t.Errorf("%s = %#v, want []", k, d[k])
		}
	}
}

func TestDashboard_SystemStatus(t *testing.T) {
	e := newFeeEnv(t)
	c := newAdminRsvCalls(e)
	system := func() map[string]any { return c.dashboard()["system"].(map[string]any) }

	s := system()
	if field(s, "worker.status") != "unknown" || field(s, "simulator.status") != "unknown" ||
		s["event_latency_p50_ms"] != nil || field(s, "worker.last_seen_at") != nil {
		t.Fatalf("empty system = %v, want unknown/unknown/null", s)
	}

	if err := ops.Beat(t.Context(), e.db.App, e.clk.Now().Add(-10*time.Second)); err != nil {
		t.Fatal(err)
	}
	// A device that never reported is still unknown.
	gw := testsupport.NewTestDevice(t, e.db, e.d.sealer, e.lotID, authz.DeviceSensorGateway)
	if s = system(); field(s, "worker.status") != "ok" || field(s, "simulator.status") != "unknown" {
		t.Errorf("system = %v, want worker ok, simulator unknown", s)
	}

	// Latencies 300, 100 and 200 ms: the median is 200.
	for _, ms := range []int{300, 100, 200} {
		if _, err := e.db.Super.Exec(t.Context(),
			`insert into device_events (lot_id, device_id, event_id, type, occurred_at, received_at, body_sha256, payload, response)
			 values ($1, $2, gen_random_uuid(), 'heartbeat', $3::timestamptz - make_interval(secs => $4::float8 / 1000), $3,
			         '\x0000000000000000000000000000000000000000000000000000000000000000', '{}', '{}')`,
			e.lotID, gw.ID, e.clk.Now(), float64(ms)); err != nil {
			t.Fatal(err)
		}
	}
	for _, c2 := range []struct {
		ago  time.Duration
		want string
	}{{30 * time.Second, "ok"}, {90 * time.Second, "down"}} {
		if _, err := e.db.Super.Exec(t.Context(), `update devices set last_seen_at = $1 where id = $2`,
			e.clk.Now().Add(-c2.ago), gw.ID); err != nil {
			t.Fatal(err)
		}
		if s = system(); field(s, "simulator.status") != c2.want {
			t.Errorf("simulator seen %v ago = %v, want %s", c2.ago, field(s, "simulator.status"), c2.want)
		}
	}
	if got := field(s, "event_latency_p50_ms"); got != float64(200) {
		t.Errorf("event_latency_p50_ms = %v, want 200", got)
	}
}

func TestDashboard_Forbidden(t *testing.T) {
	e := newFeeEnv(t)
	driver := e.mint(userSpec{role: authz.RoleDriver, status: "active", legalOK: true})
	rec := e.serve(jsonReq(http.MethodGet, "/v1/admin/dashboard", nil), driver.token)
	if body := decodeBody(t, rec); rec.Code != http.StatusForbidden || errCode(body) != "auth.forbidden" {
		t.Errorf("driver = %d %v, want 403 auth.forbidden", rec.Code, body)
	}
	rec = e.serve(jsonReq(http.MethodGet, "/v1/admin/dashboard", nil), "")
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("anonymous = %d, want 401", rec.Code)
	}
}
