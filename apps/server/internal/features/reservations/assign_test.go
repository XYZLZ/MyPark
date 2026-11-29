package reservations_test

import (
	"github.com/google/uuid"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	reservationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/reservations/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// pickEnv is the job environment plus the Postgres repository the chooser runs on.
type pickEnv struct {
	*jobEnv
	repo    *reservationspg.Repo
	drivers []testsupport.Driver
	next    int
}

func newPickEnv(t *testing.T) *pickEnv {
	t.Helper()
	e := newJobEnv(t, nil)
	return &pickEnv{jobEnv: e, repo: reservationspg.NewRepo(e.db.App), drivers: testsupport.SeedDrivers(t, e.db, 6)}
}

// holder inserts a reservation of a fresh driver on the space, with the window
// [end-35m, end) as jobEnv.rsv builds it.
func (e *pickEnv) holder(status, spaceCode string, end time.Time) (id int64) {
	e.t.Helper()
	d := e.drivers[e.next]
	e.next++
	id = e.rsv(d, "confirmed", jobsNow, end)
	switch status {
	case "checked_in":
		e.exec(`update reservations set status = 'checked_in', checked_in_at = $2 where id = $1`, id, jobsNow)
	case "cancelled":
		e.exec(`update reservations set status = 'cancelled', cancelled_at = $2, cancelled_by = 'driver' where id = $1`, id, jobsNow)
	}
	e.exec(`update reservations set space_id = (select id from spaces where lot_id = $2 and code = $3), space_assigned_at = $4
	        where id = $1`, id, e.lot, spaceCode, jobsNow)
	return id
}

func (e *pickEnv) setSpace(code, set string) {
	e.t.Helper()
	e.exec(`update spaces set `+set+` where lot_id = $1 and code = $2`, e.lot, code)
}

func (e *pickEnv) pick(in reservations.PickInput) (reservations.Assignment, bool) {
	e.t.Helper()
	in.LotID = e.lot
	a, ok, err := e.repo.PickSpace(e.t.Context(), in)
	if err != nil {
		e.t.Fatalf("PickSpace: %v", err)
	}
	return a, ok
}

// window is [jobsNow+from, jobsNow+to).
func window(from, to time.Duration) reservations.Window {
	return reservations.Window{Start: jobsNow.Add(from), End: jobsNow.Add(to)}
}

func (e *pickEnv) wantCode(in reservations.PickInput, want string) {
	e.t.Helper()
	a, ok := e.pick(in)
	if want == "" {
		if ok {
			e.t.Errorf("pick = %s, want no space", a.Code)
		}
		return
	}
	if !ok || a.Code != want {
		e.t.Errorf("pick = %q (found %v), want %s", a.Code, ok, want)
	}
}

func TestSpaceAssignKey(t *testing.T) {
	if got, want := reservations.SpaceAssignKey(7), int64(0x4D505341)<<32|7; got != want {
		t.Errorf("key = %#x, want %#x", got, want)
	}
	if reservations.SpaceAssignKey(1) == reservations.SpaceAssignKey(2) {
		t.Error("two lots must not share a key")
	}
}

func TestPickSpace_MapOrderAndKind(t *testing.T) {
	e := newPickEnv(t)
	w := window(0, time.Hour)
	std, acc := reservations.PickInput{Window: w}, reservations.PickInput{Window: w, Accessible: true}

	a, ok := e.pick(std)
	if !ok || a.Code != "E001" || a.LevelCode != "N1" || a.LevelName != "Nivel 1" || a.BlockCode != "A" || a.BlockName != "Bloque A" {
		t.Fatalf("standard pick = %+v (found %v), want E001 in N1/A", a, ok)
	}
	e.wantCode(acc, "") // the seed has no accessible space

	e.setSpace("E002", `kind = 'accessible'`)
	e.setSpace("E003", `kind = 'accessible'`)
	e.wantCode(std, "E001")
	e.wantCode(acc, "E002")

	e.setSpace("E001", `kind = 'accessible'`)
	e.wantCode(std, "E004") // never crosses kinds
	e.wantCode(acc, "E001")
}

func TestPickSpace_SkipsOverlapsRetiredAndOOS(t *testing.T) {
	e := newPickEnv(t)
	holder := e.holder("confirmed", "E001", jobsNow.Add(35*time.Minute)) // window [0, 35m)
	e.wantCode(reservations.PickInput{Window: window(10*time.Minute, 45*time.Minute)}, "E002")
	// A window that only touches the holder's end takes E001 again.
	e.wantCode(reservations.PickInput{Window: window(35*time.Minute, 70*time.Minute)}, "E001")
	// A window that ends where the holder starts does too.
	e.wantCode(reservations.PickInput{Window: window(-35*time.Minute, 0)}, "E001")

	e.setSpace("E002", `retired_at = '2026-11-01T00:00:00Z'`)
	e.setSpace("E003", `status = 'out_of_service'`)
	e.wantCode(reservations.PickInput{Window: window(10*time.Minute, 45*time.Minute)}, "E004")
	// The reservation being placed does not block itself: the holder re-picks over
	// its own window with E002 retired and E003 out of service, and may keep E001.
	e.wantCode(reservations.PickInput{Window: window(10*time.Minute, 45*time.Minute), ReservationID: holder}, "E001")
}

func TestPickSpace_CountsCheckedIn(t *testing.T) {
	e := newPickEnv(t)
	e.holder("checked_in", "E001", jobsNow.Add(35*time.Minute))
	e.wantCode(reservations.PickInput{Window: window(10*time.Minute, 45*time.Minute)}, "E002")
}

func TestPickSpace_IgnoresInactiveReservations(t *testing.T) {
	e := newPickEnv(t)
	e.holder("cancelled", "E001", jobsNow.Add(35*time.Minute))
	e.wantCode(reservations.PickInput{Window: window(10*time.Minute, 45*time.Minute)}, "E001")
}

func TestPickSpace_FreeNow(t *testing.T) {
	e := newPickEnv(t)
	e.setSpace("E001", `status = 'occupied'`)
	w := window(-10*time.Minute, 25*time.Minute)
	e.wantCode(reservations.PickInput{Window: w, FreeNow: true}, "E002")
	e.wantCode(reservations.PickInput{Window: window(2*time.Hour, 3*time.Hour)}, "E001")
	e.wantCode(reservations.PickInput{Window: w}, "E001") // a future-style pick ignores the sensor
}

func TestPickSpace_ExcludeSpace(t *testing.T) {
	e := newPickEnv(t)
	var id int64
	if err := e.db.App.QueryRow(t.Context(), `select id from spaces where lot_id = $1 and code = 'E001'`, e.lot).Scan(&id); err != nil {
		t.Fatal(err)
	}
	e.wantCode(reservations.PickInput{Window: window(0, time.Hour), ExcludeSpaceID: id}, "E002")
}

func TestOpenSpaceUnassignedAlert_OncePerReservation(t *testing.T) {
	e := newPickEnv(t)
	id := uuid.New()
	for i := range 2 {
		if err := e.repo.OpenSpaceUnassignedAlert(t.Context(), e.lot, id, "no_space", jobsNow); err != nil {
			t.Fatalf("call %d: %v", i+1, err)
		}
	}
	if n := e.count(`select count(*) from reconciliation_alerts where kind = 'space_unassigned' and resolved_at is null
	                 and details->>'reservation_id' = $1 and details->>'reason' = 'no_space'`, id.String()); n != 1 {
		t.Errorf("open alerts = %d, want 1", n)
	}
}
