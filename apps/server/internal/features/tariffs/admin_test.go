package tariffs_test

import (
	"io"
	"log/slog"
	"reflect"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	auditpg "github.com/XYZLZ/MyPark/apps/server/internal/features/audit/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	reservationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/reservations/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
	tariffspg "github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// adminNow is 10:00:42 in the lot time zone on a Wednesday.
var adminNow = time.Date(2026, 11, 25, 14, 0, 42, 0, time.UTC)

type adminEnv struct {
	t     *testing.T
	db    *testsupport.TestDB
	lotID int64
	clk   *testsupport.FakeClock
	adm   *tariffs.Admin
	p     authz.Principal
	email string
}

func newAdminEnv(t *testing.T) *adminEnv {
	t.Helper()
	db := testsupport.NewTestDB(t)
	lotID := testsupport.SeedPilotLot(t, db)
	// The seed writes created_at with the wall clock: date it to its start so
	// the newest-saved-first order does not depend on today's date.
	if _, err := db.Super.Exec(t.Context(),
		`update tariff_versions set created_at = effective_from; update policy_versions set created_at = effective_from`); err != nil {
		t.Fatal(err)
	}
	e := &adminEnv{t: t, db: db, lotID: lotID, clk: testsupport.NewFakeClock(adminNow)}
	e.email = "admin-" + uuid.NewString()[:8] + "@example.test"
	if err := db.Super.QueryRow(t.Context(), `
		insert into users (email, password_hash, first_name, last_name, role, status, locale, email_verified_at)
		values ($1, 'not-a-real-hash', 'Ana', 'Admin', 'admin', 'active', 'es-DO', now())
		returning id, public_id`, e.email).Scan(&e.p.UserID, &e.p.UserPublicID); err != nil {
		t.Fatalf("insert admin: %v", err)
	}
	e.p.Role = authz.RoleAdmin
	e.adm = tariffs.NewAdmin(database.NewTxRunner(db.App), db.App, auditpg.NewRecorder(), e.clk)
	return e
}

func (e *adminEnv) inForce(at time.Time) tariffs.Version {
	e.t.Helper()
	v, err := tariffs.NewService(tariffspg.NewRepo(e.db.App)).AtTime(e.t.Context(), e.lotID, at)
	if err != nil {
		e.t.Fatalf("AtTime(%v): %v", at, err)
	}
	return v
}

func (e *adminEnv) count(q string) int {
	e.t.Helper()
	var n int
	if err := e.db.Super.QueryRow(e.t.Context(), q).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func (e *adminEnv) createTariff(values tariffs.Tariff, at *time.Time) tariffs.TariffVersionView {
	e.t.Helper()
	v, err := e.adm.CreateTariff(e.t.Context(), e.p, tariffs.TariffInput{Values: values, EffectiveFrom: at, Reason: "  new prices  "})
	if err != nil {
		e.t.Fatalf("CreateTariff: %v", err)
	}
	return v
}

func (e *adminEnv) listTariffs() []tariffs.TariffVersionView {
	e.t.Helper()
	got, _, err := e.adm.ListTariffs(e.t.Context(), e.p, "", 50)
	if err != nil {
		e.t.Fatalf("ListTariffs: %v", err)
	}
	return got
}

func wantCode(t *testing.T, err error, kind apperr.Kind, code errcodes.Code) (details map[string]any) {
	t.Helper()
	ae, ok := err.(*apperr.Error)
	if !ok || ae.Kind != kind || ae.Code != code {
		t.Fatalf("err = %#v, want %v %s", err, kind, code)
	}
	return ae.Details
}

func wantFields(t *testing.T, err error, want ...validation.FieldError) {
	t.Helper()
	details := wantCode(t, err, apperr.KindInvalid, errcodes.ValidationFailed)
	if got, _ := details["fields"].([]validation.FieldError); !slices.Equal(got, want) {
		t.Fatalf("fields = %v, want %v", details["fields"], want)
	}
}

func TestTariffs_CreateAndList(t *testing.T) {
	e := newAdminEnv(t)
	seed := e.inForce(adminNow)
	values := tariffs.DefaultTariff()
	values.FirstHour = 6000

	got := e.createTariff(values, nil)
	if got.State != tariffs.StateCurrent || !got.EffectiveFrom.Equal(adminNow) || !got.CreatedAt.Equal(adminNow) ||
		got.FirstHourCents != 6000 || got.AdditionalHourCents != 2500 || got.ExitGraceMinutes != 10 || got.PostPaymentExitMinutes != 15 {
		t.Fatalf("created = %+v, want current from now with first hour 6000", got)
	}
	if got.CreatedBy == nil || got.CreatedBy.ID != e.p.UserPublicID || got.CreatedBy.Email != e.email ||
		got.CreatedBy.FirstName != "Ana" || got.CreatedBy.LastName != "Admin" {
		t.Errorf("created_by = %+v, want the admin", got.CreatedBy)
	}

	list := e.listTariffs()
	if len(list) != 2 || list[0].ID != got.ID || list[1].ID != seed.ID {
		t.Fatalf("list = %+v, want the new version then the seed", list)
	}
	if !reflect.DeepEqual(list[0], got) {
		t.Errorf("listed %+v, created %+v", list[0], got)
	}
	if list[1].State != tariffs.StatePast || list[1].CreatedBy != nil {
		t.Errorf("seed = %+v, want past with no author", list[1])
	}

	if v := e.inForce(adminNow); v.ID != got.ID || v.Tariff.FirstHour != 6000 {
		t.Errorf("public tariff now = %+v, want the new version", v)
	}
	if v := e.inForce(adminNow.Add(-time.Second)); v.ID != seed.ID {
		t.Errorf("tariff a second before the save = %d, want the seed %d (the past never changes)", v.ID, seed.ID)
	}

	a := testsupport.AssertAudited(t, e.db.Super, "tariff.version_created", strconv.FormatInt(got.ID, 10))
	if a.ActorKind != "admin" || a.ActorUserID == nil || *a.ActorUserID != e.p.UserID || a.Reason != "new prices" {
		t.Errorf("audit = %+v, want admin %d with the trimmed reason", a, e.p.UserID)
	}
	if a.After["version_id"] != float64(got.ID) || a.After["effective_from"] != adminNow.Format(time.RFC3339Nano) ||
		!slices.Equal(anyStrings(a.After["changed"]), []string{"first_hour_cents"}) {
		t.Errorf("audit after = %v, want version_id, effective_from and changed [first_hour_cents]", a.After)
	}

	// Paging: one per page, then the seed, then the end.
	page, next, err := e.adm.ListTariffs(t.Context(), e.p, "", 1)
	if err != nil || len(page) != 1 || page[0].ID != got.ID || next == "" {
		t.Fatalf("page 1 = %v %q %v", page, next, err)
	}
	page, next, err = e.adm.ListTariffs(t.Context(), e.p, next, 1)
	if err != nil || len(page) != 1 || page[0].ID != seed.ID || next != "" {
		t.Fatalf("page 2 = %v %q %v, want the seed and no next cursor", page, next, err)
	}
	if _, _, err := e.adm.ListTariffs(t.Context(), e.p, "garbage", 1); err == nil {
		t.Error("a bad cursor was accepted")
	}
}

func anyStrings(v any) []string {
	raw, _ := v.([]any)
	out := []string{}
	for _, s := range raw {
		str, _ := s.(string)
		out = append(out, str)
	}
	return out
}

func TestTariffs_Errors(t *testing.T) {
	e := newAdminEnv(t)
	create := func(mut func(*tariffs.TariffInput)) error {
		in := tariffs.TariffInput{Values: tariffs.DefaultTariff(), Reason: "fix"}
		mut(&in)
		_, err := e.adm.CreateTariff(t.Context(), e.p, in)
		return err
	}

	wantFields(t, create(func(in *tariffs.TariffInput) { in.Values.ReservationFee = 0 }), fe("reservation_fee_cents", "min", "100"))
	wantFields(t, create(func(in *tariffs.TariffInput) { in.Values.DailyCap = 4000 }), fe("daily_cap_cents", "gte_field", "first_hour_cents"))
	wantCode(t, create(func(in *tariffs.TariffInput) { in.Reason = " a " }), apperr.KindInvalid, errcodes.AdminReasonRequired)
	past := adminNow.Add(-2 * time.Minute)
	wantEffectiveInvalid(t, create(func(in *tariffs.TariffInput) { in.EffectiveFrom = &past }), "past")
	far := adminNow.Add(31 * 24 * time.Hour)
	wantEffectiveInvalid(t, create(func(in *tariffs.TariffInput) { in.EffectiveFrom = &far }), "too_far")
	_, err := e.adm.CreateTariff(t.Context(), authz.Principal{UserID: e.p.UserID, Role: authz.RoleDriver},
		tariffs.TariffInput{Values: tariffs.DefaultTariff(), Reason: "fix"})
	wantCode(t, err, apperr.KindForbidden, errcodes.AuthForbidden)
	if _, _, err := e.adm.ListTariffs(t.Context(), authz.Principal{Role: authz.RoleDriver}, "", 10); err == nil {
		t.Error("a driver listed the tariff versions")
	}
	if n := e.count(`select count(*) from tariff_versions`); n != 1 {
		t.Fatalf("versions after refused saves = %d, want only the seed", n)
	}

	// The same minute twice: the second save is taken and leaves no row or audit.
	at := adminNow.Add(time.Hour + 17*time.Second)
	first := e.createTariff(tariffs.DefaultTariff(), &at)
	if first.State != tariffs.StateScheduled || !first.EffectiveFrom.Equal(adminNow.Add(time.Hour).Truncate(time.Minute)) {
		t.Fatalf("scheduled = %+v, want scheduled at 11:00", first)
	}
	again := at.Add(-40 * time.Second) // 11:00:19, the same minute
	wantEffectiveInvalid(t, create(func(in *tariffs.TariffInput) { in.EffectiveFrom = &again }), "taken")
	if n := e.count(`select count(*) from tariff_versions`); n != 2 {
		t.Errorf("versions = %d, want 2", n)
	}
	if n := e.count(`select count(*) from audit_log where action = 'tariff.version_created'`); n != 1 {
		t.Errorf("audit rows = %d, want 1", n)
	}
	// Unchanged values still save, with nothing changed.
	a := testsupport.AssertAudited(t, e.db.Super, "tariff.version_created", strconv.FormatInt(first.ID, 10))
	if c := anyStrings(a.After["changed"]); len(c) != 0 {
		t.Errorf("changed = %v, want none", c)
	}
}

// Review Focus 1: a version scheduled for Dec 1, then a corrected one saved
// now. The corrected one is in force today and on Dec 1; Dec 1 is superseded.
func TestTariffs_SupersedeScheduled(t *testing.T) {
	e := newAdminEnv(t)
	seed := e.inForce(adminNow)
	dec1 := time.Date(2026, 12, 1, 4, 0, 0, 0, time.UTC) // midnight in the lot
	scheduled := tariffs.DefaultTariff()
	scheduled.FirstHour = 7000
	s := e.createTariff(scheduled, &dec1)
	if s.State != tariffs.StateScheduled {
		t.Fatalf("Dec 1 version = %s, want scheduled", s.State)
	}

	e.clk.Advance(5 * time.Minute)
	corrected := tariffs.DefaultTariff()
	corrected.FirstHour = 6500
	c := e.createTariff(corrected, nil)
	a := testsupport.AssertAudited(t, e.db.Super, "tariff.version_created", strconv.FormatInt(c.ID, 10))
	if !slices.Equal(anyStrings(a.After["changed"]), []string{"first_hour_cents"}) {
		t.Errorf("changed = %v, want against the version in force (the seed)", a.After["changed"])
	}

	for _, at := range []time.Time{e.clk.Now(), dec1, dec1.Add(24 * time.Hour)} {
		if v := e.inForce(at); v.ID != c.ID {
			t.Errorf("in force at %v = %d, want the corrected %d", at, v.ID, c.ID)
		}
	}
	if v := e.inForce(adminNow); v.ID != seed.ID {
		t.Errorf("in force before the saves = %d, want the seed %d", v.ID, seed.ID)
	}

	e.clk.Set(time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC))
	states := map[int64]tariffs.State{}
	for _, v := range e.listTariffs() {
		states[v.ID] = v.State
	}
	want := map[int64]tariffs.State{c.ID: tariffs.StateCurrent, s.ID: tariffs.StateSuperseded, seed.ID: tariffs.StatePast}
	for id, st := range want {
		if states[id] != st {
			t.Errorf("Dec 2: version %d = %s, want %s", id, states[id], st)
		}
	}
}

func TestPolicies_CreateValidates(t *testing.T) {
	e := newAdminEnv(t)
	create := func(mut func(*tariffs.PolicyValues)) (tariffs.PolicyVersionView, error) {
		in := seedPolicy()
		mut(&in)
		return e.adm.CreatePolicy(t.Context(), e.p, tariffs.PolicyInput{Values: in, Reason: "shorter horizon"})
	}
	_, err := create(func(p *tariffs.PolicyValues) { p.MaxActivePerUser = 2 })
	wantFields(t, err, fe("max_active_per_user", "oneof", "1"))
	_, err = create(func(p *tariffs.PolicyValues) { p.EarlyArrivalMin = 12 })
	wantFields(t, err, fe("early_arrival_min", "multiple_of", "5"))
	_, err = e.adm.CreatePolicy(t.Context(), e.p, tariffs.PolicyInput{Values: seedPolicy(), Reason: ""})
	wantCode(t, err, apperr.KindInvalid, errcodes.AdminReasonRequired)
	past := adminNow.Add(-5 * time.Minute)
	_, err = e.adm.CreatePolicy(t.Context(), e.p, tariffs.PolicyInput{Values: seedPolicy(), EffectiveFrom: &past, Reason: "fix"})
	wantEffectiveInvalid(t, err, "past")

	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	var lotPublic uuid.UUID
	if err := e.db.App.QueryRow(t.Context(), `select public_id from lots where id = $1`, e.lotID).Scan(&lotPublic); err != nil {
		t.Fatal(err)
	}
	rsv := reservations.NewService(reservations.Deps{
		Tx: database.NewTxRunner(e.db.App), Repo: reservationspg.NewRepo(e.db.App),
		Tariffs: tariffs.NewService(tariffspg.NewRepo(e.db.App)), Clock: e.clk,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	arrival := adminNow.Add(4 * 24 * time.Hour).Truncate(time.Hour)
	if _, err := rsv.Quote(t.Context(), d.UserID, reservations.QuoteInput{LotID: lotPublic, ArrivalAt: arrival}); err != nil {
		t.Fatalf("quote 4 days ahead under the seeded 7-day horizon: %v", err)
	}

	v, err := create(func(p *tariffs.PolicyValues) { p.BookingHorizonDays = 3 })
	if err != nil {
		t.Fatalf("CreatePolicy: %v", err)
	}
	if v.State != tariffs.StateCurrent || v.BookingHorizonDays != 3 || v.MaxActivePerUser != 1 || v.CreatedBy == nil ||
		v.CreatedBy.ID != e.p.UserPublicID || !v.EffectiveFrom.Equal(adminNow) {
		t.Fatalf("created = %+v, want current with horizon 3 by the admin", v)
	}
	a := testsupport.AssertAudited(t, e.db.Super, "policy.version_created", strconv.FormatInt(v.ID, 10))
	if a.Reason != "shorter horizon" || !slices.Equal(anyStrings(a.After["changed"]), []string{"booking_horizon_days"}) {
		t.Errorf("audit = %+v, want changed [booking_horizon_days]", a)
	}
	list, _, err := e.adm.ListPolicies(t.Context(), e.p, "", 50)
	if err != nil || len(list) != 2 || !reflect.DeepEqual(list[0], v) || list[1].State != tariffs.StatePast || list[1].CreatedBy != nil {
		t.Fatalf("list = %+v, %v; want the new version then the seed (past)", list, err)
	}

	_, err = rsv.Create(t.Context(), d.UserID, reservations.CreateInput{LotID: lotPublic, VehicleID: d.VehicleID, ArrivalAt: arrival})
	wantCode(t, err, apperr.KindInvalid, errcodes.ReservationBeyondHorizon)
}

// tickingClock moves 1 µs forward on every read, as a real clock does.
type tickingClock struct{ t time.Time }

func (c *tickingClock) Now() time.Time { c.t = c.t.Add(time.Microsecond); return c.t }

// A save "now" starts exactly when it is saved: one clock read per save, so
// effective_from is never before created_at (plan C2).
func TestTariffs_OneClockReadPerSave(t *testing.T) {
	e := newAdminEnv(t)
	adm := tariffs.NewAdmin(database.NewTxRunner(e.db.App), e.db.App, auditpg.NewRecorder(), &tickingClock{t: adminNow})
	tv, err := adm.CreateTariff(t.Context(), e.p, tariffs.TariffInput{Values: tariffs.DefaultTariff(), Reason: "fix"})
	if err != nil || !tv.EffectiveFrom.Equal(tv.CreatedAt) {
		t.Fatalf("tariff = %+v, %v; want effective_from == created_at", tv, err)
	}
	pv, err := adm.CreatePolicy(t.Context(), e.p, tariffs.PolicyInput{Values: seedPolicy(), Reason: "fix"})
	if err != nil || !pv.EffectiveFrom.Equal(pv.CreatedAt) {
		t.Fatalf("policy = %+v, %v; want effective_from == created_at", pv, err)
	}
}

func TestPolicies_SameMinuteTaken(t *testing.T) {
	e := newAdminEnv(t)
	at := adminNow.Add(time.Hour)
	if _, err := e.adm.CreatePolicy(t.Context(), e.p, tariffs.PolicyInput{Values: seedPolicy(), EffectiveFrom: &at, Reason: "fix"}); err != nil {
		t.Fatal(err)
	}
	again := at.Add(-30 * time.Second)
	_, err := e.adm.CreatePolicy(t.Context(), e.p, tariffs.PolicyInput{Values: seedPolicy(), EffectiveFrom: &again, Reason: "fix"})
	wantEffectiveInvalid(t, err, "taken")
	if n := e.count(`select count(*) from policy_versions`); n != 2 {
		t.Errorf("policy versions = %d, want 2", n)
	}
}

func TestTariffs_ListLimitBounds(t *testing.T) {
	e := newAdminEnv(t)
	for limit, want := range map[int]validation.FieldError{0: fe("limit", "min", "1"), 101: fe("limit", "max", "100")} {
		_, _, err := e.adm.ListTariffs(t.Context(), e.p, "", limit)
		wantFields(t, err, want)
	}
}
