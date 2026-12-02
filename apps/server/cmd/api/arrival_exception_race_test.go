package main

import (
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	notificationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/notifications/postgres"
	paymentspg "github.com/XYZLZ/MyPark/apps/server/internal/features/payments/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	reservationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/reservations/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// waitBlocked polls pg_stat_activity through the superuser (the app role
// cannot see other backends' wait events) until n backends wait on a lock.
func waitBlocked(t *testing.T, db *testsupport.TestDB, n int) {
	t.Helper()
	deadline := time.Now().Add(800 * time.Millisecond)
	for {
		var waiting int
		if err := db.Super.QueryRow(t.Context(), `select count(*) from pg_stat_activity
			where datname = current_database() and wait_event_type = 'Lock'`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting == n {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d backends waiting on a lock, want %d", waiting, n)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// noShowJob runs the no-show job as the worker builds it, off the test
// goroutine: it returns the count and the error instead of failing t.
func (e *feeEnv) noShowJob() (int, error) {
	jobs := reservations.NewJobs(reservations.Deps{
		Tx: database.NewTxRunner(e.db.App), Repo: reservationspg.NewRepo(e.db.App), Clock: e.clk, Log: slogOf(e.logs),
		Fees: paymentspg.NewRepo(e.db.App), Notify: notificationspg.NewNotifier(e.clk),
	})
	return jobs.ExpireNoShows(e.t.Context(), e.clk.Now())
}

// wantNoDeadlock fails when a request hit a lock error: the lock order must
// make every one of these races a plain outcome.
func (e *feeEnv) wantNoDeadlock() {
	e.t.Helper()
	if out := e.logs.String(); strings.Contains(out, "40P01") || strings.Contains(out, "deadlock") {
		e.t.Errorf("a deadlock reached the logs:\n%s", out)
	}
}

// Review Focus 1. The driver's third no-show: the job expires a confirmed
// reservation with a closed window and blocks the driver, and an admin reopens
// the same reservation at that moment. The job holds the reservation row and
// waits for the old-window slot rows, which the test holds: that is the only
// way to make a SKIP LOCKED job genuinely wait. The reopen then waits for the
// reservation row. After the release the job runs BlockUser and commits; the
// reopen re-reads expired_no_show and lifts the block this very expiry set.
// With the driver's users row taken before the reservation (the first design),
// the job's BlockUser and the reopen deadlock (40P01).
func TestReopen_RaceWithNoShowJobAtThreshold(t *testing.T) {
	e := newFeeEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.reserve(d, arrivalInWindow)
	e.wantPay(e.token(d), id, "key-reopen-0001")
	e.priorNoShows(id)
	e.clk.Set(missedNow)
	c := newAdminRsvCalls(e)

	hold, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(t.Context()) }()
	if _, err := hold.Exec(t.Context(), `select 1 from reservation_slot_loads
		where lot_id = $1 and slot_start >= $2 and slot_start < $3 order by slot_start for update`,
		e.lotID, time.Date(2026, 12, 1, 13, 50, 0, 0, time.UTC), time.Date(2026, 12, 1, 14, 25, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}

	var (
		wg         sync.WaitGroup
		expired    int
		jobErr     error
		code       int
		reopenBody map[string]any
	)
	wg.Go(func() { expired, jobErr = e.noShowJob() })
	waitBlocked(t, e.db, 1) // the job holds the reservation row and waits for the slots
	wg.Go(func() { code, reopenBody = c.reopen(id, 15) })
	waitBlocked(t, e.db, 2) // the reopen waits for the reservation row
	if err := hold.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	wg.Wait()

	if jobErr != nil || expired != 1 {
		t.Fatalf("job = %d, %v, want 1 expiry and no error", expired, jobErr)
	}
	if code != http.StatusCreated {
		t.Fatalf("reopen = %d %v, want 201 after the job's expiry", code, reopenBody)
	}
	e.wantNoDeadlock()
	if until := e.blockedUntil(d); until != nil {
		t.Errorf("blocked until %v, want the block of this expiry lifted", until)
	}
	if st := e.status(id); st != "confirmed" {
		t.Errorf("status = %s, want confirmed", st)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "reservation.arrival_exception", id)
	if row.Before["status"] != "expired_no_show" || row.After["block_lifted"] != true {
		t.Errorf("audit = %+v, want a reopen from expired_no_show that lifted the block", row)
	}
	// No double release: only the new window holds slots.
	if h := e.held(); h != 4 {
		t.Errorf("slot rows holding = %d, want 4", h)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

// The reopen and a create of the same driver at once. The test connection
// holds the driver's users row FOR UPDATE, so both wait for it; after the
// release exactly one wins and the other is told the driver is booked.
func TestReopen_RaceWithCreateSameDriver(t *testing.T) {
	e := newFeeEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, _ := e.missed(d, true, missedNow)
	c := newAdminRsvCalls(e)
	tok := e.token(d)

	hold, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(t.Context()) }()
	if _, err := hold.Exec(t.Context(), `select 1 from users where id = $1 for update`, d.UserID); err != nil {
		t.Fatal(err)
	}

	var (
		wg                     sync.WaitGroup
		reopenCode, createCode int
		reopenBody, createResp map[string]any
	)
	wg.Go(func() { reopenCode, reopenBody = c.reopen(id, 15) })
	wg.Go(func() {
		createCode, createResp = (&rsvEnv{lotEnv: e.lotEnv}).post(tok, "/v1/reservations",
			map[string]any{"lot_id": e.publicID, "vehicle_id": d.VehicleID.String(), "arrival_at": "2026-12-02T10:02:00Z"})
	})
	waitBlocked(t, e.db, 2)
	if err := hold.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	wg.Wait()

	e.wantNoDeadlock()
	switch {
	case reopenCode == http.StatusCreated && createCode == http.StatusConflict && errCode(createResp) == "reservation.active_exists":
	case createCode == http.StatusCreated && reopenCode == http.StatusConflict && errCode(reopenBody) == "reservation.active_exists":
	default:
		t.Fatalf("reopen = %d %v, create = %d %v, want exactly one 201 and one 409 reservation.active_exists",
			reopenCode, reopenBody, createCode, createResp)
	}
	if n := e.count(`select count(*) from reservations where user_id = $1 and status in ('pending_payment', 'confirmed')`, d.UserID); n != 1 {
		t.Errorf("live reservations of the driver = %d, want 1", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

// Two admins excuse the same reservation at once: the reservation row
// serializes them, and the second sees the first one's exception.
func TestReopen_TwoAdminsAtOnce(t *testing.T) {
	e := newFeeEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, _ := e.missed(d, true, missedNow)
	c := newAdminRsvCalls(e)

	hold, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(t.Context()) }()
	if _, err := hold.Exec(t.Context(), `select 1 from reservations where public_id = $1 for update`, id); err != nil {
		t.Fatal(err)
	}

	codes := make([]int, 2)
	bodies := make([]map[string]any, 2)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Go(func() { codes[i], bodies[i] = c.reopen(id, 15) })
	}
	waitBlocked(t, e.db, 2)
	if err := hold.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	wg.Wait()

	created, exists := 0, 0
	for i, code := range codes {
		switch {
		case code == http.StatusCreated:
			created++
		case code == http.StatusConflict && errCode(bodies[i]) == "arrival_exception.exists":
			exists++
		}
	}
	if created != 1 || exists != 1 {
		t.Fatalf("answers = %d %v and %d %v, want one 201 and one 409 arrival_exception.exists", codes[0], bodies[0], codes[1], bodies[1])
	}
	e.wantNoDeadlock()
	if n := e.exceptions(id); n != 1 {
		t.Errorf("arrival_exceptions = %d, want 1", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

// The deterministic half of the create race (preflight F4). The create's hold
// window overlaps the reopen's, and the test holds the shared slot rows: the
// create has inserted its reservation and waits on the slots, uncommitted.
// The reopen then meets the same driver. It queues on the users row the create
// holds FOR SHARE; once the create commits it finds the driver booked
// (HasOtherActive), and the unique index backs that check if the reopen ever
// got as far as its status update (the 23505 mapping). Either way the answer
// is a plain 409, never a lock error or a 500. Lock queues are FIFO, so the
// "remove the ordering and get 40P01" demonstration cannot be reproduced here.
func TestReopen_RaceWithCreateOverlappingWindow(t *testing.T) {
	e := newFeeEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, _ := e.missed(d, true, missedNow)
	c := newAdminRsvCalls(e)
	tok := e.token(d)
	start, end := time.Date(2026, 12, 1, 14, 30, 0, 0, time.UTC), time.Date(2026, 12, 1, 14, 50, 0, 0, time.UTC)
	// The rows exist (committed), so the create's slot step waits on their lock.
	if _, err := e.db.Super.Exec(t.Context(), `insert into reservation_slot_loads (lot_id, slot_start, held)
		select $1, s, 0 from generate_series($2::timestamptz, $3::timestamptz - interval '5 minutes', interval '5 minutes') s
		on conflict do nothing`, e.lotID, start, end); err != nil {
		t.Fatal(err)
	}

	hold, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(t.Context()) }()
	if _, err := hold.Exec(t.Context(), `select 1 from reservation_slot_loads
		where lot_id = $1 and slot_start >= $2 and slot_start < $3 order by slot_start for update`, e.lotID, start, end); err != nil {
		t.Fatal(err)
	}

	var (
		wg                     sync.WaitGroup
		reopenCode, createCode int
		reopenBody, createResp map[string]any
	)
	wg.Go(func() {
		createCode, createResp = (&rsvEnv{lotEnv: e.lotEnv}).post(tok, "/v1/reservations",
			map[string]any{"lot_id": e.publicID, "vehicle_id": d.VehicleID.String(), "arrival_at": "2026-12-01T14:40:00Z"})
	})
	waitBlocked(t, e.db, 1) // the create inserted its reservation and waits on the slots
	wg.Go(func() { reopenCode, reopenBody = c.reopen(id, 15) })
	waitBlocked(t, e.db, 2)
	if err := hold.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	wg.Wait()

	e.wantNoDeadlock()
	if createCode != http.StatusCreated {
		t.Fatalf("create = %d %v, want 201", createCode, createResp)
	}
	if reopenCode != http.StatusConflict || errCode(reopenBody) != "reservation.active_exists" {
		t.Fatalf("reopen = %d %v, want 409 reservation.active_exists", reopenCode, reopenBody)
	}
	if n := e.count(`select count(*) from reservations where user_id = $1 and status in ('pending_payment', 'confirmed')`, d.UserID); n != 1 {
		t.Errorf("live reservations of the driver = %d, want 1", n)
	}
	if st := e.status(id); st != "expired_no_show" || e.exceptions(id) != 0 {
		t.Errorf("status = %s exceptions = %d, want the reopen to have written nothing", st, e.exceptions(id))
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}
