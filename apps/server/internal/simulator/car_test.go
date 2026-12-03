package simulator

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/devicefleet"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport/fakeclock"
)

const (
	// scriptStay is the stay id inside scripted replies; no car reads it.
	scriptStay     = "019a6d00-0000-7000-8000-0000000000f1"
	denyFull       = `{"result":"deny","reason":"gate.lot_full"}`
	denyPayment    = `{"result":"deny","reason":"gate.payment_required","stay_id":"` + scriptStay + `","amount_cents":7777}`
	denyNotAllowed = `{"result":"deny","reason":"gate.exit_not_authorized","stay_id":"` + scriptStay + `"}`
)

// Per-stay ids and codes: the n-th entry gets stay n, so a car that presents
// another car's stay or ticket is refused.
func stayID(n int) string     { return fmt.Sprintf("019a6d00-0000-7000-8000-%012x", n) }
func ticketOf(n int) string   { return fmt.Sprintf("TICKET%010d", n) }
func replacedOf(n int) string { return fmt.Sprintf("REPLACE%09d", n) }

type apiCall struct {
	Kind    authz.DeviceKind
	Type    string
	Payload map[string]any
}

// fakeAPI answers device events by type and checks that every stay id and
// credential belongs to a stay it issued. script holds replies (the "data"
// object) consumed in order per type; the last one repeats and bypasses the
// checks. skew shifts paid_at and exit_deadline off the engine's clock.
type fakeAPI struct {
	mu        sync.Mutex
	now       func() time.Time
	skew      time.Duration
	calls     []apiCall
	onCall    func(typ string) // when set, runs before each call is answered, outside mu
	script    map[string][]string
	used      map[string]int
	stays     int            // stays issued
	fullAfter int            // when > 0, the n-th entry and later ones are denied gate.lot_full
	creds     map[string]int // credential value -> stay number
}

func (a *fakeAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	var ev struct {
		Type    string         `json:"type"`
		Payload map[string]any `json:"payload"`
	}
	if err := json.Unmarshal(raw, &ev); err != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}
	id, _ := uuid.Parse(r.Header.Get("X-Device-Id"))
	var kind authz.DeviceKind
	for _, d := range devicefleet.Devices() {
		if d.PublicID == id {
			kind = d.Kind
		}
	}
	if a.onCall != nil {
		a.onCall(ev.Type)
	}
	a.mu.Lock()
	a.calls = append(a.calls, apiCall{kind, ev.Type, ev.Payload})
	data := a.reply(kind, ev.Type, ev.Payload)
	a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, `{"data":`+data+`}`)
}

// stayOfPayload is the stay number a payload names, by stay_id or credential.
func (a *fakeAPI) stayOfPayload(p map[string]any) (int, bool) {
	if cred, ok := p["credential"].(map[string]any); ok {
		n, found := a.creds[fmt.Sprint(cred["value"])]
		return n, found
	}
	for n := 1; n <= a.stays; n++ {
		if p["stay_id"] == stayID(n) {
			return n, true
		}
	}
	return 0, false
}

func (a *fakeAPI) reply(kind authz.DeviceKind, typ string, p map[string]any) string {
	if s := a.script[typ]; len(s) > 0 {
		i := min(a.used[typ], len(s)-1)
		a.used[typ]++
		return s[i]
	}
	now := a.now().Add(a.skew)
	if typ == "entry.credential_presented" {
		if a.fullAfter > 0 && a.stays >= a.fullAfter-1 {
			return denyFull
		}
		a.stays++
		if kind == authz.DeviceDispenser {
			a.creds[ticketOf(a.stays)] = a.stays
			return `{"result":"open","stay_id":"` + stayID(a.stays) + `","ticket_code":"` + ticketOf(a.stays) + `"}`
		}
		a.creds[fmt.Sprint(p["value"])] = a.stays
		return `{"result":"open","stay_id":"` + stayID(a.stays) + `"}`
	}
	n, known := a.stayOfPayload(p)
	switch typ {
	case "podium.vehicle_detected", "sensor.space_changed", "heartbeat":
		return `{"result":"ack"}`
	case "exit.credential_presented":
		if !known {
			return `{"result":"deny","reason":"gate.credential_invalid"}`
		}
		return `{"result":"open","stay_id":"` + stayID(n) + `"}`
	}
	if !known {
		return `{"result":"rejected","reason":"gate.credential_invalid"}`
	}
	switch typ {
	case "paystation.scan":
		return `{"result":"ack","stay_id":"` + stayID(n) + `","status":"active","amount_cents":5000}`
	case "paystation.lost_ticket":
		delete(a.creds, ticketOf(n)) // the old ticket is void
		a.creds[replacedOf(n)] = n
		return `{"result":"ack","stay_id":"` + stayID(n) + `","ticket_code":"` + replacedOf(n) + `","amount_cents":50000}`
	case "paystation.cash_paid":
		return fmt.Sprintf(`{"result":"ack","receipt_no":"MP-1","amount_cents":5000,"paid_at":%q,"exit_deadline":%q}`,
			now.Format(time.RFC3339), now.Add(15*time.Minute).Format(time.RFC3339))
	}
	return `{"result":"ack"}` // barrier.passed
}

func (a *fakeAPI) snapshot() []apiCall {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]apiCall(nil), a.calls...)
}

// trace is the call list as "kind:type" (barrier.passed adds the direction,
// sensor.space_changed the occupied flag).
func (a *fakeAPI) trace() []string {
	var out []string
	for _, c := range a.snapshot() {
		s := string(c.Kind) + ":" + c.Type
		switch c.Type {
		case "barrier.passed":
			s += "(" + fmt.Sprint(c.Payload["direction"]) + ")"
		case "sensor.space_changed":
			s += "(" + fmt.Sprint(c.Payload["occupied"]) + ")"
		}
		out = append(out, s)
	}
	return out
}

func (a *fakeAPI) payloads(typ string) []map[string]any {
	var out []map[string]any
	for _, c := range a.snapshot() {
		if c.Type == typ {
			out = append(out, c.Payload)
		}
	}
	return out
}

type rig struct {
	api *fakeAPI
	clk *StepClock
	eng *Engine
	sim *FleetSim
	log *EventLog
}

func newRig(t *testing.T, seed uint64, script map[string][]string) *rig {
	t.Helper()
	clk := NewStepClock(t0)
	api := &fakeAPI{now: clk.Now, script: script, used: map[string]int{}, creds: map[string]int{}}
	client := NewDeviceClient(ClientConfig{
		BaseURL: "http://api.test", Transport: HandlerTransport(api),
		SignClock: fakeclock.New(t0), FleetSecret: fleetSecret,
	})
	eng := NewEngine(clk, seed)
	log := NewEventLog(500)
	return &rig{api: api, clk: clk, eng: eng, log: log, sim: newPilotSim(eng, client, log)}
}

func (r *rig) run(t *testing.T) {
	t.Helper()
	if err := r.eng.Run(context.Background()); err != nil {
		t.Fatalf("run: %v", err)
	}
}

func wantTrace(t *testing.T, got, want []string) {
	t.Helper()
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("trace:\n got  %v\n want %v", got, want)
	}
}

var fullTicketTrace = []string{
	"podium:podium.vehicle_detected",
	"dispenser:entry.credential_presented",
	"entry_barrier:barrier.passed(entry)",
	"sensor_gateway:sensor.space_changed(true)",
	"pay_station:paystation.scan",
	"pay_station:paystation.cash_paid",
	"exit_barrier:exit.credential_presented",
	"exit_barrier:barrier.passed(exit)",
	"sensor_gateway:sensor.space_changed(false)",
}

func TestCar_TicketLifecycleSequence(t *testing.T) {
	r := newRig(t, 1, nil)
	car := &Car{Cred: CredTicket, Dwell: 30 * time.Minute}
	r.sim.Arrive(car)
	if car.ID != "car-000001" {
		t.Errorf("car id = %q", car.ID)
	}
	r.run(t)

	wantTrace(t, r.api.trace(), fullTicketTrace)
	if r.sim.Inside() != 0 {
		t.Errorf("Inside = %d, want 0", r.sim.Inside())
	}
	if p := r.api.payloads("paystation.scan")[0]["credential"].(map[string]any); p["kind"] != "ticket" || p["value"] != ticketOf(1) {
		t.Errorf("scan credential = %v", p)
	}
	if p := r.api.payloads("paystation.cash_paid")[0]; p["amount_cents"] != float64(5000) || p["stay_id"] != stayID(1) {
		t.Errorf("cash payload = %v", p)
	}
	if p := r.api.payloads("exit.credential_presented")[0]["credential"].(map[string]any); p["value"] != ticketOf(1) {
		t.Errorf("exit credential = %v", p)
	}
	sensors := r.api.payloads("sensor.space_changed")
	if sensors[0]["space_code"] != sensors[1]["space_code"] || sensors[0]["space_code"] == "" {
		t.Errorf("sensor events disagree on the space: %v", sensors)
	}

	// FR-SIM-4 timing, read off the log.
	at := map[string]time.Time{}
	for _, e := range r.log.After(0) {
		if e.CarID != car.ID {
			t.Errorf("entry %+v has car id %q", e, e.CarID)
		}
		if k := e.Type + "/" + e.Device; at[k].IsZero() {
			at[k] = e.At // the first of its kind
		}
	}
	between := func(what string, from, to time.Time, lo, hi time.Duration) {
		t.Helper()
		if d := to.Sub(from); d < lo || d > hi {
			t.Errorf("%s took %v, want %v..%v", what, d, lo, hi)
		}
	}
	cred := at["entry.credential_presented/dispenser-entry-1"]
	pass := at["barrier.passed/barrier-entry-1"]
	occ := at["sensor.space_changed/sensors-1"]
	between("entry barrier", cred, pass, 3*time.Second, 8*time.Second)
	between("occupied sensor", pass, occ, 20*time.Second, 60*time.Second)
	between("dwell", occ, at["paystation.scan/paystation-1"], 30*time.Minute, 30*time.Minute)
	between("walk", at["paystation.cash_paid/paystation-1"], at["exit.credential_presented/barrier-exit-1"], time.Minute, 10*time.Minute)

	raw, _ := json.Marshal(r.log.After(0))
	if strings.Contains(string(raw), ticketOf(1)) {
		t.Error("the event log carries a ticket code")
	}
}

func TestCar_EmployeeSkipsScan(t *testing.T) {
	r := newRig(t, 2, nil)
	r.sim.Arrive(&Car{Cred: CredEmployeeCard, Card: "EMP-007", Dwell: time.Hour})
	r.run(t)

	wantTrace(t, r.api.trace(), []string{
		"podium:podium.vehicle_detected",
		"entry_barrier:entry.credential_presented",
		"entry_barrier:barrier.passed(entry)",
		"sensor_gateway:sensor.space_changed(true)",
		"exit_barrier:exit.credential_presented",
		"exit_barrier:barrier.passed(exit)",
		"sensor_gateway:sensor.space_changed(false)",
	})
	uid := devicefleet.CardUID(fleetSecret, "EMP-007")
	entry := r.api.payloads("entry.credential_presented")[0]
	if entry["kind"] != "employee_card" || entry["value"] != uid {
		t.Errorf("entry payload = %v, want employee_card %s", entry, uid)
	}
	if exit := r.api.payloads("exit.credential_presented")[0]["credential"].(map[string]any); exit["kind"] != "employee_card" || exit["value"] != uid {
		t.Errorf("exit credential = %v", exit)
	}
	raw, _ := json.Marshal(r.log.After(0))
	if strings.Contains(string(raw), uid) {
		t.Error("the event log carries a card UID")
	}
}

func TestCar_EntryDenyLeaves(t *testing.T) {
	r := newRig(t, 3, map[string][]string{"entry.credential_presented": {denyFull}})
	r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute})
	r.run(t)

	wantTrace(t, r.api.trace(), []string{"podium:podium.vehicle_detected", "dispenser:entry.credential_presented"})
	logged := r.log.After(0)
	last := logged[len(logged)-1]
	if last.Type != "entry.credential_presented" || last.Result != "deny" || last.Reason != "gate.lot_full" {
		t.Errorf("last log entry = %+v", last)
	}
	if r.sim.Inside() != 0 {
		t.Errorf("Inside = %d", r.sim.Inside())
	}
}

func TestCar_ExitPaymentRequiredRepays(t *testing.T) {
	r := newRig(t, 4, map[string][]string{"exit.credential_presented": {denyPayment, `{"result":"open","stay_id":"` + scriptStay + `"}`}})
	r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute})
	r.run(t)

	want := append([]string(nil), fullTicketTrace[:7]...)
	want = append(want, "pay_station:paystation.cash_paid", "exit_barrier:exit.credential_presented",
		"exit_barrier:barrier.passed(exit)", "sensor_gateway:sensor.space_changed(false)")
	wantTrace(t, r.api.trace(), want)
	if cash := r.api.payloads("paystation.cash_paid"); cash[1]["amount_cents"] != float64(7777) {
		t.Errorf("re-pay payload = %v, want the denied amount 7777", cash[1])
	}
	if r.sim.Inside() != 0 {
		t.Errorf("Inside = %d", r.sim.Inside())
	}
}

func TestCar_PaymentRequiredLoopIsBounded(t *testing.T) {
	r := newRig(t, 5, map[string][]string{"exit.credential_presented": {denyPayment}})
	r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute})
	r.run(t)

	if n := len(r.api.payloads("exit.credential_presented")); n != maxRepays+1 {
		t.Errorf("exit attempts = %d, want %d", n, maxRepays+1)
	}
	if r.sim.Inside() != 1 {
		t.Errorf("Inside = %d: a car the server never let out is still inside", r.sim.Inside())
	}
}

func TestCar_ExitNotAuthorizedStaysInside(t *testing.T) {
	r := newRig(t, 6, map[string][]string{"exit.credential_presented": {denyNotAllowed}})
	r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute})
	r.run(t)

	if got := r.api.trace(); got[len(got)-1] != "exit_barrier:exit.credential_presented" {
		t.Errorf("trace ends %v", got)
	}
	if r.sim.Inside() != 1 {
		t.Errorf("Inside = %d, want 1", r.sim.Inside())
	}
	logged := r.log.After(0)
	if last := logged[len(logged)-1]; last.Reason != "gate.exit_not_authorized" {
		t.Errorf("last log entry = %+v", last)
	}
}

func TestCar_PayLateWaitsPastDeadline(t *testing.T) {
	r := newRig(t, 7, map[string][]string{"exit.credential_presented": {denyPayment, `{"result":"open","stay_id":"` + scriptStay + `"}`}})
	r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute, PayLate: true})
	r.run(t)

	var paid, exit time.Time
	for _, e := range r.log.After(0) {
		switch {
		case e.Type == "paystation.cash_paid" && paid.IsZero():
			paid = e.At
		case e.Type == "exit.credential_presented" && exit.IsZero():
			exit = e.At
		}
	}
	if d := exit.Sub(paid); d < 16*time.Minute {
		t.Errorf("first exit credential %v after paying, want at least deadline (15m) + 1m", d)
	}
	if cash := r.api.payloads("paystation.cash_paid"); len(cash) != 2 || cash[1]["amount_cents"] != float64(7777) {
		t.Errorf("cash payloads = %v, want a re-pay of 7777", cash)
	}
	if r.sim.Inside() != 0 {
		t.Errorf("Inside = %d", r.sim.Inside())
	}
}

// PF6: the server rejects a RD$0 cash payment (422), so a scan that owes
// nothing goes straight to the exit.
func TestCar_ZeroAmountSkipsCash(t *testing.T) {
	r := newRig(t, 8, map[string][]string{"paystation.scan": {`{"result":"ack","stay_id":"` + scriptStay + `","status":"active","amount_cents":0}`}})
	r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute})
	r.run(t)

	want := append([]string(nil), fullTicketTrace[:5]...)
	want = append(want, fullTicketTrace[6:]...)
	wantTrace(t, r.api.trace(), want)
	if r.sim.Inside() != 0 {
		t.Errorf("Inside = %d", r.sim.Inside())
	}
}

func TestCar_HeldUntilLeave(t *testing.T) {
	r := newRig(t, 9, nil)
	car := &Car{Cred: CredTicket, Hold: true, Dwell: time.Minute}
	r.sim.Arrive(car)
	r.run(t)

	wantTrace(t, r.api.trace(), fullTicketTrace[:4])
	if r.sim.Inside() != 1 {
		t.Fatalf("Inside = %d, want 1", r.sim.Inside())
	}
	if err := r.sim.Leave("car-999999", false); !errors.Is(err, ErrCarNotFound) {
		t.Errorf("Leave(unknown) = %v, want ErrCarNotFound", err)
	}
	if err := r.sim.Leave(car.ID, false); err != nil {
		t.Fatal(err)
	}
	r.run(t)
	wantTrace(t, r.api.trace(), fullTicketTrace)
	if r.sim.Inside() != 0 {
		t.Errorf("Inside = %d, want 0", r.sim.Inside())
	}
	if err := r.sim.Leave(car.ID, false); !errors.Is(err, ErrCarNotFound) {
		t.Errorf("Leave(gone) = %v, want ErrCarNotFound", err)
	}
}

func TestCar_LeaveBeforeParkedDepartsOnArrival(t *testing.T) {
	r := newRig(t, 10, nil)
	car := &Car{Cred: CredTicket, Hold: true}
	r.sim.Arrive(car)
	if err := r.sim.Leave(car.ID, false); err != nil {
		t.Fatal(err)
	}
	r.run(t)
	wantTrace(t, r.api.trace(), fullTicketTrace)
}

func TestCar_LostTicket(t *testing.T) {
	r := newRig(t, 11, nil)
	r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute, LoseTicket: true})
	r.run(t)

	want := append([]string(nil), fullTicketTrace[:4]...)
	want = append(want, "pay_station:paystation.lost_ticket")
	want = append(want, fullTicketTrace[4:]...)
	wantTrace(t, r.api.trace(), want)
	if p := r.api.payloads("paystation.lost_ticket")[0]; p["stay_id"] != stayID(1) {
		t.Errorf("lost_ticket payload = %v", p)
	}
	for _, typ := range []string{"paystation.scan", "exit.credential_presented"} {
		if c := r.api.payloads(typ)[0]["credential"].(map[string]any); c["value"] != replacedOf(1) {
			t.Errorf("%s credential = %v, want the replacement code", typ, c)
		}
	}
}

func TestCar_LeaveWithLostTicketOnHeldCar(t *testing.T) {
	r := newRig(t, 12, nil)
	car := &Car{Cred: CredTicket, Hold: true}
	r.sim.Arrive(car)
	r.run(t)
	if err := r.sim.Leave(car.ID, true); err != nil {
		t.Fatal(err)
	}
	r.run(t)
	if n := len(r.api.payloads("paystation.lost_ticket")); n != 1 {
		t.Errorf("lost_ticket events = %d, want 1", n)
	}
}

func TestFleetSim_SetFault(t *testing.T) {
	r := newRig(t, 13, nil)
	if err := r.sim.SetFault("E999", FaultSilent); err == nil {
		t.Error("SetFault on an unknown space succeeded")
	}
	r.sim.SetSpaces([]string{"E001"})
	if err := r.sim.SetFault("E001", FaultStuckFree); err != nil {
		t.Fatal(err)
	}
	r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute})
	r.run(t)
	// stuck_free never reports occupied; the car's free event still goes out.
	got := r.api.trace()
	for _, s := range got {
		if s == "sensor_gateway:sensor.space_changed(true)" {
			t.Errorf("a stuck-free sensor reported occupied: %v", got)
		}
	}
	if err := r.sim.SetFault("E001", FaultSilent); err != nil {
		t.Fatal(err)
	}
	r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute})
	r.run(t)
	if n := len(r.api.payloads("sensor.space_changed")); n != 1 {
		t.Errorf("sensor events = %d: a silent sensor sent more", n)
	}
}

// FR-SIM-7: same seed, same trace, even when steps draw from Rand() to
// schedule follow-ups. Event ids are random and are left out.
func TestFleetSim_SameSeedSameTrace(t *testing.T) {
	run := func(seed uint64) ([]LogEntry, []apiCall) {
		r := newRig(t, seed, nil)
		var spawn func(n int) func(context.Context)
		spawn = func(n int) func(context.Context) {
			return func(context.Context) {
				kind, dwell := CredTicket, time.Duration(1+r.eng.Rand().IntN(90))*time.Minute
				if r.eng.Rand().IntN(4) == 0 {
					kind = CredEmployeeCard
				}
				r.sim.Arrive(&Car{Cred: kind, Card: "EMP-001", Dwell: dwell, PayLate: r.eng.Rand().IntN(5) == 0})
				if n > 0 {
					next := time.Duration(1+r.eng.Rand().IntN(600)) * time.Second
					r.eng.At(r.eng.Now().Add(next), spawn(n-1))
				}
			}
		}
		r.eng.At(t0, spawn(11))
		r.run(t)
		return r.log.After(0), r.api.snapshot()
	}
	logA, callsA := run(42)
	logB, callsB := run(42)
	if len(logA) < 50 {
		t.Fatalf("only %d log entries: the run did not exercise the lifecycle", len(logA))
	}
	if fmt.Sprint(logA) != fmt.Sprint(logB) || fmt.Sprint(callsA) != fmt.Sprint(callsB) {
		t.Error("two runs with seed 42 differ")
	}
	if logC, _ := run(43); fmt.Sprint(logA) == fmt.Sprint(logC) {
		t.Error("seeds 42 and 43 gave the same log")
	}
}

// The server's paid_at and exit_deadline are wall time; the engine runs on
// virtual time. A late payer waits the window (deadline - paid_at) plus a
// minute from the engine's now, whatever clock the server reads.
func TestCar_PayLateUsesTheWindowNotTheServerDeadline(t *testing.T) {
	for _, skew := range []time.Duration{0, 9 * time.Hour, -9 * time.Hour} {
		t.Run(skew.String(), func(t *testing.T) {
			r := newRig(t, 14, nil)
			r.api.skew = skew
			r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute, PayLate: true})
			r.run(t)

			var paid, exit time.Time
			for _, e := range r.log.After(0) {
				switch {
				case e.Type == "paystation.cash_paid" && paid.IsZero():
					paid = e.At
				case e.Type == "exit.credential_presented" && exit.IsZero():
					exit = e.At
				}
			}
			if d := exit.Sub(paid); d != 16*time.Minute {
				t.Errorf("exit credential %v after paying, want window 15m + margin 1m", d)
			}
		})
	}
}

// A car the server would not let out stays in the lot: it keeps its space and
// counts as inside, and a later Leave sends it through the pay station again.
func TestCar_StuckCarKeepsItsSpaceAndCanLeaveLater(t *testing.T) {
	r := newRig(t, 15, map[string][]string{"exit.credential_presented": {denyNotAllowed, `{"result":"open","stay_id":"` + scriptStay + `"}`}})
	r.sim.SetSpaces([]string{"E001"})
	stuck := &Car{Cred: CredTicket, Dwell: time.Minute}
	r.sim.Arrive(stuck)
	r.run(t)
	if r.sim.Inside() != 1 {
		t.Fatalf("Inside = %d, want 1", r.sim.Inside())
	}

	// Its space is still taken: another car finds none to report.
	other := &Car{Cred: CredTicket, Hold: true}
	r.sim.Arrive(other)
	r.run(t)
	if ev := r.api.payloads("sensor.space_changed"); len(ev) != 1 {
		t.Fatalf("sensor events = %v, want only the stuck car's: a second car took its space", ev)
	}

	if err := r.sim.Leave(stuck.ID, false); err != nil {
		t.Fatalf("Leave(stuck) = %v, want nil", err)
	}
	r.run(t)
	if got := len(r.api.payloads("paystation.scan")); got != 2 {
		t.Errorf("scans = %d, want 2 (the retry scans again)", got)
	}
	if r.sim.Inside() != 1 { // only the held car is left
		t.Errorf("Inside = %d, want 1", r.sim.Inside())
	}
	if err := r.sim.Leave(stuck.ID, false); !errors.Is(err, ErrCarNotFound) {
		t.Errorf("Leave(exited) = %v, want ErrCarNotFound", err)
	}

	// The space came back when the car actually left.
	r.sim.Arrive(&Car{Cred: CredTicket, Dwell: time.Minute})
	r.run(t)
	last := r.api.payloads("sensor.space_changed")
	if first := last[len(last)-2]; first["space_code"] != "E001" || first["occupied"] != true {
		t.Errorf("sensor events after the exit = %v, want E001 reused", last)
	}
}

func TestCar_SensorDropAndActive(t *testing.T) {
	r := newRig(t, 1, nil)
	r.sim.DriftSensors(0, 1)
	car := &Car{Cred: CredTicket, Dwell: 30 * time.Minute}
	r.sim.Arrive(car)
	if r.sim.Active() != 1 {
		t.Errorf("Active = %d, want 1", r.sim.Active())
	}
	r.run(t)
	if n := len(r.api.payloads("sensor.space_changed")); n != 0 {
		t.Errorf("%d sensor events with every one dropped", n)
	}
	if r.sim.Active() != 0 || r.sim.Inside() != 0 {
		t.Errorf("Active = %d, Inside = %d after the car left", r.sim.Active(), r.sim.Inside())
	}
}

func TestCarLifecycle_ReservationQR(t *testing.T) {
	qr := strings.Repeat("Qr_-", 21) + "Zz" // 86 base64url characters
	r := newRig(t, 6, nil)
	r.sim.Arrive(&Car{Cred: CredReservationQR, QR: secret.String(qr), Dwell: 20 * time.Minute})
	r.run(t)

	wantTrace(t, r.api.trace(), []string{
		"podium:podium.vehicle_detected",
		"entry_barrier:entry.credential_presented",
		"entry_barrier:barrier.passed(entry)",
		"sensor_gateway:sensor.space_changed(true)",
		"pay_station:paystation.scan",
		"pay_station:paystation.cash_paid",
		"exit_barrier:exit.credential_presented",
		"exit_barrier:barrier.passed(exit)",
		"sensor_gateway:sensor.space_changed(false)",
	})
	if p := r.api.payloads("entry.credential_presented")[0]; p["kind"] != "reservation_qr" || p["value"] != qr {
		t.Errorf("entry payload = %v", p)
	}
	if p := r.api.payloads("paystation.scan")[0]["credential"].(map[string]any); p["kind"] != "reservation_qr" || p["value"] != qr {
		t.Errorf("scan credential = %v", p)
	}
	if p := r.api.payloads("exit.credential_presented")[0]["credential"].(map[string]any); p["kind"] != "reservation_qr" || p["value"] != qr {
		t.Errorf("exit credential = %v", p)
	}
	if r.sim.Inside() != 0 {
		t.Errorf("Inside = %d, want 0", r.sim.Inside())
	}

	sum := sha256.Sum256([]byte(qr))
	ref := "sha256:" + hex.EncodeToString(sum[:])[:12]
	for _, e := range r.log.After(0) {
		if e.Credential != "reservation_qr" || e.CredentialRef != ref {
			t.Errorf("log entry %+v: want credential reservation_qr and ref %s", e, ref)
		}
	}
	if raw, _ := json.Marshal(r.log.After(0)); strings.Contains(string(raw), qr) {
		t.Error("the event log carries the QR token")
	}
}

func newPilotSim(eng *Engine, client *DeviceClient, log *EventLog) *FleetSim {
	sim := NewFleetSim(eng, client, fleetSecret, log)
	sim.SetSpaces(PilotCodes())
	return sim
}

func (f *FleetSim) freeSnapshot() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.free...)
}

func TestFleetSim_NoHardcodedSpaces(t *testing.T) {
	r := newRig(t, 20, nil)
	r.sim.SetSpaces(nil)
	if got := r.sim.freeSnapshot(); len(got) != 0 {
		t.Fatalf("free spaces = %v, want none", got)
	}
	bare := NewFleetSim(r.eng, nil, fleetSecret, r.log)
	if got := bare.freeSnapshot(); len(got) != 0 {
		t.Errorf("a new fleet offers %d spaces, want none until SetSpaces", len(got))
	}
	if err := bare.SetFault("E001", FaultSilent); !errors.Is(err, ErrUnknownSpace) {
		t.Errorf("SetFault on a new fleet = %v, want ErrUnknownSpace", err)
	}
}

func TestFleetSim_UpdateSpacesAddsAndDrops(t *testing.T) {
	r := newRig(t, 21, nil)
	r.sim.SetSpaces([]string{"E001", "E002"})
	car := &Car{Cred: CredTicket, Hold: true}
	r.sim.Arrive(car)
	r.run(t)
	taken := car.Space
	if taken != "E001" && taken != "E002" {
		t.Fatalf("car parked in %q", taken)
	}
	other := "E001"
	if taken == "E001" {
		other = "E002"
	}
	if err := r.sim.SetFault(taken, FaultSilent); err != nil {
		t.Fatal(err)
	}

	r.sim.UpdateSpaces([]string{taken, "S001"})
	if got := r.sim.freeSnapshot(); len(got) != 1 || got[0] != "S001" {
		t.Fatalf("free after update = %v, want [S001] (%s dropped, %s stays occupied)", got, other, taken)
	}
	if err := r.sim.SetFault(other, FaultSilent); !errors.Is(err, ErrUnknownSpace) {
		t.Errorf("SetFault(dropped %s) = %v, want ErrUnknownSpace", other, err)
	}
	r.sim.mu.Lock()
	kept := r.sim.faults[taken]
	r.sim.mu.Unlock()
	if kept != FaultSilent {
		t.Errorf("fault of the kept space = %q, want it kept", kept)
	}

	// The car on the kept space is unaffected: it leaves and frees its space.
	if err := r.sim.Leave(car.ID, false); err != nil {
		t.Fatal(err)
	}
	r.run(t)
	if r.sim.Inside() != 0 {
		t.Errorf("Inside = %d, want 0", r.sim.Inside())
	}
	if got := r.sim.freeSnapshot(); len(got) != 2 {
		t.Errorf("free after the car left = %v, want S001 and %s", got, taken)
	}
}

func TestFleetSim_UpdateSpacesEmptyKeepsState(t *testing.T) {
	r := newRig(t, 24, nil)
	r.sim.SetSpaces([]string{"E001", "E002"})
	car := &Car{Cred: CredTicket, Hold: true}
	r.sim.Arrive(car)
	r.run(t)
	taken := car.Space
	other := "E001"
	if taken == "E001" {
		other = "E002"
	}

	r.sim.UpdateSpaces(nil)
	r.sim.UpdateSpaces([]string{})
	if got := r.sim.freeSnapshot(); len(got) != 1 || got[0] != other {
		t.Fatalf("free after empty refresh = %v, want [%s]", got, other)
	}

	// A normal refresh after the empty one must not re-free the occupied code
	// or list a code twice.
	r.sim.UpdateSpaces([]string{"E001", "E002", "E002", "S001", "S001"})
	got := r.sim.freeSnapshot()
	want := map[string]bool{other: true, "S001": true}
	if len(got) != len(want) {
		t.Fatalf("free = %v, want exactly %v", got, want)
	}
	for _, c := range got {
		if !want[c] {
			t.Errorf("free = %v: %s must not be free", got, c)
		}
	}
}

func TestFleetSim_RetiredSpaceStopsReporting(t *testing.T) {
	r := newRig(t, 22, nil)
	r.sim.SetSpaces([]string{"E001"})
	car := &Car{Cred: CredTicket, Hold: true}
	r.sim.Arrive(car)
	r.run(t)
	r.sim.UpdateSpaces([]string{"S001"}) // E001 retired under the parked car
	if err := r.sim.Leave(car.ID, false); err != nil {
		t.Fatal(err)
	}
	r.run(t)
	if got := r.sim.freeSnapshot(); len(got) != 1 || got[0] != "S001" {
		t.Errorf("free = %v, want only S001 (the retired space must not come back)", got)
	}
	sensors := r.api.payloads("sensor.space_changed")
	if len(sensors) != 1 || sensors[0]["occupied"] != true {
		t.Errorf("sensor events = %v, want only the occupied event sent before the retirement", sensors)
	}
}

func TestFleetSim_RetiredSpaceRejectIsLogged(t *testing.T) {
	r := newRig(t, 23, map[string][]string{
		"sensor.space_changed": {`{"result":"rejected","reason":"lot.space_unknown"}`},
	})
	car := &Car{Cred: CredTicket, Dwell: 30 * time.Minute}
	r.sim.Arrive(car)
	r.run(t)
	var logged bool
	for _, e := range r.log.After(0) {
		if e.Type == "sensor.space_changed" && e.Result == "rejected" && e.Reason == "lot.space_unknown" {
			logged = true
		}
	}
	if !logged {
		t.Error("the lot.space_unknown reply was not logged")
	}
	if r.sim.Inside() != 0 || r.sim.Active() != 0 {
		t.Errorf("the car did not carry on and leave: inside=%d active=%d", r.sim.Inside(), r.sim.Active())
	}
}

func TestPark_WantedSpaceWhenFree(t *testing.T) {
	r := newRig(t, 21, nil)
	car := &Car{Cred: CredTicket, Dwell: time.Minute, WantSpace: "E087"}
	r.sim.Arrive(car)
	r.run(t)
	evs := r.api.payloads("sensor.space_changed")
	if len(evs) == 0 || evs[0]["space_code"] != "E087" || evs[0]["occupied"] != true {
		t.Errorf("sensor events = %v, want the first to occupy E087", evs)
	}
	if car.Space != "E087" {
		t.Errorf("car.Space = %q, want E087", car.Space)
	}
}

func TestPark_WantedSpaceTakenFallsBack(t *testing.T) {
	r := newRig(t, 22, nil)
	var logs strings.Builder
	r.sim.SetLogger(slog.New(slog.NewJSONHandler(&logs, nil)))
	first := &Car{Cred: CredTicket, Hold: true, WantSpace: "E087"}
	r.sim.Arrive(first)
	r.run(t)
	second := &Car{Cred: CredTicket, Hold: true, WantSpace: "E087"}
	r.sim.Arrive(second)
	r.run(t)
	if !strings.Contains(logs.String(), `"wanted":"E087"`) || !strings.Contains(logs.String(), `"chosen":"`+second.Space+`"`) {
		t.Errorf("fallback not logged with both codes: %s", logs.String())
	}
	if first.Space != "E087" || second.Space == "" || second.Space == "E087" {
		t.Errorf("spaces = %q and %q, want E087 then another free space", first.Space, second.Space)
	}
}

func TestFleetSim_KnowsSpace(t *testing.T) {
	r := newRig(t, 23, nil)
	if !r.sim.KnowsSpace("E087") || r.sim.KnowsSpace("ZZ9") {
		t.Error("KnowsSpace must be true for a listed code and false for another")
	}
}

const insideTicket = "DEM0PA1DEX1T0001"

// insideRig is a rig whose fake API already issued stay 1 with insideTicket,
// as the seed's pre-staged stay or a desk walk-in ticket would.
func insideRig(t *testing.T, seed uint64, script map[string][]string) *rig {
	t.Helper()
	r := newRig(t, seed, script)
	r.api.stays = 1
	r.api.creds[insideTicket] = 1
	r.sim.SetSpaces([]string{"E001"})
	return r
}

func TestFleet_ArriveInsideWaitsForLeave(t *testing.T) {
	r := insideRig(t, 21, nil)
	car := &Car{Cred: CredTicket, TicketCode: insideTicket}
	r.sim.ArriveInside(car)
	r.run(t)

	// No podium, dispenser or entry events: the car is already in. It parks in
	// a free space and reports it, so the map agrees with the gate count.
	wantTrace(t, r.api.trace(), []string{"sensor_gateway:sensor.space_changed(true)"})
	if got := r.api.payloads("sensor.space_changed")[0]["space_code"]; got != "E001" {
		t.Errorf("parked in %v, want E001", got)
	}
	if r.sim.Inside() != 1 || r.sim.Active() != 1 {
		t.Errorf("Inside = %d, Active = %d, want 1 and 1", r.sim.Inside(), r.sim.Active())
	}
	if !strings.HasPrefix(car.ID, "car-") {
		t.Errorf("car id = %q", car.ID)
	}
}

func TestFleet_InsideTicketPaysAndExitsOnLeave(t *testing.T) {
	r := insideRig(t, 22, nil)
	car := &Car{Cred: CredTicket, TicketCode: insideTicket}
	r.sim.ArriveInside(car)
	r.run(t)
	if err := r.sim.Leave(car.ID, false); err != nil {
		t.Fatal(err)
	}
	r.run(t)

	wantTrace(t, r.api.trace(), []string{
		"sensor_gateway:sensor.space_changed(true)",
		"pay_station:paystation.scan",
		"pay_station:paystation.cash_paid",
		"exit_barrier:exit.credential_presented",
		"exit_barrier:barrier.passed(exit)",
		"sensor_gateway:sensor.space_changed(false)",
	})
	scan := r.api.payloads("paystation.scan")[0]["credential"].(map[string]any)
	if scan["kind"] != "ticket" || scan["value"] != insideTicket {
		t.Errorf("scan credential = %v", scan)
	}
	if got := r.api.payloads("paystation.cash_paid")[0]; got["stay_id"] != stayID(1) || got["amount_cents"] != float64(5000) {
		t.Errorf("cash_paid = %v, want the scanned stay and amount", got)
	}
	if got := r.api.payloads("barrier.passed")[0]["stay_id"]; got != stayID(1) {
		t.Errorf("exit barrier stay_id = %v, want the scanned stay", got)
	}
	if r.sim.Inside() != 0 || r.sim.Active() != 0 {
		t.Errorf("Inside = %d, Active = %d after the exit", r.sim.Inside(), r.sim.Active())
	}
}

func TestFleet_InsideTicketFreeExitSkipsCash(t *testing.T) {
	r := insideRig(t, 23, map[string][]string{"paystation.scan": {`{"result":"ack","stay_id":"` + stayID(1) + `","status":"active","amount_cents":0}`}})
	car := &Car{Cred: CredTicket, TicketCode: insideTicket}
	r.sim.ArriveInside(car)
	r.run(t)
	if err := r.sim.Leave(car.ID, false); err != nil {
		t.Fatal(err)
	}
	r.run(t)

	if n := len(r.api.payloads("paystation.cash_paid")); n != 0 {
		t.Errorf("%d cash_paid events for a free exit", n)
	}
	if got := r.api.payloads("barrier.passed")[0]["stay_id"]; got != stayID(1) {
		t.Errorf("exit barrier stay_id = %v, want the scanned stay", got)
	}
	if r.sim.Inside() != 0 {
		t.Errorf("Inside = %d, want 0", r.sim.Inside())
	}
}

// F16: a lost ticket would post the stay id before the scan fills it in.
func TestFleet_InsideTicketRefusesLoseTicket(t *testing.T) {
	r := insideRig(t, 24, nil)
	car := &Car{Cred: CredTicket, TicketCode: insideTicket}
	r.sim.ArriveInside(car)
	r.run(t)
	if err := r.sim.Leave(car.ID, true); !errors.Is(err, ErrInvalidParams) {
		t.Fatalf("Leave(lose_ticket) = %v, want ErrInvalidParams", err)
	}
	if n := len(r.api.payloads("paystation.lost_ticket")); n != 0 {
		t.Errorf("%d lost_ticket events", n)
	}
	if err := r.sim.Leave(car.ID, false); err != nil { // the car is still there
		t.Fatalf("Leave after a refused lose_ticket = %v", err)
	}
	r.run(t)
	if r.sim.Inside() != 0 {
		t.Errorf("Inside = %d, want 0", r.sim.Inside())
	}
}
