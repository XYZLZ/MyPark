package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	alertspg "github.com/XYZLZ/MyPark/apps/server/internal/features/alerts/postgres"
	auditpg "github.com/XYZLZ/MyPark/apps/server/internal/features/audit/postgres"
	notificationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/notifications/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	reservationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/reservations/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// workerGuard builds the guard the way cmd/worker does, on the env's clock.
func (e *qrEnv) workerGuard() *reservations.Guard {
	return reservations.NewGuard(reservations.Deps{
		Tx: database.NewTxRunner(e.d.pool), Repo: reservationspg.NewRepo(e.d.pool), Clock: e.clk,
		Log:    slog.New(slog.NewTextHandler(io.Discard, nil)),
		Notify: notificationspg.NewNotifier(e.clk), Alerts: alertspg.NewRecorder(), Audit: auditpg.NewRecorder(),
	})
}

func (e *qrEnv) tick(g *reservations.Guard) {
	e.t.Helper()
	if _, err := g.Tick(e.t.Context(), e.clk.Now()); err != nil {
		e.t.Fatalf("guard tick: %v", err)
	}
}

// sensorEvent sends a sensor.space_changed event and wants 200.
func (e *qrEnv) sensorEvent(sensor testsupport.TestDevice, code string, occupied bool) {
	e.t.Helper()
	rec := e.dev.send(sensor, e.dev.eventBody(uuid.New(), "sensor.space_changed", sensorPayload(code, occupied)))
	if rec.Code != http.StatusOK {
		e.t.Fatalf("sensor %s occupied=%v = %d %s", code, occupied, rec.Code, rec.Body)
	}
}

// snapshotSpace returns state and reserved of one space in the public snapshot.
func (e *qrEnv) snapshotSpace(code string) (state string, reserved bool) {
	e.t.Helper()
	spaces, _ := e.data("/v1/lots/" + e.publicID + "/spaces")["spaces"].([]any)
	for _, s := range spaces {
		if sp, _ := s.(map[string]any); sp["code"] == code {
			state, _ = sp["state"].(string)
			reserved, _ = sp["reserved"].(bool)
			return state, reserved
		}
	}
	e.t.Fatalf("space %s missing from the public snapshot", code)
	return "", false
}

// spaceMails returns the reservation_space_changed payloads sent to the user.
func (e *qrEnv) spaceMails(userID int64) []map[string]string {
	e.t.Helper()
	rows, err := e.db.Super.Query(e.t.Context(),
		`select payload from outbox_messages where template = 'reservation_space_changed' and user_id = $1 order by id`, userID)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []map[string]string
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			e.t.Fatal(err)
		}
		m := map[string]string{}
		if err := json.Unmarshal(raw, &m); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, m)
	}
	return out
}

// Exit criterion of slice 2 (design section 11): the booking holds a space;
// a car parks in it; the guard moves the booking and mails the driver; with no
// space left the booking waits and staff get an alert; a freed space is
// assigned at once; the QR still admits.
func TestScenario_AssignedSpaceReassigned(t *testing.T) {
	e := newQREnv(t)
	guard := e.workerGuard()
	sensor := e.dev.device(authz.DeviceSensorGateway)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, tok := e.reserve(d, arrivalInWindow), e.token(d)
	e.wantPay(tok, id, "key-scenario-001")

	// 1. The card reads the space.
	rec := e.serve(jsonReq(http.MethodGet, "/v1/reservations/"+id, nil), tok)
	card := decodeBody(t, rec)
	if field(card, "data.space.code") != "E001" || field(card, "data.space.level.name") != "Nivel 1" || field(card, "data.space.block.name") != "Bloque A" {
		t.Fatalf("card space = %v, want E001 Nivel 1 Bloque A", field(card, "data.space"))
	}
	// 2. Reserved but still free.
	if state, reserved := e.snapshotSpace("E001"); state != "free" || !reserved {
		t.Errorf("E001 = %s reserved=%v, want free and reserved", state, reserved)
	}
	// 3. A car parks in the assigned space.
	e.sensorEvent(sensor, "E001", true)
	if state, _ := e.snapshotSpace("E001"); state != "occupied" {
		t.Errorf("E001 state = %s, want occupied", state)
	}
	// 4. The debounce (30 s) and the gap since the assignment (60 s) both pass.
	e.clk.Advance(61 * time.Second)
	e.tick(guard)
	// 5. Moved, mailed and audited.
	if got := e.reservationSpace(tok, id); got != "E002" {
		t.Fatalf("space after the guard = %v, want E002", got)
	}
	mails := e.spaceMails(d.UserID)
	if len(mails) != 1 || mails[0]["from_code"] != "E001" || mails[0]["to_code"] != "E002" || mails[0]["space_code"] != "E002" || mails[0]["level_code"] == "" {
		t.Errorf("space mails = %v, want one E001 -> E002", mails)
	}
	if n := e.count(`select count(*) from audit_log a where a.action = 'reservation.space_reassigned' and a.actor_kind = 'system' and a.entity_id = $1`, id); n != 1 {
		t.Errorf("space_reassigned audit rows (actor system) = %d, want 1", n)
	}
	if _, reserved := e.snapshotSpace("E002"); !reserved {
		t.Error("E002 must be reserved")
	}
	if _, reserved := e.snapshotSpace("E001"); reserved {
		t.Error("E001 must no longer be reserved")
	}

	// 6. Nothing else is free: a car takes E002 and every other standard space is occupied.
	if _, err := e.db.Super.Exec(t.Context(),
		`update spaces set status = 'occupied', sensor_updated_at = $2
		 where lot_id = $1 and kind = 'standard' and status = 'free' and code <> 'E002'`, e.lotID, e.clk.Now()); err != nil {
		t.Fatal(err)
	}
	e.sensorEvent(sensor, "E002", true)
	e.clk.Advance(61 * time.Second)
	e.tick(guard)
	if code, waiting, _ := e.spaceState(id); code != "" || !waiting {
		t.Fatalf("state = %q waiting=%v, want no space and waiting", code, waiting)
	}
	if got := e.reservationSpace(tok, id); got != nil {
		t.Errorf("card space = %v, want null", got)
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'reservation_space_pending' and user_id = $1`, d.UserID); n != 1 {
		t.Errorf("space pending mails = %d, want 1", n)
	}
	if n, _ := e.spaceAlerts(id); n != 1 {
		t.Fatalf("open space_unassigned alerts = %d, want 1", n)
	}
	list := decodeBody(t, e.serve(jsonReq(http.MethodGet, "/v1/admin/reconciliation", nil), e.adminToken()))
	found := false
	rows, _ := field(list, "data").([]any)
	for _, r := range rows {
		if m, _ := r.(map[string]any); m["kind"] == "space_unassigned" {
			found = true
		}
	}
	if !found {
		t.Errorf("reconciliation list = %v, want the space_unassigned alert", list)
	}

	// 7. A car leaves E010: the sensor hook assigns it at once, with no Tick.
	e.sensorEvent(sensor, "E010", false)
	if got := e.reservationSpace(tok, id); got != "E010" {
		t.Fatalf("space after E010 freed = %v, want E010", got)
	}
	if n, _ := e.spaceAlerts(id); n != 0 {
		t.Errorf("open alerts = %d, want 0 (resolved)", n)
	}
	var resolved bool
	if err := e.db.Super.QueryRow(t.Context(),
		`select coalesce(bool_and(resolved_by is null and resolved_at is not null), false) from reconciliation_alerts
		 where kind = 'space_unassigned' and details->>'reservation_id' = $1`, id).Scan(&resolved); err != nil || !resolved {
		t.Errorf("alert resolved automatically = %v (err %v)", resolved, err)
	}
	mails = e.spaceMails(d.UserID)
	if len(mails) != 2 || mails[1]["from_code"] != "" || mails[1]["to_code"] != "E010" || mails[1]["space_code"] != "E010" || mails[1]["level_code"] == "" {
		t.Errorf("space mails = %v, want a second one with no from_code and to_code E010", mails)
	}

	// 8. The QR admits the booking.
	qr := e.serve(jsonReq(http.MethodGet, "/v1/reservations/"+id+"/qr", nil), tok)
	token, _ := field(decodeBody(t, qr), "data.token").(string)
	wantQROpen(t, e.present(token))
	if got := e.status(id); got != "checked_in" {
		t.Errorf("status = %s, want checked_in", got)
	}
	e.invariants()
}

// Design section 12: a reassignment racing the gate admission of the same
// reservation either loses to the check-in (the booking keeps its space and no
// mail goes out) or commits first (one mail, then the check-in). Never a
// deadlock, a 23P01 or a broken slot invariant.
func TestGuard_RaceWithQrEntry(t *testing.T) {
	e := newQREnv(t)
	guard := e.workerGuard()
	outcomes := map[string]int{}
	for round := range 20 {
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, tok := e.reserve(d, arrivalInWindow), e.token(d)
		e.wantPay(tok, id, "key-race-qr-"+uuid.NewString()[:8])
		qr := e.serve(jsonReq(http.MethodGet, "/v1/reservations/"+id+"/qr", nil), tok)
		token, _ := field(decodeBody(t, qr), "data.token").(string)
		orig, _, _ := e.spaceState(id)
		// Occupied for over 30 s, assigned over 60 s ago.
		testsupport.SetSpaceStatus(t, e.db, e.lotID, orig, "occupied", e.clk.Now().Add(-time.Minute))
		if _, err := e.db.Super.Exec(t.Context(),
			`update reservations set space_assigned_at = $2 where public_id = $1`, id, e.clk.Now().Add(-2*time.Minute)); err != nil {
			t.Fatal(err)
		}

		qrReq := e.barrier.Request(t, deviceEventsPath, e.qrBody(token), e.clk.Now())
		qrReq.RemoteAddr = "203.0.113.7:5555"
		ctx, stop := context.WithTimeout(t.Context(), 10*time.Second)
		qrRec := httptest.NewRecorder()
		var tickErr error
		var wg sync.WaitGroup
		guardRun := func() { defer wg.Done(); _, tickErr = guard.Tick(ctx, e.clk.Now()) }
		qrRun := func() { defer wg.Done(); e.h.ServeHTTP(qrRec, qrReq.WithContext(ctx)) }
		// Both flows lock lot_occupancy first. A test transaction holds it until
		// both are queued behind it, so they genuinely overlap; the queue order
		// alternates, so each side wins in half of the rounds.
		first, second := guardRun, qrRun
		if round%2 == 1 {
			first, second = qrRun, guardRun
		}
		gate, err := e.db.App.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := gate.Exec(ctx, `select 1 from lot_occupancy where lot_id = $1 for update`, e.lotID); err != nil {
			t.Fatal(err)
		}
		wg.Add(2)
		go first()
		e.awaitLockWaiters(1)
		go second()
		e.awaitLockWaiters(2)
		if err := gate.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		wg.Wait()
		timedOut := ctx.Err() != nil
		stop()
		if timedOut {
			t.Fatalf("round %d: did not finish within 10 s (deadlock?)", round)
		}
		if tickErr != nil {
			t.Fatalf("round %d: tick: %v", round, tickErr)
		}
		if got := entryOf(t, qrRec); got.Result != "open" {
			t.Fatalf("round %d: qr answer %+v, want open", round, got)
		}
		code, _, _ := e.spaceState(id)
		mails := e.spaceMails(d.UserID)
		switch {
		case e.status(id) != "checked_in":
			t.Errorf("round %d: status %s, want checked_in", round, e.status(id))
		case code == orig && len(mails) == 0:
			outcomes["check-in first"]++
		case code != orig && code != "" && len(mails) == 1 && mails[0]["from_code"] == orig && mails[0]["to_code"] == code:
			outcomes["reassigned first"]++
		default:
			t.Errorf("round %d: space %q (was %q) with mails %v", round, code, orig, mails)
		}
		e.invariants()
	}
	t.Logf("outcomes: %v", outcomes)
	if outcomes["check-in first"] == 0 || outcomes["reassigned first"] == 0 {
		t.Errorf("outcomes = %v, want both orders at least once", outcomes)
	}
}

// awaitLockWaiters polls pg_stat_activity through the superuser (the app role
// cannot see other backends' wait events) until n backends wait on a lock. It
// fails well inside the flows' 1 s lock_timeout.
func (e *qrEnv) awaitLockWaiters(n int) {
	e.t.Helper()
	deadline := time.Now().Add(800 * time.Millisecond)
	for {
		var waiting int
		if err := e.db.Super.QueryRow(e.t.Context(), `select count(*) from pg_stat_activity
			where datname = current_database() and wait_event_type = 'Lock'`).Scan(&waiting); err != nil {
			e.t.Fatal(err)
		}
		if waiting == n {
			return
		}
		if time.Now().After(deadline) {
			e.t.Fatalf("%d backends waiting on a lock, want %d", waiting, n)
		}
		time.Sleep(2 * time.Millisecond)
	}
}
