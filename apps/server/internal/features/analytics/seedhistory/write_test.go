package seedhistory_test

import (
	"context"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/analytics/seedhistory"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// These tests run through db.App, which connects as mypark_app, so the grants
// are exercised too: snapshots are insert-only and reservations cannot be
// deleted, and the seed needs neither.

var seedNow = time.Date(2026, 11, 26, 15, 0, 0, 0, time.UTC)

func lotLoc(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("America/Santo_Domingo")
	if err != nil {
		t.Fatalf("load location: %v", err)
	}
	return loc
}

type fixture struct {
	db    *testsupport.TestDB
	lotID int64
	tx    database.TxRunnerPort
	loc   *time.Location
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	db := testsupport.NewTestDB(t)
	return fixture{
		db: db, lotID: testsupport.SeedPilotLot(t, db),
		tx: database.NewTxRunner(db.App), loc: lotLoc(t),
	}
}

func (f fixture) seed(t *testing.T, weeks int) seedhistory.Result {
	t.Helper()
	res, err := seedhistory.Seed(t.Context(), f.tx, f.lotID, weeks, seedNow, f.loc)
	if err != nil {
		t.Fatalf("Seed: %v", err)
	}
	return res
}

func (f fixture) count(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := f.db.App.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	return n
}

func (f fixture) counts(t *testing.T) seedhistory.Result {
	t.Helper()
	return seedhistory.Result{
		Snapshots:    f.count(t, "select count(*) from occupancy_snapshots"),
		Stays:        f.count(t, "select count(*) from stays"),
		Reservations: f.count(t, "select count(*) from reservations"),
		Payments:     f.count(t, "select count(*) from payments"),
		Refunds:      f.count(t, "select count(*) from refunds"),
	}
}

func TestSeedHistory_WritesAndIsIdempotent(t *testing.T) {
	f := newFixture(t)
	res := f.seed(t, 8)

	wantStart := time.Date(2026, 10, 1, 4, 0, 0, 0, time.UTC)
	wantEnd := time.Date(2026, 11, 26, 4, 0, 0, 0, time.UTC)
	if res.Skipped || !res.Start.Equal(wantStart) || !res.End.Equal(wantEnd) {
		t.Fatalf("Result = %+v, want start %v end %v", res, wantStart, wantEnd)
	}
	if res.Snapshots != 16128 {
		t.Errorf("Snapshots = %d, want 16128", res.Snapshots)
	}
	got := f.counts(t)
	if got.Snapshots != res.Snapshots || got.Stays != res.Stays || got.Reservations != res.Reservations ||
		got.Payments != res.Payments || got.Refunds != res.Refunds {
		t.Errorf("rows in the database %+v differ from the result %+v", got, res)
	}
	if res.Stays == 0 || res.Reservations != 8*(5*15+2*4) || res.Payments == 0 || res.Refunds == 0 {
		t.Errorf("Result = %+v, want stays, 8 weeks of reservations, payments and refunds", res)
	}
	if n := f.count(t, "select count(*) from users where email like 'history+%@example.invalid'"); n != 40 {
		t.Errorf("history drivers = %d, want 40", n)
	}
	if n := f.count(t, "select count(*) from vehicles where plate_display like 'HST-%'"); n != 40 {
		t.Errorf("history vehicles = %d, want 40", n)
	}

	again := f.seed(t, 8)
	if !again.Skipped {
		t.Fatalf("second Seed = %+v, want Skipped", again)
	}
	if after := f.counts(t); after != got {
		t.Errorf("counts changed on the second Seed: %+v then %+v", got, after)
	}
}

func TestSeedHistory_RowsAreConsistent(t *testing.T) {
	f := newFixture(t)
	f.seed(t, 2)

	checks := []struct {
		name, sql string
		want      int
	}{
		{"reservation stays inside their window", `select count(*) from stays s join reservations r on r.id = s.reservation_id
			where s.entered_at < lower(r.hold_window) or s.entered_at >= upper(r.hold_window)`, 0},
		{"reservation stays of completed reservations only", `select count(*) from stays s join reservations r on r.id = s.reservation_id
			where r.status <> 'completed'`, 0},
		{"completed reservations without a stay", `select count(*) from reservations r
			where r.status = 'completed' and not exists (select 1 from stays s where s.reservation_id = r.id)`, 0},
		{"fee payments of another user", `select count(*) from payments p join reservations r on r.id = p.reservation_id
			where p.user_id <> r.user_id`, 0},
		{"refunded fees without a refund", `select count(*) from payments p
			where p.status = 'refunded' and not exists (select 1 from refunds f where f.payment_id = p.id)`, 0},
		{"refunds of a payment that is not refunded", `select count(*) from refunds f join payments p on p.id = f.payment_id
			where p.status <> 'refunded' or f.amount_cents <> p.amount_cents`, 0},
		{"stays out of order", `select count(*) from stays where not (accepted_at <= entered_at and entered_at < paid_at
			and paid_at < exited_at and exited_at <= exit_deadline_at)`, 0},
		{"reservation stays with a ticket hash", `select count(*) from stays where (credential_kind = 'ticket') <> (ticket_code_hash is not null)`, 0},
		{"parking payments dated off their stay", `select count(*) from payments p join stays s on s.id = p.stay_id
			where p.succeeded_at <> s.paid_at`, 0},
		{"history drivers with a hash, not active or not drivers", `select count(*) from users where email like 'history+%@example.invalid'
			and (password_hash is not null or status <> 'active' or role <> 'driver')`, 0},
		{"active history drivers without a password hash", `select count(*) from users where email like 'history+%@example.invalid'
			and password_hash is null and status = 'active'`, 40},
	}
	for _, c := range checks {
		if got := f.count(t, c.sql); got != c.want {
			t.Errorf("%s = %d, want %d", c.name, got, c.want)
		}
	}
}

func TestSeedHistory_EndsBeforeLiveSnapshots(t *testing.T) {
	f := newFixture(t)
	live := time.Date(2026, 11, 20, 15, 0, 0, 0, time.UTC)
	if _, err := f.db.App.Exec(t.Context(), `insert into occupancy_snapshots
		(lot_id, captured_at, occupied, available, effective_holds, sensor_occupied, capacity, effective_capacity)
		values ($1, $2, 7, 273, 0, 7, 280, 280)`, f.lotID, live); err != nil {
		t.Fatalf("insert live snapshot: %v", err)
	}
	res := f.seed(t, 8)

	if want := time.Date(2026, 11, 20, 4, 0, 0, 0, time.UTC); !res.End.Equal(want) {
		t.Fatalf("End = %v, want %v", res.End, want)
	}
	if n := f.count(t, "select count(*) from occupancy_snapshots where captured_at >= $1", res.End); n != 1 {
		t.Errorf("snapshots at or after End = %d, want only the live one", n)
	}
	var occupied, available int
	if err := f.db.App.QueryRow(t.Context(),
		"select occupied, available from occupancy_snapshots where captured_at = $1", live).Scan(&occupied, &available); err != nil {
		t.Fatalf("read live snapshot: %v", err)
	}
	if occupied != 7 || available != 273 {
		t.Errorf("live snapshot = %d/%d, want 7/273", occupied, available)
	}
	if n := f.count(t, "select count(*) from stays where exited_at >= $1", res.End); n != 0 {
		t.Errorf("%d seeded stays end after the history range", n)
	}
}

func TestSeedHistory_LeavesLiveStateAlone(t *testing.T) {
	f := newFixture(t)
	snapshot := func() (occupancy string, loads, tariffsN, policies int, tariffID, policyID int64) {
		if err := f.db.App.QueryRow(t.Context(), "select to_jsonb(o)::text from lot_occupancy o where lot_id = $1", f.lotID).Scan(&occupancy); err != nil {
			t.Fatalf("read lot_occupancy: %v", err)
		}
		loads = f.count(t, "select count(*) from reservation_slot_loads")
		tariffsN = f.count(t, "select count(*) from tariff_versions")
		policies = f.count(t, "select count(*) from policy_versions")
		if err := f.db.App.QueryRow(t.Context(), `select
			(select id from tariff_versions where lot_id = $1 and effective_from <= $2 order by id desc limit 1),
			(select id from policy_versions where lot_id = $1 and effective_from <= $2 order by id desc limit 1)`,
			f.lotID, seedNow).Scan(&tariffID, &policyID); err != nil {
			t.Fatalf("read versions in force: %v", err)
		}
		return
	}
	o1, l1, t1, p1, tid1, pid1 := snapshot()
	f.seed(t, 8)
	o2, l2, t2, p2, tid2, pid2 := snapshot()
	if o1 != o2 || l1 != l2 || t1 != t2 || p1 != p2 || tid1 != tid2 || pid1 != pid2 {
		t.Errorf("live state changed: occupancy %s -> %s, loads %d -> %d, tariffs %d -> %d, policies %d -> %d, in force %d/%d -> %d/%d",
			o1, o2, l1, l2, t1, t2, p1, p2, tid1, pid1, tid2, pid2)
	}

	for name, sql := range map[string]string{
		"open stays":                "select count(*) from stays where status in ('entry_pending', 'active', 'paid')",
		"non-succeeded payments":    "select count(*) from payments where status in ('pending', 'failed')",
		"pending or failed refunds": "select count(*) from refunds where status <> 'succeeded'",
		"non-terminal reservations": "select count(*) from reservations where status in ('pending_payment', 'confirmed', 'checked_in')",
		"gateway charges":           "select count(*) from sim_gateway_charges",
	} {
		if n := f.count(t, sql); n != 0 {
			t.Errorf("%s = %d, want 0", name, n)
		}
	}
}

func TestSeedHistory_RejectsBadInput(t *testing.T) {
	f := newFixture(t)
	if _, err := seedhistory.Seed(t.Context(), f.tx, f.lotID, 0, seedNow, f.loc); err == nil {
		t.Error("Seed with 0 weeks returned no error")
	}
	if _, err := seedhistory.Seed(t.Context(), f.tx, f.lotID, 1, seedNow, nil); err == nil {
		t.Error("Seed without a time zone returned no error")
	}
	if n := f.count(t, "select count(*) from users where email like 'history+%'"); n != 0 {
		t.Errorf("a rejected Seed wrote %d drivers", n)
	}
}

func TestSeedHistory_StaysSkippedAfterADriverErasure(t *testing.T) {
	f := newFixture(t)
	f.seed(t, 1)
	before := f.counts(t)
	// Erasure rewrites the email (EraseAuthUser), so the address is no marker.
	if _, err := f.db.App.Exec(t.Context(), `update users
		set email = 'deleted+' || public_id::text || '@deleted.invalid', status = 'deleted', deleted_at = now()
		where email = 'history+001@example.invalid'`); err != nil {
		t.Fatalf("erase history+001: %v", err)
	}
	if res := f.seed(t, 1); !res.Skipped {
		t.Fatalf("Seed after an erasure = %+v, want Skipped", res)
	}
	if after := f.counts(t); after != before {
		t.Errorf("counts changed after the skipped Seed: %+v then %+v", before, after)
	}
}
