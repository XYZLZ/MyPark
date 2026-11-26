package main

import (
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	auditpg "github.com/XYZLZ/MyPark/apps/server/internal/features/audit/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// TestScenario_TariffChangeKeepsRunningStays is the M4 exit criterion (spec
// §8 M4): "Changing the tariff creates a new version. Running stays keep
// their old version." Times are in the lot zone (UTC-4) on 2026-12-01.
func TestScenario_TariffChangeKeepsRunningStays(t *testing.T) {
	e := newQREnv(t)
	local := func(h, m int) time.Time { return time.Date(2026, 12, 1, h+4, m, 0, 0, time.UTC) }
	e.clk.Set(local(10, 0))
	dispenser := e.dev.device(authz.DeviceDispenser)
	ps := e.dev.device(authz.DevicePayStation)
	exit := e.dev.device(authz.DeviceExitBarrier)
	scan := func(kind, value string) payData {
		t.Helper()
		return payOf(t, e.dev.send(ps, e.dev.eventBody(uuid.New(), "paystation.scan",
			map[string]any{"credential": map[string]any{"kind": kind, "value": value}})))
	}
	ticketIn := func() (uuid.UUID, string) {
		t.Helper()
		got := entryOf(t, e.dev.ticketRequest(dispenser))
		if got.Result != "open" || got.StayID == nil {
			t.Fatalf("ticket entry = %+v", got)
		}
		if p := e.dev.pass(e.barrier, *got.StayID); p.Result != "ack" {
			t.Fatalf("entry pass = %+v", p)
		}
		return *got.StayID, got.TicketCode
	}
	stayVersion := func(stay uuid.UUID) int {
		return e.count(`select tariff_version_id from stays where public_id = $1`, stay)
	}

	// 10:00: a ticket car enters under the seeded tariff (first hour RD$50).
	old := e.count(`select id from tariff_versions where lot_id = $1`, e.lotID)
	early, earlyCode := ticketIn()

	// A driver books and pays for 11:30 (window 11:15 to 11:50).
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	rsvID := e.reserve(d, local(11, 30).Format(time.RFC3339))
	tok := e.token(d)
	if code, body, _ := e.pay(tok, rsvID, "key-tariff-scenario-1", goodCard()); code != http.StatusOK {
		t.Fatalf("pay = %d %v", code, body)
	}
	rec := e.serve(jsonReq(http.MethodGet, "/v1/reservations/"+rsvID+"/qr", nil), tok)
	qr, _ := field(decodeBody(t, rec), "data.token").(string)
	if qr == "" {
		t.Fatalf("qr = %d %s", rec.Code, rec.Body)
	}
	if n := e.count(`select tariff_version_id from reservations where public_id = $1`, rsvID); n != old {
		t.Fatalf("reservation tariff version = %d, want %d", n, old)
	}

	// 10:30: an admin saves a first hour of RD$90, in force at once.
	e.clk.Set(local(10, 30))
	adm := e.mint(userSpec{role: authz.RoleAdmin, status: "active", legalOK: true})
	values := tariffs.DefaultTariff()
	values.FirstHour = 9000
	saved, err := tariffs.NewAdmin(database.NewTxRunner(e.db.App), e.db.App, auditpg.NewRecorder(), e.clk).
		CreateTariff(t.Context(), authz.Principal{UserID: adm.userID, UserPublicID: adm.public, Role: authz.RoleAdmin},
			tariffs.TariffInput{Values: values, Reason: "new prices"})
	if err != nil || saved.State != tariffs.StateCurrent {
		t.Fatalf("save = %+v, %v", saved, err)
	}
	if code, body := e.get("/v1/lots/" + e.publicID + "/tariff"); code != http.StatusOK || field(body, "data.first_hour_cents") != 9000.0 {
		t.Fatalf("public tariff = %d %v, want first hour 9000", code, body)
	}

	// 11:15: the 10:00 car pays on its old version: 5000 + one more hour 2500.
	e.clk.Set(local(11, 15))
	if got := scan(gate.KindTicket, earlyCode); got.amount() != 7500 {
		t.Fatalf("10:00 ticket at 11:15 = %+v, want 7500 on the old tariff", got)
	}
	if got := payOf(t, e.dev.send(ps, e.dev.eventBody(uuid.New(), "paystation.cash_paid",
		map[string]any{"stay_id": early, "amount_cents": 7500}))); got.Result != "ack" {
		t.Fatalf("cash = %+v", got)
	}
	if got := payOf(t, e.dev.send(exit, e.dev.eventBody(uuid.New(), "exit.credential_presented",
		map[string]any{"credential": map[string]any{"kind": gate.KindTicket, "value": earlyCode}}))); got.Result != "open" {
		t.Fatalf("exit = %+v, want open", got)
	}
	if p := passOf(t, e.dev.send(exit, e.dev.passBody(gate.DirectionExit, early))); p.Result != "ack" {
		t.Fatalf("exit pass = %+v", p)
	}

	// 11:20: the reserved car enters on the version its reservation captured.
	e.clk.Set(local(11, 20))
	rsvStay := wantQROpen(t, e.present(qr))
	if p := e.dev.pass(e.barrier, rsvStay); p.Result != "ack" {
		t.Fatalf("reserved entry pass = %+v", p)
	}
	if v := stayVersion(rsvStay); v != old {
		t.Errorf("reserved stay version = %d, want the captured %d", v, old)
	}

	// 11:30: a new ticket car prices on the new version; at 12:00 it owes 9000.
	e.clk.Set(local(11, 30))
	late, lateCode := ticketIn()
	if v := stayVersion(late); v != int(saved.ID) {
		t.Errorf("11:30 ticket version = %d, want the new %d", v, saved.ID)
	}
	e.clk.Set(local(12, 0))
	if got := scan(gate.KindTicket, lateCode); got.amount() != 9000 {
		t.Errorf("11:30 ticket at 12:00 = %+v, want 9000 on the new tariff", got)
	}

	// 12:30: the reserved car (in since 11:20) owes 7500 on the old version,
	// not 11500 on the new one.
	e.clk.Set(local(12, 30))
	if got := scan(gate.KindReservationQR, qr); got.amount() != 7500 {
		t.Errorf("reserved stay at 12:30 = %+v, want 7500 on the captured tariff", got)
	}

	if n := e.count(`select count(*) from tariff_versions`); n != 2 {
		t.Errorf("tariff versions = %d, want 2", n)
	}
	e.invariants()
}
