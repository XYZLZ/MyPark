package ops_test

import (
	"context"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/availability"
	availabilitypg "github.com/XYZLZ/MyPark/apps/server/internal/features/availability/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/ops"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

type fixedHolds struct{ n int }

func (h fixedHolds) EffectiveHolds(context.Context, int64, time.Time) (int, error) { return h.n, nil }
func (fixedHolds) UpcomingArrivals(context.Context, int64, time.Time, time.Duration) (int, error) {
	return 0, nil
}

func TestSnapshotBucket(t *testing.T) {
	utc := time.Date(2026, 11, 24, 10, 4, 59, 900_000_000, time.UTC)
	cases := []struct {
		name string
		in   time.Time
		want time.Time
	}{
		{"before the boundary", utc, time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)},
		{"on the boundary", time.Date(2026, 11, 24, 10, 5, 0, 0, time.UTC), time.Date(2026, 11, 24, 10, 5, 0, 0, time.UTC)},
		{"non-UTC input", utc.In(time.FixedZone("AST", -4*3600)), time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)},
	}
	for _, c := range cases {
		if got := ops.SnapshotBucket(c.in); !got.Equal(c.want) || got.Location() != time.UTC {
			t.Errorf("%s: SnapshotBucket(%v) = %v, want %v UTC", c.name, c.in, got, c.want)
		}
	}
}

func TestSnapshotter_OnePerBucket(t *testing.T) {
	db := testsupport.NewTestDB(t)
	lotID := testsupport.SeedPilotLot(t, db)
	ctx := t.Context()
	// 3 stays inside the lot, sensors see 2 occupied spaces plus one occupied
	// space that is out of service (not counted), one space is out of service.
	for _, stmt := range []string{
		`update lot_occupancy set occupied = 3 where lot_id = $1`,
		`update spaces set sensor_state = 'occupied'
		 where id in (select id from spaces where lot_id = $1 order by id limit 3)`,
		`update spaces set status = 'out_of_service'
		 where id = (select id from spaces where lot_id = $1 order by id limit 1)`,
	} {
		if _, err := db.App.Exec(ctx, stmt, lotID); err != nil {
			t.Fatalf("seed %q: %v", stmt, err)
		}
	}
	clk := testsupport.NewFakeClock(time.Date(2026, 11, 24, 10, 0, 10, 0, time.UTC))
	avail := availability.NewService(availabilitypg.NewRepo(db.App), fixedHolds{n: 2}, clk)
	snap := ops.NewSnapshotter(db.App, avail, clk)

	for _, at := range []time.Time{
		time.Date(2026, 11, 24, 10, 0, 10, 0, time.UTC),
		time.Date(2026, 11, 24, 10, 0, 40, 0, time.UTC),
		time.Date(2026, 11, 24, 10, 4, 50, 0, time.UTC),
	} {
		clk.Set(at)
		if err := snap.Run(ctx); err != nil {
			t.Fatalf("run at %v: %v", at, err)
		}
	}
	if n := countRows(t, db); n != 1 {
		t.Fatalf("rows after three runs in one bucket = %d, want 1", n)
	}
	clk.Set(time.Date(2026, 11, 24, 10, 5, 5, 0, time.UTC))
	if err := snap.Run(ctx); err != nil {
		t.Fatalf("run in the next bucket: %v", err)
	}
	if n := countRows(t, db); n != 2 {
		t.Fatalf("rows after the next bucket = %d, want 2", n)
	}

	want, err := avail.Snapshot(ctx, lotID)
	if err != nil {
		t.Fatalf("availability: %v", err)
	}
	var occupied, available, holds, sensors, capacity, effective int
	err = db.App.QueryRow(ctx, `select occupied, available, effective_holds, sensor_occupied, capacity, effective_capacity
		from occupancy_snapshots where lot_id = $1 and captured_at = $2`,
		lotID, time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)).
		Scan(&occupied, &available, &holds, &sensors, &capacity, &effective)
	if err != nil {
		t.Fatalf("read row 10:00: %v", err)
	}
	if occupied != want.Occupied || available != want.Available || holds != want.EffectiveHolds ||
		capacity != want.Capacity || effective != want.EffectiveCapacity || holds != 2 || occupied != 3 {
		t.Errorf("row = occ %d avail %d holds %d cap %d eff %d, availability = %+v", occupied, available, holds, capacity, effective, want)
	}
	if sensors != 2 {
		t.Errorf("sensor_occupied = %d, want 2 (the out-of-service space is excluded)", sensors)
	}
}

func countRows(t *testing.T, db *testsupport.TestDB) int {
	t.Helper()
	var n int
	if err := db.App.QueryRow(t.Context(), `select count(*) from occupancy_snapshots`).Scan(&n); err != nil {
		t.Fatalf("count snapshots: %v", err)
	}
	return n
}

func TestBeat_Upserts(t *testing.T) {
	db := testsupport.NewTestDB(t)
	first := time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)
	second := first.Add(15 * time.Second)
	for _, at := range []time.Time{first, second} {
		if err := ops.Beat(t.Context(), db.App, at); err != nil {
			t.Fatalf("beat: %v", err)
		}
	}
	var n int
	var seen time.Time
	err := db.App.QueryRow(t.Context(),
		`select count(*), max(last_seen_at) from service_heartbeats where name = $1`, ops.HeartbeatName).Scan(&n, &seen)
	if err != nil || n != 1 || !seen.Equal(second) {
		t.Fatalf("heartbeat rows = %d, last_seen_at = %v, %v; want 1 row at %v", n, seen, err, second)
	}
}
