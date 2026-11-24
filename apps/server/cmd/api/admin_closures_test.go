package main

import (
	"net/http"
	"reflect"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// closureCalls sends the admin closure requests through an env's handler.
type closureCalls struct {
	e     *apiEnv
	admin principal
}

func newClosureCalls(e *apiEnv) closureCalls {
	return closureCalls{e: e, admin: e.mint(userSpec{role: authz.RoleAdmin, status: "active"})}
}

func (c closureCalls) post(token, path string, body any) (int, map[string]any) {
	c.e.t.Helper()
	rec := c.e.serve(jsonReq(http.MethodPost, path, body), token)
	return rec.Code, decodeBody(c.e.t, rec)
}

// schedule posts a closure of [start, end) (no ends_at when end is zero).
func (c closureCalls) schedule(start, end time.Time) (int, map[string]any) {
	c.e.t.Helper()
	body := map[string]any{"starts_at": start.Format(time.RFC3339Nano), "reason": "Mantenimiento programado"}
	if !end.IsZero() {
		body["ends_at"] = end.Format(time.RFC3339Nano)
	}
	return c.post(c.admin.token, "/v1/admin/lot/closures", body)
}

// scheduled schedules a closure and returns its data, failing unless 201.
func (c closureCalls) scheduled(start, end time.Time) map[string]any {
	c.e.t.Helper()
	code, body := c.schedule(start, end)
	if code != http.StatusCreated {
		c.e.t.Fatalf("schedule = %d %v, want 201", code, body)
	}
	d, _ := body["data"].(map[string]any)
	cl, _ := d["closure"].(map[string]any)
	return cl
}

func (c closureCalls) act(id, action string) (int, map[string]any) {
	c.e.t.Helper()
	return c.post(c.admin.token, "/v1/admin/lot/closures/"+id+"/"+action, map[string]any{"reason": "Reabrimos el parqueo"})
}

func (c closureCalls) list(query string) (int, []any) {
	c.e.t.Helper()
	rec := c.e.serve(jsonReq(http.MethodGet, "/v1/admin/lot/closures"+query, nil), c.admin.token)
	body := decodeBody(c.e.t, rec)
	rows, _ := body["data"].([]any)
	return rec.Code, rows
}

func lotStatus(t *testing.T, e *apiEnv, lotID int64) string {
	t.Helper()
	var s string
	if err := e.db.Super.QueryRow(t.Context(), `select status from lots where id = $1`, lotID).Scan(&s); err != nil {
		t.Fatal(err)
	}
	return s
}

func timeField(t *testing.T, m map[string]any, key string) time.Time {
	t.Helper()
	s, _ := m[key].(string)
	at, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		t.Fatalf("%s = %v: %v", key, m[key], err)
	}
	return at
}

func TestSchedule_FutureCancelsOverlapping(t *testing.T) {
	e := newFeeEnv(t)
	c := newClosureCalls(e.apiEnv)
	in1, _ := e.paid(arrival1502)                                                     // window 14:50-15:25
	in2, _ := e.paid("2026-12-01T16:02:00Z")                                          // window 15:50-16:25
	pend := e.reserve(testsupport.SeedDrivers(t, e.db, 1)[0], "2026-12-01T15:32:00Z") // unpaid
	out, _ := e.paid("2026-12-01T18:02:00Z")                                          // window 17:50-18:25

	start, end := rsvNow.Add(time.Hour), rsvNow.Add(3*time.Hour)
	code, body := c.schedule(start, end)
	if code != http.StatusCreated {
		t.Fatalf("schedule = %d %v, want 201", code, body)
	}
	data, _ := body["data"].(map[string]any)
	if data["cancelled_confirmed"] != 2.0 || data["cancelled_pending"] != 1.0 {
		t.Errorf("counts = %v, want 2 confirmed and 1 pending", data)
	}
	cl, _ := data["closure"].(map[string]any)
	if cl["state"] != "upcoming" || cl["reason"] != "Mantenimiento programado" || cl["cancelled_at"] != nil ||
		!timeField(t, cl, "starts_at").Equal(start) || !timeField(t, cl, "ends_at").Equal(end) {
		t.Errorf("closure = %v", cl)
	}
	if s := lotStatus(t, e.apiEnv, e.lotID); s != "open" {
		t.Errorf("lots.status = %s, want open before the closure starts", s)
	}
	for _, id := range []string{in1, in2, pend} {
		if got := e.status(id); got != "cancelled" {
			t.Errorf("%s = %s, want cancelled", id, got)
		}
	}
	if got := e.status(out); got != "confirmed" {
		t.Errorf("reservation after the closure = %s, want confirmed", got)
	}
	if n := e.count(`select count(*) from refunds where status = 'pending' and reason = 'facility_closed'`); n != 2 {
		t.Errorf("queued facility_closed refunds = %d, want 2", n)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "lot.closure_scheduled", cl["id"].(string))
	want := map[string]any{
		"closure_id": cl["id"], "starts_at": start.Format(time.RFC3339), "ends_at": end.Format(time.RFC3339),
		"cancelled_confirmed": 2.0, "cancelled_pending": 1.0,
	}
	if row.ActorKind != "admin" || row.Reason != "Mantenimiento programado" || !reflect.DeepEqual(row.After, want) {
		t.Errorf("audit = %+v, want after %v", row, want)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestSchedule_NowClosesLot(t *testing.T) {
	e := newExitEnv(t)
	c := newClosureCalls(e.apiEnv)
	entryBarrier := e.device(authz.DeviceEntryBarrier)
	uid := e.cardUID("EMP-007")
	card := e.openStay(entryBarrier, uid)
	if p := e.pass(entryBarrier, card); p.Result != "ack" {
		t.Fatalf("card entry pass = %+v", p)
	}
	var pub string
	if err := e.db.Super.QueryRow(t.Context(), `select public_id::text from lots where id = $1`, e.lotID).Scan(&pub); err != nil {
		t.Fatal(err)
	}
	_, before := e.occupancy()
	lotCh := e.listen("lot_changed")

	cl := c.scheduled(e.clk.Now(), time.Time{})
	if cl["state"] != "active" || cl["ends_at"] != nil {
		t.Errorf("closure = %v, want active and open-ended", cl)
	}
	if s := lotStatus(t, e.apiEnv, e.lotID); s != "closed" {
		t.Errorf("lots.status = %s, want closed", s)
	}
	_, after := e.occupancy()
	if after != before+1 {
		t.Errorf("version = %d, want %d", after, before+1)
	}
	if got := lotCh.drain(); len(got) != 1 {
		t.Errorf("lot_changed = %v, want one notification", got)
	}
	rec := e.serve(jsonReq(http.MethodGet, "/v1/lots/"+pub+"/availability", nil), "")
	if got := field(decodeBody(t, rec), "data.status"); got != "closed" {
		t.Errorf("availability status = %v, want closed", got)
	}
	wantDeny(t, e.ticketRequest(e.device(authz.DeviceDispenser)), "gate.lot_closed")
	// A car already inside can still leave.
	wantOpen(t, e.exitCred(gate.KindEmployeeCard, uid), card)
	if got := e.exitPass(card); got != (passData{Result: "ack"}) {
		t.Errorf("exit pass = %+v, want ack", got)
	}
	e.invariant()
}

func TestSchedule_StartsAtSlightlyPastIsNow(t *testing.T) {
	e := newLotEnv(t)
	c := newClosureCalls(e.apiEnv)
	now := e.clk.Now()
	cl := c.scheduled(now.Add(-30*time.Second), now.Add(time.Hour))
	if !timeField(t, cl, "starts_at").Equal(now) || cl["state"] != "active" {
		t.Errorf("closure = %v, want it to start at now %v", cl, now)
	}
	code, body := c.schedule(now.Add(-2*time.Minute), now.Add(3*time.Hour))
	if code != http.StatusUnprocessableEntity || errCode(body) != string(errcodes.LotClosureInvalid) ||
		field(body, "error.details.field") != "starts_at" {
		t.Errorf("2 min in the past = %d %v, want 422 lot.closure_invalid field starts_at", code, body)
	}
}

func TestSchedule_Errors(t *testing.T) {
	e := newLotEnv(t)
	c := newClosureCalls(e.apiEnv)
	now := e.clk.Now()
	for _, end := range []time.Time{now.Add(time.Hour), now.Add(30 * time.Minute)} {
		code, body := c.schedule(now.Add(time.Hour), end)
		if code != http.StatusUnprocessableEntity || errCode(body) != string(errcodes.LotClosureInvalid) ||
			field(body, "error.details.field") != "ends_at" {
			t.Errorf("end %v = %d %v, want 422 lot.closure_invalid field ends_at", end, code, body)
		}
	}
	c.scheduled(now.Add(time.Hour), now.Add(3*time.Hour))
	code, body := c.schedule(now.Add(2*time.Hour), time.Time{})
	if code != http.StatusConflict || errCode(body) != string(errcodes.LotClosureOverlaps) {
		t.Errorf("overlap = %d %v, want 409 lot.closure_overlaps", code, body)
	}
	// Touching ranges do not overlap.
	c.scheduled(now.Add(3*time.Hour), now.Add(4*time.Hour))

	start := now.Add(5 * time.Hour).Format(time.RFC3339)
	code, body = c.post(c.admin.token, "/v1/admin/lot/closures", map[string]any{"starts_at": start, "reason": " x "})
	if code != http.StatusUnprocessableEntity || errCode(body) != string(errcodes.AdminReasonRequired) {
		t.Errorf("short reason = %d %v, want 422 admin.reason_required", code, body)
	}
	code, body = c.post(c.admin.token, "/v1/admin/lot/closures", map[string]any{"starts_at": start})
	if code != http.StatusUnprocessableEntity || errCode(body) != string(errcodes.AdminReasonRequired) {
		t.Errorf("no reason = %d %v, want 422 admin.reason_required", code, body)
	}
	code, body = c.post(c.admin.token, "/v1/admin/lot/closures", map[string]any{"reason": "Mantenimiento"})
	if code != http.StatusUnprocessableEntity || errCode(body) != string(errcodes.ValidationFailed) {
		t.Errorf("no starts_at = %d %v, want 422 validation.failed", code, body)
	}
	driver := e.mint(userSpec{role: authz.RoleDriver, status: "active", legalOK: true})
	code, body = c.post(driver.token, "/v1/admin/lot/closures", map[string]any{"starts_at": start, "reason": "Mantenimiento"})
	if code != http.StatusForbidden {
		t.Errorf("driver = %d %v, want 403", code, body)
	}
	var n int
	if err := e.db.Super.QueryRow(t.Context(), `select count(*) from lot_closures`).Scan(&n); err != nil || n != 2 {
		t.Errorf("closures = %d, %v; want only the two accepted", n, err)
	}
}

func TestEndAndCancel(t *testing.T) {
	e := newFeeEnv(t)
	c := newClosureCalls(e.apiEnv)
	now := e.clk.Now()
	inWindow, _ := e.paid(arrival1502)
	active := c.scheduled(now.Add(-10*time.Second), now.Add(2*time.Hour)) // starts now
	upcoming := c.scheduled(now.Add(5*time.Hour), now.Add(6*time.Hour))
	e.clk.Advance(10 * time.Minute)

	code, body := c.act(upcoming["id"].(string), "end")
	if code != http.StatusConflict || errCode(body) != string(errcodes.LotClosureNotActive) || field(body, "error.details.state") != "upcoming" {
		t.Errorf("end upcoming = %d %v, want 409 not_active state upcoming", code, body)
	}
	code, body = c.act(active["id"].(string), "cancel")
	if code != http.StatusConflict || errCode(body) != string(errcodes.LotClosureNotUpcoming) || field(body, "error.details.state") != "active" {
		t.Errorf("cancel active = %d %v, want 409 not_upcoming state active", code, body)
	}
	for _, id := range []string{"0191a2b3-a1b2-7c3d-8e4f-5a6b7c8d9e0f", "not-a-uuid"} {
		code, body = c.act(id, "end")
		if code != http.StatusNotFound || errCode(body) != string(errcodes.LotClosureNotFound) {
			t.Errorf("end %s = %d %v, want 404 lot.closure_not_found", id, code, body)
		}
	}

	code, body = c.act(active["id"].(string), "end")
	if code != http.StatusOK {
		t.Fatalf("end active = %d %v", code, body)
	}
	ended, _ := body["data"].(map[string]any)
	if ended["state"] != "past" || !timeField(t, ended, "ends_at").Equal(e.clk.Now()) {
		t.Errorf("ended = %v, want past ending at %v", ended, e.clk.Now())
	}
	if n := e.count(`select count(*) from lot_closures where public_id = $1 and upper(period) = $2`, ended["id"], e.clk.Now()); n != 1 {
		t.Error("want the period upper bound at now")
	}
	if s := lotStatus(t, e.apiEnv, e.lotID); s != "open" {
		t.Errorf("lots.status = %s, want open", s)
	}
	testsupport.AssertAudited(t, e.db.Super, "lot.closure_ended", ended["id"].(string))

	code, body = c.act(upcoming["id"].(string), "cancel")
	if code != http.StatusOK {
		t.Fatalf("cancel upcoming = %d %v", code, body)
	}
	cancelled, _ := body["data"].(map[string]any)
	if cancelled["state"] != "cancelled" || !timeField(t, cancelled, "cancelled_at").Equal(e.clk.Now()) {
		t.Errorf("cancelled = %v", cancelled)
	}
	testsupport.AssertAudited(t, e.db.Super, "lot.closure_cancelled", cancelled["id"].(string))
	if got := e.status(inWindow); got != "cancelled" {
		t.Errorf("the reservation the closure cancelled = %s, want it to stay cancelled", got)
	}
}

// A closure ended at the instant it started would be an empty range: it is
// cancelled instead, and the lot reopens.
func TestEnd_AtStartCancels(t *testing.T) {
	e := newLotEnv(t)
	c := newClosureCalls(e.apiEnv)
	cl := c.scheduled(e.clk.Now(), time.Time{})
	code, body := c.act(cl["id"].(string), "end")
	if code != http.StatusOK {
		t.Fatalf("end = %d %v", code, body)
	}
	if got, _ := body["data"].(map[string]any); got["state"] != "cancelled" || got["cancelled_at"] == nil {
		t.Errorf("closure = %v, want cancelled", got)
	}
	if s := lotStatus(t, e.apiEnv, e.lotID); s != "open" {
		t.Errorf("lots.status = %s, want open", s)
	}
	testsupport.AssertAudited(t, e.db.Super, "lot.closure_ended", cl["id"].(string))
}

func TestList_States(t *testing.T) {
	e := newLotEnv(t)
	c := newClosureCalls(e.apiEnv)
	now := e.clk.Now()
	ended := c.scheduled(now, time.Time{})
	e.clk.Advance(time.Minute)
	if code, body := c.act(ended["id"].(string), "end"); code != http.StatusOK {
		t.Fatalf("end = %d %v", code, body)
	}
	cancelled := c.scheduled(now.Add(10*time.Hour), now.Add(11*time.Hour))
	if code, body := c.act(cancelled["id"].(string), "cancel"); code != http.StatusOK {
		t.Fatalf("cancel = %d %v", code, body)
	}
	active := c.scheduled(e.clk.Now(), now.Add(2*time.Hour))
	upcoming := c.scheduled(now.Add(3*time.Hour), now.Add(4*time.Hour))

	ids := func(rows []any) []any {
		out := []any{}
		for _, r := range rows {
			out = append(out, r.(map[string]any)["id"])
		}
		return out
	}
	for state, want := range map[string][]any{
		"upcoming": {upcoming["id"]},
		"active":   {active["id"]},
		"past":     {cancelled["id"], ended["id"]}, // by start, newest first
		"":         {cancelled["id"], upcoming["id"], active["id"], ended["id"]},
	} {
		code, rows := c.list("?state=" + state)
		if code != http.StatusOK || !reflect.DeepEqual(ids(rows), want) {
			t.Errorf("state %q = %d %v, want %v", state, code, ids(rows), want)
		}
	}
	code, rows := c.list("?limit=1")
	if code != http.StatusOK || !reflect.DeepEqual(ids(rows), []any{cancelled["id"]}) {
		t.Errorf("limit 1 = %d %v", code, ids(rows))
	}
	rec := e.serve(jsonReq(http.MethodGet, "/v1/admin/lot/closures?limit=2", nil), c.admin.token)
	next, _ := field(decodeBody(t, rec), "meta.page.next_cursor").(string)
	if code, rows := c.list("?limit=2&cursor=" + next); code != http.StatusOK ||
		!reflect.DeepEqual(ids(rows), []any{active["id"], ended["id"]}) {
		t.Errorf("second page = %d %v", code, ids(rows))
	}

	rec = e.serve(jsonReq(http.MethodGet, "/v1/admin/lot/closures?state=soon", nil), c.admin.token)
	body := decodeBody(t, rec)
	fields, _ := field(body, "error.details.fields").([]any)
	if rec.Code != http.StatusUnprocessableEntity || len(fields) != 1 || fields[0].(map[string]any)["rule"] != "oneof" {
		t.Errorf("bad state = %d %v, want 422 oneof", rec.Code, body)
	}
	rec = e.serve(jsonReq(http.MethodGet, "/v1/admin/lot/closures?limit=101", nil), c.admin.token)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("limit 101 = %d, want 422", rec.Code)
	}

	// The admin lot names the active and the next closure.
	lot := e.serve(jsonReq(http.MethodGet, "/v1/admin/lot", nil), c.admin.token)
	lb := decodeBody(t, lot)
	if field(lb, "data.active_closure.id") != active["id"] || field(lb, "data.next_closure.id") != upcoming["id"] {
		t.Errorf("admin lot closures = %v / %v", field(lb, "data.active_closure"), field(lb, "data.next_closure"))
	}
}
