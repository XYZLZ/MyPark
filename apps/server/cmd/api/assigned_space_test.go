package main

import (
	"net/http"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const arrival1512 = "2026-12-01T15:12:00Z"

func (e *rsvEnv) accessibleBody(d testsupport.Driver, arrival string, accessible bool) map[string]any {
	b := e.createBody(d, arrival)
	b["accessible"] = accessible
	return b
}

// mustHaveKey fails unless the object has the key, and returns its value.
func mustHaveKey(t *testing.T, obj map[string]any, key string) any {
	t.Helper()
	v, ok := obj[key]
	if !ok {
		t.Fatalf("key %q is missing from %v", key, obj)
	}
	return v
}

func TestCreate_AccessibleStored(t *testing.T) {
	e := newRsvEnv(t)
	testsupport.SetSpaceKind(t, e.db, e.lotID, "E001", "accessible")
	testsupport.SetSpaceKind(t, e.db, e.lotID, "E002", "accessible")
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	code, body := e.post(e.token(d), "/v1/reservations", e.accessibleBody(d, arrival1502, true))
	if code != http.StatusCreated {
		t.Fatalf("create = %d %v, want 201", code, body)
	}
	data := body["data"].(map[string]any)
	if got := mustHaveKey(t, data, "accessible"); got != true {
		t.Errorf("accessible = %v, want true", got)
	}
	if got := mustHaveKey(t, data, "space"); got != nil {
		t.Errorf("space = %v, want null while pending_payment", got)
	}
	if n := e.count(`select count(*) from reservations where lot_id = $1 and accessible_requested`, e.lotID); n != 1 {
		t.Errorf("accessible_requested rows = %d, want 1", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestCreate_AccessibleAbsentMeansFalse(t *testing.T) {
	e := newRsvEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	code, body := e.post(e.token(d), "/v1/reservations", e.createBody(d, arrival1502))
	if code != http.StatusCreated {
		t.Fatalf("create = %d %v, want 201", code, body)
	}
	if got := mustHaveKey(t, body["data"].(map[string]any), "accessible"); got != false {
		t.Errorf("accessible = %v, want false", got)
	}
	if n := e.count(`select count(*) from reservations where lot_id = $1 and accessible_requested`, e.lotID); n != 0 {
		t.Errorf("accessible_requested rows = %d, want 0", n)
	}
}

func TestCreate_NoAccessibleSpace(t *testing.T) {
	e := newRsvEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	code, body := e.post(e.token(d), "/v1/reservations", e.accessibleBody(d, arrival1502, true))
	if code != http.StatusConflict || errCode(body) != "reservation.no_accessible_space" {
		t.Fatalf("create = %d %v, want 409 reservation.no_accessible_space", code, body)
	}
	if n := e.count(`select count(*) from reservations where lot_id = $1`, e.lotID); n != 0 {
		t.Errorf("reservations = %d, want 0 (the insert rolled back)", n)
	}
	if n := e.count(`select count(*) from reservation_slot_loads where lot_id = $1 and held <> 0`, e.lotID); n != 0 {
		t.Errorf("slot rows with load = %d, want 0", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestCreate_AccessibleCountsPendingDemand(t *testing.T) {
	e := newRsvEnv(t)
	testsupport.SetSpaceKind(t, e.db, e.lotID, "E001", "accessible")
	ds := testsupport.SeedDrivers(t, e.db, 2)
	if code, body := e.post(e.token(ds[0]), "/v1/reservations", e.accessibleBody(ds[0], arrival1502, true)); code != http.StatusCreated {
		t.Fatalf("driver A accessible = %d %v, want 201", code, body)
	}
	code, body := e.post(e.token(ds[1]), "/v1/reservations", e.accessibleBody(ds[1], arrival1512, true))
	if code != http.StatusConflict || errCode(body) != "reservation.no_accessible_space" {
		t.Fatalf("driver B accessible = %d %v, want 409 reservation.no_accessible_space", code, body)
	}
	if code, body := e.post(e.token(ds[1]), "/v1/reservations", e.accessibleBody(ds[1], arrival1512, false)); code != http.StatusCreated {
		t.Fatalf("driver B standard = %d %v, want 201", code, body)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

// Two drivers book the lot's only accessible space for the same arrival at
// once. The slot rows serialize them (F8): both creates are held at the first
// slot row until both are blocked, then released together.
func TestCreate_AccessibleRace(t *testing.T) {
	e := newRsvEnv(t)
	testsupport.SetSpaceKind(t, e.db, e.lotID, "E001", "accessible")
	ds := testsupport.SeedDrivers(t, e.db, 2)
	// The hold window of arrival1502 (arrival 15:05, rounded up to 5 min) under
	// the seeded default policy: 15 min early, 20 min grace. cap_test.go names it.
	winStart, winEnd := capWindowStart, capWindowEnd
	testsupport.HoldSlots(t, e.db, e.lotID, winStart, winEnd, 0)
	toks := []string{e.token(ds[0]), e.token(ds[1])}

	tx, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(t.Context()) }()
	var held int
	if err := tx.QueryRow(t.Context(),
		`select held from reservation_slot_loads where lot_id = $1 and slot_start = $2 for update`, e.lotID, winStart).Scan(&held); err != nil {
		t.Fatal(err)
	}

	type res struct {
		code int
		err  string
	}
	out := make([]res, 2)
	var wg sync.WaitGroup
	for i := range ds {
		wg.Go(func() {
			code, body := e.post(toks[i], "/v1/reservations", e.accessibleBody(ds[i], arrival1502, true))
			out[i] = res{code, errCode(body)}
		})
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		var waiting int
		if err := e.db.Super.QueryRow(t.Context(), `select count(*) from pg_stat_activity
			where datname = current_database() and wait_event_type = 'Lock' and query like '%from reservation_slot_loads%for update%'`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("only %d creates blocked on the slot row, want 2", waiting)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	wg.Wait()

	created, refused := 0, 0
	for _, r := range out {
		switch {
		case r.code == http.StatusCreated:
			created++
		case r.code == http.StatusConflict && r.err == "reservation.no_accessible_space":
			refused++
		default:
			t.Errorf("unexpected answer %d %s", r.code, r.err)
		}
	}
	if created != 1 || refused != 1 {
		t.Fatalf("created = %d, refused = %d, want 1 and 1", created, refused)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestReservationRead_SpaceShape(t *testing.T) {
	e := newRsvEnv(t)
	ds := testsupport.SeedDrivers(t, e.db, 2)

	// A confirmed row on space E087 (N2 / A), set by SQL.
	id := e.seedRes(ds[0], "confirmed", rsvAt(time.Hour))
	if _, err := e.db.Super.Exec(t.Context(),
		`update reservations set space_id = (select id from spaces where lot_id = $1 and code = 'E087'),
		        space_assigned_at = $3 where public_id = $2`, e.lotID, id, rsvNow); err != nil {
		t.Fatal(err)
	}
	// A pending_payment row with no space and no accessible request.
	pendingID := e.seedRes(ds[1], "pending_payment", rsvAt(2*time.Hour))

	check := func(t *testing.T, what string, r map[string]any) {
		t.Helper()
		if got := mustHaveKey(t, r, "accessible"); got != false {
			t.Errorf("%s accessible = %v, want false", what, got)
		}
		sp, ok := mustHaveKey(t, r, "space").(map[string]any)
		if !ok {
			t.Fatalf("%s space = %v, want an object", what, r["space"])
		}
		if got := sortedKeys(sp); !slices.Equal(got, []string{"block", "code", "kind", "level"}) {
			t.Errorf("%s space keys = %v, want block, code, kind, level", what, got)
		}
		if sp["code"] != "E087" || sp["kind"] != "standard" {
			t.Errorf("%s space = %v, want E087 standard", what, sp)
		}
		lv, bl := sp["level"].(map[string]any), sp["block"].(map[string]any)
		if got := sortedKeys(lv); !slices.Equal(got, []string{"code", "name"}) || lv["code"] != "N2" || lv["name"] != "Nivel 2" {
			t.Errorf("%s level = %v, want {code N2, name Nivel 2}", what, lv)
		}
		if got := sortedKeys(bl); !slices.Equal(got, []string{"code", "name"}) || bl["code"] != "A" || bl["name"] != "Bloque A" {
			t.Errorf("%s block = %v, want {code A, name Bloque A}", what, bl)
		}
	}

	tok := e.token(ds[0])
	code, body := e.do(tok, http.MethodGet, "/v1/reservations/"+id.String(), nil)
	if code != http.StatusOK {
		t.Fatalf("get = %d %v", code, body)
	}
	check(t, "get", body["data"].(map[string]any))

	code, body = e.do(tok, http.MethodGet, "/v1/reservations?scope=active", nil)
	if code != http.StatusOK {
		t.Fatalf("list = %d %v", code, body)
	}
	items := body["data"].([]any)
	if len(items) != 1 {
		t.Fatalf("list has %d items, want 1", len(items))
	}
	check(t, "list", items[0].(map[string]any))

	var v2 string
	if err := e.db.Super.QueryRow(t.Context(),
		`insert into vehicles (user_id, plate_normalized, plate_display, make, model, color)
		 values ($1, 'ZZ' || upper(substr(md5(random()::text), 1, 6)), 'ZZ1234', 'Honda', 'Civic', 'Rojo')
		 returning public_id::text`, ds[0].UserID).Scan(&v2); err != nil {
		t.Fatal(err)
	}
	code, body = e.do(tok, http.MethodPatch, "/v1/reservations/"+id.String(), map[string]any{"vehicle_id": v2})
	if code != http.StatusOK {
		t.Fatalf("patch = %d %v", code, body)
	}
	check(t, "patch", body["data"].(map[string]any))

	// The space is null (the key present) while the reservation has none.
	code, body = e.do(e.token(ds[1]), http.MethodGet, "/v1/reservations/"+pendingID.String(), nil)
	if code != http.StatusOK {
		t.Fatalf("get pending = %d %v", code, body)
	}
	pending := body["data"].(map[string]any)
	if got := mustHaveKey(t, pending, "space"); got != nil {
		t.Errorf("pending space = %v, want null", got)
	}
	if got := mustHaveKey(t, pending, "accessible"); got != false {
		t.Errorf("pending accessible = %v, want false", got)
	}
}

// The D5 capacity query counts only live, in-service accessible spaces and
// only demand that still holds one: confirmed, checked_in, or a pending_payment
// booking inside its payment deadline, over an overlapping window. One
// accessible space (E001); the case either removes it from the count or adds
// demand, then a driver books accessible for arrival1502 (window 14:50-15:25).
func TestCreate_AccessibleCapacityFilters(t *testing.T) {
	type tc struct {
		name  string
		setup func(e *rsvEnv, other testsupport.Driver)
		want  int
	}
	// demand seeds another driver's accessible reservation in the given state.
	demand := func(status string, arrival time.Time, lateDue bool) func(e *rsvEnv, other testsupport.Driver) {
		return func(e *rsvEnv, other testsupport.Driver) {
			id := e.seedRes(other, status, arrival)
			due := rsvNow.Add(10 * time.Minute) // the deadline seedRes gives
			if lateDue {
				due = rsvNow.Add(-time.Minute)
			}
			if _, err := e.db.Super.Exec(e.t.Context(),
				`update reservations set accessible_requested = true, payment_due_at = $2 where public_id = $1`, id, due); err != nil {
				e.t.Fatal(err)
			}
		}
	}
	overlap := time.Date(2026, 12, 1, 15, 5, 0, 0, time.UTC)
	later := time.Date(2026, 12, 1, 18, 0, 0, 0, time.UTC)
	cases := []tc{
		{"baseline: one free accessible space", func(*rsvEnv, testsupport.Driver) {}, http.StatusCreated},
		{"out of service space is not counted", func(e *rsvEnv, _ testsupport.Driver) {
			testsupport.SetSpaceStatus(e.t, e.db, e.lotID, "E001", "out_of_service", rsvNow)
		}, http.StatusConflict},
		{"retired space is not counted", func(e *rsvEnv, _ testsupport.Driver) {
			if _, err := e.db.Super.Exec(e.t.Context(),
				`update spaces set retired_at = $2 where lot_id = $1 and code = 'E001'`, e.lotID, rsvNow); err != nil {
				e.t.Fatal(err)
			}
		}, http.StatusConflict},
		{"pending past its payment deadline does not consume", demand("pending_payment", overlap, true), http.StatusCreated},
		{"cancelled does not consume", demand("cancelled", overlap, false), http.StatusCreated},
		{"expired does not consume", demand("expired_unpaid", overlap, false), http.StatusCreated},
		{"non-overlapping window does not consume", demand("confirmed", later, false), http.StatusCreated},
		{"live pending overlapping consumes", demand("pending_payment", overlap, false), http.StatusConflict},
		{"confirmed overlapping consumes", demand("confirmed", overlap, false), http.StatusConflict},
		{"checked_in overlapping consumes", demand("checked_in", overlap, false), http.StatusConflict},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newRsvEnv(t)
			testsupport.SetSpaceKind(t, e.db, e.lotID, "E001", "accessible")
			ds := testsupport.SeedDrivers(t, e.db, 2)
			c.setup(e, ds[1])
			code, body := e.post(e.token(ds[0]), "/v1/reservations", e.accessibleBody(ds[0], arrival1502, true))
			if code != c.want {
				t.Fatalf("create = %d %v, want %d", code, body, c.want)
			}
			if code == http.StatusConflict && errCode(body) != "reservation.no_accessible_space" {
				t.Errorf("error = %q, want reservation.no_accessible_space", errCode(body))
			}
		})
	}
}
