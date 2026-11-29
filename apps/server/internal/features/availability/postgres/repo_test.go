package postgres_test

import (
	"testing"
	"time"

	availabilitypg "github.com/XYZLZ/MyPark/apps/server/internal/features/availability/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// reservedAt returns the reserved flag of the space after Spaces(now).
func reservedAt(t *testing.T, repo *availabilitypg.Repo, lotID int64, now time.Time, code string) (reserved bool, state string) {
	t.Helper()
	layout, err := repo.Spaces(t.Context(), lotID, now)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range layout.Spaces {
		if s.Code == code {
			return s.Reserved, s.State
		}
	}
	t.Fatalf("space %s not in the layout", code)
	return false, ""
}

// assignedEnv seeds one confirmed reservation holding E001 over [10:00, 10:35).
func assignedEnv(t *testing.T) (*availabilitypg.Repo, int64, *testsupport.TestDB, time.Time) {
	t.Helper()
	db := testsupport.NewTestDB(t)
	lotID := testsupport.SeedPilotLot(t, db)
	start := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	d := testsupport.SeedDrivers(t, db, 1)
	testsupport.SeedReservations(t, db, lotID, d, start.Add(15*time.Minute), start, start.Add(35*time.Minute), start.Add(-time.Hour))
	if _, err := db.Super.Exec(t.Context(),
		`update reservations set status = 'confirmed', confirmed_at = $2, qr_nonce = decode(md5('n'), 'hex'),
		        space_id = (select id from spaces where lot_id = $1 and code = 'E001'), space_assigned_at = $2`,
		lotID, start.Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	return availabilitypg.NewRepo(db.App), lotID, db, start
}

func TestSpaces_ReservedOnlyInWindow(t *testing.T) {
	repo, lotID, db, start := assignedEnv(t)
	for _, c := range []struct {
		at   time.Time
		want bool
	}{
		{start.Add(-time.Minute), false}, // 09:59
		{start, true},                    // 10:00, the lower bound is inclusive
		{start.Add(34 * time.Minute), true},
		{start.Add(35 * time.Minute), false}, // 10:35, the upper bound is exclusive
	} {
		if got, state := reservedAt(t, repo, lotID, c.at, "E001"); got != c.want || state != "free" {
			t.Errorf("at %s: reserved = %v, state = %s; want %v, free", c.at.Format("15:04"), got, state, c.want)
		}
	}
	if got, _ := reservedAt(t, repo, lotID, start, "E002"); got {
		t.Error("E002 has no reservation, want reserved false")
	}

	// A car on the reserved space does not hide the reservation.
	testsupport.SetSpaceStatus(t, db, lotID, "E001", "occupied", start)
	if got, state := reservedAt(t, repo, lotID, start, "E001"); !got || state != "occupied" {
		t.Errorf("occupied in the window: reserved = %v, state = %s; want true, occupied", got, state)
	}
}

func TestSpaces_CheckedInNotReserved(t *testing.T) {
	repo, lotID, db, start := assignedEnv(t)
	if got, _ := reservedAt(t, repo, lotID, start, "E001"); !got {
		t.Fatal("E001 not reserved before the check-in")
	}
	if _, err := db.Super.Exec(t.Context(), `update reservations set status = 'checked_in', checked_in_at = $1`, start); err != nil {
		t.Fatal(err)
	}
	if got, _ := reservedAt(t, repo, lotID, start, "E001"); got {
		t.Error("E001 reserved after the check-in, want false")
	}
}
