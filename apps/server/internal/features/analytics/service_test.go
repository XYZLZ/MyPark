package analytics

import (
	"errors"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// testNow is a Thursday; the ranges below end on or before it.
var testNow = utc("2026-11-26T15:00:00Z")

var adminP = authz.Principal{UserID: 1, Role: authz.RoleAdmin}

type svcFixture struct {
	db    *testsupport.TestDB
	lotID int64
	svc   *Service
	loc   *time.Location
}

func newSvcFixture(t *testing.T) svcFixture {
	t.Helper()
	db := testsupport.NewTestDB(t)
	return svcFixture{
		db: db, lotID: testsupport.SeedPilotLot(t, db), loc: lotLoc(t),
		svc: New(Deps{
			Tx: database.NewTxRunner(db.App), Pool: db.App,
			Clock: testsupport.NewFakeClock(testNow),
		}),
	}
}

// snap inserts a snapshot with the given lot, instant, occupied and capacity.
// available is capacity - occupied.
func (f svcFixture) snap(t *testing.T, lotID int64, at string, occupied, capacity int) {
	t.Helper()
	f.snapRaw(t, lotID, at, occupied, capacity-occupied, capacity)
}

func (f svcFixture) snapRaw(t *testing.T, lotID int64, at string, occupied, available, capacity int) {
	t.Helper()
	_, err := f.db.App.Exec(t.Context(),
		`insert into occupancy_snapshots (lot_id, captured_at, occupied, available, effective_holds,
		                                  sensor_occupied, capacity, effective_capacity)
		 values ($1, $2, $3, $4, 0, $3, $5, $5)`,
		lotID, utc(at), occupied, available, capacity)
	if err != nil {
		t.Fatalf("insert snapshot %s: %v", at, err)
	}
}

func (f svcFixture) rng(t *testing.T, from, to string) Range {
	t.Helper()
	r, err := ParseRange(from, to, testNow, f.loc)
	if err != nil {
		t.Fatalf("ParseRange(%s, %s): %v", from, to, err)
	}
	return r
}

func ptrVal(t *testing.T, p *float64) float64 {
	t.Helper()
	if p == nil {
		t.Fatal("want a percentage, got nil")
	}
	return *p
}

func TestAnalytics_OccupancyBuckets(t *testing.T) {
	f := newSvcFixture(t)
	// Local (UTC-4) Monday 2026-11-23: 10:00 and 10:05, then 12:00. 11:00 is missing.
	f.snap(t, f.lotID, "2026-11-23T14:00:00Z", 100, 280)
	f.snap(t, f.lotID, "2026-11-23T14:05:00Z", 200, 280)
	f.snap(t, f.lotID, "2026-11-23T16:00:00Z", 140, 280)

	t.Run("2 days is 5m with one point per snapshot", func(t *testing.T) {
		got, err := f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-24"))
		if err != nil {
			t.Fatal(err)
		}
		if got.Granularity != Gran5m || len(got.Points) != 3 {
			t.Fatalf("granularity %q with %d points, want 5m with 3", got.Granularity, len(got.Points))
		}
		if got.From != "2026-11-23" || got.To != "2026-11-24" {
			t.Errorf("range = %s..%s", got.From, got.To)
		}
		p := got.Points[1]
		if p.BucketStart != "2026-11-23T14:05:00Z" || p.OccupiedAvg != 200 || p.AvailableAvg != 80 || p.Samples != 1 {
			t.Errorf("point = %+v", p)
		}
	})

	t.Run("10 days is 1h, a missing hour is absent", func(t *testing.T) {
		got, err := f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-11-17", "2026-11-26"))
		if err != nil {
			t.Fatal(err)
		}
		if got.Granularity != Gran1h || len(got.Points) != 2 {
			t.Fatalf("granularity %q with %d points, want 1h with 2", got.Granularity, len(got.Points))
		}
		p := got.Points[0]
		if p.BucketStart != "2026-11-23T14:00:00Z" || p.OccupiedAvg != 150 || p.AvailableAvg != 130 ||
			p.EffectiveCapacityAvg != 280 || p.Samples != 2 {
			t.Errorf("point = %+v", p)
		}
		if v := ptrVal(t, p.OccupancyPct); v != 53.6 {
			t.Errorf("occupancy_pct = %v, want 53.6", v)
		}
		if got.Points[1].BucketStart != "2026-11-23T16:00:00Z" {
			t.Errorf("second bucket = %s, want 16:00Z (the 15:00Z hour is absent)", got.Points[1].BucketStart)
		}
	})

	t.Run("40 days is 1d from local midnight", func(t *testing.T) {
		got, err := f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-10-18", "2026-11-26"))
		if err != nil {
			t.Fatal(err)
		}
		if got.Granularity != Gran1d || len(got.Points) != 1 {
			t.Fatalf("granularity %q with %d points, want 1d with 1", got.Granularity, len(got.Points))
		}
		if p := got.Points[0]; p.BucketStart != "2026-11-23T04:00:00Z" || p.Samples != 3 {
			t.Errorf("point = %+v, want the 2026-11-23T04:00Z day with 3 samples", p)
		}
	})
}

func TestAnalytics_HeatmapLocalBuckets(t *testing.T) {
	f := newSvcFixture(t)
	f.snap(t, f.lotID, "2026-11-23T03:55:00Z", 140, 280) // Sunday 23:55 local
	f.snap(t, f.lotID, "2026-11-23T04:00:00Z", 280, 280) // Monday 00:00 local

	got, err := f.svc.Heatmap(t.Context(), adminP, f.rng(t, "2026-11-22", "2026-11-23"))
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Cells) != 168 {
		t.Fatalf("cells = %d, want 168", len(got.Cells))
	}
	for i, c := range got.Cells {
		if c.Weekday != i/24+1 || c.Hour != i%24 {
			t.Fatalf("cell %d = (%d, %d), want (%d, %d)", i, c.Weekday, c.Hour, i/24+1, i%24)
		}
	}
	sun := got.Cells[6*24+23]
	if v := ptrVal(t, sun.OccupancyPct); v != 50 || sun.Samples != 1 {
		t.Errorf("cell (7, 23) = %+v, want 50%% with 1 sample", sun)
	}
	mon := got.Cells[0]
	if v := ptrVal(t, mon.OccupancyPct); v != 100 || mon.Samples != 1 {
		t.Errorf("cell (1, 0) = %+v, want 100%% with 1 sample", mon)
	}
	for i, c := range got.Cells {
		if i == 6*24+23 || i == 0 {
			continue
		}
		if c.OccupancyPct != nil || c.Samples != 0 {
			t.Fatalf("cell %d = %+v, want empty", i, c)
		}
	}

	only, err := f.svc.Heatmap(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"))
	if err != nil {
		t.Fatal(err)
	}
	if c := only.Cells[6*24+23]; c.Samples != 0 {
		t.Errorf("range 2026-11-23 still counts the 03:55Z snapshot: %+v", c)
	}
	if c := only.Cells[0]; c.Samples != 1 {
		t.Errorf("range 2026-11-23 lost the 04:00Z snapshot: %+v", c)
	}
}

func TestAnalytics_HeatmapZeroCapacity(t *testing.T) {
	f := newSvcFixture(t)
	f.snapRaw(t, f.lotID, "2026-11-23T14:00:00Z", 0, 0, 0)

	got, err := f.svc.Heatmap(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"))
	if err != nil {
		t.Fatalf("zero capacity must not fail: %v", err)
	}
	if c := got.Cells[10]; c.OccupancyPct != nil || c.Samples != 1 {
		t.Errorf("cell (1, 10) = %+v, want null pct and 1 sample", c)
	}

	occ, err := f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"))
	if err != nil {
		t.Fatal(err)
	}
	if len(occ.Points) != 1 || occ.Points[0].OccupancyPct != nil || occ.Points[0].Samples != 1 {
		t.Errorf("points = %+v, want one bucket with null pct", occ.Points)
	}
}

func TestAnalytics_PeaksOrderAndFullRuns(t *testing.T) {
	t.Run("ties go to the earlier weekday and hour", func(t *testing.T) {
		f := newSvcFixture(t)
		f.snap(t, f.lotID, "2026-11-24T14:00:00Z", 252, 280) // Tuesday 10:00 local, 90%
		f.snap(t, f.lotID, "2026-11-23T15:00:00Z", 252, 280) // Monday 11:00 local, 90%
		f.snap(t, f.lotID, "2026-11-23T16:00:00Z", 140, 280) // Monday 12:00 local, 50%
		r := f.rng(t, "2026-11-23", "2026-11-24")

		got, err := f.svc.Peaks(t.Context(), adminP, r, 5)
		if err != nil {
			t.Fatal(err)
		}
		if got.N != 5 || len(got.Cells) != 3 {
			t.Fatalf("n %d with %d cells, want 5 with 3", got.N, len(got.Cells))
		}
		want := []PeakCell{
			{Rank: 1, Weekday: 1, Hour: 11, OccupancyPct: 90, Samples: 1},
			{Rank: 2, Weekday: 2, Hour: 10, OccupancyPct: 90, Samples: 1},
			{Rank: 3, Weekday: 1, Hour: 12, OccupancyPct: 50, Samples: 1},
		}
		for i, w := range want {
			if got.Cells[i] != w {
				t.Errorf("cell %d = %+v, want %+v", i, got.Cells[i], w)
			}
		}
		if got.TimesFull != 0 {
			t.Errorf("times_full = %d, want 0", got.TimesFull)
		}

		one, err := f.svc.Peaks(t.Context(), adminP, r, 1)
		if err != nil {
			t.Fatal(err)
		}
		if len(one.Cells) != 1 || one.Cells[0].Weekday != 1 || one.Cells[0].Hour != 11 {
			t.Errorf("n=1 cells = %+v, want only (1, 11)", one.Cells)
		}
	})

	t.Run("a gap splits a full run", func(t *testing.T) {
		f := newSvcFixture(t)
		f.snap(t, f.lotID, "2026-11-23T14:00:00Z", 280, 280)
		f.snap(t, f.lotID, "2026-11-23T14:05:00Z", 280, 280)
		f.snap(t, f.lotID, "2026-11-23T14:15:00Z", 280, 280)
		f.snap(t, f.lotID, "2026-11-23T14:20:00Z", 100, 280)

		got, err := f.svc.Peaks(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), 5)
		if err != nil {
			t.Fatal(err)
		}
		if got.TimesFull != 2 {
			t.Errorf("times_full = %d, want 2", got.TimesFull)
		}
	})
}

func TestAnalytics_EmptyRange(t *testing.T) {
	f := newSvcFixture(t)
	r := f.rng(t, "2026-11-23", "2026-11-23")

	occ, err := f.svc.Occupancy(t.Context(), adminP, r)
	if err != nil {
		t.Fatal(err)
	}
	if occ.Points == nil || len(occ.Points) != 0 {
		t.Errorf("points = %#v, want an empty non-nil slice", occ.Points)
	}
	hm, err := f.svc.Heatmap(t.Context(), adminP, r)
	if err != nil {
		t.Fatal(err)
	}
	if len(hm.Cells) != 168 {
		t.Fatalf("cells = %d, want 168", len(hm.Cells))
	}
	for i, c := range hm.Cells {
		if c.OccupancyPct != nil || c.Samples != 0 {
			t.Fatalf("cell %d = %+v, want null and 0 samples", i, c)
		}
	}
	pk, err := f.svc.Peaks(t.Context(), adminP, r, 5)
	if err != nil {
		t.Fatal(err)
	}
	if pk.Cells == nil || len(pk.Cells) != 0 || pk.TimesFull != 0 {
		t.Errorf("peaks = %+v, want empty non-nil cells and 0 full", pk)
	}
}

func TestAnalytics_OtherLotIgnored(t *testing.T) {
	f := newSvcFixture(t)
	other := testsupport.SeedSecondLot(t, f.db)
	f.snap(t, other, "2026-11-23T14:00:00Z", 10, 10)
	f.snap(t, other, "2026-11-23T14:05:00Z", 10, 10)
	r := f.rng(t, "2026-11-23", "2026-11-23")

	occ, err := f.svc.Occupancy(t.Context(), adminP, r)
	if err != nil {
		t.Fatal(err)
	}
	hm, err := f.svc.Heatmap(t.Context(), adminP, r)
	if err != nil {
		t.Fatal(err)
	}
	pk, err := f.svc.Peaks(t.Context(), adminP, r, 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(occ.Points) != 0 || hm.Cells[10].Samples != 0 || len(pk.Cells) != 0 || pk.TimesFull != 0 {
		t.Errorf("the second lot leaked: occupancy %+v, cell %+v, peaks %+v", occ.Points, hm.Cells[10], pk)
	}
}

// TestAnalytics_DriverForbidden covers the methods that exist so far; the
// reservation and revenue reads extend it.
func TestAnalytics_DriverForbidden(t *testing.T) {
	f := newSvcFixture(t)
	driver := authz.Principal{UserID: 2, Role: authz.RoleDriver}
	r := f.rng(t, "2026-11-23", "2026-11-23")

	calls := map[string]func() error{
		"Occupancy": func() error { _, err := f.svc.Occupancy(t.Context(), driver, r); return err },
		"Heatmap":   func() error { _, err := f.svc.Heatmap(t.Context(), driver, r); return err },
		"Peaks":     func() error { _, err := f.svc.Peaks(t.Context(), driver, r, 5); return err },
	}
	for name, call := range calls {
		var ae *apperr.Error
		if err := call(); !errors.As(err, &ae) || ae.Kind != apperr.KindForbidden || ae.Code != errcodes.AuthForbidden {
			t.Errorf("%s: err = %v, want 403 auth.forbidden", name, err)
		}
	}
}

func TestAnalytics_OccupiedAboveCapacityIsClamped(t *testing.T) {
	f := newSvcFixture(t)
	// Spaces out of service with cars still inside: occupied 300 over a capacity of 250.
	f.snapRaw(t, f.lotID, "2026-11-23T14:00:00Z", 300, 0, 250)
	f.snapRaw(t, f.lotID, "2026-11-23T14:05:00Z", 125, 125, 250)
	r := f.rng(t, "2026-11-23", "2026-11-23")

	occ, err := f.svc.Occupancy(t.Context(), adminP, r)
	if err != nil {
		t.Fatal(err)
	}
	if v := ptrVal(t, occ.Points[0].OccupancyPct); v != 100 {
		t.Errorf("5m point 1 pct = %v, want 100", v)
	}
	if v := ptrVal(t, occ.Points[1].OccupancyPct); v != 50 {
		t.Errorf("5m point 2 pct = %v, want 50", v)
	}
	hm, err := f.svc.Heatmap(t.Context(), adminP, r)
	if err != nil {
		t.Fatal(err)
	}
	if v := ptrVal(t, hm.Cells[10].OccupancyPct); v != 75 {
		t.Errorf("heatmap cell (1, 10) = %v, want 75 (mean of 100 and 50)", v)
	}
	pk, err := f.svc.Peaks(t.Context(), adminP, r, 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(pk.Cells) != 1 || pk.Cells[0].OccupancyPct != 75 {
		t.Errorf("peaks = %+v, want one cell at 75", pk.Cells)
	}
}

func TestAnalytics_ZeroCapacitySpellIsNotFull(t *testing.T) {
	f := newSvcFixture(t)
	f.snapRaw(t, f.lotID, "2026-11-23T14:00:00Z", 0, 0, 0)
	f.snapRaw(t, f.lotID, "2026-11-23T14:05:00Z", 0, 0, 0)
	f.snap(t, f.lotID, "2026-11-23T15:00:00Z", 280, 280)

	pk, err := f.svc.Peaks(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), 5)
	if err != nil {
		t.Fatal(err)
	}
	if pk.TimesFull != 1 {
		t.Errorf("times_full = %d, want 1 (the zero-capacity spell does not count)", pk.TimesFull)
	}
}
