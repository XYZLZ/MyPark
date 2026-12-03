package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/analytics/seedhistory"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// The analytics tests run on 2026-11-25 (a Wednesday), so Monday 2026-11-23 is
// a past, lot-local day.
var analyticsNow = time.Date(2026, 11, 25, 12, 0, 0, 0, time.UTC)

type analyticsEnv struct {
	*lotEnv
	admin, admin2, driver principal
}

func newAnalyticsEnv(t *testing.T, mods ...func(*deps)) *analyticsEnv {
	t.Helper()
	e := &analyticsEnv{lotEnv: newLotEnv(t, mods...)}
	e.clk.Set(analyticsNow)
	e.admin = e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	e.admin2 = e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	e.driver = e.mint(userSpec{role: authz.RoleDriver, status: "active", legalOK: true})
	return e
}

func (e *analyticsEnv) lotLocation() *time.Location {
	e.t.Helper()
	loc, err := time.LoadLocation("America/Santo_Domingo")
	if err != nil {
		e.t.Fatal(err)
	}
	return loc
}

func (e *analyticsEnv) read(path, token string) *httptest.ResponseRecorder {
	e.t.Helper()
	return e.serve(jsonReq("GET", path, nil), token)
}

func (e *analyticsEnv) snapshot(at string, occupied, capacity int) {
	e.t.Helper()
	ts, err := time.Parse(time.RFC3339, at)
	if err != nil {
		e.t.Fatal(err)
	}
	if _, err := e.db.App.Exec(e.t.Context(),
		`insert into occupancy_snapshots (lot_id, captured_at, occupied, available, effective_holds,
		                                  sensor_occupied, capacity, effective_capacity)
		 values ($1, $2, $3, $4, 0, $3, $5, $5)`, e.lotID, ts, occupied, capacity-occupied, capacity); err != nil {
		e.t.Fatalf("insert snapshot: %v", err)
	}
}

// refundedEarlierCharge seeds a 15000 fee charged on 2026-11-20 and refunded at
// refundAt, so a range that holds only the refund has a net of -15000.
func (e *analyticsEnv) refundedEarlierCharge(refundAt string) {
	e.t.Helper()
	d := testsupport.SeedDrivers(e.t, e.db, 1)[0]
	ref, err := time.Parse(time.RFC3339, refundAt)
	if err != nil {
		e.t.Fatal(err)
	}
	charged := time.Date(2026, 11, 20, 15, 0, 0, 0, time.UTC)
	var resID, payID int64
	if err := e.db.App.QueryRow(e.t.Context(),
		`insert into reservations (user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents,
		                           tariff_version_id, policy_version_id, payment_due_at, created_at, updated_at,
		                           confirmed_at, qr_nonce, cancelled_at, cancelled_by)
		 select $1, v.id, $2, $3::timestamptz + interval '2 hours',
		        tstzrange($3::timestamptz + interval '90 minutes', $3::timestamptz + interval '150 minutes', '[)'),
		        'cancelled', 15000,
		        (select id from tariff_versions where lot_id = $2 order by effective_from desc limit 1),
		        (select id from policy_versions where lot_id = $2 order by effective_from desc limit 1),
		        $3::timestamptz + interval '10 minutes', $3, $3, $3::timestamptz + interval '1 minute',
		        decode('00112233445566778899aabbccddeeff', 'hex'), $3::timestamptz + interval '1 hour', 'driver'
		 from vehicles v where v.public_id = $4
		 returning reservations.id`, d.UserID, e.lotID, charged, d.VehicleID).Scan(&resID); err != nil {
		e.t.Fatalf("insert reservation: %v", err)
	}
	if err := e.db.App.QueryRow(e.t.Context(),
		`insert into payments (kind, reservation_id, user_id, method, amount_cents, status, idempotency_key, client_key,
		                       request_fingerprint, card_brand, card_last4, provider_ref, created_at, succeeded_at, refunded_at)
		 values ('reservation_fee', $1, $2, 'gateway_sim', 15000, 'refunded', 'fee:' || gen_random_uuid(), 'ck-' || gen_random_uuid(),
		         sha256('x'::bytea), 'visa', '4242', 'prov-' || gen_random_uuid(), $3, $3, $4)
		 returning id`, resID, d.UserID, charged, ref).Scan(&payID); err != nil {
		e.t.Fatalf("insert payment: %v", err)
	}
	if _, err := e.db.App.Exec(e.t.Context(),
		`insert into refunds (payment_id, amount_cents, reason, status, idempotency_key, next_attempt_at, provider_ref,
		                      created_at, succeeded_at)
		 values ($1::bigint, 15000, 'cancelled_before_arrival', 'succeeded', 'refund:' || gen_random_uuid(), $2, 'ref-' || $1::bigint::text, $2, $2)`,
		payID, ref); err != nil {
		e.t.Fatalf("insert refund: %v", err)
	}
}

var errorCodeShape = regexp.MustCompile(`^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$`)

// assertZodErrorEnvelope mirrors errorEnvelopeSchema in packages/contracts
// (envelope.ts): a strict {error: {code, message, details}, meta: {request_id}}.
// It returns error.details.
func assertZodErrorEnvelope(t *testing.T, body map[string]any) map[string]any {
	t.Helper()
	keys := func(m map[string]any) []string {
		out := make([]string, 0, len(m))
		for k := range m {
			out = append(out, k)
		}
		slices.Sort(out)
		return out
	}
	if got := keys(body); !slices.Equal(got, []string{"error", "meta"}) {
		t.Fatalf("envelope keys = %v, want [error meta]", got)
	}
	errObj, ok := body["error"].(map[string]any)
	if !ok {
		t.Fatalf("error = %v, want an object", body["error"])
	}
	if got := keys(errObj); !slices.Equal(got, []string{"code", "details", "message"}) {
		t.Fatalf("error keys = %v, want [code details message]", got)
	}
	if code, _ := errObj["code"].(string); !errorCodeShape.MatchString(code) {
		t.Errorf("error.code = %v, want the <domain>.<reason> pattern", errObj["code"])
	}
	if _, ok := errObj["message"].(string); !ok {
		t.Errorf("error.message = %v, want a string", errObj["message"])
	}
	details, ok := errObj["details"].(map[string]any)
	if !ok {
		t.Fatalf("error.details = %v, want an object", errObj["details"])
	}
	meta, _ := body["meta"].(map[string]any)
	if id, _ := meta["request_id"].(string); id == "" {
		t.Errorf("meta.request_id = %v, want a string", meta["request_id"])
	}
	return details
}

func TestAdminAnalytics_Views(t *testing.T) {
	e := newAnalyticsEnv(t)
	e.snapshot("2026-11-23T15:00:00Z", 9, 10)
	for _, name := range []string{"occupancy", "heatmap", "peaks", "reservations", "revenue"} {
		t.Run(name, func(t *testing.T) {
			rec := e.read("/v1/admin/analytics/"+name+"?from=2026-11-23&to=2026-11-24", e.admin.token)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d %s, want 200", rec.Code, rec.Body)
			}
			body := decodeBody(t, rec)
			data, ok := body["data"].(map[string]any)
			if !ok {
				t.Fatalf("data = %v, want an object", body["data"])
			}
			if _, ok := body["meta"].(map[string]any); !ok {
				t.Errorf("meta = %v, want an object", body["meta"])
			}
			if data["from"] != "2026-11-23" || data["to"] != "2026-11-24" {
				t.Errorf("range = %v..%v, want the echo of the query", data["from"], data["to"])
			}
			if name == "heatmap" {
				if cells, _ := data["cells"].([]any); len(cells) != 168 {
					t.Errorf("cells = %d, want 168", len(cells))
				}
			}
		})
	}
	// The default range needs no query at all.
	if rec := e.read("/v1/admin/analytics/revenue", e.admin.token); rec.Code != http.StatusOK {
		t.Errorf("no query: %d %s, want 200", rec.Code, rec.Body)
	}
}

func TestAdminAnalytics_RangeErrors(t *testing.T) {
	e := newAnalyticsEnv(t)
	tests := []struct {
		name, query string
		code        errcodes.Code
		reason      string // details.reason of analytics.range_invalid
		field       string // field:rule of validation.failed
	}{
		{"order", "from=2026-11-24&to=2026-11-23", errcodes.AnalyticsRangeInvalid, "order", ""},
		{"too long", "from=2025-01-01&to=2026-11-25", errcodes.AnalyticsRangeInvalid, "too_long", ""},
		{"future", "from=2026-11-25&to=2026-11-26", errcodes.AnalyticsRangeInvalid, "future", ""},
		{"bad date", "from=2026-13-01", errcodes.ValidationFailed, "", "from:pattern"},
		{"peaks n max", "n=21", errcodes.ValidationFailed, "", "n:max"},
	}
	for _, tt := range tests {
		for _, suffix := range []string{"", ".csv"} {
			t.Run(tt.name+suffix, func(t *testing.T) {
				rec := e.read("/v1/admin/analytics/peaks"+suffix+"?"+tt.query, e.admin.token)
				if rec.Code != http.StatusUnprocessableEntity {
					t.Fatalf("status = %d %s, want 422", rec.Code, rec.Body)
				}
				if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
					t.Errorf("Content-Type = %q, want the JSON envelope", ct)
				}
				body := decodeBody(t, rec)
				details := assertZodErrorEnvelope(t, body)
				if errCode(body) != string(tt.code) {
					t.Errorf("code = %q, want %q", errCode(body), tt.code)
				}
				if tt.reason != "" && details["reason"] != tt.reason {
					t.Errorf("details.reason = %v, want %q", details["reason"], tt.reason)
				}
				if tt.field != "" && !hasFieldError(body, tt.field) {
					t.Errorf("details.fields %v lacks %s", details["fields"], tt.field)
				}
			})
		}
	}
	// n belongs to peaks only: another view ignores it, like any unknown parameter.
	if rec := e.read("/v1/admin/analytics/heatmap?n=21&nope=1", e.admin.token); rec.Code != http.StatusOK {
		t.Errorf("heatmap with n=21: %d %s, want 200", rec.Code, rec.Body)
	}
}

func TestAdminAnalytics_CSVDownload(t *testing.T) {
	e := newAnalyticsEnv(t)
	e.snapshot("2026-11-23T15:00:00Z", 9, 10)

	rec := e.read("/v1/admin/analytics/heatmap.csv?from=2026-11-23&to=2026-11-24", e.admin.token)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d %s, want 200", rec.Code, rec.Body)
	}
	for h, want := range map[string]string{
		"Content-Type":        "text/csv; charset=utf-8",
		"Content-Disposition": `attachment; filename="mypark-heatmap-2026-11-23-2026-11-24.csv"`,
		"Cache-Control":       "no-store",
	} {
		if got := rec.Header().Get(h); got != want {
			t.Errorf("%s = %q, want %q", h, got, want)
		}
	}
	body := rec.Body.String()
	if !strings.HasPrefix(body, "\xEF\xBB\xBF") {
		t.Fatalf("body does not start with the BOM: %q", body[:min(12, len(body))])
	}
	body = strings.TrimPrefix(body, "\xEF\xBB\xBF")
	if n := strings.Count(body, "\r\n"); n != 169 {
		t.Errorf("CRLF lines = %d, want 169 (header + 168 cells)", n)
	}
	lines := strings.Split(body, "\r\n")
	if lines[0] != "weekday,hour,occupancy_pct,samples" {
		t.Errorf("header = %q", lines[0])
	}
	// Monday 11:00 local holds the 90% snapshot.
	if want := "1,11,90.0,1"; !slices.Contains(lines, want) {
		t.Errorf("rows lack %q", want)
	}

	// A negative net stays a number, and its DOP cell never starts with a minus (A10, F3).
	e.refundedEarlierCharge("2026-11-23T16:00:00Z")
	rec = e.read("/v1/admin/analytics/revenue.csv?from=2026-11-23&to=2026-11-24", e.admin.token)
	if rec.Code != http.StatusOK {
		t.Fatalf("revenue.csv = %d %s", rec.Code, rec.Body)
	}
	rows := strings.Split(strings.TrimPrefix(rec.Body.String(), "\xEF\xBB\xBF"), "\r\n")
	if rows[0] != "period_start,period_end,kind,credential_kind,payments,gross_cents,refunds_cents,net_cents,net_dop" {
		t.Errorf("revenue header = %q", rows[0])
	}
	if !strings.HasSuffix(rows[1], "-15000,RD$-150.00") {
		t.Errorf("fee row = %q, want it to end -15000,RD$-150.00", rows[1])
	}
}

func TestAdminAnalytics_ExportAudited(t *testing.T) {
	e := newAnalyticsEnv(t)
	for _, name := range []string{"occupancy", "heatmap", "peaks", "reservations", "revenue"} {
		if rec := e.read("/v1/admin/analytics/"+name+"?from=2026-11-23&to=2026-11-24", e.admin.token); rec.Code != http.StatusOK {
			t.Fatalf("%s = %d %s", name, rec.Code, rec.Body)
		}
	}
	if n := countAudit(t, e.lotEnv, "analytics.exported"); n != 0 {
		t.Fatalf("%d audit rows after 5 JSON views, want 0", n)
	}
	if rec := e.read("/v1/admin/analytics/heatmap.csv?from=2026-11-23&to=2026-11-24", e.admin.token); rec.Code != http.StatusOK {
		t.Fatalf("heatmap.csv = %d %s", rec.Code, rec.Body)
	}
	if n := countAudit(t, e.lotEnv, "analytics.exported"); n != 1 {
		t.Fatalf("%d audit rows after one CSV, want exactly 1", n)
	}
	var actorKind, entityType, entityID, table, from, to string
	var actor *int64
	var rows int
	if err := e.db.Super.QueryRow(t.Context(),
		`select actor_kind, actor_user_id, entity_type, entity_id, after->>'table', after->>'from', after->>'to',
		        (after->>'rows')::int
		 from audit_log where action = 'analytics.exported'`).
		Scan(&actorKind, &actor, &entityType, &entityID, &table, &from, &to, &rows); err != nil {
		t.Fatal(err)
	}
	if actorKind != "admin" || actor == nil || *actor != e.admin.userID || entityType != "analytics" || entityID != "heatmap" {
		t.Errorf("row = %s %v %s %s, want admin %d analytics heatmap", actorKind, actor, entityType, entityID, e.admin.userID)
	}
	if table != "heatmap" || from != "2026-11-23" || to != "2026-11-24" || rows != 168 {
		t.Errorf("after = {%s %s %s %d}, want {heatmap 2026-11-23 2026-11-24 168}", table, from, to, rows)
	}
	// A rejected range audits nothing.
	e.read("/v1/admin/analytics/heatmap.csv?from=2026-11-24&to=2026-11-23", e.admin.token)
	if n := countAudit(t, e.lotEnv, "analytics.exported"); n != 1 {
		t.Errorf("%d audit rows after a rejected CSV, want still 1", n)
	}
}

func TestAdminAnalytics_RateLimit(t *testing.T) {
	e := newAnalyticsEnv(t, func(d *deps) { d.limiter = ratelimit.NewMemory(d.clock) })
	paths := []string{
		"/v1/admin/analytics/occupancy?from=2026-11-23&to=2026-11-23",
		"/v1/admin/analytics/heatmap.csv?from=2026-11-23&to=2026-11-23",
	}
	for i := range 30 {
		if rec := e.read(paths[i%2], e.admin.token); rec.Code != http.StatusOK {
			t.Fatalf("request %d = %d %s, want 200", i+1, rec.Code, rec.Body)
		}
	}
	rec := e.read(paths[0], e.admin.token)
	if rec.Code != http.StatusTooManyRequests || errCode(decodeBody(t, rec)) != string(errcodes.RateLimitExceeded) {
		t.Fatalf("31st = %d %s, want 429 rate_limit.exceeded", rec.Code, rec.Body)
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Error("429 without Retry-After")
	}
	if rec := e.read(paths[0], e.admin2.token); rec.Code != http.StatusOK {
		t.Errorf("second admin = %d %s, want 200", rec.Code, rec.Body)
	}
}

func TestAdminAnalytics_SeededHistory(t *testing.T) {
	e := newAnalyticsEnv(t)
	loc := e.lotLocation()
	res, err := seedhistory.Seed(t.Context(), database.NewTxRunner(e.db.App), e.lotID, 8, e.clk.Now(), loc)
	if err != nil {
		t.Fatalf("Seed: %v", err)
	}
	// The exit criterion reads the seeded span, not the default range (F8b).
	from := res.Start.In(loc).Format(time.DateOnly)
	to := res.End.In(loc).AddDate(0, 0, -1).Format(time.DateOnly)
	q := "?from=" + from + "&to=" + to

	rec := e.read("/v1/admin/analytics/heatmap"+q, e.admin.token)
	if rec.Code != http.StatusOK {
		t.Fatalf("heatmap = %d %s", rec.Code, rec.Body)
	}
	cells, _ := decodeBody(t, rec)["data"].(map[string]any)["cells"].([]any)
	var wdSum, weSum float64
	var wdN, weN int
	for _, c := range cells {
		m := c.(map[string]any)
		hour := int(m["hour"].(float64))
		pct, ok := m["occupancy_pct"].(float64)
		if !ok || hour < 10 || hour > 13 {
			continue
		}
		if int(m["weekday"].(float64)) <= 5 {
			wdSum, wdN = wdSum+pct, wdN+1
		} else {
			weSum, weN = weSum+pct, weN+1
		}
	}
	if wdN == 0 || weN == 0 {
		t.Fatalf("no weekday (%d) or weekend (%d) cells at 10-13 h", wdN, weN)
	}
	if wd, we := wdSum/float64(wdN), weSum/float64(weN); wd <= we+30 {
		t.Errorf("weekday 10-13 h mean %.1f%% is not above weekend mean %.1f%% + 30", wd, we)
	}

	rec = e.read("/v1/admin/analytics/peaks"+q+"&n=5", e.admin.token)
	if rec.Code != http.StatusOK {
		t.Fatalf("peaks = %d %s", rec.Code, rec.Body)
	}
	peaks, _ := decodeBody(t, rec)["data"].(map[string]any)
	top, _ := peaks["cells"].([]any)
	if len(top) != 5 {
		t.Fatalf("peak cells = %d, want 5", len(top))
	}
	for _, c := range top {
		m := c.(map[string]any)
		wd, hr := int(m["weekday"].(float64)), int(m["hour"].(float64))
		if wd < 1 || wd > 5 || hr < 10 || hr > 13 {
			t.Errorf("peak cell weekday %d hour %d, want a weekday 10-13 h", wd, hr)
		}
	}
	if tf, _ := peaks["times_full"].(float64); tf < 8 {
		t.Errorf("times_full = %v, want at least 8 (one per week)", peaks["times_full"])
	}

	// D18: every filter on a 366-day range still answers; the elapsed time goes
	// into spec item 54.
	yesterday := e.clk.Now().In(loc).AddDate(0, 0, -1)
	wide := "from=" + yesterday.AddDate(0, 0, -365).Format(time.DateOnly) + "&to=" + yesterday.Format(time.DateOnly)
	hours := "&weekdays=1,2,3,4,5&hour_from=8&hour_to=18"
	started := time.Now()
	for name, extra := range map[string]string{
		"occupancy":    hours + "&bucket=1d",
		"heatmap":      hours,
		"peaks":        "&weekdays=1,2,3,4,5&n=20",
		"reservations": "&status=completed,cancelled&refund_reason=cancelled_before_arrival&group=month",
		"revenue":      "&source=reservation,ticket&method=gateway_sim&group=week",
	} {
		for _, suffix := range []string{"", ".csv"} {
			if rec := e.read("/v1/admin/analytics/"+name+suffix+"?"+wide+extra, e.admin.token); rec.Code != http.StatusOK {
				t.Fatalf("%s%s = %d %s", name, suffix, rec.Code, rec.Body)
			}
		}
	}
	t.Logf("D18: 10 filtered reads (5 views + 5 CSVs) on a 366-day range took %s", time.Since(started))
}

// The synthetic drivers have no password, so a login as one is the same 401 as
// a wrong password and leaks nothing (M4-26, F7).
func TestAdminAnalytics_SeededDriversCannotLogIn(t *testing.T) {
	e := newAnalyticsEnv(t)
	if _, err := seedhistory.Seed(t.Context(), database.NewTxRunner(e.db.App), e.lotID, 1, e.clk.Now(), e.lotLocation()); err != nil {
		t.Fatalf("Seed: %v", err)
	}
	login := func(email, password string) (int, map[string]any) {
		rec := e.serve(jsonReq("POST", "/v1/auth/login",
			map[string]any{"email": email, "password": password, "client_kind": "web"}), "")
		return rec.Code, decodeBody(t, rec)
	}
	wantStatus, wantBody := login(e.driver.email, "not-the-password")
	if wantStatus != http.StatusUnauthorized || errCode(wantBody) != string(errcodes.AuthInvalidCredentials) {
		t.Fatalf("wrong password = %d %v, want 401 auth.invalid_credentials", wantStatus, wantBody)
	}
	wantMsg := wantBody["error"].(map[string]any)["message"]
	for _, password := range []string{fixturePassword, "history"} {
		status, body := login("history+001@example.invalid", password)
		if status != wantStatus || errCode(body) != errCode(wantBody) {
			t.Errorf("history+001 with %q = %d %v, want %d %s", password, status, body, wantStatus, errCode(wantBody))
			continue
		}
		if got := body["error"].(map[string]any)["message"]; got != wantMsg {
			t.Errorf("message %q differs from the wrong-password message %q", got, wantMsg)
		}
	}
}

func wantKeys(t *testing.T, what string, m map[string]any, want ...string) {
	t.Helper()
	got := make([]string, 0, len(m))
	for k := range m {
		got = append(got, k)
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("%s keys = %v, want %v", what, got, want)
	}
}

func analyticsData(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d %s, want 200", rec.Code, rec.Body)
	}
	data, ok := decodeBody(t, rec)["data"].(map[string]any)
	if !ok {
		t.Fatalf("data is not an object: %s", rec.Body)
	}
	return data
}

func firstOf(t *testing.T, data map[string]any, key string) map[string]any {
	t.Helper()
	list, _ := data[key].([]any)
	if len(list) == 0 {
		t.Fatalf("%s is empty", key)
	}
	return list[0].(map[string]any)
}

// D1: with no new parameter every view keeps exactly the M4 keys.
func TestAdminAnalytics_DefaultsKeepTheM4Shape(t *testing.T) {
	e := newAnalyticsEnv(t)
	e.snapshot("2026-11-23T15:00:00Z", 9, 10)
	q := "?from=2026-11-23&to=2026-11-24"

	occ := analyticsData(t, e.read("/v1/admin/analytics/occupancy"+q, e.admin.token))
	wantKeys(t, "occupancy", occ, "from", "to", "granularity", "points")
	wantKeys(t, "occupancy point", firstOf(t, occ, "points"),
		"bucket_start", "occupied_avg", "available_avg", "effective_capacity_avg", "occupancy_pct", "samples")

	hm := analyticsData(t, e.read("/v1/admin/analytics/heatmap"+q, e.admin.token))
	wantKeys(t, "heatmap", hm, "from", "to", "cells")
	wantKeys(t, "heatmap cell", firstOf(t, hm, "cells"), "weekday", "hour", "occupancy_pct", "samples")

	pk := analyticsData(t, e.read("/v1/admin/analytics/peaks"+q, e.admin.token))
	wantKeys(t, "peaks", pk, "from", "to", "n", "cells", "times_full")
	wantKeys(t, "peak cell", firstOf(t, pk, "cells"), "rank", "weekday", "hour", "occupancy_pct", "samples")

	res := analyticsData(t, e.read("/v1/admin/analytics/reservations"+q, e.admin.token))
	wantKeys(t, "reservations", res, "from", "to", "totals", "days")
	counters := []string{"created", "confirmed", "cancelled_with_refund", "cancelled_without_refund",
		"completed", "expired_no_show", "fee_revenue_cents"}
	wantKeys(t, "reservations totals", res["totals"].(map[string]any), append([]string{"no_show_rate"}, counters...)...)
	wantKeys(t, "reservations day", firstOf(t, res, "days"), append([]string{"date"}, counters...)...)

	rev := analyticsData(t, e.read("/v1/admin/analytics/revenue"+q, e.admin.token))
	wantKeys(t, "revenue", rev, "from", "to", "lines", "total_net_cents")
	if lines, _ := rev["lines"].([]any); len(lines) != 3 {
		t.Errorf("revenue lines = %d, want 3", len(lines))
	}
	wantKeys(t, "revenue line", firstOf(t, rev, "lines"),
		"kind", "credential_kind", "payments", "gross_cents", "refunds_cents", "net_cents")
}

func TestAdminAnalytics_FiltersReachViewAndCSV(t *testing.T) {
	e := newAnalyticsEnv(t)
	e.snapshot("2026-11-23T15:00:00Z", 9, 10) // Monday 11:00 local
	e.snapshot("2026-11-23T11:30:00Z", 5, 10) // Monday 07:30 local
	q := "?from=2026-11-23&to=2026-11-24&hour_from=8&hour_to=18"

	hm := analyticsData(t, e.read("/v1/admin/analytics/heatmap"+q, e.admin.token))
	var seven, eleven map[string]any
	for _, c := range hm["cells"].([]any) {
		m := c.(map[string]any)
		if m["weekday"].(float64) == 1 && m["hour"].(float64) == 7 {
			seven = m
		}
		if m["weekday"].(float64) == 1 && m["hour"].(float64) == 11 {
			eleven = m
		}
	}
	if seven == nil || seven["occupancy_pct"] != nil || seven["samples"].(float64) != 0 {
		t.Errorf("cell (1, 7) = %v, want null and 0 samples", seven)
	}
	if eleven == nil || eleven["samples"].(float64) != 1 {
		t.Errorf("cell (1, 11) = %v, want 1 sample", eleven)
	}
	rec := e.read("/v1/admin/analytics/heatmap.csv"+q, e.admin.token)
	if rec.Code != http.StatusOK {
		t.Fatalf("heatmap.csv = %d %s", rec.Code, rec.Body)
	}
	lines := strings.Split(strings.TrimPrefix(rec.Body.String(), "\xEF\xBB\xBF"), "\r\n")
	if !slices.Contains(lines, "1,7,,0") {
		t.Errorf("csv lacks the row 1,7,,0")
	}
	if len(lines) != 170 { // header + 168 + the empty tail after the last CRLF
		t.Errorf("csv lines = %d, want 170 (all 168 cells kept)", len(lines))
	}

	res := analyticsData(t, e.read("/v1/admin/analytics/reservations?from=2026-11-23&to=2026-11-24&status=completed&group=week", e.admin.token))
	wantKeys(t, "grouped reservations", res, "from", "to", "group", "totals", "periods")
	if res["group"] != "week" {
		t.Errorf("group = %v, want week", res["group"])
	}
	if p := firstOf(t, res, "periods"); p["period_start"] != "2026-11-23" {
		t.Errorf("first period = %v, want it to start on from", p)
	}
	rev := analyticsData(t, e.read("/v1/admin/analytics/revenue?from=2026-11-23&to=2026-11-24&group=day", e.admin.token))
	wantKeys(t, "grouped revenue", rev, "from", "to", "group", "lines", "total_net_cents", "periods")
	if ps, _ := rev["periods"].([]any); len(ps) != 2 {
		t.Errorf("revenue periods = %d, want 2 days", len(ps))
	}
}

func TestAdminAnalytics_FilterErrors(t *testing.T) {
	e := newAnalyticsEnv(t)
	tests := []struct {
		name, path, query string
		code              errcodes.Code
		reason, field     string
	}{
		{"weekday zero", "heatmap", "weekdays=0", errcodes.ValidationFailed, "", "weekdays:oneof"},
		{"inverted hours", "heatmap", "hour_from=18&hour_to=8", errcodes.ValidationFailed, "", "hour_to:after"},
		{"bucket too fine", "occupancy", "from=2026-11-16&to=2026-11-23&bucket=5m", errcodes.AnalyticsRangeInvalid, "bucket_too_fine", ""},
	}
	for _, tt := range tests {
		for _, suffix := range []string{"", ".csv"} {
			t.Run(tt.name+suffix, func(t *testing.T) {
				rec := e.read("/v1/admin/analytics/"+tt.path+suffix+"?"+tt.query, e.admin.token)
				if rec.Code != http.StatusUnprocessableEntity {
					t.Fatalf("status = %d %s, want 422", rec.Code, rec.Body)
				}
				body := decodeBody(t, rec)
				details := assertZodErrorEnvelope(t, body)
				if errCode(body) != string(tt.code) {
					t.Errorf("code = %q, want %q", errCode(body), tt.code)
				}
				if tt.reason != "" && details["reason"] != tt.reason {
					t.Errorf("details.reason = %v, want %q", details["reason"], tt.reason)
				}
				if tt.field != "" && !hasFieldError(body, tt.field) {
					t.Errorf("details.fields %v lacks %s", details["fields"], tt.field)
				}
			})
		}
	}
	if n := countAudit(t, e.lotEnv, "analytics.exported"); n != 0 {
		t.Errorf("%d audit rows after rejected downloads, want 0", n)
	}
}

func TestAdminAnalytics_ExportAuditsFilters(t *testing.T) {
	e := newAnalyticsEnv(t)
	q := "from=2026-11-23&to=2026-11-24"
	if rec := e.read("/v1/admin/analytics/heatmap.csv?"+q+"&weekdays=3,1&hour_from=8&hour_to=18", e.admin.token); rec.Code != http.StatusOK {
		t.Fatalf("filtered csv = %d %s", rec.Code, rec.Body)
	}
	if rec := e.read("/v1/admin/analytics/heatmap.csv?"+q, e.admin.token); rec.Code != http.StatusOK {
		t.Fatalf("plain csv = %d %s", rec.Code, rec.Body)
	}
	rows, err := e.db.Super.Query(t.Context(),
		`select after->'filters', after->>'table', after->>'from', after->>'to', (after->>'rows')::int
		 from audit_log where action = 'analytics.exported' order by id`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var raw []byte
		var table, from, to string
		var n int
		if err := rows.Scan(&raw, &table, &from, &to, &n); err != nil {
			t.Fatal(err)
		}
		if table != "heatmap" || from != "2026-11-23" || to != "2026-11-24" || n != 168 {
			t.Errorf("after = {%s %s %s %d}, want the unchanged table/from/to/rows", table, from, to, n)
		}
		var f map[string]any
		if err := json.Unmarshal(raw, &f); err != nil || f == nil {
			t.Fatalf("after.filters = %s, want an object (%v)", raw, err)
		}
		canon, _ := json.Marshal(f) // map keys marshal sorted
		got = append(got, string(canon))
	}
	want := []string{`{"hour_from":8,"hour_to":18,"weekdays":[1,3]}`, `{}`}
	if !slices.Equal(got, want) {
		t.Errorf("after.filters = %v, want %v", got, want)
	}
}

func TestAdminAnalytics_FilteredFileName(t *testing.T) {
	e := newAnalyticsEnv(t)
	q := "from=2026-11-23&to=2026-11-24"
	disp := func(extra string) string {
		rec := e.read("/v1/admin/analytics/heatmap.csv?"+q+extra, e.admin.token)
		if rec.Code != http.StatusOK {
			t.Fatalf("csv = %d %s", rec.Code, rec.Body)
		}
		return rec.Header().Get("Content-Disposition")
	}
	re := regexp.MustCompile(`^attachment; filename="mypark-heatmap-2026-11-23-2026-11-24-f[0-9a-f]{8}\.csv"$`)
	a := disp("&weekdays=1,3&hour_from=8&hour_to=18")
	if !re.MatchString(a) {
		t.Errorf("Content-Disposition = %q, want the -f<8 hex> suffix", a)
	}
	if b := disp("&hour_to=18&hour_from=8&weekdays=3,1"); a != b {
		t.Errorf("same filters, another order: %q vs %q, want the same name", a, b)
	}
}
