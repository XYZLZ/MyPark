package reservations_test

import (
	"encoding/json"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	alertspg "github.com/XYZLZ/MyPark/apps/server/internal/features/alerts/postgres"
	auditpg "github.com/XYZLZ/MyPark/apps/server/internal/features/audit/postgres"
	notificationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/notifications/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	reservationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/reservations/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// guardEnv is the job environment plus a Guard on a fake clock.
type guardEnv struct {
	*jobEnv
	clk     *testsupport.FakeClock
	guard   *reservations.Guard
	drivers []testsupport.Driver
	next    int
}

func newGuardEnv(t *testing.T) *guardEnv {
	t.Helper()
	db := testsupport.NewTestDB(t)
	clk := testsupport.NewFakeClock(jobsNow)
	return &guardEnv{
		jobEnv: &jobEnv{t: t, db: db, lot: testsupport.SeedPilotLot(t, db)},
		clk:    clk,
		guard: reservations.NewGuard(reservations.Deps{
			Tx: database.NewTxRunner(db.App), Repo: reservationspg.NewRepo(db.App), Clock: clk,
			Log:    slog.New(slog.NewTextHandler(io.Discard, nil)),
			Notify: notificationspg.NewNotifier(clk), Alerts: alertspg.NewRecorder(), Audit: auditpg.NewRecorder(),
		}),
		drivers: testsupport.SeedDrivers(t, db, 6),
	}
}

// open inserts a confirmed reservation whose window is open now ([now-15m,
// now+20m)), on the space when code is not empty, assigned `ago` ago.
func (e *guardEnv) open(code string, ago time.Duration) int64 {
	return e.confirmedUntil(e.clk.Now().Add(20*time.Minute), code, ago)
}

// confirmedUntil inserts a confirmed reservation with window [end-35m, end).
func (e *guardEnv) confirmedUntil(end time.Time, code string, ago time.Duration) int64 {
	e.t.Helper()
	d := e.drivers[e.next]
	e.next++
	id := e.rsv(d, "confirmed", e.clk.Now(), end)
	if code != "" {
		e.exec(`update reservations set space_id = (select id from spaces where lot_id = $2 and code = $3),
		        space_assigned_at = $4 where id = $1`, id, e.lot, code, e.clk.Now().Add(-ago))
	}
	return id
}

func (e *guardEnv) occupy(code string, since time.Duration) {
	testsupport.SetSpaceStatus(e.t, e.db, e.lot, code, "occupied", e.clk.Now().Add(-since))
}

func (e *guardEnv) tick() reservations.GuardResult {
	e.t.Helper()
	r, err := e.guard.Tick(e.t.Context(), e.clk.Now())
	if err != nil {
		e.t.Fatalf("Tick: %v", err)
	}
	return r
}

func (e *guardEnv) spaceOf(id int64) (code string, waiting *time.Time) {
	e.t.Helper()
	var c *string
	if err := e.db.App.QueryRow(e.t.Context(),
		`select s.code, r.space_waiting_since from reservations r left join spaces s on s.id = r.space_id where r.id = $1`, id).
		Scan(&c, &waiting); err != nil {
		e.t.Fatal(err)
	}
	if c != nil {
		code = *c
	}
	return code, waiting
}

func (e *guardEnv) wantSpace(id int64, want string) {
	e.t.Helper()
	if got, _ := e.spaceOf(id); got != want {
		e.t.Errorf("space = %q, want %q", got, want)
	}
}

// outbox returns the payloads of the reservation's emails of one template.
func (e *guardEnv) outbox(id int64, tpl string) []map[string]string {
	e.t.Helper()
	rows, err := e.db.Super.Query(e.t.Context(),
		`select o.payload from outbox_messages o join reservations r on o.dedupe_key like o.template || ':' || r.public_id::text || '%'
		 where r.id = $1 and o.template = $2 order by o.id`, id, tpl)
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

// audits returns the space_reassigned rows of the reservation, oldest first.
func (e *guardEnv) audits(id int64) (rows []auditRow) {
	e.t.Helper()
	q, err := e.db.Super.Query(e.t.Context(),
		`select a.actor_kind, a.entity_type, a.before, a.after from audit_log a join reservations r on a.entity_id = r.public_id::text
		 where r.id = $1 and a.action = 'reservation.space_reassigned' order by a.id`, id)
	if err != nil {
		e.t.Fatal(err)
	}
	defer q.Close()
	for q.Next() {
		var a auditRow
		var before, after []byte
		if err := q.Scan(&a.actor, &a.entityType, &before, &after); err != nil {
			e.t.Fatal(err)
		}
		_ = json.Unmarshal(before, &a.before)
		_ = json.Unmarshal(after, &a.after)
		rows = append(rows, a)
	}
	return rows
}

type auditRow struct {
	actor, entityType string
	before, after     map[string]any
}

func (e *guardEnv) alert(id int64) (open int, reason string) {
	e.t.Helper()
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select count(*) filter (where a.resolved_at is null), coalesce(max(a.details->>'reason'), '')
		 from reconciliation_alerts a join reservations r on a.details->>'reservation_id' = r.public_id::text
		 where r.id = $1 and a.kind = 'space_unassigned'`, id).Scan(&open, &reason); err != nil {
		e.t.Fatal(err)
	}
	return open, reason
}

func (e *guardEnv) occupyAll() {
	e.t.Helper()
	e.exec(`update spaces set status = 'occupied', sensor_updated_at = $2 where lot_id = $1`, e.lot, e.clk.Now().Add(-time.Hour))
}

func TestGuard_ReassignsOccupied(t *testing.T) {
	e := newGuardEnv(t)
	id := e.open("E001", 2*time.Minute) // F2: assigned more than the 60 s gap ago
	e.occupy("E001", 31*time.Second)
	before := e.version()

	if r := e.tick(); r.Reassigned != 1 {
		t.Fatalf("result = %+v, want one reassignment", r)
	}
	e.wantSpace(id, "E002")
	a := e.audits(id)
	if len(a) != 1 || a[0].actor != "system" || a[0].entityType != "reservation" ||
		a[0].before["space"] != "E001" || a[0].after["space"] != "E002" || a[0].after["reason"] != "occupied" {
		t.Errorf("audit = %+v, want system E001 -> E002 occupied", a)
	}
	mails := e.outbox(id, "reservation_space_changed")
	if len(mails) != 1 || mails[0]["from_code"] != "E001" || mails[0]["to_code"] != "E002" || mails[0]["space_code"] != "E002" || mails[0]["level_code"] == "" {
		t.Errorf("emails = %v, want one E001 -> E002 with the map keys (F4)", mails)
	}
	if e.version() <= before {
		t.Error("the lot version was not bumped for a reassignment inside the window")
	}
	e.done()
}

func TestGuard_DebounceAndGap(t *testing.T) {
	e := newGuardEnv(t)
	id := e.open("E001", 10*time.Minute)
	e.occupy("E001", 20*time.Second)
	if r := e.tick(); r.Reassigned != 0 {
		t.Fatalf("debounce: result = %+v, want no change", r)
	}
	e.wantSpace(id, "E001")

	e.clk.Advance(11 * time.Second) // occupied for 31 s
	if r := e.tick(); r.Reassigned != 1 {
		t.Fatalf("after the debounce: result = %+v", r)
	}
	e.wantSpace(id, "E002")
	t0 := e.clk.Now()

	testsupport.SetSpaceStatus(t, e.db, e.lot, "E002", "occupied", t0.Add(10*time.Second))
	e.clk.Advance(45 * time.Second)
	if r := e.tick(); r.Reassigned != 0 {
		t.Fatalf("gap: result = %+v, want no change 45 s after the last reassignment", r)
	}
	e.wantSpace(id, "E002")
	e.clk.Advance(16 * time.Second) // t0+61 s
	if r := e.tick(); r.Reassigned != 1 {
		t.Fatalf("after the gap: result = %+v", r)
	}
	e.wantSpace(id, "E003") // E001 and E002 are both occupied
	e.done()
}

func TestGuard_OutOfServiceAndRetired(t *testing.T) {
	e := newGuardEnv(t)
	oos := e.open("E001", 0) // assigned this instant: the gap never applies to these reasons
	testsupport.SetSpaceStatus(t, e.db, e.lot, "E001", "out_of_service", e.clk.Now())
	future := e.confirmedUntil(e.clk.Now().Add(3*time.Hour), "E010", 0)
	e.exec(`update spaces set retired_at = $2 where lot_id = $1 and code = 'E010'`, e.lot, e.clk.Now())

	if r := e.tick(); r.Reassigned != 2 {
		t.Fatalf("result = %+v, want two reassignments", r)
	}
	e.wantSpace(oos, "E002")
	if got, _ := e.spaceOf(future); got == "" || got == "E010" || got == "E001" {
		t.Errorf("future space = %q, want a live space", got)
	}
	if a := e.audits(oos); len(a) != 1 || a[0].after["reason"] != "out_of_service" {
		t.Errorf("audit = %+v, want reason out_of_service", a)
	}
	if a := e.audits(future); len(a) != 1 || a[0].after["reason"] != "retired" || a[0].before["space"] != "E010" {
		t.Errorf("audit = %+v, want reason retired from E010", a)
	}
	if n := len(e.outbox(future, "reservation_space_changed")); n != 1 {
		t.Errorf("future retire emails = %d, want 1", n)
	}
	e.done()
}

func TestGuard_KindChanged(t *testing.T) {
	e := newGuardEnv(t)
	id := e.open("E001", 0)
	testsupport.SetSpaceKind(t, e.db, e.lot, "E001", "accessible")
	if r := e.tick(); r.Reassigned != 1 {
		t.Fatalf("result = %+v", r)
	}
	e.wantSpace(id, "E002")
	if a := e.audits(id); len(a) != 1 || a[0].after["reason"] != "kind_changed" {
		t.Errorf("audit = %+v, want reason kind_changed (F13)", a)
	}
	e.done()
}

func TestGuard_WaitingThenFreed(t *testing.T) {
	e := newGuardEnv(t)
	id := e.open("E001", 2*time.Minute)
	e.occupyAll()
	r := e.tick()
	if r.Waiting != 1 {
		t.Fatalf("result = %+v, want one entering waiting", r)
	}
	code, waiting := e.spaceOf(id)
	if code != "" || waiting == nil || !waiting.Equal(e.clk.Now()) {
		t.Fatalf("space = %q waiting = %v, want none waiting since now", code, waiting)
	}
	if n := len(e.outbox(id, "reservation_space_pending")); n != 1 {
		t.Errorf("pending emails = %d, want 1", n)
	}
	if open, reason := e.alert(id); open != 1 || reason != "no_space" {
		t.Errorf("alert = %d %q, want one open no_space", open, reason)
	}
	// F5: waiting stays waiting, with no new email and the same start.
	for range 2 {
		e.clk.Advance(30 * time.Second)
		if r := e.tick(); r.Waiting != 0 || r.Assigned != 0 {
			t.Errorf("tick while waiting = %+v, want nothing", r)
		}
	}
	if _, w := e.spaceOf(id); w == nil || !w.Equal(waiting.UTC()) {
		t.Errorf("space_waiting_since moved to %v, want %v", w, waiting)
	}
	if n := len(e.outbox(id, "reservation_space_pending")); n != 1 {
		t.Errorf("pending emails after two more ticks = %d, want 1", n)
	}

	testsupport.SetSpaceStatus(t, e.db, e.lot, "E005", "free", e.clk.Now())
	if r := e.tick(); r.Assigned != 1 {
		t.Fatalf("result = %+v, want the freed space assigned", r)
	}
	e.wantSpace(id, "E005")
	mails := e.outbox(id, "reservation_space_changed")
	if len(mails) != 1 || mails[0]["from_code"] != "" || mails[0]["to_code"] != "E005" {
		t.Errorf("emails = %v, want one with an empty from_code", mails)
	}
	a := e.audits(id)
	if len(a) != 2 || a[1].after["reason"] != "space_freed" || a[1].before["space"] != nil || a[1].after["space"] != "E005" {
		t.Errorf("audit = %+v, want occupied then space_freed", a)
	}
	if open, _ := e.alert(id); open != 0 {
		t.Errorf("open alerts = %d, want the alert resolved", open)
	}
	var by *int64
	var note string
	if err := e.db.Super.QueryRow(t.Context(),
		`select resolved_by, resolution_note from reconciliation_alerts where kind = 'space_unassigned' and resolved_at is not null`).Scan(&by, &note); err != nil {
		t.Fatal(err)
	}
	if by != nil || note != "space_assigned" {
		t.Errorf("resolved_by = %v note = %q, want null and space_assigned", by, note)
	}
	e.done()
}

func TestGuard_AccessibleWaitsForAccessible(t *testing.T) {
	e := newGuardEnv(t)
	testsupport.SetSpaceKind(t, e.db, e.lot, "E001", "accessible")
	testsupport.SetSpaceKind(t, e.db, e.lot, "E002", "accessible")
	id := e.open("E001", 2*time.Minute)
	e.exec(`update reservations set accessible_requested = true where id = $1`, id)
	e.exec(`update spaces set status = 'occupied', sensor_updated_at = $2 where lot_id = $1 and code in ('E001', 'E002')`,
		e.lot, e.clk.Now().Add(-time.Hour))

	if r := e.tick(); r.Waiting != 1 {
		t.Fatalf("result = %+v, want waiting", r)
	}
	e.wantSpace(id, "") // E003 is free but standard
	if open, reason := e.alert(id); open != 1 || reason != "no_accessible_space" {
		t.Errorf("alert = %d %q, want one open no_accessible_space", open, reason)
	}
	if p := e.outbox(id, "reservation_space_pending"); len(p) != 1 || p[0]["accessible"] != "1" {
		t.Errorf("waiting email data = %+v, want one carrying accessible=1", p)
	}
	e.done()
}

func TestGuard_BackfillsSilently(t *testing.T) {
	e := newGuardEnv(t)
	id := e.open("", 0)
	if r := e.tick(); r.Assigned != 1 {
		t.Fatalf("result = %+v", r)
	}
	e.wantSpace(id, "E001")
	if a := e.audits(id); len(a) != 1 || a[0].after["reason"] != "initial" {
		t.Errorf("audit = %+v, want reason initial", a)
	}
	if n := len(e.outbox(id, "reservation_space_changed")) + len(e.outbox(id, "reservation_space_pending")); n != 0 {
		t.Errorf("emails = %d, want none", n)
	}
	if open, _ := e.alert(id); open != 0 {
		t.Error("an alert was opened for a silent backfill")
	}
	e.done()
}

func TestGuard_ResolvesStaleAlerts(t *testing.T) {
	e := newGuardEnv(t)
	id := e.open("E001", 2*time.Minute)
	e.occupyAll()
	e.tick()
	if open, _ := e.alert(id); open != 1 {
		t.Fatalf("setup: open alerts = %d, want 1", open)
	}
	e.exec(`update reservations set status = 'cancelled', cancelled_at = $2, cancelled_by = 'admin' where id = $1`, id, e.clk.Now())
	if r := e.tick(); r.Resolved != 1 {
		t.Errorf("result = %+v, want one resolved alert", r)
	}
	var note string
	if err := e.db.Super.QueryRow(t.Context(),
		`select resolution_note from reconciliation_alerts where kind = 'space_unassigned' and resolved_at is not null`).Scan(&note); err != nil || note != "reservation_closed" {
		t.Errorf("note = %q, %v; want reservation_closed", note, err)
	}
}

func TestGuard_IgnoresAdmittedAndClosed(t *testing.T) {
	e := newGuardEnv(t)
	in := e.open("E001", 2*time.Minute)
	e.exec(`update reservations set status = 'checked_in', checked_in_at = $2 where id = $1`, in, e.clk.Now())
	closed := e.confirmedUntil(e.clk.Now().Add(-5*time.Minute), "E002", 2*time.Minute) // window ended
	e.occupy("E001", time.Minute)
	e.occupy("E002", time.Minute)
	if r := e.tick(); r != (reservations.GuardResult{}) {
		t.Errorf("result = %+v, want nothing", r)
	}
	e.wantSpace(in, "E001")
	e.wantSpace(closed, "E002")
	if n := e.count(`select count(*) from audit_log where action = 'reservation.space_reassigned'`); n != 0 {
		t.Errorf("audit rows = %d, want 0", n)
	}
}

func TestGuard_ConcurrentTicks(t *testing.T) {
	e := newGuardEnv(t)
	id := e.open("E001", 2*time.Minute)
	e.occupy("E001", time.Minute)
	var wg sync.WaitGroup
	errs := make([]error, 2)
	for i := range errs {
		wg.Go(func() { _, errs[i] = e.guard.Tick(t.Context(), e.clk.Now()) })
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			t.Errorf("Tick: %v", err)
		}
	}
	e.wantSpace(id, "E002")
	if n := len(e.audits(id)); n != 1 {
		t.Errorf("audit rows = %d, want 1", n)
	}
	if n := len(e.outbox(id, "reservation_space_changed")); n != 1 {
		t.Errorf("emails = %d, want 1", n)
	}
	e.done()
}

// SpaceChanged reassigns at once, without waiting for the tick (D12), and it
// takes no debounce for a retire.
func TestGuard_SpaceChanged(t *testing.T) {
	e := newGuardEnv(t)
	id := e.open("E001", 0)
	e.exec(`update spaces set retired_at = $2 where lot_id = $1 and code = 'E001'`, e.lot, e.clk.Now())
	if err := e.guard.SpaceChanged(t.Context(), e.lot, "E001"); err != nil {
		t.Fatalf("SpaceChanged: %v", err)
	}
	e.wantSpace(id, "E002")
	if a := e.audits(id); len(a) != 1 || a[0].after["reason"] != "retired" {
		t.Errorf("audit = %+v, want reason retired", a)
	}
	e.done()
}

// The guard-versus-guard serialization on a future window, where no lot lock
// stands in the way: two unassigned rows compete for the last usable space
// while a test connection holds the lot's assignment lock. Both ticks must queue
// on it (one locks a row, the other skips it and takes the second), and after
// the release exactly one row gets the space. Without the advisory lock the
// waiters never appear, and without it and skip locked both rows could take it.
func TestGuard_RaceFutureWindowAdvisoryLock(t *testing.T) {
	e := newGuardEnv(t)
	e.exec(`update spaces set status = 'out_of_service' where lot_id = $1 and code <> 'E001'`, e.lot)
	end := e.clk.Now().Add(3 * time.Hour)
	a, b := e.confirmedUntil(end, "", 0), e.confirmedUntil(end, "", 0)

	tx, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(t.Context()) }()
	if _, err := tx.Exec(t.Context(), `select pg_advisory_xact_lock($1)`, reservations.SpaceAssignKey(e.lot)); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	errs := make([]error, 2)
	for i := range errs {
		wg.Go(func() { _, errs[i] = e.guard.Tick(t.Context(), e.clk.Now()) })
	}
	deadline := time.Now().Add(700 * time.Millisecond) // inside the 1 s lock_timeout
	for {
		var waiting int
		if err := e.db.Super.QueryRow(t.Context(),
			`select count(*) from pg_locks where locktype = 'advisory' and not granted`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d ticks waiting on the advisory lock, want 2", waiting)
		}
		time.Sleep(2 * time.Millisecond)
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			t.Errorf("Tick: %v", err)
		}
	}
	ca, _ := e.spaceOf(a)
	cb, _ := e.spaceOf(b)
	if (ca == "E001") == (cb == "E001") {
		t.Errorf("spaces = %q and %q, want exactly one row on E001", ca, cb)
	}
	if n := e.count(`select count(*) from audit_log where action = 'reservation.space_reassigned'`); n != 1 {
		t.Errorf("audit rows = %d, want 1", n)
	}
	e.done()
}

// A waiting row that is admitted and then voided back to confirmed (M3B-60)
// keeps its waiting state; the sweep closed its alert meanwhile, so the guard
// opens one again, without a second email.
func TestGuard_WaitingAfterVoidedCheckIn(t *testing.T) {
	e := newGuardEnv(t)
	id := e.open("E001", 2*time.Minute)
	e.occupyAll()
	e.tick()
	e.exec(`update reservations set status = 'checked_in', checked_in_at = $2 where id = $1`, id, e.clk.Now())
	e.clk.Advance(30 * time.Second)
	if r := e.tick(); r.Resolved != 1 {
		t.Fatalf("result = %+v, want the alert resolved", r)
	}
	if open, _ := e.alert(id); open != 0 {
		t.Fatalf("open alerts = %d, want 0", open)
	}
	e.exec(`update reservations set status = 'confirmed', checked_in_at = null where id = $1`, id)
	e.clk.Advance(30 * time.Second)
	e.tick()
	if open, reason := e.alert(id); open != 1 || reason != "no_space" {
		t.Errorf("alert = %d %q, want one open no_space again", open, reason)
	}
	e.clk.Advance(30 * time.Second)
	e.tick()
	if open, _ := e.alert(id); open != 1 {
		t.Errorf("open alerts after another tick = %d, want 1", open)
	}
	if n := len(e.outbox(id, "reservation_space_pending")); n != 1 {
		t.Errorf("pending emails = %d, want 1", n)
	}
	e.done()
}

// A future-window retire with no replacement clears the space silently: an
// audit row, no email, no alert, no waiting state.
func TestGuard_FutureRetireWithoutReplacementClearsSilently(t *testing.T) {
	e := newGuardEnv(t)
	e.exec(`update spaces set status = 'out_of_service' where lot_id = $1 and code <> 'E001'`, e.lot)
	id := e.confirmedUntil(e.clk.Now().Add(3*time.Hour), "E001", 0)
	e.exec(`update spaces set retired_at = $2 where lot_id = $1 and code = 'E001'`, e.lot, e.clk.Now())
	if r := e.tick(); r != (reservations.GuardResult{}) {
		t.Fatalf("result = %+v, want nothing counted", r)
	}
	code, waiting := e.spaceOf(id)
	if code != "" || waiting != nil {
		t.Errorf("space = %q waiting = %v, want none and not waiting", code, waiting)
	}
	if a := e.audits(id); len(a) != 1 || a[0].before["space"] != "E001" || a[0].after["space"] != nil || a[0].after["reason"] != "retired" {
		t.Errorf("audit = %+v, want E001 -> null retired", a)
	}
	if n := len(e.outbox(id, "reservation_space_changed")) + len(e.outbox(id, "reservation_space_pending")); n != 0 {
		t.Errorf("emails = %d, want none", n)
	}
	if open, _ := e.alert(id); open != 0 {
		t.Error("an alert was opened for a future window")
	}
	e.done()
}

// An out-of-service space matters only while the window is open (D7 d).
func TestGuard_OutOfServiceFutureWindowStays(t *testing.T) {
	e := newGuardEnv(t)
	id := e.confirmedUntil(e.clk.Now().Add(3*time.Hour), "E001", 0)
	testsupport.SetSpaceStatus(t, e.db, e.lot, "E001", "out_of_service", e.clk.Now())
	if r := e.tick(); r != (reservations.GuardResult{}) {
		t.Errorf("result = %+v, want nothing", r)
	}
	e.wantSpace(id, "E001")
}

// The sensor hook right after an occupied event moves nothing: the debounce
// has not passed (D12).
func TestGuard_SpaceChangedBeforeDebounce(t *testing.T) {
	e := newGuardEnv(t)
	id := e.open("E001", 2*time.Minute)
	e.occupy("E001", 5*time.Second)
	if err := e.guard.SpaceChanged(t.Context(), e.lot, "E001"); err != nil {
		t.Fatalf("SpaceChanged: %v", err)
	}
	e.wantSpace(id, "E001")
	if n := len(e.audits(id)); n != 0 {
		t.Errorf("audit rows = %d, want 0", n)
	}
}

// A freed space helps only the bookings whose window is open (D12): a
// future-window unassigned row is left to the 30 s tick, so a hook never replays
// it one transaction at a time.
func TestGuard_SpaceChangedSkipsFutureWindowUnassigned(t *testing.T) {
	e := newGuardEnv(t)
	future := e.confirmedUntil(e.clk.Now().Add(3*time.Hour), "", 0)
	now := e.open("", 0)
	if err := e.guard.SpaceChanged(t.Context(), e.lot, "E001"); err != nil {
		t.Fatalf("SpaceChanged: %v", err)
	}
	if code, _ := e.spaceOf(now); code == "" {
		t.Error("the open-window unassigned row was not served by the hook")
	}
	e.wantSpace(future, "")
	if r := e.tick(); r.Assigned != 1 {
		t.Fatalf("tick = %+v, want the future row assigned", r)
	}
	if code, _ := e.spaceOf(future); code == "" {
		t.Error("the tick left the future-window row unassigned")
	}
	e.done()
}
