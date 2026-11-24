package lots_test

import (
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/lots"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// TestSyncLotStatus_Boundaries drives the boundary job with a fake clock over
// a closure of the pilot lot; the second lot has none and never changes.
func TestSyncLotStatus_Boundaries(t *testing.T) {
	db := testsupport.NewTestDB(t)
	lot := testsupport.SeedPilotLot(t, db)
	other := testsupport.SeedSecondLot(t, db)
	start := time.Date(2026, 12, 1, 14, 0, 0, 0, time.UTC)
	end := start.Add(2 * time.Hour)
	by := testsupport.SeedDrivers(t, db, 1)[0].UserID
	testsupport.InsertClosure(t, db.App, lot, start, &end, by)

	clk := testsupport.NewFakeClock(start.Add(-time.Minute))
	c := lots.NewClosures(database.NewTxRunner(db.App), db.App, nil, nil, clk)
	state := func(id int64) (status string, version int64) {
		t.Helper()
		if err := db.App.QueryRow(t.Context(),
			`select l.status, o.version from lots l join lot_occupancy o on o.lot_id = l.id where l.id = $1`, id).
			Scan(&status, &version); err != nil {
			t.Fatal(err)
		}
		return status, version
	}
	_, v0 := state(lot)
	_, otherV := state(other)

	for _, step := range []struct {
		name    string
		at      time.Time
		status  string
		version int64
	}{
		{"before the start", start.Add(-time.Minute), "open", v0},
		{"at the start", start, "closed", v0 + 1},
		{"again at the start", start, "closed", v0 + 1},
		{"inside", start.Add(time.Hour), "closed", v0 + 1},
		{"at the end", end, "open", v0 + 2},
		{"again at the end", end, "open", v0 + 2},
	} {
		clk.Set(step.at)
		if err := c.SyncLotStatus(t.Context()); err != nil {
			t.Fatalf("%s: SyncLotStatus: %v", step.name, err)
		}
		if s, v := state(lot); s != step.status || v != step.version {
			t.Errorf("%s: lot = %s v%d, want %s v%d", step.name, s, v, step.status, step.version)
		}
	}
	if s, v := state(other); s != "open" || v != otherV {
		t.Errorf("other lot = %s v%d, want open v%d untouched", s, v, otherV)
	}
}
