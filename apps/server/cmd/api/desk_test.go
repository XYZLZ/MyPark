package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const deskReason = "Cliente sin reserva en el mostrador"

var deskZone = time.FixedZone("America/Santo_Domingo", -4*60*60)

// admit calls POST /v1/admin/desk/tickets as the admin.
func (a stayAdmin) admit(body map[string]any) (int, map[string]any) {
	a.e.t.Helper()
	return a.do(http.MethodPost, "/v1/admin/desk/tickets", body)
}

func deskBody(extra map[string]any) map[string]any {
	b := map[string]any{"plate": "a-123456", "delivery": "print", "reason": deskReason}
	for k, v := range extra {
		b[k] = v
	}
	return b
}

// groupedCode is the ticket code the way the driver reads it.
func groupedCode(code string) string {
	return code[0:4] + "-" + code[4:8] + "-" + code[8:12] + "-" + code[12:16]
}

func TestDeskAdmit_EmailDelivery(t *testing.T) {
	e := newDeviceEnv(t)
	a := newStayAdmin(e.apiEnv)
	occupied, version := e.occupancy()
	lotCh := e.listen("lot_changed")

	code, body := a.admit(deskBody(map[string]any{"delivery": "email", "email": "Walkin@Example.com", "locale": "en"}))
	if code != http.StatusCreated {
		t.Fatalf("admit = %d %v, want 201", code, body)
	}
	ticket, _ := field(body, "data.ticket_code").(string)
	if len(ticket) != 16 || strings.Trim(ticket, "0123456789ABCDEFGHJKMNPQRSTVWXYZ") != "" {
		t.Fatalf("ticket_code = %q, want 16 Crockford characters", ticket)
	}
	stayID, _ := field(body, "data.stay.id").(string)
	for path, want := range map[string]any{
		"data.stay.status": "active", "data.stay.credential_kind": "ticket", "data.stay.plate_display": "a-123456",
		"data.stay.lost_ticket": false, "data.stay.reservation_id": nil,
	} {
		if got := field(body, path); got != want {
			t.Errorf("%s = %v, want %v", path, got, want)
		}
	}
	if got, _ := field(body, "data.stay.entered_at").(string); got == "" {
		t.Errorf("data.stay.entered_at is empty, want now")
	}

	var (
		status, channel, plate string
		enteredAt, acceptedAt  time.Time
		issuedBy               int64
		hash                   []byte
	)
	if err := e.db.Super.QueryRow(t.Context(),
		`select status, issued_channel, plate_display, entered_at, accepted_at, issued_by, ticket_code_hash
		 from stays where public_id = $1`, stayID).Scan(&status, &channel, &plate, &enteredAt, &acceptedAt, &issuedBy, &hash); err != nil {
		t.Fatalf("stay: %v", err)
	}
	wantHash := sha256.Sum256([]byte(ticket))
	if status != "active" || channel != "desk" || plate != "a-123456" || !enteredAt.Equal(e.clk.Now()) ||
		!acceptedAt.Equal(e.clk.Now()) || issuedBy != a.p.userID || string(hash) != string(wantHash[:]) {
		t.Errorf("stay = %s %s %q entered %v accepted %v by %d, want active desk a-123456 at now by the admin with the code hash",
			status, channel, plate, enteredAt, acceptedAt, issuedBy)
	}
	if o, v := e.occupancy(); o != occupied+1 || v != version+1 {
		t.Errorf("occupancy = %d v%d, want %d v%d", o, v, occupied+1, version+1)
	}
	if got, want := lotCh.drain(), []string{fmt.Sprintf("%d:%d", e.lotID, version+1)}; !reflect.DeepEqual(got, want) {
		t.Errorf("lot_changed = %v, want %v", got, want)
	}

	var (
		template, locale, to, dedupe string
		payload                      map[string]string
		raw                          []byte
	)
	if err := e.db.Super.QueryRow(t.Context(),
		`select template, locale, to_address, dedupe_key, payload from outbox_messages where template = 'desk_ticket'`).
		Scan(&template, &locale, &to, &dedupe, &raw); err != nil {
		t.Fatalf("outbox: %v", err)
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatal(err)
	}
	wantEntered := e.clk.Now().In(deskZone).Format("2006-01-02 15:04")
	if locale != "en" || to != "walkin@example.com" || dedupe != "desk_ticket:"+stayID ||
		payload["code"] != groupedCode(ticket) || payload["plate_display"] != "a-123456" || payload["entered_at"] != wantEntered {
		t.Errorf("outbox = %s %s to %s key %s payload %v, want desk_ticket en walkin@example.com key desk_ticket:%s code %s entered %s",
			template, locale, to, dedupe, payload, stayID, groupedCode(ticket), wantEntered)
	}

	row := testsupport.AssertAudited(t, e.db.Super, "stay.desk_admitted", stayID)
	if row.ActorKind != "admin" || row.ActorUserID == nil || *row.ActorUserID != a.p.userID || row.Reason != deskReason ||
		row.Before != nil || !reflect.DeepEqual(row.After, map[string]any{"channel": "desk", "delivery": "email"}) {
		t.Errorf("audit = %+v, want admin, the reason, after {channel desk, delivery email}", row)
	}
	// Neither the walk-in's email nor the code lands on the stay row or in the audit trail.
	if n := e.count(`select count(*) from stays where to_jsonb(stays)::text ~* '@example|walkin'`); n != 0 {
		t.Errorf("stays rows holding the email = %d, want 0", n)
	}
	if n := e.count(`select count(*) from audit_log
		where coalesce(before::text, '') || coalesce(after::text, '') || coalesce(reason, '') ~* '@example|walkin|a-123456|a123456'
		   or coalesce(before::text, '') || coalesce(after::text, '') || coalesce(reason, '') like '%' || $1 || '%'`, ticket); n != 0 {
		t.Errorf("audit rows holding the email, plate or code = %d, want 0", n)
	}
	e.invariant()
}

func TestDeskAdmit_PrintIgnoresEmail(t *testing.T) {
	e := newDeviceEnv(t)
	a := newStayAdmin(e.apiEnv)
	code, body := a.admit(deskBody(map[string]any{"delivery": "print", "email": "walkin@example.com"}))
	if code != http.StatusCreated {
		t.Fatalf("admit = %d %v, want 201", code, body)
	}
	if n := e.count(`select count(*) from outbox_messages`); n != 0 {
		t.Errorf("outbox rows = %d, want none for print", n)
	}
	if n := e.count(`select count(*) from stays where to_jsonb(stays)::text ~* 'walkin'`); n != 0 {
		t.Errorf("stays rows holding the email = %d, want 0", n)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "stay.desk_admitted", field(body, "data.stay.id").(string))
	if !reflect.DeepEqual(row.After, map[string]any{"channel": "desk", "delivery": "print"}) {
		t.Errorf("audit after = %v, want print", row.After)
	}
	e.invariant()
}

// The desk stay is already inside, so the pay station prices it from entered_at
// and the exit barrier lets the car out once it is paid.
func TestDeskAdmit_PaysAndExitsAtPayStation(t *testing.T) {
	e := newExitEnv(t)
	a := newStayAdmin(e.apiEnv)
	code, body := a.admit(deskBody(nil))
	if code != http.StatusCreated {
		t.Fatalf("admit = %d %v, want 201", code, body)
	}
	e.ticketCode = field(body, "data.ticket_code").(string)
	e.stayID = uuid.MustParse(field(body, "data.stay.id").(string))

	e.at(time.Hour + time.Second)
	got := e.scan(gate.KindTicket, groupedCode(e.ticketCode)) // typed in groups, as printed
	if got.Result != "ack" || got.StayID == nil || *got.StayID != e.stayID || got.Status != "active" || got.amount() != 7500 {
		t.Fatalf("scan = %+v, want ack active 7500 for the desk stay", got)
	}
	if got := e.cash(7500); got.Result != "ack" {
		t.Fatalf("cash = %+v, want ack", got)
	}
	e.at(time.Hour + 5*time.Minute)
	wantOpen(t, e.exitCred(gate.KindTicket, e.ticketCode), e.stayID)
	e.at(time.Hour + 6*time.Minute)
	if got := e.exitPass(e.stayID); got != (passData{Result: "ack"}) {
		t.Fatalf("exit pass = %+v, want ack", got)
	}
	if r := e.exitRow(e.stayID); r.Status != "exited" || r.ExitedAt == nil {
		t.Errorf("stay = %+v, want exited", r)
	}
	e.invariant()
}

func TestDeskAdmit_LotFullAndClosed(t *testing.T) {
	e := newDeviceEnv(t)
	a := newStayAdmin(e.apiEnv)
	testsupport.FillLot(t, e.db, e.lotID, 280, e.clk.Now())
	code, body := a.admit(deskBody(nil))
	if code != http.StatusConflict || errCode(body) != "gate.lot_full" {
		t.Fatalf("full lot: %d %v, want 409 gate.lot_full", code, body)
	}
	if n := e.count(`select count(*) from stays where issued_channel = 'desk'`); n != 0 {
		t.Errorf("desk stays = %d, want none", n)
	}
	if o, _ := e.occupancy(); o != 280 {
		t.Errorf("occupied = %d, want 280 unchanged", o)
	}
	if n := e.count(`select count(*) from audit_log where action = 'stay.desk_admitted'`); n != 0 {
		t.Errorf("audit rows = %d, want none for a refusal", n)
	}

	testsupport.FillLot(t, e.db, e.lotID, 0, e.clk.Now())
	if _, err := e.db.Super.Exec(t.Context(), `update lots set status = 'closed' where id = $1`, e.lotID); err != nil {
		t.Fatal(err)
	}
	code, body = a.admit(deskBody(nil))
	if code != http.StatusConflict || errCode(body) != "gate.lot_closed" {
		t.Fatalf("closed lot: %d %v, want 409 gate.lot_closed", code, body)
	}
	if n := e.count(`select count(*) from stays where issued_channel = 'desk'`); n != 0 {
		t.Errorf("desk stays = %d, want none", n)
	}
}

func TestDeskAdmit_Validation(t *testing.T) {
	e := newDeviceEnv(t)
	a := newStayAdmin(e.apiEnv)
	tests := []struct {
		name        string
		body        map[string]any
		status      int
		code        string
		field, rule string
	}{
		{"email delivery without email", deskBody(map[string]any{"delivery": "email"}), 422, "validation.failed", "email", "required"},
		{"email delivery with a bad email", deskBody(map[string]any{"delivery": "email", "email": "nope"}), 422, "validation.failed", "email", "email"},
		{"bad plate", deskBody(map[string]any{"plate": "A!"}), 422, "validation.failed", "plate", "plate"},
		{"bad delivery", deskBody(map[string]any{"delivery": "fax"}), 422, "validation.failed", "delivery", "oneof"},
		{"bad locale", deskBody(map[string]any{"locale": "fr"}), 422, "validation.failed", "locale", "oneof"},
		{"reason missing", map[string]any{"plate": "A123456", "delivery": "print"}, 422, "admin.reason_required", "", ""},
		{"reason first", deskBody(map[string]any{"reason": "no", "plate": "A!"}), 422, "admin.reason_required", "", ""},
		{"unknown field", deskBody(map[string]any{"vehicle_id": "x"}), 422, "validation.failed", "", ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			code, body := a.admit(tc.body)
			if code != tc.status || (tc.code != "" && errCode(body) != tc.code) {
				t.Fatalf("admit = %d %v, want %d %s", code, body, tc.status, tc.code)
			}
			if tc.field != "" {
				if f, r := fieldRule(body); f != tc.field || r != tc.rule {
					t.Errorf("field %s rule %s, want %s %s (%v)", f, r, tc.field, tc.rule, body)
				}
			}
		})
	}
	if n := e.count(`select count(*) from stays`); n != 0 {
		t.Errorf("stays = %d, want none after every refusal", n)
	}
	if n := e.count(`select count(*) from outbox_messages`); n != 0 {
		t.Errorf("outbox rows = %d, want none", n)
	}
}

func TestAdminStays_ShowsDeskPlate(t *testing.T) {
	e := newDeviceEnv(t)
	a := newStayAdmin(e.apiEnv)
	code, body := a.admit(deskBody(nil))
	if code != http.StatusCreated {
		t.Fatalf("admit = %d %v", code, body)
	}
	id := field(body, "data.stay.id").(string)
	code, list := a.do(http.MethodGet, "/v1/admin/stays?credential=ticket", nil)
	if code != http.StatusOK {
		t.Fatalf("list = %d %v", code, list)
	}
	rows, _ := list["data"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["id"] != id || rows[0].(map[string]any)["plate_display"] != "a-123456" {
		t.Fatalf("list rows = %v, want the desk stay with plate_display a-123456", rows)
	}
	code, detail := a.do(http.MethodGet, "/v1/admin/stays/"+id, nil)
	if code != http.StatusOK || field(detail, "data.plate_display") != "a-123456" {
		t.Errorf("detail = %d %v, want plate_display a-123456", code, detail)
	}
}
