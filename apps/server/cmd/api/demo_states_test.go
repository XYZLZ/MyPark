package main

import (
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/demo"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
	auditpg "github.com/XYZLZ/MyPark/apps/server/internal/features/audit/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/auth"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// demoStatesT is the reset time: 09:07 lot time. The no-show arrived at 12:35Z
// and its arrival exception stays open until 14:35Z.
var demoStatesT = time.Date(2026, time.December, 18, 13, 7, 0, 0, time.UTC)

const demoStatesPassword = "demo-states-pw-1"

// demoEnv is the real handler over a database holding the pre-staged demo
// states, with the clock at the reset time.
type demoEnv struct {
	*qrEnv
	res  demo.StatesResult
	ps   testsupport.TestDevice
	exit testsupport.TestDevice
}

func newDemoEnv(t *testing.T) *demoEnv {
	t.Helper()
	e := &demoEnv{qrEnv: newQREnv(t)}
	e.clk.Set(demoStatesT)
	res, err := demo.SeedStates(t.Context(), demo.StatesDeps{
		Tx:   database.NewTxRunner(e.db.App),
		Seed: auth.SeedDeps{Hasher: e.hasher, Audit: auditpg.NewRecorder(), Clock: e.clk},
	}, e.lotID, demoStatesT, secret.String(demoStatesPassword))
	if err != nil || res.Skipped {
		t.Fatalf("SeedStates = %+v, %v", res, err)
	}
	e.res = res
	e.ps = e.dev.device(authz.DevicePayStation)
	e.exit = e.dev.device(authz.DeviceExitBarrier)
	return e
}

func (e *demoEnv) scan(code string) payData {
	e.t.Helper()
	return payOf(e.t, e.dev.send(e.ps, e.dev.eventBody(uuid.New(), "paystation.scan",
		map[string]any{"credential": map[string]any{"kind": gate.KindTicket, "value": code}})))
}

func (e *demoEnv) cash(stay uuid.UUID, amount int64) payData {
	e.t.Helper()
	return payOf(e.t, e.dev.send(e.ps, e.dev.eventBody(uuid.New(), "paystation.cash_paid",
		map[string]any{"stay_id": stay, "amount_cents": amount})))
}

func TestDemoStates_NoShowReopenedByAdmin(t *testing.T) {
	e := newDemoEnv(t)
	e.clk.Set(demoStatesT.Add(10 * time.Minute))
	c := newAdminRsvCalls(e.feeEnv)

	code, body := c.reopen(e.res.NoShowID.String(), 0)
	if code != http.StatusCreated {
		t.Fatalf("reopen = %d %v, want 201", code, body)
	}
	if field(body, "data.id") != e.res.NoShowID.String() || field(body, "data.status") != "confirmed" {
		t.Errorf("answer = %v, want the reservation confirmed", body)
	}
	if st := e.status(e.res.NoShowID.String()); st != "confirmed" {
		t.Errorf("status = %s, want confirmed", st)
	}
	e.invariants()
}

func TestDemoStates_NoShowTooLateAfterTwoHours(t *testing.T) {
	e := newDemoEnv(t)
	e.clk.Set(time.Date(2026, 12, 18, 14, 35, 1, 0, time.UTC)) // arrival 12:35Z + 2h + 1s
	c := newAdminRsvCalls(e.feeEnv)

	code, body := c.reopen(e.res.NoShowID.String(), 0)
	wantNotEligible(t, code, body, "too_late")
	if st := e.status(e.res.NoShowID.String()); st != "expired_no_show" {
		t.Errorf("status = %s, want expired_no_show", st)
	}
}

func TestDemoStates_PrestagedTicketOwes400AndExits(t *testing.T) {
	e := newDemoEnv(t)
	stay := e.res.TicketStayID

	for _, d := range []time.Duration{time.Minute, 7*time.Hour + 59*time.Minute} {
		e.clk.Set(demoStatesT.Add(d))
		got := e.scan(demo.TicketCode)
		if got.Result != "ack" || got.StayID == nil || *got.StayID != stay || got.Status != "active" || got.amount() != 40000 {
			t.Fatalf("scan at T+%v = %+v, want ack active 40000 for the pre-staged stay", d, got)
		}
	}
	paid := e.cash(stay, 40000)
	if paid.Result != "ack" || paid.amount() != 40000 || paid.ReceiptNo == "" {
		t.Fatalf("cash = %+v, want ack 40000 with a receipt", paid)
	}

	got := payOf(t, e.dev.send(e.exit, e.dev.eventBody(uuid.New(), "exit.credential_presented",
		map[string]any{"credential": map[string]any{"kind": gate.KindTicket, "value": demo.TicketCode}})))
	if got.Result != "open" || got.StayID == nil || *got.StayID != stay {
		t.Fatalf("exit credential = %+v, want open for the stay", got)
	}
	pass := passOf(t, e.dev.send(e.exit, e.dev.passBody(gate.DirectionExit, stay)))
	if pass.Result != "ack" {
		t.Fatalf("barrier.passed exit = %+v, want ack", pass)
	}
	if occ, _ := e.dev.occupancy(); occ != 0 {
		t.Errorf("occupied after the exit = %d, want 0", occ)
	}
	e.invariants()
}

func TestDemoStates_TicketCodeWithLetterOPays(t *testing.T) {
	e := newDemoEnv(t)
	e.clk.Set(demoStatesT.Add(time.Minute))
	got := e.scan("dem0-pa1d-ex1t-OOO1")
	if got.Result != "ack" || got.StayID == nil || *got.StayID != e.res.TicketStayID || got.amount() != 40000 {
		t.Fatalf("scan = %+v, want ack for the pre-staged stay at 40000", got)
	}
}

func TestDemoStates_AccountsSignIn(t *testing.T) {
	e := newDemoEnv(t)
	for _, a := range []demo.Account{demo.Driver, demo.NoShowDriver, demo.EventDriver, demo.Attendant} {
		rec := e.serve(jsonReq(http.MethodPost, "/v1/auth/login", map[string]any{
			"email": a.Email, "password": demoStatesPassword, "client_kind": "web"}), "")
		if rec.Code != http.StatusOK {
			t.Errorf("web login of %s = %d %s, want 200", a.Email, rec.Code, rec.Body)
		}
	}
	rec := e.serve(jsonReq(http.MethodPost, "/v1/auth/login", map[string]any{
		"email": demo.Driver.Email, "password": demoStatesPassword, "client_kind": "mobile"}), "")
	if rec.Code != http.StatusOK {
		t.Errorf("mobile login of %s = %d %s, want 200", demo.Driver.Email, rec.Code, rec.Body)
	}
}
