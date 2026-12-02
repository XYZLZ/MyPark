package main

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const (
	scenarioExcuse    = "Fila en la entrada"
	scenarioDeskWhy   = "Kiosco fuera de servicio"
	scenarioPassWhy   = "Parqueo lleno, se envia al conductor al norte"
	scenarioWalkEmail = "walkin@example.com"
	scenarioAttEmail  = "nora@example.com"
)

// outboxPayload reads the payload of the one outbox row with the dedupe key.
func (e *qrEnv) outboxPayload(template, key string) map[string]string {
	e.t.Helper()
	var raw []byte
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select payload from outbox_messages where template = $1 and dedupe_key = $2`, template, key).Scan(&raw); err != nil {
		e.t.Fatalf("outbox %s %s: %v", template, key, err)
	}
	var p map[string]string
	if err := json.Unmarshal(raw, &p); err != nil {
		e.t.Fatal(err)
	}
	return p
}

// wantAudit checks there is exactly one audit row of the action and returns it.
func (e *qrEnv) wantAudit(action, entityID string) testsupport.AuditRow {
	e.t.Helper()
	if n := e.count(`select count(*) from audit_log where action = $1`, action); n != 1 {
		e.t.Fatalf("audit rows %s = %d, want 1", action, n)
	}
	return testsupport.AssertAudited(e.t, e.db.Super, action, entityID)
}

// TestScenario_StaffDesk is the slice's exit criterion, through the production
// router and the real no-show job: a late driver is excused and admitted with
// the same QR; a walk-in is admitted at the desk, pays with the emailed ticket
// and leaves; a pass is issued, checked in and checked out at an overflow place.
func TestScenario_StaffDesk(t *testing.T) {
	e := newQREnv(t)
	dev := e.dev
	d := testsupport.SeedDrivers(t, e.db, 1)[0]

	// Part A: a late driver is excused and admitted with the same QR.
	// The driver books and pays, and reads the QR before the window.
	rsvID, qr := e.missed(d, true, missedNow) // clock: no-show job at 10:26, now 10:31:20 lot time
	if st := e.status(rsvID); st != "expired_no_show" {
		t.Fatalf("status after the job = %s, want expired_no_show", st)
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'reservation_no_show' and dedupe_key like '%' || $1`, rsvID); n != 1 {
		t.Fatalf("reservation_no_show emails = %d, want 1", n)
	}
	// The QR is dead while the reservation is expired.
	if got := e.present(qr); got.Result != "deny" {
		t.Fatalf("QR of an expired reservation = %+v, want deny", got)
	}

	admin := newAdminRsvCalls(e.feeEnv)
	before := admin.detail(rsvID)
	if got := field(before, "data.reopenable_until"); got == nil {
		t.Fatalf("reopenable_until before the excuse = nil, want the arrival + 2h limit (%v)", before["data"])
	}
	code, body := admin.reopenBody(rsvID, map[string]any{"reason": scenarioExcuse})
	if code != http.StatusCreated {
		t.Fatalf("arrival exception = %d %v, want 201", code, body)
	}
	after := admin.detail(rsvID)
	if field(after, "data.reopenable_until") != nil || field(after, "data.arrival_exception.reason") != scenarioExcuse {
		t.Errorf("admin detail after = %v, want reopenable_until null and the exception with its reason", after["data"])
	}
	tok := e.token(d)
	rec := e.serve(jsonReq(http.MethodGet, "/v1/reservations/"+rsvID, nil), tok)
	own := decodeBody(t, rec)
	if rec.Code != http.StatusOK || field(own, "data.status") != "confirmed" ||
		field(own, "data.hold_window.starts_at") != "2026-12-01T14:30:00Z" || field(own, "data.hold_window.ends_at") != "2026-12-01T14:50:00Z" {
		t.Fatalf("driver view = %d %v, want confirmed with the window 14:30 to 14:50 UTC", rec.Code, own["data"])
	}
	if sp := field(own, "data.space.code"); sp == nil || sp == "" {
		t.Errorf("driver view space = %v, want a space", sp)
	}
	if got := e.outboxPayload("reservation_reopened", "reservation_reopened:"+rsvID)["window_end"]; got != "10:50" {
		t.Errorf("reopen email window_end = %q, want 10:50 (lot time)", got)
	}
	row := e.wantAudit("reservation.arrival_exception", rsvID)
	if row.ActorKind != "admin" || row.Reason != scenarioExcuse || row.Before["status"] != "expired_no_show" || row.After["status"] != "confirmed" {
		t.Errorf("reopen audit = %+v", row)
	}
	e.invariants()
	// The same QR now opens the entry gate.
	wantQROpen(t, e.present(qr))
	if st := e.status(rsvID); st != "checked_in" {
		t.Errorf("status after the gate = %s, want checked_in", st)
	}
	e.invariants()

	// Part B: a walk-in is admitted at the desk and pays with the emailed ticket.
	e.clk.Set(missedNow.Add(10 * time.Minute))
	staff := newStayAdmin(e.apiEnv)
	code, body = staff.admit(deskBody(map[string]any{
		"plate": "A123456", "delivery": "email", "email": scenarioWalkEmail, "locale": "es-DO", "reason": scenarioDeskWhy,
	}))
	if code != http.StatusCreated {
		t.Fatalf("desk admit = %d %v, want 201", code, body)
	}
	ticket := field(body, "data.ticket_code").(string)
	stayID := uuid.MustParse(field(body, "data.stay.id").(string))
	mail := e.outboxPayload("desk_ticket", "desk_ticket:"+stayID.String())
	if mail["code"] != groupedCode(ticket) || mail["plate_display"] != "A123456" {
		t.Errorf("desk_ticket email = %v, want code %s for A123456", mail, groupedCode(ticket))
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'desk_ticket' and to_address = $1`, scenarioWalkEmail); n != 1 {
		t.Errorf("desk_ticket emails to the walk-in = %d, want 1", n)
	}
	row = e.wantAudit("stay.desk_admitted", stayID.String())
	if row.ActorKind != "admin" || row.Reason != scenarioDeskWhy {
		t.Errorf("desk audit = %+v", row)
	}
	e.invariants()

	// The driver reads the code from the email at the pay station an hour later.
	e.clk.Set(missedNow.Add(10*time.Minute + time.Hour + time.Second))
	ps := dev.device(authz.DevicePayStation)
	exit := dev.device(authz.DeviceExitBarrier)
	scan := payOf(t, dev.send(ps, dev.eventBody(uuid.New(), "paystation.scan",
		map[string]any{"credential": map[string]any{"kind": gate.KindTicket, "value": mail["code"]}})))
	if scan.Result != "ack" || scan.StayID == nil || *scan.StayID != stayID || scan.Status != "active" || scan.amount() <= 0 {
		t.Fatalf("pay station scan = %+v, want ack active with an amount for the desk stay", scan)
	}
	cash := payOf(t, dev.send(ps, dev.eventBody(uuid.New(), "paystation.cash_paid",
		map[string]any{"stay_id": stayID, "amount_cents": scan.amount()})))
	if cash.Result != "ack" {
		t.Fatalf("cash = %+v, want ack", cash)
	}
	e.clk.Set(e.clk.Now().Add(5 * time.Minute))
	opened := payOf(t, dev.send(exit, dev.eventBody(uuid.New(), "exit.credential_presented",
		map[string]any{"credential": map[string]any{"kind": gate.KindTicket, "value": ticket}})))
	wantOpen(t, opened, stayID)
	if got := passOf(t, dev.send(exit, dev.passBody(gate.DirectionExit, stayID))); got != (passData{Result: "ack"}) {
		t.Fatalf("exit pass = %+v, want ack", got)
	}
	var stayStatus string
	if err := e.db.Super.QueryRow(t.Context(), `select status from stays where public_id = $1`, stayID).Scan(&stayStatus); err != nil || stayStatus != "exited" {
		t.Errorf("desk stay = %q (%v), want exited", stayStatus, err)
	}
	e.invariants()

	// Part C: a pass is issued, checked in and checked out at an overflow place.
	admin2 := newPassAdmin(dev) // minted after the last clock move
	place := admin2.place("Parqueo Norte", 5, nil)
	placeID := place["id"].(string)
	code, body = admin2.do(http.MethodPost, attendantsPath(placeID), inviteBody(scenarioAttEmail))
	if code != http.StatusCreated {
		t.Fatalf("invite attendant = %d %v, want 201", code, body)
	}
	var invite string
	if err := e.db.Super.QueryRow(t.Context(), `select payload->>'code' from outbox_messages
		where template = 'attendant_invite' and to_address = $1`, scenarioAttEmail).Scan(&invite); err != nil {
		t.Fatalf("invite code: %v", err)
	}
	rec = e.serve(jsonReq(http.MethodPost, acceptPath, map[string]any{"email": scenarioAttEmail, "code": invite, "password": attendantPW}), "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("accept = %d %s, want 204", rec.Code, rec.Body)
	}
	rec = e.serve(jsonReq(http.MethodPost, "/v1/auth/login",
		map[string]any{"email": scenarioAttEmail, "password": attendantPW, "client_kind": "web"}), "")
	if rec.Code != http.StatusOK {
		t.Fatalf("attendant login = %d %s, want 200", rec.Code, rec.Body)
	}
	attTok, _ := field(decodeBody(t, rec), "data.access_token").(string)
	att := func(method, path string, body any) (int, map[string]any) {
		t.Helper()
		r := e.serve(jsonReq(method, path, body), attTok)
		return r.Code, decodeBody(t, r)
	}

	code, body = admin2.issue(passBody(placeID, map[string]any{
		"plate": "B-777", "delivery": "email", "email": scenarioWalkEmail, "locale": "es-DO", "reason": scenarioPassWhy,
	}))
	if code != http.StatusCreated {
		t.Fatalf("issue pass = %d %v, want 201", code, body)
	}
	passID := field(body, "data.pass.id").(string)
	passCode := field(body, "data.pass_code").(string)
	pm := e.outboxPayload("overflow_pass", "overflow_pass:"+passID)
	if pm["qr_token"] != "MPPASS:"+passCode || pm["code"] != groupedCode(passCode) || pm["place_map_url"] != place["map_url"] ||
		pm["place_map_url"] == "" || pm["place_name"] != "Parqueo Norte" {
		t.Errorf("overflow_pass email = %v, want the MPPASS: token, grouped code and the place map link", pm)
	}

	code, body = att(http.MethodPost, attendantScanPath, map[string]any{"code": pm["qr_token"]})
	if code != http.StatusOK || field(body, "data.outcome") != "ok" || field(body, "data.next_action") != "check_in" ||
		field(body, "data.pass.id") != passID {
		t.Fatalf("scan = %d %v, want ok with next_action check_in for the pass", code, body)
	}
	if code, body = att(http.MethodPost, checkInPath(passID), nil); code != http.StatusOK || field(body, "data.status") != "inside" {
		t.Fatalf("check-in = %d %v, want inside", code, body)
	}
	if code, body = att(http.MethodGet, attendantMePath, nil); code != http.StatusOK || field(body, "data.place.inside") != float64(1) {
		t.Fatalf("me after check-in = %d %v, want inside 1", code, body)
	}
	if code, body = att(http.MethodPost, checkOutPath(passID), nil); code != http.StatusOK || field(body, "data.status") != "exited" {
		t.Fatalf("check-out = %d %v, want exited", code, body)
	}
	if code, body = att(http.MethodGet, attendantMePath, nil); code != http.StatusOK || field(body, "data.place.inside") != float64(0) {
		t.Fatalf("me after check-out = %d %v, want inside 0", code, body)
	}

	// The desk history lists the walk-in's ticket and the pass.
	code, body = admin2.history("")
	if code != http.StatusOK {
		t.Fatalf("history = %d %v", code, body)
	}
	got := entryIDs(body)
	if !slices.Contains(got, stayID.String()) || !slices.Contains(got, passID) || len(got) != 2 {
		t.Errorf("history = %v, want the ticket %s and the pass %s", got, stayID, passID)
	}

	// One audit row per staff step, each with its actor and reason.
	row = e.wantAudit("overflow_pass.issued", passID)
	if row.ActorKind != "admin" || row.Reason != scenarioPassWhy {
		t.Errorf("issue audit = %+v", row)
	}
	for _, action := range []string{"overflow_pass.checked_in", "overflow_pass.checked_out"} {
		if row := e.wantAudit(action, passID); row.ActorKind != "user" || row.ActorUserID == nil {
			t.Errorf("%s audit = %+v, want the attendant as actor", action, row)
		}
	}
	for _, action := range []string{"attendant.invited", "attendant.invitation_accepted", "overflow_pass.scanned"} {
		if n := e.count(`select count(*) from audit_log where action = $1`, action); n != 1 {
			t.Errorf("audit rows %s = %d, want 1", action, n)
		}
	}
	if n := e.count(`select count(*) from audit_log where reason = $1`, scenarioExcuse); n != 1 {
		t.Errorf("audit rows with the excuse reason = %d, want 1", n)
	}
	e.invariants()
}
