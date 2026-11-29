package main

import (
	"net/http"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// inWindowNow is inside the hold window of arrival1502 (14:50-15:25), so a payment confirms with the hold open.
var inWindowNow = time.Date(2026, 12, 1, 14, 55, 0, 0, time.UTC)

// confirmedEmail returns the data of the reservation_confirmed email.
func (e *feeEnv) confirmedEmail(id string) map[string]any {
	e.t.Helper()
	var payload map[string]any
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select payload from outbox_messages where template = 'reservation_confirmed' and dedupe_key = $1`,
		"reservation_confirmed:"+id).Scan(&payload); err != nil {
		e.t.Fatalf("confirmation email of %s: %v", id, err)
	}
	return payload
}

// spaceState reads what the reservation holds: its space code ("" for none),
// whether it waits, and when its space was assigned.
func (e *feeEnv) spaceState(id string) (code string, waiting bool, assignedAt *time.Time) {
	e.t.Helper()
	var c *string
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select s.code, r.space_waiting_since is not null, r.space_assigned_at
		 from reservations r left join spaces s on s.id = r.space_id where r.public_id = $1`, id).Scan(&c, &waiting, &assignedAt); err != nil {
		e.t.Fatal(err)
	}
	if c != nil {
		code = *c
	}
	return code, waiting, assignedAt
}

// spaceAlerts counts the open space_unassigned alerts of the reservation, and
// returns the reason of the first.
func (e *feeEnv) spaceAlerts(id string) (n int, reason string) {
	e.t.Helper()
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select count(*), coalesce(max(details->>'reason'), '') from reconciliation_alerts
		 where kind = 'space_unassigned' and resolved_at is null and details->>'reservation_id' = $1`, id).Scan(&n, &reason); err != nil {
		e.t.Fatal(err)
	}
	return n, reason
}

func (e *feeEnv) wantPay(token, id, key string) map[string]any {
	e.t.Helper()
	code, body, _ := e.pay(token, id, key, goodCard())
	if code != http.StatusOK || field(body, "data.status") != "confirmed" {
		e.t.Fatalf("pay = %d %v, want 200 confirmed", code, body)
	}
	return body
}

func TestConfirm_AssignsSpace(t *testing.T) {
	e := newFeeEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.reserve(d, arrival1502)

	body := e.wantPay(e.token(d), id, "key-assign-0001")
	if got := field(body, "data.space.code"); got != "E001" {
		t.Errorf("pay answer space = %v, want E001", body["data"])
	}
	if got := field(body, "data.space.level.name"); got != "Nivel 1" {
		t.Errorf("pay answer level name = %v, want Nivel 1", got)
	}
	code, waiting, assignedAt := e.spaceState(id)
	if code != "E001" || waiting || assignedAt == nil || !assignedAt.Equal(rsvNow) {
		t.Errorf("state = %q waiting=%v assignedAt=%v, want E001, not waiting, %v", code, waiting, assignedAt, rsvNow)
	}
	mail := e.confirmedEmail(id)
	for k, want := range map[string]string{"space_code": "E001", "level_code": "N1", "level_name": "Nivel 1", "block_name": "Bloque A"} {
		if mail[k] != want {
			t.Errorf("email %s = %v, want %s", k, mail[k], want)
		}
	}
	for _, k := range []string{"space_pending", "map_url"} {
		if _, ok := mail[k]; ok {
			t.Errorf("email must not carry %s: %v", k, mail[k])
		}
	}
	if n, _ := e.spaceAlerts(id); n != 0 {
		t.Errorf("space_unassigned alerts = %d, want 0", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

// A reservation in its window finds the lot full of cars: it is confirmed
// with no space, waits, and staff get one alert (U-15).
func TestConfirm_InWindowFullLotWaits(t *testing.T) {
	e := newFeeEnv(t)
	e.clk.Set(inWindowNow)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, tok := e.reserve(d, arrival1502), e.token(d)
	if _, err := e.db.Super.Exec(t.Context(), `update spaces set status = 'occupied' where lot_id = $1`, e.lotID); err != nil {
		t.Fatal(err)
	}

	body := e.wantPay(tok, id, "key-assign-0002")
	if got := mustHaveKey(t, body["data"].(map[string]any), "space"); got != nil {
		t.Errorf("pay answer space = %v, want null", got)
	}
	code, waiting, assignedAt := e.spaceState(id)
	if code != "" || !waiting || assignedAt != nil {
		t.Errorf("state = %q waiting=%v assignedAt=%v, want no space, waiting, no assigned_at", code, waiting, assignedAt)
	}
	var since time.Time
	if err := e.db.Super.QueryRow(t.Context(), `select space_waiting_since from reservations where public_id = $1`, id).Scan(&since); err != nil || !since.Equal(inWindowNow) {
		t.Errorf("space_waiting_since = %v (%v), want %v", since, err, inWindowNow)
	}
	if n, reason := e.spaceAlerts(id); n != 1 || reason != "no_space" {
		t.Errorf("alerts = %d reason %q, want one no_space", n, reason)
	}
	if mail := e.confirmedEmail(id); mail["space_pending"] != "1" || mail["space_code"] != nil ||
		mail["level_code"] != nil || mail["level_name"] != nil || mail["block_name"] != nil {
		t.Errorf("email = %v, want space_pending 1 and no space_code", mail)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

// An accessible booking whose only accessible space goes away before payment,
// with the window still ahead: confirmed and unassigned, with no waiting state
// and no alert. The guard keeps trying (D4).
func TestConfirm_FutureNoSpaceStaysUnassigned(t *testing.T) {
	e := newFeeEnv(t)
	testsupport.SetSpaceKind(t, e.db, e.lotID, "E001", "accessible")
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	code, body := (&rsvEnv{lotEnv: e.lotEnv}).post(e.token(d), "/v1/reservations", (&rsvEnv{lotEnv: e.lotEnv}).accessibleBody(d, arrival1502, true))
	if code != http.StatusCreated {
		t.Fatalf("create = %d %v", code, body)
	}
	id := field(body, "data.id").(string)
	if _, err := e.db.Super.Exec(t.Context(), `update spaces set retired_at = $2 where lot_id = $1 and code = 'E001'`, e.lotID, rsvNow); err != nil {
		t.Fatal(err)
	}

	e.wantPay(e.token(d), id, "key-assign-0003")
	spaceCode, waiting, assignedAt := e.spaceState(id)
	if spaceCode != "" || waiting || assignedAt != nil {
		t.Errorf("state = %q waiting=%v assignedAt=%v, want unassigned, not waiting", spaceCode, waiting, assignedAt)
	}
	if n, _ := e.spaceAlerts(id); n != 0 {
		t.Errorf("alerts = %d, want 0", n)
	}
	if mail := e.confirmedEmail(id); mail["space_pending"] != "1" {
		t.Errorf("email = %v, want space_pending 1", mail)
	}
}
