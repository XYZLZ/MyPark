package demo_test

import (
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/demo"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
	auditpg "github.com/XYZLZ/MyPark/apps/server/internal/features/audit/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/auth"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/legal"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/hashing"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// stateT is the fixed clock: 09:07 lot time (UTC-4).
var stateT = time.Date(2026, time.December, 18, 13, 7, 0, 0, time.UTC)

const statesPassword = "demo-states-pw-1"

type statesEnv struct {
	db    *testsupport.TestDB
	lotID int64
	deps  demo.StatesDeps
}

func newStatesEnv(t *testing.T) *statesEnv {
	t.Helper()
	db := testsupport.NewTestDB(t)
	lotID := testsupport.SeedPilotLot(t, db)
	return &statesEnv{db: db, lotID: lotID, deps: demo.StatesDeps{
		Tx: database.NewTxRunner(db.App),
		Seed: auth.SeedDeps{
			Hasher: hashing.NewArgon2id(hashing.Params{Memory: 1024, Time: 1, Threads: 1, SaltLen: 16, KeyLen: 32}, 2),
			Audit:  auditpg.NewRecorder(),
			Clock:  testsupport.NewFakeClock(stateT),
		},
	}}
}

func (e *statesEnv) seed(t *testing.T) demo.StatesResult {
	t.Helper()
	res, err := demo.SeedStates(t.Context(), e.deps, e.lotID, stateT, secret.String(statesPassword))
	if err != nil {
		t.Fatalf("SeedStates: %v", err)
	}
	return res
}

func (e *statesEnv) text(t *testing.T, sql string, args ...any) string {
	t.Helper()
	var s string
	if err := e.db.Super.QueryRow(t.Context(), sql, args...).Scan(&s); err != nil {
		t.Fatalf("query %q: %v", sql, err)
	}
	return s
}

func (e *statesEnv) at(t *testing.T, sql string, args ...any) time.Time {
	t.Helper()
	var v time.Time
	if err := e.db.Super.QueryRow(t.Context(), sql, args...).Scan(&v); err != nil {
		t.Fatalf("query %q: %v", sql, err)
	}
	return v
}

func (e *statesEnv) n(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var v int
	if err := e.db.Super.QueryRow(t.Context(), sql, args...).Scan(&v); err != nil {
		t.Fatalf("query %q: %v", sql, err)
	}
	return v
}

func TestSeedStates_CreatesAccountsPlaceAndAttendant(t *testing.T) {
	e := newStatesEnv(t)
	res := e.seed(t)
	if res.Skipped {
		t.Fatal("first run skipped")
	}
	for _, a := range []demo.Account{demo.Driver, demo.NoShowDriver, demo.EventDriver} {
		row := e.text(t, `select u.role||'/'||u.status||'/'||(u.email_verified_at is not null)::text||'/'||u.terms_version||'/'||u.privacy_version||'/'||v.plate_normalized
			from users u join vehicles v on v.user_id = u.id where u.email = $1`, a.Email)
		if want := "driver/active/true/" + legal.InitialVersion + "/" + legal.InitialVersion + "/" + a.Plate; row != want {
			t.Errorf("%s = %q, want %q", a.Email, row, want)
		}
	}
	if got := e.text(t, `select string_agg(plate_normalized, ',' order by plate_normalized) from vehicles`); got != "A100001,A100002,A100003" {
		t.Errorf("plates = %q", got)
	}
	place := e.text(t, `select name||'/'||address||'/'||capacity::text||'/'||active::text||'/'||(retired_at is null)::text from overflow_places`)
	if want := demo.PlaceName + "/" + demo.PlaceAddress + "/2/true/true"; place != want {
		t.Errorf("place = %q, want %q", place, want)
	}
	att := e.text(t, `select u.role||'/'||u.status||'/'||(u.email_verified_at is not null)::text||'/'||(u.password_hash is not null)::text||'/'||p.name
		from users u join overflow_places p on p.id = u.attendant_place_id where u.email = $1`, demo.Attendant.Email)
	if want := "attendant/active/true/true/" + demo.PlaceName; att != want {
		t.Errorf("attendant = %q, want %q", att, want)
	}
}

func TestSeedStates_NoShowTimes(t *testing.T) {
	e := newStatesEnv(t)
	res := e.seed(t)
	arrival := time.Date(2026, 12, 18, 12, 35, 0, 0, time.UTC)
	created := arrival.Add(-3 * time.Hour)
	for name, tc := range map[string]struct {
		sql  string
		want time.Time
	}{
		"arrival_at":     {`select arrival_at from reservations`, arrival},
		"window start":   {`select lower(hold_window) from reservations`, arrival.Add(-15 * time.Minute)},
		"window end":     {`select upper(hold_window) from reservations`, arrival.Add(20 * time.Minute)},
		"expired_at":     {`select expired_at from reservations`, arrival.Add(20 * time.Minute)},
		"created_at":     {`select created_at from reservations`, created},
		"confirmed_at":   {`select confirmed_at from reservations`, created},
		"payment_due_at": {`select payment_due_at from reservations`, created.Add(10 * time.Minute)},
		"succeeded_at":   {`select succeeded_at from payments`, created},
	} {
		if got := e.at(t, tc.sql); !got.Equal(tc.want) {
			t.Errorf("%s = %v, want %v", name, got, tc.want)
		}
	}
	row := e.text(t, `select r.status||'/'||r.fee_cents::text||'/'||(r.space_id is null)::text||'/'||r.public_id::text||'/'||u.email
		from reservations r join users u on u.id = r.user_id`)
	if want := "expired_no_show/15000/true/" + res.NoShowID.String() + "/" + demo.NoShowDriver.Email; row != want {
		t.Errorf("reservation = %q, want %q", row, want)
	}
	pay := e.text(t, `select p.kind||'/'||p.status||'/'||p.method||'/'||p.amount_cents::text||'/'||p.idempotency_key
		from payments p join reservations r on r.id = p.reservation_id`)
	if want := "reservation_fee/succeeded/gateway_sim/15000/demo:fee:noshow"; pay != want {
		t.Errorf("payment = %q, want %q", pay, want)
	}
	if n := e.n(t, `select count(*) from payments`); n != 1 {
		t.Errorf("payments = %d, want 1", n)
	}
}

func TestSeedStates_TicketStay(t *testing.T) {
	e := newStatesEnv(t)
	before := e.n(t, `select occupied from lot_occupancy where lot_id = $1`, e.lotID)
	res := e.seed(t)
	row := e.text(t, `select status||'/'||credential_kind||'/'||issued_channel||'/'||public_id::text from stays`)
	if want := "active/ticket/device/" + res.TicketStayID.String(); row != want {
		t.Errorf("stay = %q, want %q", row, want)
	}
	entered := stateT.Add(-demo.TicketEnteredBefore)
	for _, col := range []string{"entered_at", "accepted_at"} {
		if got := e.at(t, `select `+col+` from stays`); !got.Equal(entered) {
			t.Errorf("%s = %v, want %v", col, got, entered)
		}
	}
	var hash []byte
	if err := e.db.Super.QueryRow(t.Context(), `select ticket_code_hash from stays`).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	if string(hash) != string(gate.HashTicketCode(demo.TicketCode)) {
		t.Error("ticket_code_hash is not the hash of demo.TicketCode")
	}
	if after := e.n(t, `select occupied from lot_occupancy where lot_id = $1`, e.lotID); after != before+1 {
		t.Errorf("occupied = %d, want %d", after, before+1)
	}
	if n := e.n(t, `select count(*) from spaces where status = 'occupied'`); n != 0 {
		t.Errorf("%d spaces occupied, want none: the simulator places the car later", n)
	}
	testsupport.AssertOccupancyInvariant(t, e.db.App, e.lotID)
}

func TestSeedStates_SecondRunSkips(t *testing.T) {
	e := newStatesEnv(t)
	e.seed(t)
	counts := func() [5]int {
		return [5]int{
			e.n(t, `select count(*) from users`), e.n(t, `select count(*) from reservations`),
			e.n(t, `select count(*) from stays`), e.n(t, `select count(*) from payments`),
			e.n(t, `select occupied from lot_occupancy where lot_id = $1`, e.lotID),
		}
	}
	first := counts()
	if res := e.seed(t); !res.Skipped {
		t.Error("second run did not skip")
	}
	if second := counts(); second != first {
		t.Errorf("counts changed on the skipped run: %v then %v", first, second)
	}
}

func TestSeedStates_SlotInvariant(t *testing.T) {
	e := newStatesEnv(t)
	e.seed(t)
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}
