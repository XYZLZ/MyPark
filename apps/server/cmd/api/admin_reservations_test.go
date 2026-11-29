package main

import (
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// Arrivals in the lot's time zone (UTC-4): 11:05 and 23:30 on Dec 1, then Dec 2.
const (
	arrivalDec1Morning = "2026-12-01T15:02:00Z"
	arrivalDec1Late    = "2026-12-02T03:30:00Z"
	arrivalDec2        = "2026-12-02T14:02:00Z"
)

type adminRsvCalls struct {
	e     *feeEnv
	admin principal
}

func newAdminRsvCalls(e *feeEnv) adminRsvCalls {
	return adminRsvCalls{e: e, admin: e.mint(userSpec{role: authz.RoleAdmin, status: "active"})}
}

func (c adminRsvCalls) get(path string) (int, map[string]any) {
	c.e.t.Helper()
	rec := c.e.serve(jsonReq(http.MethodGet, path, nil), c.admin.token)
	return rec.Code, decodeBody(c.e.t, rec)
}

// ids lists the ids of a list answer, in order.
func ids(body map[string]any) []string {
	rows, _ := body["data"].([]any)
	out := make([]string, len(rows))
	for i, r := range rows {
		out[i], _ = r.(map[string]any)["id"].(string)
	}
	return out
}

func (c adminRsvCalls) list(query string) []string {
	c.e.t.Helper()
	code, body := c.get("/v1/admin/reservations" + query)
	if code != http.StatusOK {
		c.e.t.Fatalf("list %s = %d %v, want 200", query, code, body)
	}
	return ids(body)
}

// threeReservations books A, B and C for three fresh drivers, in that order.
func (e *feeEnv) threeReservations() (drivers []testsupport.Driver, a, b, c string) {
	e.t.Helper()
	drivers = testsupport.SeedDrivers(e.t, e.db, 3)
	a = e.reserve(drivers[0], arrivalDec1Morning)
	b = e.reserve(drivers[1], arrivalDec1Late)
	c = e.reserve(drivers[2], arrivalDec2)
	return drivers, a, b, c
}

func TestAdminReservations_ListAndPage(t *testing.T) {
	e := newFeeEnv(t)
	c := newAdminRsvCalls(e)
	drivers, a, b, cc := e.threeReservations()
	if code, body, _ := e.pay(e.token(drivers[0]), a, "key-admin-list-1", goodCard()); code != http.StatusOK {
		t.Fatalf("pay = %d %v", code, body)
	}

	if got := c.list(""); !reflect.DeepEqual(got, []string{cc, b, a}) {
		t.Errorf("list = %v, want newest first %v", got, []string{cc, b, a})
	}

	code, body := c.get("/v1/admin/reservations?limit=2")
	if code != http.StatusOK || !reflect.DeepEqual(ids(body), []string{cc, b}) {
		t.Fatalf("page 1 = %d %v", code, body)
	}
	next, _ := field(body, "meta.page.next_cursor").(string)
	if next == "" {
		t.Fatalf("page 1 has no next_cursor: %v", body["meta"])
	}
	code, body = c.get("/v1/admin/reservations?limit=2&cursor=" + url.QueryEscape(next))
	if code != http.StatusOK || !reflect.DeepEqual(ids(body), []string{a}) {
		t.Fatalf("page 2 = %d %v", code, body)
	}
	if field(body, "meta.page.next_cursor") != nil {
		t.Errorf("last page next_cursor = %v, want null", field(body, "meta.page.next_cursor"))
	}

	if got := c.list("?status=confirmed"); !reflect.DeepEqual(got, []string{a}) {
		t.Errorf("status=confirmed = %v, want [%s]", got, a)
	}
	// The 23:30 local arrival belongs to Dec 1, not Dec 2.
	if got := c.list("?from=2026-12-01&to=2026-12-01"); !reflect.DeepEqual(got, []string{b, a}) {
		t.Errorf("Dec 1 = %v, want [%s %s]", got, b, a)
	}
	if got := c.list("?from=2026-12-02&to=2026-12-02"); !reflect.DeepEqual(got, []string{cc}) {
		t.Errorf("Dec 2 = %v, want [%s]", got, cc)
	}

	for query, want := range map[string][2]string{
		"?status=nope":                     {"status", "oneof"},
		"?from=2026-1-5":                   {"from", "pattern"},
		"?to=tomorrow":                     {"to", "pattern"},
		"?from=2026-12-03&to=2026-12-02":   {"to", "after"},
		"?cursor=garbage":                  {"cursor", "cursor"},
		"?limit=0":                         {"limit", "min"},
		"?limit=101":                       {"limit", "max"},
		"?limit=abc":                       {"limit", "numeric"},
		"?q=" + strings.Repeat("x", 101):   {"q", "max"},
		"?q=" + url.QueryEscape("a\x00bc"): {"q", "pattern"},
	} {
		code, body := c.get("/v1/admin/reservations" + query)
		fields, _ := field(body, "error.details.fields").([]any)
		if code != http.StatusUnprocessableEntity || len(fields) != 1 ||
			fields[0].(map[string]any)["field"] != want[0] || fields[0].(map[string]any)["rule"] != want[1] {
			t.Errorf("%s = %d %v, want 422 %v", query, code, body, want)
		}
	}
}

func TestAdminReservations_SearchInputs(t *testing.T) {
	e := newFeeEnv(t)
	c := newAdminRsvCalls(e)
	_, a, b, cc := e.threeReservations()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := e.db.Super.Exec(t.Context(), q, args...); err != nil {
			t.Fatal(err)
		}
	}
	owner := `(select user_id from reservations where public_id = $1)`
	exec(`update users set email = 'driver.one@example.test' where id = `+owner, a)
	exec(`update users set email = 'cafe@example.test' where id = `+owner, b)
	exec(`update vehicles set plate_normalized = 'A123456', plate_display = 'A-123 456'
	      where user_id = `+owner, cc)

	searches := 0
	search := func(query string) []string {
		t.Helper()
		searches++
		return c.list(query)
	}
	if got := search("?q=" + url.QueryEscape(strings.ToUpper(cc[:35]))); !reflect.DeepEqual(got, []string{cc}) {
		t.Errorf("upper-case id prefix = %v, want [%s]", got, cc)
	}
	if got := search("?q=" + url.QueryEscape(strings.ToUpper(cc[:8]))); len(got) == 0 {
		t.Errorf("short upper-case id prefix found nothing")
	}
	if got := search("?q=" + url.QueryEscape(" Driver.One@Example.TEST ")); !reflect.DeepEqual(got, []string{a}) {
		t.Errorf("padded mixed-case email = %v, want [%s]", got, a)
	}
	// F16: hex-shaped, but an email prefix.
	if got := search("?q=cafe"); !reflect.DeepEqual(got, []string{b}) {
		t.Errorf("q=cafe = %v, want the email match [%s]", got, b)
	}
	if got := search("?plate=" + url.QueryEscape("a-123 456")); !reflect.DeepEqual(got, []string{cc}) {
		t.Errorf("plate = %v, want [%s]", got, cc)
	}
	if got := c.list("?q="); len(got) != 3 {
		t.Errorf("empty q = %v, want all 3", got)
	}
	if code, body := c.get("/v1/admin/reservations?plate=" + url.QueryEscape("!!")); code != http.StatusUnprocessableEntity {
		t.Errorf("bad plate = %d %v, want 422", code, body)
	}
	if code, _ := c.get("/v1/admin/reservations?q=" + strings.Repeat("x", 101)); code != http.StatusUnprocessableEntity {
		t.Errorf("101 chars = %d, want 422", code)
	}

	var n int
	if err := e.db.Super.QueryRow(t.Context(),
		`select count(*) from audit_log where action = 'admin.searched' and entity_id is null and entity_type = 'reservation'
		   and actor_user_id = $1`, c.admin.userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != searches {
		t.Errorf("admin.searched rows = %d, want %d (one per search)", n, searches)
	}
	var leaked int
	if err := e.db.Super.QueryRow(t.Context(),
		`select count(*) from audit_log where action = 'admin.searched'
		   and (after::text ilike '%example%' or after::text ilike '%cafe%' or after::text ilike '%123%' or after::text !~ 'query_hash')`).Scan(&leaked); err != nil {
		t.Fatal(err)
	}
	if leaked != 0 {
		t.Errorf("%d admin.searched rows hold a raw query or no hash", leaked)
	}
}

func TestAdminReservations_Detail(t *testing.T) {
	e := newFeeEnv(t)
	c := newAdminRsvCalls(e)
	drivers, a, _, _ := e.threeReservations()
	if code, body, _ := e.pay(e.token(drivers[0]), a, "key-admin-detail-1", goodCard()); code != http.StatusOK {
		t.Fatalf("pay = %d %v", code, body)
	}

	code, body := c.get("/v1/admin/reservations/" + a)
	if code != http.StatusOK {
		t.Fatalf("detail = %d %v, want 200", code, body)
	}
	if field(body, "data.id") != a || field(body, "data.status") != "confirmed" || field(body, "data.driver.id") != drivers[0].PublicID.String() {
		t.Errorf("detail = %v", body["data"])
	}
	if email, _ := field(body, "data.driver.email").(string); !strings.HasSuffix(email, "@example.test") {
		t.Errorf("driver email = %v", email)
	}
	pays, _ := field(body, "data.payments").([]any)
	if len(pays) != 1 || pays[0].(map[string]any)["status"] != "succeeded" || pays[0].(map[string]any)["receipt_no"] == nil {
		t.Errorf("payments = %v", pays)
	}
	if refunds, ok := field(body, "data.refunds").([]any); !ok || len(refunds) != 0 {
		t.Errorf("refunds = %v, want []", field(body, "data.refunds"))
	}
	var kinds []string
	timeline, _ := field(body, "data.timeline").([]any)
	for _, ev := range timeline {
		kinds = append(kinds, ev.(map[string]any)["kind"].(string))
	}
	if want := []string{"created", "payment_attempt", "payment_succeeded", "confirmed"}; !reflect.DeepEqual(kinds, want) {
		t.Errorf("timeline = %v, want %v", kinds, want)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "reservation.viewed", a)
	if row.ActorKind != "admin" || row.ActorUserID == nil || *row.ActorUserID != c.admin.userID {
		t.Errorf("audit row = %+v", row)
	}

	var bodies []map[string]any
	for _, x := range []string{"abc", uuid.NewString()} {
		code, body := c.get("/v1/admin/reservations/" + x)
		if code != http.StatusNotFound || errCode(body) != "reservation.not_found" {
			t.Fatalf("GET %s = %d %v, want 404 reservation.not_found", x, code, body)
		}
		delete(body["meta"].(map[string]any), "request_id")
		bodies = append(bodies, body)
	}
	if !reflect.DeepEqual(bodies[0], bodies[1]) {
		t.Errorf("404 bodies differ: %v vs %v", bodies[0], bodies[1])
	}
	var viewed int
	if err := e.db.Super.QueryRow(t.Context(), `select count(*) from audit_log where action = 'reservation.viewed'`).Scan(&viewed); err != nil {
		t.Fatal(err)
	}
	if viewed != 1 {
		t.Errorf("reservation.viewed rows = %d, want 1 (a 404 is not a view)", viewed)
	}
}

func TestAdminReservations_DeletedDriver(t *testing.T) {
	e := newFeeEnv(t)
	c := newAdminRsvCalls(e)
	_, a, _, _ := e.threeReservations()
	e.deleteOwner(a)

	code, body := c.get("/v1/admin/reservations")
	if code != http.StatusOK || len(ids(body)) != 3 {
		t.Fatalf("list = %d %v, want 3 rows", code, body)
	}
	for _, r := range body["data"].([]any) {
		m := r.(map[string]any)
		if (m["id"] == a) != (m["driver"] == nil) {
			t.Errorf("row %v: driver = %v, want null only for the deleted owner", m["id"], m["driver"])
		}
	}
	code, body = c.get("/v1/admin/reservations/" + a)
	if code != http.StatusOK || field(body, "data.driver") != nil {
		t.Errorf("detail = %d driver %v, want 200 and null", code, field(body, "data.driver"))
	}
}

// F22: no response validation exists, so the detail keys are asserted by hand.
// F27: space_history.at is the DB clock, so only order and fields are asserted.
func TestAdminReservationDetail_SpaceAndHistory(t *testing.T) {
	e := newQREnv(t)
	guard := e.workerGuard()
	sensor := e.dev.device(authz.DeviceSensorGateway)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, tok := e.reserve(d, arrivalInWindow), e.token(d)
	e.wantPay(tok, id, "key-admin-detail-001")
	detail := func() map[string]any {
		t.Helper()
		rec := e.serve(jsonReq(http.MethodGet, "/v1/admin/reservations/"+id, nil), e.adminToken())
		if rec.Code != http.StatusOK {
			t.Fatalf("detail = %d %s, want 200", rec.Code, rec.Body)
		}
		data, _ := decodeBody(t, rec)["data"].(map[string]any)
		return data
	}
	history := func(data map[string]any) []map[string]any {
		t.Helper()
		raw, ok := data["space_history"].([]any)
		if !ok {
			t.Fatalf("space_history = %v, want an array", data["space_history"])
		}
		out := make([]map[string]any, len(raw))
		for i, r := range raw {
			out[i], _ = r.(map[string]any)
		}
		return out
	}

	// Assigned and never moved: the space is there and the history is an empty array.
	data := detail()
	if v, ok := data["accessible"]; !ok || v != false {
		t.Errorf("accessible = %v (present %v), want false", v, ok)
	}
	if field(data, "space.code") != "E001" || field(data, "space.kind") != "standard" ||
		field(data, "space.level.name") != "Nivel 1" || field(data, "space.block.name") != "Bloque A" {
		t.Errorf("space = %v, want E001 standard Nivel 1 Bloque A", data["space"])
	}
	if h := history(data); len(h) != 0 {
		t.Errorf("space_history = %v, want empty", h)
	}

	// One guard reassignment: E001 is taken, the booking moves to E002.
	e.sensorEvent(sensor, "E001", true)
	e.clk.Advance(61 * time.Second)
	e.tick(guard)
	data = detail()
	if field(data, "space.code") != "E002" {
		t.Fatalf("space after the guard = %v, want E002", data["space"])
	}
	h := history(data)
	if len(h) != 1 || h[0]["from"] != "E001" || h[0]["to"] != "E002" || h[0]["reason"] != "occupied" {
		t.Fatalf("space_history = %v, want [E001 -> E002 occupied]", h)
	}
	if at, _ := h[0]["at"].(string); at == "" {
		t.Errorf("space_history[0].at = %v, want a timestamp", h[0]["at"])
	}

	// Nothing left to move to: space is an explicit null and the entry maps to null.
	if _, err := e.db.Super.Exec(t.Context(),
		`update spaces set status = 'occupied', sensor_updated_at = $2
		 where lot_id = $1 and kind = 'standard' and status = 'free' and code <> 'E002'`, e.lotID, e.clk.Now()); err != nil {
		t.Fatal(err)
	}
	e.sensorEvent(sensor, "E002", true)
	e.clk.Advance(61 * time.Second)
	e.tick(guard)
	data = detail()
	if v, ok := data["space"]; !ok || v != nil {
		t.Errorf("space = %v (present %v), want an explicit null", v, ok)
	}
	h = history(data)
	if len(h) != 2 || h[0]["to"] != "E002" || h[1]["from"] != "E002" || h[1]["to"] != nil || h[1]["reason"] != "occupied" {
		t.Errorf("space_history = %v, want [.. -> E002, E002 -> null occupied] oldest first", h)
	}
	if _, ok := h[1]["to"]; !ok {
		t.Error("space_history[1] must carry the key to, as null")
	}
}

func TestAdminReservationDetail_Accessible(t *testing.T) {
	e := newQREnv(t)
	testsupport.SetSpaceKind(t, e.db, e.lotID, "E001", "accessible")
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	code, body := (&rsvEnv{lotEnv: e.lotEnv}).post(e.token(d), "/v1/reservations",
		map[string]any{"lot_id": e.publicID, "vehicle_id": d.VehicleID.String(), "arrival_at": arrivalInWindow, "accessible": true})
	if code != http.StatusCreated {
		t.Fatalf("reserve = %d %v", code, body)
	}
	id := field(body, "data.id").(string)
	e.wantPay(e.token(d), id, "key-admin-detail-acc")
	rec := e.serve(jsonReq(http.MethodGet, "/v1/admin/reservations/"+id, nil), e.adminToken())
	got := decodeBody(t, rec)
	if rec.Code != http.StatusOK || field(got, "data.accessible") != true || field(got, "data.space.kind") != "accessible" {
		t.Errorf("detail = %d %v, want accessible true on an accessible space", rec.Code, got["data"])
	}
}
