package ops_test

import (
	"context"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/ops"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

func TestNextDriftSince(t *testing.T) {
	now := time.Date(2026, 11, 24, 10, 5, 0, 0, time.UTC)
	since := time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)
	cases := []struct {
		name  string
		gap   int
		since *time.Time
		want  *time.Time
	}{
		{"gap 2 is no drift", 2, nil, nil},
		{"gap 2 clears an existing since", 2, &since, nil},
		{"gap 3 starts the timer now", 3, nil, &now},
		{"gap 5 keeps the existing since", 5, &since, &since},
		{"gap -3 (sensors above the counter) counts by abs", -3, nil, &now},
		{"gap -2 is no drift", -2, &since, nil},
	}
	for _, c := range cases {
		got := ops.NextDriftSince(c.gap, c.since, now)
		if (got == nil) != (c.want == nil) || (got != nil && !got.Equal(*c.want)) {
			t.Errorf("%s: NextDriftSince(%d, %v) = %v, want %v", c.name, c.gap, c.since, got, c.want)
		}
	}
}

func TestDriftDue(t *testing.T) {
	since := time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)
	if ops.DriftDue(nil, since.Add(time.Hour)) {
		t.Error("DriftDue(nil) = true, want false")
	}
	if ops.DriftDue(&since, since.Add(ops.DriftHold-time.Second)) {
		t.Error("DriftDue at 9m59s = true, want false")
	}
	if !ops.DriftDue(&since, since.Add(ops.DriftHold)) {
		t.Error("DriftDue at 10m = false, want true")
	}
}

var t10 = time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)

type reconcileFixture struct {
	db    *testsupport.TestDB
	lotID int64
	clk   *testsupport.FakeClock
	rec   *ops.Reconciler
}

func newReconcileFixture(t *testing.T) *reconcileFixture {
	t.Helper()
	db := testsupport.NewTestDB(t)
	lotID := testsupport.SeedPilotLot(t, db)
	clk := testsupport.NewFakeClock(t10)
	f := &reconcileFixture{db: db, lotID: lotID, clk: clk,
		rec: ops.NewReconciler(db.App, clk, slog.New(slog.NewTextHandler(io.Discard, nil)))}
	var sensors int
	if err := db.App.QueryRow(t.Context(), `select count(*) from spaces
		where lot_id = $1 and sensor_state = 'occupied' and status <> 'out_of_service'`, lotID).Scan(&sensors); err != nil || sensors != 0 {
		t.Fatalf("baseline sensor occupied = %d, %v; want 0", sensors, err)
	}
	return f
}

// setGap makes the stay counter n above the sensors (which report nothing).
func (f *reconcileFixture) setGap(t *testing.T, lotID int64, n int) {
	t.Helper()
	if _, err := f.db.App.Exec(t.Context(), `update lot_occupancy set occupied = $2 where lot_id = $1`, lotID, n); err != nil {
		t.Fatalf("set occupied: %v", err)
	}
}

func (f *reconcileFixture) runAt(t *testing.T, at time.Time) {
	t.Helper()
	f.clk.Set(at)
	if err := f.rec.Run(t.Context()); err != nil {
		t.Fatalf("run at %v: %v", at.Format(time.TimeOnly), err)
	}
}

func (f *reconcileFixture) count(t *testing.T, lotID int64, kind string) int {
	t.Helper()
	var n int
	if err := f.db.App.QueryRow(t.Context(),
		`select count(*) from reconciliation_alerts where lot_id = $1 and kind = $2`, lotID, kind).Scan(&n); err != nil {
		t.Fatalf("count %s: %v", kind, err)
	}
	return n
}

func (f *reconcileFixture) driftSince(t *testing.T) *time.Time {
	t.Helper()
	var since *time.Time
	if err := f.db.App.QueryRow(t.Context(),
		`select drift_since from reconciliation_state where lot_id = $1`, f.lotID).Scan(&since); err != nil {
		t.Fatalf("read drift_since: %v", err)
	}
	return since
}

// listenAlerts subscribes a dedicated connection to alert_changed.
func listenAlerts(t *testing.T, db *testsupport.TestDB) func(wait time.Duration) (string, bool) {
	t.Helper()
	conn, err := db.App.Acquire(t.Context())
	if err != nil {
		t.Fatalf("acquire: %v", err)
	}
	t.Cleanup(func() {
		_, _ = conn.Exec(context.Background(), "unlisten *")
		conn.Release()
	})
	if _, err := conn.Exec(t.Context(), "listen alert_changed"); err != nil {
		t.Fatalf("listen: %v", err)
	}
	return func(wait time.Duration) (string, bool) {
		ctx, cancel := context.WithTimeout(t.Context(), wait)
		defer cancel()
		n, err := conn.Conn().WaitForNotification(ctx)
		if err != nil {
			return "", false
		}
		return n.Payload, true
	}
}

func TestReconciler_DriftTimer(t *testing.T) {
	f := newReconcileFixture(t)
	next := listenAlerts(t, f.db)
	f.setGap(t, f.lotID, 3)

	f.runAt(t, t10)
	f.runAt(t, t10.Add(9*time.Minute+59*time.Second))
	if n := f.count(t, f.lotID, "sensor_drift"); n != 0 {
		t.Fatalf("sensor_drift alerts before 10 min = %d, want 0", n)
	}
	f.runAt(t, t10.Add(10*time.Minute))
	if n := f.count(t, f.lotID, "sensor_drift"); n != 1 {
		t.Fatalf("sensor_drift alerts at 10 min = %d, want 1", n)
	}
	f.runAt(t, t10.Add(11*time.Minute))
	if n := f.count(t, f.lotID, "sensor_drift"); n != 1 {
		t.Fatalf("sensor_drift alerts at 11 min = %d, want still 1", n)
	}

	var details map[string]string
	var openedAt time.Time
	if err := f.db.App.QueryRow(t.Context(), `select details, opened_at from reconciliation_alerts
		where lot_id = $1 and kind = 'sensor_drift'`, f.lotID).Scan(&details, &openedAt); err != nil {
		t.Fatalf("read alert: %v", err)
	}
	if details["occupied"] != "3" || details["sensor_occupied"] != "0" || details["since"] != "2026-11-24T10:00:00Z" ||
		len(details) != 3 || !openedAt.Equal(t10.Add(10*time.Minute)) {
		t.Errorf("alert details = %v opened %v, want occupied 3, sensor_occupied 0, since 10:00Z, opened 10:10", details, openedAt)
	}
	if got, ok := next(5 * time.Second); !ok || got == "" {
		t.Fatalf("no alert_changed after the alert opened")
	}
	if got, ok := next(300 * time.Millisecond); ok {
		t.Errorf("extra alert_changed %q, want exactly one", got)
	}
	if since := f.driftSince(t); since == nil || !since.Equal(t10) {
		t.Errorf("drift_since = %v, want 10:00 (kept while the alert is open)", since)
	}
}

func TestReconciler_DriftHealsBeforeHold(t *testing.T) {
	f := newReconcileFixture(t)
	f.setGap(t, f.lotID, 3)
	f.runAt(t, t10)
	f.setGap(t, f.lotID, 1)
	f.runAt(t, t10.Add(5*time.Minute))
	if since := f.driftSince(t); since != nil {
		t.Fatalf("drift_since after healing = %v, want null", since)
	}
	f.setGap(t, f.lotID, 3)
	f.runAt(t, t10.Add(6*time.Minute))
	f.runAt(t, t10.Add(15*time.Minute+59*time.Second))
	if n := f.count(t, f.lotID, "sensor_drift"); n != 0 {
		t.Fatalf("sensor_drift alerts before 10:16 = %d, want 0 (the timer restarted at 10:06)", n)
	}
	f.runAt(t, t10.Add(16*time.Minute))
	if n := f.count(t, f.lotID, "sensor_drift"); n != 1 {
		t.Fatalf("sensor_drift alerts at 10:16 = %d, want 1", n)
	}
}

func TestReconciler_ParallelRunsNoDuplicates(t *testing.T) {
	f := newReconcileFixture(t)
	f.setGap(t, f.lotID, 4)
	f.runAt(t, t10)
	f.clk.Set(t10.Add(10 * time.Minute))
	var wg sync.WaitGroup
	errs := make([]error, 2)
	for i := range errs {
		wg.Go(func() { errs[i] = f.rec.Run(t.Context()) })
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("run %d: %v", i, err)
		}
	}
	if n := f.count(t, f.lotID, "sensor_drift"); n != 1 {
		t.Fatalf("sensor_drift alerts after two parallel runs = %d, want 1", n)
	}
}

// seedStay inserts a ticket stay in status, entered at entered; a paid stay
// gets its exit deadline at deadline.
func seedStay(t *testing.T, db *testsupport.TestDB, lotID int64, status string, entered, deadline time.Time) string {
	t.Helper()
	var paidAt, exitDeadline *time.Time
	if status == "paid" {
		p := deadline.Add(-15 * time.Minute)
		paidAt, exitDeadline = &p, &deadline
	}
	var publicID string
	if err := db.App.QueryRow(t.Context(),
		`insert into stays (lot_id, credential_kind, ticket_code_hash, status, tariff_version_id,
		                    accepted_at, entered_at, paid_at, exit_deadline_at, updated_at)
		 select $1, 'ticket', sha256(gen_random_uuid()::text::bytea), $2, v.id, $3, $3, $4, $5, $3
		 from (select id from tariff_versions where lot_id = $1 order by effective_from desc limit 1) v
		 returning public_id::text`,
		lotID, status, entered, paidAt, exitDeadline).Scan(&publicID); err != nil {
		t.Fatalf("seed %s stay: %v", status, err)
	}
	return publicID
}

func TestReconciler_StayOverrun(t *testing.T) {
	f := newReconcileFixture(t)
	second := testsupport.SeedSecondLot(t, f.db)
	now := t10
	long := seedStay(t, f.db, f.lotID, "active", now.Add(-24*time.Hour-time.Minute), time.Time{})
	seedStay(t, f.db, f.lotID, "active", now.Add(-23*time.Hour-59*time.Minute), time.Time{})
	late := seedStay(t, f.db, f.lotID, "paid", now.Add(-3*time.Hour), now.Add(-61*time.Minute))
	seedStay(t, f.db, f.lotID, "paid", now.Add(-3*time.Hour), now.Add(-59*time.Minute))
	other := seedStay(t, f.db, second, "active", now.Add(-25*time.Hour), time.Time{})

	f.runAt(t, now)
	f.runAt(t, now.Add(time.Minute))

	rows, err := f.db.App.Query(t.Context(), `select lot_id, details, opened_at from reconciliation_alerts
		where kind = 'stay_overrun' order by id`)
	if err != nil {
		t.Fatalf("read alerts: %v", err)
	}
	defer rows.Close()
	got := map[string]map[string]string{}
	lots := map[string]int64{}
	for rows.Next() {
		var lot int64
		var details map[string]string
		var openedAt time.Time
		if err := rows.Scan(&lot, &details, &openedAt); err != nil {
			t.Fatalf("scan: %v", err)
		}
		if _, dup := got[details["stay_id"]]; dup {
			t.Errorf("duplicate stay_overrun for stay %s", details["stay_id"])
		}
		if !openedAt.Equal(now) {
			t.Errorf("stay %s opened_at = %v, want the first run's clock %v", details["stay_id"], openedAt, now)
		}
		got[details["stay_id"]], lots[details["stay_id"]] = details, lot
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	want := map[string]struct {
		lot    int64
		status string
		since  string
	}{
		long:  {f.lotID, "active", "2026-11-23T09:59:00Z"},
		late:  {f.lotID, "paid", "2026-11-24T08:59:00Z"},
		other: {second, "active", "2026-11-23T09:00:00Z"},
	}
	if len(got) != len(want) {
		t.Fatalf("stay_overrun alerts = %v, want one each for %v", got, want)
	}
	for id, w := range want {
		d := got[id]
		if d == nil || lots[id] != w.lot || d["status"] != w.status || d["since"] != w.since || len(d) != 3 {
			t.Errorf("stay %s alert = lot %d %v, want lot %d status %s since %s", id, lots[id], d, w.lot, w.status, w.since)
		}
	}
}
