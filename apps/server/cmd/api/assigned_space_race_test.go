package main

import (
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// twoAccessibleBookings sets E001 and E002 accessible and books both drivers
// accessible for the same arrival (D5 allows the second while both spaces are
// live), then takes E002 out of service: one accessible space is left.
func (e *feeEnv) twoAccessibleBookings() (ids, toks []string) {
	e.t.Helper()
	testsupport.SetSpaceKind(e.t, e.db, e.lotID, "E001", "accessible")
	testsupport.SetSpaceKind(e.t, e.db, e.lotID, "E002", "accessible")
	r := &rsvEnv{lotEnv: e.lotEnv}
	for _, d := range testsupport.SeedDrivers(e.t, e.db, 2) {
		tok := e.token(d)
		code, body := r.post(tok, "/v1/reservations", r.accessibleBody(d, arrival1502, true))
		if code != http.StatusCreated {
			e.t.Fatalf("accessible create = %d %v", code, body)
		}
		ids, toks = append(ids, field(body, "data.id").(string)), append(toks, tok)
	}
	testsupport.SetSpaceStatus(e.t, e.db, e.lotID, "E002", "out_of_service", rsvNow)
	return ids, toks
}

// payBoth pays both reservations at once and returns the status codes.
func (e *feeEnv) payBoth(ids, toks []string, release func()) []int {
	e.t.Helper()
	codes := make([]int, len(ids))
	var wg sync.WaitGroup
	for i := range ids {
		wg.Go(func() {
			codes[i] = e.payReq(toks[i], ids[i], "key-race-000"+string(rune('1'+i)), goodCard()).Code
		})
	}
	if release != nil {
		release()
	}
	wg.Wait()
	return codes
}

// wantOneWinner checks that exactly one reservation holds E001 and the other
// has no space (and, with waiting set, waits with an alert of alertReason).
func (e *feeEnv) wantOneWinner(ids []string, waiting bool, alertReason string) {
	e.t.Helper()
	winners, losers := 0, 0
	for _, id := range ids {
		code, w, _ := e.spaceState(id)
		n, reason := e.spaceAlerts(id)
		switch {
		case code == "E001" && !w && n == 0:
			winners++
		case code == "" && w == waiting && ((waiting && n == 1 && reason == alertReason) || (!waiting && n == 0)):
			losers++
		default:
			e.t.Errorf("reservation %s: space %q waiting=%v alerts=%d reason=%q", id, code, w, n, reason)
		}
	}
	if winners != 1 || losers != 1 {
		e.t.Fatalf("winners=%d losers=%d, want 1 and 1", winners, losers)
	}
	if n := e.count(`select count(*) from reservations r join spaces s on s.id = r.space_id where s.kind = 'standard'`); n != 0 {
		e.t.Errorf("%d reservations hold a standard space, want 0", n)
	}
	if strings.Contains(e.logs.String(), "23P01") {
		e.t.Error("the exclusion constraint fired (23P01); the chooser must prevent it")
	}
	testsupport.AssertSlotInvariant(e.t, e.db.App, e.lotID)
}

// In the window both confirms first serialize on the lot lock. This proves
// the outcome: one driver gets the last accessible space, the other waits
// with an alert, never a standard space and never a double assignment.
func TestConfirm_RaceForLastAccessibleSpace(t *testing.T) {
	e := newFeeEnv(t)
	e.clk.Set(inWindowNow)
	ids, toks := e.twoAccessibleBookings()
	for i, code := range e.payBoth(ids, toks, nil) {
		if code != http.StatusOK {
			t.Fatalf("pay %d = %d, want 200", i, code)
		}
	}
	e.wantOneWinner(ids, true, "no_accessible_space")
}

// With a future window there is no lot lock, so the advisory lock is the only
// thing that makes the two confirms take turns (F8). A test connection holds
// it; both pays queue on it (pg_stat_activity through the superuser, which the
// app role cannot read); only then is it released, well inside the 1 s
// lock_timeout of the pay transaction.
func TestConfirm_RaceFutureWindowAdvisoryLock(t *testing.T) {
	e := newFeeEnv(t)
	ids, toks := e.twoAccessibleBookings()

	tx, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(t.Context()) }()
	if _, err := tx.Exec(t.Context(), `select pg_advisory_xact_lock($1)`, reservations.SpaceAssignKey(e.lotID)); err != nil {
		t.Fatal(err)
	}

	codes := e.payBoth(ids, toks, func() {
		deadline := time.Now().Add(900 * time.Millisecond)
		for {
			var waiting int
			if err := e.db.Super.QueryRow(t.Context(), `select count(*) from pg_stat_activity
				where datname = current_database() and wait_event_type = 'Lock' and wait_event = 'advisory'`).Scan(&waiting); err != nil {
				t.Error(err)
				break
			}
			if waiting == 2 {
				break
			}
			if time.Now().After(deadline) {
				t.Errorf("only %d pays waiting on the advisory lock, want 2", waiting)
				break
			}
			time.Sleep(2 * time.Millisecond)
		}
		if err := tx.Commit(t.Context()); err != nil {
			t.Error(err)
		}
	})
	for i, code := range codes {
		if code != http.StatusOK {
			t.Fatalf("pay %d = %d, want 200", i, code)
		}
	}
	// A future window has no waiting state and no alert: the loser stays unassigned.
	e.wantOneWinner(ids, false, "")
}
