package main

import (
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const staysReason = "Cierre manual del turno"

// stayAdmin calls the admin stay endpoints as a freshly minted admin. Mint it
// after the last clock move, so its token is live.
type stayAdmin struct {
	e *apiEnv
	p principal
}

func newStayAdmin(e *apiEnv) stayAdmin {
	return stayAdmin{e: e, p: e.mint(userSpec{role: authz.RoleAdmin, status: "active"})}
}

func (a stayAdmin) do(method, path string, body any) (int, map[string]any) {
	a.e.t.Helper()
	rec := a.e.serve(jsonReq(method, path, body), a.p.token)
	return rec.Code, decodeBody(a.e.t, rec)
}

func (a stayAdmin) forceClose(id string) (int, map[string]any) {
	a.e.t.Helper()
	return a.do(http.MethodPost, "/v1/admin/stays/"+id+"/force-close", map[string]any{"reason": staysReason})
}

func (a stayAdmin) lost(id string) (int, map[string]any) {
	a.e.t.Helper()
	return a.do(http.MethodPost, "/v1/admin/stays/"+id+"/lost-ticket", map[string]any{"reason": staysReason})
}

func (a stayAdmin) list(query string) []string {
	a.e.t.Helper()
	code, body := a.do(http.MethodGet, "/v1/admin/stays"+query, nil)
	if code != http.StatusOK {
		a.e.t.Fatalf("list %s = %d %v, want 200", query, code, body)
	}
	return ids(body)
}

func wantStayConflict(t *testing.T, code int, body map[string]any, errCodeWant, status string) {
	t.Helper()
	if code != http.StatusConflict || errCode(body) != errCodeWant {
		t.Fatalf("got %d %v, want 409 %s", code, body, errCodeWant)
	}
	if status != "" && field(body, "error.details.status") != status {
		t.Errorf("details.status = %v, want %s", field(body, "error.details.status"), status)
	}
}

func TestForceClose_ActiveUnpaid(t *testing.T) {
	e := newExitEnv(t)
	e.at(3 * time.Hour)
	fee := e.scan(gate.KindTicket, e.ticketCode).amount()
	if fee <= 0 {
		t.Fatalf("fee for 3h = %d, want > 0", fee)
	}
	occupied, version := e.occupancy()
	lotCh := e.listen("lot_changed")
	a := newStayAdmin(e.apiEnv)

	code, body := a.forceClose(e.stayID.String())
	if code != http.StatusOK {
		t.Fatalf("force-close = %d %v, want 200", code, body)
	}
	for path, want := range map[string]any{
		"data.id": e.stayID.String(), "data.status": "exited", "data.closed_by_admin": true,
		"data.paid_at": nil, "data.amount_due_cents": nil,
	} {
		if got := field(body, path); got != want {
			t.Errorf("%s = %v, want %v", path, got, want)
		}
	}
	var paidAt, exitedAt *time.Time
	var closed bool
	if err := e.db.Super.QueryRow(t.Context(),
		`select paid_at, exited_at, closed_by_admin from stays where public_id = $1`, e.stayID).
		Scan(&paidAt, &exitedAt, &closed); err != nil {
		t.Fatal(err)
	}
	if paidAt != nil || exitedAt == nil || !exitedAt.Equal(e.clk.Now()) || !closed {
		t.Errorf("stay paid_at %v exited_at %v closed %v, want no paid_at, exited at now, closed", paidAt, exitedAt, closed)
	}
	if n := e.payments(); n != 0 {
		t.Errorf("payments = %d, want none", n)
	}
	if o, v := e.occupancy(); o != occupied-1 || v != version+1 {
		t.Errorf("occupancy = %d v%d, want %d v%d", o, v, occupied-1, version+1)
	}
	if got, want := lotCh.drain(), []string{fmt.Sprintf("%d:%d", e.lotID, version+1)}; !reflect.DeepEqual(got, want) {
		t.Errorf("lot_changed = %v, want %v", got, want)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "stay.force_closed", e.stayID.String())
	wantAfter := map[string]any{"status": "exited", "uncollected_cents": float64(fee)}
	if row.ActorKind != "admin" || row.ActorUserID == nil || *row.ActorUserID != a.p.userID || row.Reason != staysReason ||
		!reflect.DeepEqual(row.Before, map[string]any{"status": "active"}) || !reflect.DeepEqual(row.After, wantAfter) {
		t.Errorf("audit = %+v, want before active, after %v", row, wantAfter)
	}
	if n := e.count(`select count(*) from audit_log where action = 'stay.viewed'`); n != 0 {
		t.Errorf("stay.viewed rows = %d, want none (F13)", n)
	}
	e.invariant()
}

func TestForceClose_FreesEmployeeCard(t *testing.T) {
	e := newExitEnv(t)
	barrier := e.device(authz.DeviceEntryBarrier)
	uid := e.cardUID("EMP-007")
	card := e.openStay(barrier, uid)
	if p := e.pass(barrier, card); p.Result != "ack" {
		t.Fatalf("card pass = %+v", p)
	}
	if code, body := newStayAdmin(e.apiEnv).forceClose(card.String()); code != http.StatusOK {
		t.Fatalf("force-close = %d %v", code, body)
	}
	e.openStay(barrier, uid) // fails unless the card is accepted again
	e.invariant()
}

func TestForceClose_ReservationStayCompletes(t *testing.T) {
	e := newQREnv(t)
	s := e.inside()
	if code, body := newStayAdmin(e.apiEnv).forceClose(s.stay.String()); code != http.StatusOK {
		t.Fatalf("force-close = %d %v", code, body)
	}
	if got := e.status(s.id); got != "completed" {
		t.Errorf("reservation = %s, want completed", got)
	}
	e.invariants()
}

func TestForceClose_InvalidStates(t *testing.T) {
	e := newExitEnv(t)
	dispenser := e.device(authz.DeviceDispenser)
	voided := e.openStay(dispenser, "")
	e.voidStale()
	pending := e.openStay(dispenser, "")
	a := newStayAdmin(e.apiEnv)
	if code, body := a.forceClose(e.stayID.String()); code != http.StatusOK {
		t.Fatalf("force-close = %d %v", code, body)
	}
	occupied, version := e.occupancy()
	for status, id := range map[string]uuid.UUID{"entry_pending": pending, "exited": e.stayID, "voided": voided} {
		t.Run(status, func(t *testing.T) {
			code, body := a.forceClose(id.String())
			wantStayConflict(t, code, body, "stay.not_closable", status)
			if got := e.stay(id).Status; got != status {
				t.Errorf("stay = %s, want %s", got, status)
			}
		})
	}
	if o, v := e.occupancy(); o != occupied || v != version {
		t.Errorf("occupancy = %d v%d, want unchanged %d v%d", o, v, occupied, version)
	}
	if n := e.count(`select count(*) from audit_log where action = 'stay.force_closed'`); n != 1 {
		t.Errorf("force_closed rows = %d, want only the first close", n)
	}
	e.invariant()
}

func TestMarkLost_ReturnsNewCodeOnce(t *testing.T) {
	e := newExitEnv(t)
	e.payAt(90*time.Minute, 7500)
	e.at(100 * time.Minute)
	a := newStayAdmin(e.apiEnv)

	code, body := a.lost(e.stayID.String())
	if code != http.StatusOK {
		t.Fatalf("lost = %d %v, want 200", code, body)
	}
	newCode, _ := field(body, "data.ticket_code").(string)
	if len(newCode) != 16 || newCode == e.ticketCode {
		t.Fatalf("ticket_code = %q, want a new 16-character code", newCode)
	}
	for path, want := range map[string]any{
		"data.stay.id": e.stayID.String(), "data.stay.status": "active", "data.stay.lost_ticket": true,
		"data.stay.amount_due_cents": float64(42500),
	} {
		if got := field(body, path); got != want {
			t.Errorf("%s = %v, want %v", path, got, want)
		}
	}
	if s := e.payStay(); s.Status != "active" || !s.LostTicket {
		t.Errorf("stay = %+v, want active and lost", s)
	}
	if got := e.exitCred(gate.KindTicket, e.ticketCode); got.Result != "deny" || got.Reason != "gate.credential_invalid" {
		t.Errorf("exit with the old code = %+v, want deny gate.credential_invalid", got)
	}
	if got := e.scan(gate.KindTicket, newCode); got.Status != "active" || got.amount() != 42500 {
		t.Errorf("scan of the new code = %+v, want active 42500", got)
	}

	row := testsupport.AssertAudited(t, e.db.Super, "stay.lost_ticket_marked", e.stayID.String())
	if row.ActorKind != "admin" || row.Reason != staysReason ||
		!reflect.DeepEqual(row.After, map[string]any{"amount_due_cents": float64(42500)}) {
		t.Errorf("audit = %+v, want after amount_due_cents 42500", row)
	}
	if n := e.count(`select count(*) from audit_log where position($1 in coalesce(after::text, '') || coalesce(before::text, '')) > 0`,
		newCode); n != 0 {
		t.Errorf("%d audit rows quote the ticket code", n)
	}
	e.invariant()
}

func TestMarkLost_NotTicket(t *testing.T) {
	q := newQREnv(t)
	s := q.inside()
	barrier := q.dev.device(authz.DeviceEntryBarrier)
	card := q.dev.openStay(barrier, q.dev.cardUID("EMP-007"))
	if p := q.dev.pass(barrier, card); p.Result != "ack" {
		t.Fatalf("card pass = %+v", p)
	}
	a := newStayAdmin(q.apiEnv)
	for name, id := range map[string]uuid.UUID{"card": card, "reservation": s.stay} {
		t.Run(name, func(t *testing.T) {
			code, body := a.lost(id.String())
			wantStayConflict(t, code, body, "stay.not_ticket", "")
		})
	}
	if n := q.count(`select count(*) from stays where lost_ticket`); n != 0 {
		t.Errorf("lost stays = %d, want 0", n)
	}
	q.invariants()
}

func TestAdminStays_ListDetail(t *testing.T) {
	e := newExitEnv(t) // ticket stay A, accepted at t0
	barrier := e.device(authz.DeviceEntryBarrier)
	e.at(time.Hour)
	card := e.openStay(barrier, e.cardUID("EMP-007")) // B, entry_pending, accepted at t0+1h
	e.at(2 * time.Hour)
	pending := e.openStay(e.device(authz.DeviceDispenser), "") // C, entry_pending ticket at t0+2h
	a := newStayAdmin(e.apiEnv)
	A, B, C := e.stayID.String(), card.String(), pending.String()

	stamp := func(d time.Duration) string { return url.QueryEscape(e.t0.Add(d).Format(time.RFC3339)) }
	for query, want := range map[string][]string{
		"":                          {C, B, A},
		"?status=active":            {A},
		"?status=entry_pending":     {C, B},
		"?credential=employee_card": {B},
		"?credential=ticket":        {C, A},
		"?from=" + stamp(time.Hour): {C, B},
		"?to=" + stamp(time.Hour):   {B, A}, // inclusive
		"?from=" + stamp(time.Hour) + "&to=" + stamp(time.Hour): {B},
	} {
		if got := a.list(query); !slices.Equal(got, want) {
			t.Errorf("list %s = %v, want %v", query, got, want)
		}
	}
	code, body := a.do(http.MethodGet, "/v1/admin/stays?limit=2", nil)
	next, _ := field(body, "meta.page.next_cursor").(string)
	if code != http.StatusOK || !slices.Equal(ids(body), []string{C, B}) || next == "" {
		t.Fatalf("page 1 = %d %v", code, body)
	}
	if got := a.list("?limit=2&cursor=" + url.QueryEscape(next)); !slices.Equal(got, []string{A}) {
		t.Errorf("page 2 = %v, want [%s]", got, A)
	}
	for query, rule := range map[string]string{
		"?status=parked": "oneof", "?credential=reservation_qr": "oneof", "?from=2026-11-01": "pattern",
		"?from=" + stamp(time.Hour) + "&to=" + stamp(0): "after", "?limit=101": "max", "?cursor=bad": "cursor",
	} {
		code, body := a.do(http.MethodGet, "/v1/admin/stays"+query, nil)
		fields, _ := field(body, "error.details.fields").([]any)
		if code != http.StatusUnprocessableEntity || len(fields) != 1 || fields[0].(map[string]any)["rule"] != rule {
			t.Errorf("list %s = %d %v, want 422 %s", query, code, body, rule)
		}
	}
	if n := e.count(`select count(*) from audit_log where actor_kind = 'admin'`); n != 0 {
		t.Errorf("a plain list wrote %d audit rows", n)
	}

	code, body = a.do(http.MethodGet, "/v1/admin/stays/"+A, nil)
	if code != http.StatusOK {
		t.Fatalf("detail = %d %v", code, body)
	}
	due := e.scan(gate.KindTicket, e.ticketCode).amount()
	for path, want := range map[string]any{
		"data.status": "active", "data.credential_kind": "ticket", "data.amount_due_cents": float64(due),
		"data.employee_code": nil, "data.employee_card_id": nil, "data.reservation_id": nil,
	} {
		if got := field(body, path); got != want {
			t.Errorf("%s = %v, want %v", path, got, want)
		}
	}
	if pays, ok := field(body, "data.payments").([]any); !ok || len(pays) != 0 {
		t.Errorf("payments = %v, want []", field(body, "data.payments"))
	}
	if raw := fmt.Sprint(body); strings.Contains(raw, "ticket_code") {
		t.Errorf("detail leaks a ticket code field: %v", raw)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "stay.viewed", A)
	if row.ActorKind != "admin" || row.ActorUserID == nil || *row.ActorUserID != a.p.userID {
		t.Errorf("audit = %+v, want the admin", row)
	}

	_, body = a.do(http.MethodGet, "/v1/admin/stays/"+B, nil)
	if field(body, "data.employee_code") != "EMP-007" || field(body, "data.employee_card_id") == nil ||
		field(body, "data.amount_due_cents") != nil {
		t.Errorf("card detail = %v, want EMP-007, a card id and nothing due (not inside)", body)
	}
}

func TestAdminStays_GarbageIDsAre404(t *testing.T) {
	e := newExitEnv(t)
	other := testsupport.SeedSecondLot(t, e.db)
	var foreign string
	if err := e.db.Super.QueryRow(t.Context(),
		`insert into stays (lot_id, credential_kind, ticket_code_hash, status, tariff_version_id, accepted_at, entered_at)
		 select $1, 'ticket', sha256('foreign'::bytea), 'active', id, $2, $2 from tariff_versions where lot_id = $1
		 returning public_id::text`, other, e.clk.Now()).Scan(&foreign); err != nil {
		t.Fatal(err)
	}
	if _, err := e.db.Super.Exec(t.Context(), `update lot_occupancy set occupied = 1 where lot_id = $1`, other); err != nil {
		t.Fatal(err)
	}
	a := newStayAdmin(e.apiEnv)
	var first map[string]any
	for _, id := range []string{"not-a-uuid", "019A3F", uuid.NewString(), foreign} {
		for _, call := range []struct {
			method, suffix string
			body           any
		}{
			{http.MethodGet, "", nil},
			{http.MethodPost, "/force-close", map[string]any{"reason": staysReason}},
			{http.MethodPost, "/lost-ticket", map[string]any{"reason": staysReason}},
		} {
			code, body := a.do(call.method, "/v1/admin/stays/"+id+call.suffix, call.body)
			if code != http.StatusNotFound || errCode(body) != "stay.not_found" {
				t.Errorf("%s %s%s = %d %v, want 404 stay.not_found", call.method, id, call.suffix, code, body)
				continue
			}
			delete(body, "meta")
			if first == nil {
				first = body
			} else if !reflect.DeepEqual(body, first) {
				t.Errorf("%s %s%s body %v differs from %v", call.method, id, call.suffix, body, first)
			}
		}
	}
	if n := e.count(`select count(*) from audit_log`); n != 0 {
		t.Errorf("404s wrote %d audit rows", n)
	}
	var status string
	if err := e.db.Super.QueryRow(t.Context(), `select status from stays where public_id = $1`, foreign).Scan(&status); err != nil || status != "active" {
		t.Errorf("foreign stay = %s %v, want untouched active", status, err)
	}
	e.invariant()
}

// forceClosePaid pays a ticket stay at 90 minutes (7500), moves the clock to
// closeAt and force-closes it without any scan, so the stay is still stored as
// paid, whether or not its exit window has lapsed.
func forceClosePaid(t *testing.T, closeAt time.Duration, wantUncollected int64) {
	t.Helper()
	e := newExitEnv(t)
	paid := e.payAt(90*time.Minute, 7500)
	before := e.payStay()
	if before.Status != "paid" || before.PaidAt == nil || before.Exit == nil || paid.PaidAt == nil {
		t.Fatalf("stay before = %+v, want paid with a window", before)
	}
	e.at(closeAt)
	payments := e.payments()
	occupied, version := e.occupancy()
	a := newStayAdmin(e.apiEnv)

	code, body := a.forceClose(e.stayID.String())
	if code != http.StatusOK {
		t.Fatalf("force-close = %d %v, want 200", code, body)
	}
	if got := field(body, "data.status"); got != "exited" || field(body, "data.closed_by_admin") != true {
		t.Errorf("status %v closed_by_admin %v, want exited by admin", got, field(body, "data.closed_by_admin"))
	}
	var status string
	var paidAt, exitedAt *time.Time
	var closed bool
	if err := e.db.Super.QueryRow(t.Context(),
		`select status, paid_at, exited_at, closed_by_admin from stays where public_id = $1`, e.stayID).
		Scan(&status, &paidAt, &exitedAt, &closed); err != nil {
		t.Fatal(err)
	}
	if status != "exited" || paidAt == nil || !paidAt.Equal(*before.PaidAt) || exitedAt == nil || !exitedAt.Equal(e.clk.Now()) || !closed {
		t.Errorf("stay = %s paid_at %v exited_at %v closed %v, want exited at now, paid_at kept at %v, closed", status, paidAt, exitedAt, closed, *before.PaidAt)
	}
	if n := e.payments(); n != payments {
		t.Errorf("payments = %d, want %d (nothing is collected)", n, payments)
	}
	if o, v := e.occupancy(); o != occupied-1 || v != version+1 {
		t.Errorf("occupancy = %d v%d, want %d v%d", o, v, occupied-1, version+1)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "stay.force_closed", e.stayID.String())
	wantAfter := map[string]any{"status": "exited", "uncollected_cents": float64(wantUncollected)}
	if !reflect.DeepEqual(row.Before, map[string]any{"status": "paid"}) || !reflect.DeepEqual(row.After, wantAfter) {
		t.Errorf("audit before %v after %v, want before paid, after %v", row.Before, row.After, wantAfter)
	}
	e.invariant()
}

func TestForceClose_PaidInsideExitWindowOwesNothing(t *testing.T) {
	forceClosePaid(t, 95*time.Minute, 0)
}

func TestForceClose_PaidAfterWindowAuditsTheOverstay(t *testing.T) {
	// The overstay fixture (paid at 90 minutes, scanned at 110) prices 5000.
	forceClosePaid(t, 110*time.Minute, 5000)
}
