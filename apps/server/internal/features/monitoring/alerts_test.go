package monitoring

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/alerts"
	auditpg "github.com/XYZLZ/MyPark/apps/server/internal/features/audit/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

var (
	adminP  = authz.Principal{UserID: 1, Role: authz.RoleAdmin}
	driverP = authz.Principal{UserID: 2, Role: authz.RoleDriver}
	testNow = time.Date(2026, 11, 27, 15, 0, 0, 0, time.UTC)
)

type fixture struct {
	db    *testsupport.TestDB
	lotID int64
	svc   *Service
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	db := testsupport.NewTestDB(t)
	return fixture{
		db: db, lotID: testsupport.SeedPilotLot(t, db),
		svc: New(Deps{Tx: database.NewTxRunner(db.App), Pool: db.App, Audit: auditpg.NewRecorder(), Clock: testsupport.NewFakeClock(testNow)}),
	}
}

func (f fixture) otherLot(t *testing.T) int64 {
	t.Helper()
	var id int64
	if err := f.db.Super.QueryRow(t.Context(),
		`insert into lots (slug, name, address, capacity) values ('other', 'Other', 'A', 10) returning id`).Scan(&id); err != nil {
		t.Fatalf("insert other lot: %v", err)
	}
	return id
}

// alert inserts an open alert and returns its public id.
func (f fixture) alert(t *testing.T, lotID int64, kind alerts.Kind, details map[string]string, openedAt time.Time) uuid.UUID {
	t.Helper()
	if details == nil {
		details = map[string]string{}
	}
	raw, err := json.Marshal(details)
	if err != nil {
		t.Fatal(err)
	}
	var id uuid.UUID
	if err := f.db.App.QueryRow(t.Context(),
		`insert into reconciliation_alerts (lot_id, kind, details, opened_at) values ($1, $2, $3, $4) returning public_id`,
		lotID, string(kind), raw, openedAt).Scan(&id); err != nil {
		t.Fatalf("insert alert: %v", err)
	}
	return id
}

// resolve resolves an alert at the instant, by a user or (nil) by the system.
func (f fixture) resolve(t *testing.T, id uuid.UUID, at time.Time, by *int64, note string) {
	t.Helper()
	var n *string
	if note != "" {
		n = &note
	}
	if _, err := f.db.App.Exec(t.Context(),
		`update reconciliation_alerts set resolved_at = $2, resolved_by = $3, resolution_note = $4 where public_id = $1`,
		id, at, by, n); err != nil {
		t.Fatalf("resolve alert: %v", err)
	}
}

func (f fixture) userEmail(t *testing.T, id int64) string {
	t.Helper()
	var e string
	if err := f.db.Super.QueryRow(t.Context(), `select email::text from users where id = $1`, id).Scan(&e); err != nil {
		t.Fatalf("user email: %v", err)
	}
	return e
}

// reservation seeds a pending_payment reservation and returns its internal id,
// its public id and its owner.
func (f fixture) reservation(t *testing.T) (resID int64, resPublic uuid.UUID, userID int64) {
	t.Helper()
	d := testsupport.SeedDrivers(t, f.db, 1)[0]
	arrival := testNow.Add(2 * time.Hour)
	testsupport.SeedReservations(t, f.db, f.lotID, []testsupport.Driver{d}, arrival,
		arrival.Add(-30*time.Minute), arrival.Add(30*time.Minute), testNow)
	if err := f.db.App.QueryRow(t.Context(), `select id, public_id from reservations where user_id = $1`, d.UserID).
		Scan(&resID, &resPublic); err != nil {
		t.Fatalf("find reservation: %v", err)
	}
	return resID, resPublic, d.UserID
}

// fee inserts a 15000 reservation fee in the status and returns its public id.
func (f fixture) fee(t *testing.T, resID, userID int64, status string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	err := f.db.App.QueryRow(t.Context(),
		`insert into payments (kind, reservation_id, user_id, method, amount_cents, status, idempotency_key, client_key,
		                       request_fingerprint, card_brand, card_last4, provider_ref, created_at, succeeded_at, failed_at, failure_code)
		 values ('reservation_fee', $1, $2, 'gateway_sim', 15000, $3::text, 'fee:' || gen_random_uuid(), 'ck-' || gen_random_uuid(),
		         sha256('x'::bytea), 'visa', '4242', case when $3::text = 'succeeded' then 'prov-' || gen_random_uuid() end,
		         $4, case when $3::text = 'succeeded' then $4::timestamptz end,
		         case when $3::text = 'failed' then $4::timestamptz end, case when $3::text = 'failed' then 'not_submitted' end)
		 returning public_id`, resID, userID, status, testNow).Scan(&id)
	if err != nil {
		t.Fatalf("insert %s fee: %v", status, err)
	}
	return id
}

// parkingFee inserts a succeeded cash parking fee on a new ticket stay.
func (f fixture) parkingFee(t *testing.T) uuid.UUID {
	t.Helper()
	var stayID int64
	if err := f.db.App.QueryRow(t.Context(),
		`insert into stays (lot_id, credential_kind, ticket_code_hash, status, tariff_version_id, accepted_at, entered_at, exited_at, updated_at)
		 values ($1, 'ticket', sha256(gen_random_uuid()::text::bytea), 'exited',
		         (select id from tariff_versions where lot_id = $1 order by effective_from desc limit 1), $2, $2, $2, $2)
		 returning id`, f.lotID, testNow).Scan(&stayID); err != nil {
		t.Fatalf("insert stay: %v", err)
	}
	var id uuid.UUID
	if err := f.db.App.QueryRow(t.Context(),
		`insert into payments (kind, stay_id, method, amount_cents, status, idempotency_key, created_at, succeeded_at)
		 values ('parking_fee', $1, 'cash', 5000, 'succeeded', 'park:' || gen_random_uuid(), $2, $2) returning public_id`,
		stayID, testNow).Scan(&id); err != nil {
		t.Fatalf("insert parking fee: %v", err)
	}
	return id
}

func appErr(t *testing.T, err error, code errcodes.Code) {
	t.Helper()
	ae, ok := errors.AsType[*apperr.Error](err)
	if !ok || ae.Code != code {
		t.Fatalf("err = %v, want code %s", err, code)
	}
}

func TestAlerts_ListOrderAndCursor(t *testing.T) {
	f := newFixture(t)
	t1, t2, t3 := testNow.Add(-3*time.Hour), testNow.Add(-2*time.Hour), testNow.Add(-time.Hour)
	reason := map[string]string{"reason": "max_attempts"}
	a1 := f.alert(t, f.lotID, alerts.KindRefundFailed, reason, t1)
	a2 := f.alert(t, f.lotID, alerts.KindRefundFailed, reason, t2)
	a3 := f.alert(t, f.lotID, alerts.KindRefundFailed, reason, t3)
	gone := f.alert(t, f.lotID, alerts.KindRefundFailed, nil, t1)
	f.resolve(t, gone, t3, nil, "")

	open, next, err := f.svc.ListAlerts(t.Context(), adminP, f.lotID, AlertFilter{State: StateOpen, Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(open); !equalIDs(got, a3, a2, a1) {
		t.Fatalf("open order = %v, want %v", got, []uuid.UUID{a3, a2, a1})
	}
	if next != "" {
		t.Errorf("cursor on last page = %q", next)
	}
	if s := open[0]; s.State != "open" || s.ResolvedAt != nil || s.ResolvedBy != nil || s.Automatic || s.Reason == nil || *s.Reason != "max_attempts" {
		t.Errorf("open summary = %+v", s)
	}

	p1, c1, err := f.svc.ListAlerts(t.Context(), adminP, f.lotID, AlertFilter{State: StateOpen, Limit: 2})
	if err != nil || !equalIDs(ids(p1), a3, a2) || c1 == "" {
		t.Fatalf("page 1 = %v cursor %q err %v", ids(p1), c1, err)
	}
	p2, c2, err := f.svc.ListAlerts(t.Context(), adminP, f.lotID, AlertFilter{State: StateOpen, Limit: 2, Cursor: c1})
	if err != nil || !equalIDs(ids(p2), a1) || c2 != "" {
		t.Fatalf("page 2 = %v cursor %q err %v", ids(p2), c2, err)
	}

	_, _, err = f.svc.ListAlerts(t.Context(), adminP, f.lotID, AlertFilter{State: StateOpen, Limit: 2, Cursor: "!!"})
	if fe := fieldErr(t, err); fe.Field != "cursor" {
		t.Errorf("bad cursor = %+v", fe)
	}
}

func TestAlerts_ListResolved(t *testing.T) {
	f := newFixture(t)
	d := testsupport.SeedDrivers(t, f.db, 1)[0]
	r1, r2 := testNow.Add(-2*time.Hour), testNow.Add(-time.Hour)
	// The older alert resolved last, so the order is by resolved_at, not opened_at.
	byAdmin := f.alert(t, f.lotID, alerts.KindRefundFailed, nil, testNow.Add(-5*time.Hour))
	f.resolve(t, byAdmin, r2, &d.UserID, "done")
	auto := f.alert(t, f.lotID, alerts.KindRefundFailed, nil, testNow.Add(-4*time.Hour))
	f.resolve(t, auto, r1, nil, "")
	f.alert(t, f.lotID, alerts.KindRefundFailed, nil, testNow.Add(-time.Hour))

	res, _, err := f.svc.ListAlerts(t.Context(), adminP, f.lotID, AlertFilter{State: StateResolved, Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if !equalIDs(ids(res), byAdmin, auto) {
		t.Fatalf("resolved order = %v", ids(res))
	}
	first, second := res[0], res[1]
	if first.State != "resolved" || first.ResolvedAt == nil || !first.ResolvedAt.Equal(r2) || first.Automatic ||
		first.ResolvedBy == nil || first.ResolvedBy.ID != d.PublicID || first.ResolvedBy.Email != f.userEmail(t, d.UserID) {
		t.Errorf("resolved by admin = %+v (by %+v)", first, first.ResolvedBy)
	}
	if second.ResolvedBy != nil || !second.Automatic {
		t.Errorf("automatic resolve = %+v", second)
	}

	p1, c1, err := f.svc.ListAlerts(t.Context(), adminP, f.lotID, AlertFilter{State: StateResolved, Limit: 1})
	if err != nil || len(p1) != 1 || c1 == "" {
		t.Fatalf("resolved page 1 = %+v cursor %q err %v", p1, c1, err)
	}
	p2, c2, err := f.svc.ListAlerts(t.Context(), adminP, f.lotID, AlertFilter{State: StateResolved, Limit: 1, Cursor: c1})
	if err != nil || !equalIDs(ids(p2), auto) || c2 != "" {
		t.Fatalf("resolved page 2 = %v cursor %q err %v", ids(p2), c2, err)
	}
}

func TestAlerts_ListKindFilterAndOtherLot(t *testing.T) {
	f := newFixture(t)
	other := f.otherLot(t)
	rf := f.alert(t, f.lotID, alerts.KindRefundFailed, nil, testNow)
	f.alert(t, f.lotID, alerts.KindReservationUnadmitted, nil, testNow)
	f.alert(t, other, alerts.KindRefundFailed, nil, testNow)

	res, _, err := f.svc.ListAlerts(t.Context(), adminP, f.lotID, AlertFilter{State: StateOpen, Kind: "refund_failed", Limit: 50})
	if err != nil || !equalIDs(ids(res), rf) {
		t.Fatalf("kind filter = %v err %v", ids(res), err)
	}
	all, _, err := f.svc.ListAlerts(t.Context(), adminP, f.lotID, AlertFilter{State: StateOpen, Limit: 50})
	if err != nil || len(all) != 2 {
		t.Fatalf("lot scope: %d rows, err %v", len(all), err)
	}
}

func TestAlerts_DetailFields(t *testing.T) {
	f := newFixture(t)
	d := testsupport.SeedDrivers(t, f.db, 1)[0]
	resID, stayID, payID := uuid.New(), uuid.New(), uuid.New()
	id := f.alert(t, f.lotID, alerts.KindStayOverrun, map[string]string{
		"reservation_id": resID.String(), "stay_id": stayID.String(), "payment_id": payID.String(), "reason": "late",
	}, testNow.Add(-time.Hour))

	open, err := f.svc.GetAlert(t.Context(), adminP, f.lotID, id)
	if err != nil {
		t.Fatal(err)
	}
	if open.ID != id || open.Kind != alerts.KindStayOverrun || open.State != "open" || open.ResolutionNote != nil || open.ResolvedBy != nil || open.Automatic {
		t.Errorf("open detail = %+v", open)
	}
	if open.Details["reason"] != "late" || open.Details["stay_id"] != stayID.String() || len(open.Details) != 4 {
		t.Errorf("details = %v", open.Details)
	}
	if open.ReservationID == nil || *open.ReservationID != resID || open.StayID == nil || *open.StayID != stayID ||
		open.PaymentID == nil || *open.PaymentID != payID {
		t.Errorf("lifted ids = %v %v %v", open.ReservationID, open.StayID, open.PaymentID)
	}
	if open.Refund != nil {
		// The named payment does not exist in this lot: no eligibility to show.
		t.Errorf("refund of an unknown payment = %+v", open.Refund)
	}

	f.resolve(t, id, testNow, &d.UserID, "checked")
	done, err := f.svc.GetAlert(t.Context(), adminP, f.lotID, id)
	if err != nil {
		t.Fatal(err)
	}
	if done.State != "resolved" || done.Automatic || done.ResolutionNote == nil || *done.ResolutionNote != "checked" ||
		done.ResolvedBy == nil || done.ResolvedBy.ID != d.PublicID || done.ResolvedBy.Email != f.userEmail(t, d.UserID) {
		t.Errorf("resolved detail = %+v by %+v", done, done.ResolvedBy)
	}

	auto := f.alert(t, f.lotID, alerts.KindReservationUnadmitted, nil, testNow)
	f.resolve(t, auto, testNow, nil, "")
	a, err := f.svc.GetAlert(t.Context(), adminP, f.lotID, auto)
	if err != nil || !a.Automatic || a.ResolvedBy != nil {
		t.Errorf("automatic detail = %+v err %v", a, err)
	}

	// Old rows carry text where a public id belongs: it lifts to null.
	old := f.alert(t, f.lotID, alerts.KindReservationUnadmitted, map[string]string{"reservation_id": "MP-00000123", "payment_id": "x"}, testNow)
	o, err := f.svc.GetAlert(t.Context(), adminP, f.lotID, old)
	if err != nil || o.ReservationID != nil || o.PaymentID != nil || o.Refund != nil || o.Details["reservation_id"] != "MP-00000123" {
		t.Errorf("old-row detail = %+v err %v", o, err)
	}
}

func TestAlerts_DetailRefundEligibility(t *testing.T) {
	f := newFixture(t)

	resID, _, userID := f.reservation(t)
	failed := f.fee(t, resID, userID, "failed")
	dup := f.alert(t, f.lotID, alerts.KindRefundFailed, map[string]string{"reason": "duplicate_charge", "payment_id": failed.String()}, testNow)
	got, err := f.svc.GetAlert(t.Context(), adminP, f.lotID, dup)
	if err != nil {
		t.Fatal(err)
	}
	if got.Refund == nil || got.Refund.PaymentID != failed || got.Refund.AmountCents != 15000 || !got.Refund.Eligible || got.Refund.Reason != nil {
		t.Errorf("duplicate_charge refund = %+v", got.Refund)
	}

	resID2, _, userID2 := f.reservation(t)
	ok := f.fee(t, resID2, userID2, "succeeded")
	ff := f.alert(t, f.lotID, alerts.KindRefundFailed, map[string]string{"reason": "finalize_failed", "payment_id": ok.String()}, testNow)
	got, err = f.svc.GetAlert(t.Context(), adminP, f.lotID, ff)
	if err != nil {
		t.Fatal(err)
	}
	if got.Refund == nil || got.Refund.Eligible || got.Refund.Reason == nil || *got.Refund.Reason != payments.NotRefundableAlreadyReturned {
		t.Errorf("finalize_failed refund = %+v", got.Refund)
	}

	// A parking fee has no reservation: not_gateway, not a missing payment (F5).
	pf := f.parkingFee(t)
	pfa := f.alert(t, f.lotID, alerts.KindRefundFailed, map[string]string{"reason": "max_attempts", "payment_id": pf.String()}, testNow)
	got, err = f.svc.GetAlert(t.Context(), adminP, f.lotID, pfa)
	if err != nil {
		t.Fatal(err)
	}
	if got.Refund == nil || got.Refund.Eligible || got.Refund.Reason == nil || *got.Refund.Reason != payments.NotRefundableNotGateway {
		t.Errorf("parking fee refund = %+v", got.Refund)
	}

	drift := f.alert(t, f.lotID, alerts.KindSensorDrift, map[string]string{"occupied": "3"}, testNow)
	got, err = f.svc.GetAlert(t.Context(), adminP, f.lotID, drift)
	if err != nil || got.Refund != nil {
		t.Errorf("sensor_drift refund = %+v err %v", got.Refund, err)
	}
}

func TestAlerts_NotFound(t *testing.T) {
	f := newFixture(t)
	other := f.otherLot(t)
	foreign := f.alert(t, other, alerts.KindRefundFailed, nil, testNow)
	for name, id := range map[string]uuid.UUID{"unknown": uuid.New(), "other lot": foreign} {
		t.Run(name, func(t *testing.T) {
			_, err := f.svc.GetAlert(t.Context(), adminP, f.lotID, id)
			appErr(t, err, errcodes.AlertNotFound)
		})
	}
}

func TestAlerts_DriverForbidden(t *testing.T) {
	f := newFixture(t)
	_, _, err := f.svc.ListAlerts(t.Context(), driverP, f.lotID, AlertFilter{State: StateOpen, Limit: 50})
	appErr(t, err, errcodes.AuthForbidden)
	_, err = f.svc.GetAlert(t.Context(), driverP, f.lotID, uuid.New())
	appErr(t, err, errcodes.AuthForbidden)
}

func ids(s []AlertSummary) []uuid.UUID {
	out := make([]uuid.UUID, len(s))
	for i, a := range s {
		out[i] = a.ID
	}
	return out
}

func equalIDs(got []uuid.UUID, want ...uuid.UUID) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}
