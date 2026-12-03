package analytics

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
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
		got, err := f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-24"), noFilters())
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
		got, err := f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-11-17", "2026-11-26"), noFilters())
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
		got, err := f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-10-18", "2026-11-26"), noFilters())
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

	got, err := f.svc.Heatmap(t.Context(), adminP, f.rng(t, "2026-11-22", "2026-11-23"), noFilters())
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

	only, err := f.svc.Heatmap(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), noFilters())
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

	got, err := f.svc.Heatmap(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), noFilters())
	if err != nil {
		t.Fatalf("zero capacity must not fail: %v", err)
	}
	if c := got.Cells[10]; c.OccupancyPct != nil || c.Samples != 1 {
		t.Errorf("cell (1, 10) = %+v, want null pct and 1 sample", c)
	}

	occ, err := f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), noFilters())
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

		got, err := f.svc.Peaks(t.Context(), adminP, r, peaksN(5))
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

		one, err := f.svc.Peaks(t.Context(), adminP, r, peaksN(1))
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

		got, err := f.svc.Peaks(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), peaksN(5))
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

	occ, err := f.svc.Occupancy(t.Context(), adminP, r, noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if occ.Points == nil || len(occ.Points) != 0 {
		t.Errorf("points = %#v, want an empty non-nil slice", occ.Points)
	}
	hm, err := f.svc.Heatmap(t.Context(), adminP, r, noFilters())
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
	pk, err := f.svc.Peaks(t.Context(), adminP, r, peaksN(5))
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

	occ, err := f.svc.Occupancy(t.Context(), adminP, r, noFilters())
	if err != nil {
		t.Fatal(err)
	}
	hm, err := f.svc.Heatmap(t.Context(), adminP, r, noFilters())
	if err != nil {
		t.Fatal(err)
	}
	pk, err := f.svc.Peaks(t.Context(), adminP, r, peaksN(5))
	if err != nil {
		t.Fatal(err)
	}
	if len(occ.Points) != 0 || hm.Cells[10].Samples != 0 || len(pk.Cells) != 0 || pk.TimesFull != 0 {
		t.Errorf("the second lot leaked: occupancy %+v, cell %+v, peaks %+v", occ.Points, hm.Cells[10], pk)
	}
}

// TestAnalytics_DriverForbidden covers every service method.
func TestAnalytics_DriverForbidden(t *testing.T) {
	f := newSvcFixture(t)
	driver := authz.Principal{UserID: 2, Role: authz.RoleDriver}
	r := f.rng(t, "2026-11-23", "2026-11-23")

	calls := map[string]func() error{
		"Occupancy":    func() error { _, err := f.svc.Occupancy(t.Context(), driver, r, noFilters()); return err },
		"Heatmap":      func() error { _, err := f.svc.Heatmap(t.Context(), driver, r, noFilters()); return err },
		"Peaks":        func() error { _, err := f.svc.Peaks(t.Context(), driver, r, peaksN(5)); return err },
		"Reservations": func() error { _, err := f.svc.Reservations(t.Context(), driver, r, noFilters()); return err },
		"Revenue":      func() error { _, err := f.svc.Revenue(t.Context(), driver, r, noFilters()); return err },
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

	occ, err := f.svc.Occupancy(t.Context(), adminP, r, noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if v := ptrVal(t, occ.Points[0].OccupancyPct); v != 100 {
		t.Errorf("5m point 1 pct = %v, want 100", v)
	}
	if v := ptrVal(t, occ.Points[1].OccupancyPct); v != 50 {
		t.Errorf("5m point 2 pct = %v, want 50", v)
	}
	hm, err := f.svc.Heatmap(t.Context(), adminP, r, noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if v := ptrVal(t, hm.Cells[10].OccupancyPct); v != 75 {
		t.Errorf("heatmap cell (1, 10) = %v, want 75 (mean of 100 and 50)", v)
	}
	pk, err := f.svc.Peaks(t.Context(), adminP, r, peaksN(5))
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

	pk, err := f.svc.Peaks(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), peaksN(5))
	if err != nil {
		t.Fatal(err)
	}
	if pk.TimesFull != 1 {
		t.Errorf("times_full = %d, want 1 (the zero-capacity spell does not count)", pk.TimesFull)
	}
}

// resSpec describes a reservation inserted by insertReservation.
type resSpec struct {
	status    string
	confirmed bool
	created   string
	// RefundReason is the reservation refund_reason; empty is NULL.
	RefundReason string
}

// insertReservation inserts one reservation of a fresh driver and returns its
// id and the driver's user id. Its fee is 15000.
func (f svcFixture) insertReservation(t *testing.T, lotID int64, s resSpec) (resID, userID int64) {
	t.Helper()
	d := testsupport.SeedDrivers(t, f.db, 1)[0]
	created := utc(s.created)
	arrival := created.Add(2 * time.Hour)
	at := func(on bool, v time.Time) *time.Time {
		if !on {
			return nil
		}
		return &v
	}
	var qr []byte
	if s.confirmed {
		qr = make([]byte, 16)
	}
	completed := s.status == "completed"
	checkedIn := completed || s.status == "checked_in"
	var reason *string
	if s.RefundReason != "" {
		reason = &s.RefundReason
	}
	cancelled := s.status == "cancelled"
	expired := s.status == "expired_no_show" || s.status == "expired_unpaid"
	var cancelledBy *string
	if cancelled {
		by := "driver"
		cancelledBy = &by
	}
	err := f.db.App.QueryRow(t.Context(),
		`insert into reservations (user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents,
		                           tariff_version_id, policy_version_id, payment_due_at, created_at, updated_at,
		                           confirmed_at, qr_nonce, cancelled_at, cancelled_by, checked_in_at, completed_at, expired_at,
		                           refund_reason)
		 select $1, v.id, $2, $3::timestamptz,
		        tstzrange($3::timestamptz - interval '30 minutes', $3::timestamptz + interval '30 minutes', '[)'),
		        $4, 15000,
		        (select id from tariff_versions where lot_id = $2 order by effective_from desc limit 1),
		        (select id from policy_versions where lot_id = $2 order by effective_from desc limit 1),
		        $5::timestamptz + interval '10 minutes', $5, $5,
		        $6, $7, $8, $9, $10, $11, $12, $14
		 from vehicles v where v.public_id = $13
		 returning reservations.id`,
		d.UserID, lotID, arrival, s.status, created,
		at(s.confirmed, created.Add(time.Minute)), qr,
		at(cancelled, created.Add(time.Hour)), cancelledBy,
		at(checkedIn, arrival), at(completed, arrival.Add(time.Hour)),
		at(expired, arrival.Add(time.Hour)), d.VehicleID, reason).Scan(&resID)
	if err != nil {
		t.Fatalf("insert %s reservation: %v", s.status, err)
	}
	return resID, d.UserID
}

// insertFee inserts the 15000 reservation fee payment in the given status. A
// refunded fee carries refundedAt.
func (f svcFixture) insertFee(t *testing.T, resID, userID int64, status, paidAt, refundedAt string) (payID int64) {
	t.Helper()
	var ref *time.Time
	if refundedAt != "" {
		v := utc(refundedAt)
		ref = &v
	}
	err := f.db.App.QueryRow(t.Context(),
		`insert into payments (kind, reservation_id, user_id, method, amount_cents, status, idempotency_key, client_key,
		                       request_fingerprint, card_brand, card_last4, provider_ref, created_at, succeeded_at, refunded_at)
		 values ('reservation_fee', $1, $2, 'gateway_sim', 15000, $3, 'fee:' || gen_random_uuid(), 'ck-' || gen_random_uuid(),
		         sha256('x'::bytea), 'visa', '4242', 'prov-' || gen_random_uuid(), $4, $4, $5)
		 returning id`, resID, userID, status, utc(paidAt), ref).Scan(&payID)
	if err != nil {
		t.Fatalf("insert fee payment: %v", err)
	}
	return payID
}

// insertRefund inserts a full 15000 refund of a payment. A succeeded refund is
// stamped succeeded at the instant; a failed one is stamped failed.
func (f svcFixture) insertRefund(t *testing.T, payID int64, status, at string) {
	t.Helper()
	ts := utc(at)
	var succeeded, failed *time.Time
	var providerRef *string
	switch status {
	case "succeeded":
		succeeded = &ts
		ref := "ref-" + fmt.Sprint(payID)
		providerRef = &ref
	case "failed":
		failed = &ts
	}
	_, err := f.db.App.Exec(t.Context(),
		`insert into refunds (payment_id, amount_cents, reason, status, idempotency_key, next_attempt_at, provider_ref,
		                      created_at, succeeded_at, failed_at)
		 values ($1, 15000, 'cancelled_before_arrival', $2, 'refund:' || gen_random_uuid(), $3, $4, $3, $5, $6)`,
		payID, status, ts, providerRef, succeeded, failed)
	if err != nil {
		t.Fatalf("insert %s refund: %v", status, err)
	}
}

func (f svcFixture) insertEmployeeCard(t *testing.T, lotID int64) {
	t.Helper()
	_, err := f.db.App.Exec(t.Context(),
		`insert into employee_cards (lot_id, card_uid_hash, holder_name, employee_code)
		 values ($1, sha256('card'::bytea), 'Holder', 'E1')`, lotID)
	if err != nil {
		t.Fatalf("insert employee card: %v", err)
	}
}

// insertStay inserts an exited stay of the credential kind and returns its id.
func (f svcFixture) insertStay(t *testing.T, lotID int64, kind, at string) int64 {
	t.Helper()
	var resID *int64
	if kind == "reservation" {
		id, _ := f.insertReservation(t, lotID, resSpec{"completed", true, at, ""})
		resID = &id
	}
	var id int64
	err := f.db.App.QueryRow(t.Context(),
		`insert into stays (lot_id, credential_kind, ticket_code_hash, employee_card_id, reservation_id, status, tariff_version_id,
		                    accepted_at, entered_at, exited_at, updated_at)
		 values ($1, $2::text, case when $2::text = 'ticket' then sha256(gen_random_uuid()::text::bytea) end,
		         case when $2::text = 'employee_card' then (select id from employee_cards limit 1) end,
		         $4, 'exited', (select id from tariff_versions where lot_id = $1 order by effective_from desc limit 1),
		         $3, $3, $3, $3)
		 returning id`, lotID, kind, utc(at), resID).Scan(&id)
	if err != nil {
		t.Fatalf("insert %s stay: %v", kind, err)
	}
	return id
}

// insertParking inserts a succeeded parking fee payment for a stay. Method
// none needs 0 cents.
func (f svcFixture) insertParking(t *testing.T, stayID int64, method string, cents int, at string) {
	t.Helper()
	_, err := f.db.App.Exec(t.Context(),
		`insert into payments (kind, stay_id, method, amount_cents, status, idempotency_key, created_at, succeeded_at)
		 values ('parking_fee', $1, $2, $3, 'succeeded', 'park:' || gen_random_uuid(), $4, $4)`,
		stayID, method, cents, utc(at))
	if err != nil {
		t.Fatalf("insert parking payment: %v", err)
	}
}

func TestAnalytics_ReservationMetrics(t *testing.T) {
	f := newSvcFixture(t)
	const day = "2026-11-23T15:00:00Z" // 11:00 local on 2026-11-23
	a, au := f.insertReservation(t, f.lotID, resSpec{"completed", true, day, ""})
	f.insertFee(t, a, au, "succeeded", "2026-11-23T15:01:00Z", "")
	b, bu := f.insertReservation(t, f.lotID, resSpec{"cancelled", true, day, ""})
	bp := f.insertFee(t, b, bu, "refunded", "2026-11-23T15:01:00Z", "2026-11-23T16:30:00Z")
	f.insertRefund(t, bp, "succeeded", "2026-11-23T16:30:00Z")
	c, cu := f.insertReservation(t, f.lotID, resSpec{"cancelled", true, day, ""})
	f.insertFee(t, c, cu, "succeeded", "2026-11-23T15:01:00Z", "")
	d, du := f.insertReservation(t, f.lotID, resSpec{"expired_no_show", true, day, ""})
	f.insertFee(t, d, du, "succeeded", "2026-11-23T15:01:00Z", "")
	f.insertReservation(t, f.lotID, resSpec{"expired_unpaid", false, day, ""})

	got, err := f.svc.Reservations(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-24"), noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if got.From != "2026-11-23" || got.To != "2026-11-24" {
		t.Errorf("range = %s..%s", got.From, got.To)
	}
	want := ReservationCounters{
		Created: 5, Confirmed: 4, CancelledWithRefund: 1, CancelledWithoutRefund: 1,
		Completed: 1, ExpiredNoShow: 1, FeeRevenueCents: 45000,
	}
	if got.Totals.ReservationCounters != want {
		t.Errorf("totals = %+v, want %+v", got.Totals.ReservationCounters, want)
	}
	if got.Totals.NoShowRate == nil || *got.Totals.NoShowRate != 0.5 {
		t.Errorf("no_show_rate = %v, want 0.5", got.Totals.NoShowRate)
	}
	if len(got.Days) != 2 {
		t.Fatalf("days = %d, want 2", len(got.Days))
	}
	if got.Days[0].Date != "2026-11-23" || got.Days[0].ReservationCounters != want {
		t.Errorf("day 0 = %+v, want %+v on 2026-11-23", got.Days[0], want)
	}
	if got.Days[1].Date != "2026-11-24" || got.Days[1].ReservationCounters != (ReservationCounters{}) {
		t.Errorf("day 1 = %+v, want zeros on 2026-11-24", got.Days[1])
	}
}

func TestAnalytics_CancelledWithFailedRefundCountsAsRefunded(t *testing.T) {
	f := newSvcFixture(t)
	r, u := f.insertReservation(t, f.lotID, resSpec{"cancelled", true, "2026-11-23T15:00:00Z", ""})
	p := f.insertFee(t, r, u, "succeeded", "2026-11-23T15:01:00Z", "")
	f.insertRefund(t, p, "failed", "2026-11-23T16:00:00Z")

	got, err := f.svc.Reservations(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if got.Totals.CancelledWithRefund != 1 || got.Totals.CancelledWithoutRefund != 0 {
		t.Errorf("totals = %+v, want cancelled_with_refund 1 (a refund row exists)", got.Totals)
	}
	if got.Totals.FeeRevenueCents != 15000 {
		t.Errorf("fee_revenue_cents = %d, want 15000 (a failed refund returns nothing)", got.Totals.FeeRevenueCents)
	}
}

func TestAnalytics_NoShowRateNullWithoutOutcomes(t *testing.T) {
	f := newSvcFixture(t)
	f.insertReservation(t, f.lotID, resSpec{"cancelled", false, "2026-11-23T15:00:00Z", ""})

	got, err := f.svc.Reservations(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if got.Totals.NoShowRate != nil {
		t.Errorf("no_show_rate = %v, want nil", *got.Totals.NoShowRate)
	}
	if got.Totals.Created != 1 || got.Totals.CancelledWithoutRefund != 1 {
		t.Errorf("totals = %+v", got.Totals)
	}
}

func TestAnalytics_ReservationCohortIgnoresOtherLotAndDay(t *testing.T) {
	f := newSvcFixture(t)
	other := testsupport.SeedSecondLot(t, f.db)
	f.insertReservation(t, other, resSpec{"cancelled", false, "2026-11-23T15:00:00Z", ""})
	f.insertReservation(t, f.lotID, resSpec{"cancelled", false, "2026-11-22T15:00:00Z", ""})

	got, err := f.svc.Reservations(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if got.Totals.Created != 0 || len(got.Days) != 1 {
		t.Errorf("got %+v, want nothing from another lot or day", got)
	}
}

func TestAnalytics_RevenueCashBasis(t *testing.T) {
	f := newSvcFixture(t)
	f.insertEmployeeCard(t, f.lotID)
	for range 2 {
		r, u := f.insertReservation(t, f.lotID, resSpec{"confirmed", true, "2026-11-23T15:00:00Z", ""})
		f.insertFee(t, r, u, "succeeded", "2026-11-23T15:01:00Z", "")
	}
	f.insertParking(t, f.insertStay(t, f.lotID, "ticket", "2026-11-23T17:00:00Z"), "cash", 7500, "2026-11-23T17:30:00Z")
	// A free exit writes a 0-cent none payment; it is not a sale (F13).
	f.insertParking(t, f.insertStay(t, f.lotID, "ticket", "2026-11-23T17:00:00Z"), "none", 0, "2026-11-23T17:40:00Z")
	f.insertParking(t, f.insertStay(t, f.lotID, "reservation", "2026-11-24T17:00:00Z"), "cash", 2500, "2026-11-24T17:30:00Z")
	f.insertParking(t, f.insertStay(t, f.lotID, "employee_card", "2026-11-24T17:00:00Z"), "none", 0, "2026-11-24T17:40:00Z")

	got, err := f.svc.Revenue(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-24"), noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Lines) != 3 {
		t.Fatalf("lines = %d, want exactly 3: %+v", len(got.Lines), got.Lines)
	}
	want := []struct {
		kind, cred string
		payments   int64
		gross      int64
	}{
		{"reservation_fee", "", 2, 30000},
		{"parking_fee", "ticket", 1, 7500},
		{"parking_fee", "reservation", 1, 2500},
	}
	for i, w := range want {
		g := got.Lines[i]
		cred := ""
		if g.CredentialKind != nil {
			cred = *g.CredentialKind
		}
		if g.Kind != w.kind || cred != w.cred || g.Payments != w.payments || g.GrossCents != w.gross ||
			g.RefundsCents != 0 || g.NetCents != w.gross {
			t.Errorf("line %d = %+v (credential %q), want %+v", i, g, cred, w)
		}
	}
	if got.Lines[0].CredentialKind != nil {
		t.Errorf("the reservation_fee credential_kind = %q, want nil", *got.Lines[0].CredentialKind)
	}
	if got.TotalNetCents != 40000 {
		t.Errorf("total_net_cents = %d, want 40000", got.TotalNetCents)
	}
}

func TestAnalytics_RevenueRefundNotDoubleCounted(t *testing.T) {
	f := newSvcFixture(t)
	r, u := f.insertReservation(t, f.lotID, resSpec{"cancelled", true, "2026-11-23T15:00:00Z", ""})
	p := f.insertFee(t, r, u, "refunded", "2026-11-23T15:01:00Z", "2026-11-24T15:00:00Z")
	f.insertRefund(t, p, "succeeded", "2026-11-24T15:00:00Z")

	cases := []struct {
		from, to            string
		gross, refunds, net int64
	}{
		{"2026-11-23", "2026-11-23", 15000, 0, 15000},
		{"2026-11-24", "2026-11-24", 0, 15000, -15000},
		{"2026-11-23", "2026-11-24", 15000, 15000, 0},
	}
	for _, c := range cases {
		got, err := f.svc.Revenue(t.Context(), adminP, f.rng(t, c.from, c.to), noFilters())
		if err != nil {
			t.Fatal(err)
		}
		l := got.Lines[0]
		if l.GrossCents != c.gross || l.RefundsCents != c.refunds || l.NetCents != c.net || got.TotalNetCents != c.net {
			t.Errorf("%s..%s: line %+v total %d, want gross %d refunds %d net %d",
				c.from, c.to, l, got.TotalNetCents, c.gross, c.refunds, c.net)
		}
	}
}

// A refunded late charge keeps its payment failed (U2), so it is neither gross
// revenue nor a refund of revenue: net stays the other fee's 15000.
func TestAnalytics_RevenueIgnoresLateChargeRefund(t *testing.T) {
	f := newSvcFixture(t)
	rA, uA := f.insertReservation(t, f.lotID, resSpec{"confirmed", true, "2026-11-23T15:00:00Z", ""})
	f.insertFee(t, rA, uA, "succeeded", "2026-11-23T15:01:00Z", "")
	rB, uB := f.insertReservation(t, f.lotID, resSpec{"cancelled", true, "2026-11-23T15:00:00Z", ""})
	payB := f.insertFailedFee(t, rB, uB, "2026-11-23T15:01:00Z")
	f.insertRefund(t, payB, "succeeded", "2026-11-23T16:00:00Z")

	got, err := f.svc.Revenue(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Lines) == 0 {
		t.Fatal("no revenue lines")
	}
	l := got.Lines[0]
	if l.Kind != "reservation_fee" || l.Payments != 1 || l.GrossCents != 15000 || l.RefundsCents != 0 || l.NetCents != 15000 || got.TotalNetCents != 15000 {
		t.Errorf("line %+v total %d, want gross 15000 refunds 0 net 15000", l, got.TotalNetCents)
	}
}

// A refund row on a failed attempt (a late charge) is not a refund of the
// reservation's fee, so the cancelled reservation counts as without refund (F11a).
func TestAnalytics_CohortIgnoresLateChargeRefund(t *testing.T) {
	f := newSvcFixture(t)
	r, u := f.insertReservation(t, f.lotID, resSpec{"cancelled", true, "2026-11-23T15:00:00Z", ""})
	p := f.insertFailedFee(t, r, u, "2026-11-23T15:01:00Z")
	f.insertRefund(t, p, "succeeded", "2026-11-23T16:00:00Z")

	got, err := f.svc.Reservations(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"), noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if got.Totals.CancelledWithRefund != 0 || got.Totals.CancelledWithoutRefund != 1 || got.Totals.FeeRevenueCents != 0 {
		t.Errorf("totals = %+v, want cancelled_without_refund 1, cancelled_with_refund 0, fee revenue 0", got.Totals)
	}
}

// insertFailedFee inserts a failed (not_submitted) 15000 reservation fee attempt.
func (f svcFixture) insertFailedFee(t *testing.T, resID, userID int64, at string) (payID int64) {
	t.Helper()
	err := f.db.App.QueryRow(t.Context(),
		`insert into payments (kind, reservation_id, user_id, method, amount_cents, status, idempotency_key, client_key,
		                       request_fingerprint, card_brand, card_last4, created_at, failed_at, failure_code)
		 values ('reservation_fee', $1, $2, 'gateway_sim', 15000, 'failed', 'fee:' || gen_random_uuid(), 'ck-' || gen_random_uuid(),
		         sha256('x'::bytea), 'visa', '4242', $3, $3, 'not_submitted')
		 returning id`, resID, userID, utc(at)).Scan(&payID)
	if err != nil {
		t.Fatalf("insert failed fee payment: %v", err)
	}
	return payID
}

func hourFilters(from, to int) Filters {
	f := noFilters()
	f.HourFrom, f.HourTo = from, to
	return f
}

func TestAnalytics_NoFilterMatchesM4(t *testing.T) {
	f := newSvcFixture(t)
	f.snap(t, f.lotID, "2026-11-24T14:00:00Z", 252, 280) // Tuesday 10:00 local
	f.snap(t, f.lotID, "2026-11-23T15:00:00Z", 252, 280) // Monday 11:00 local
	f.snap(t, f.lotID, "2026-11-23T16:00:00Z", 280, 280) // Monday 12:00 local, full
	r := f.rng(t, "2026-11-23", "2026-11-24")
	nf := Filters{HourTo: 24, N: 5}

	occ, err := f.svc.Occupancy(t.Context(), adminP, r, nf)
	if err != nil || len(occ.Points) != 3 || occ.Granularity != Gran5m {
		t.Fatalf("occupancy = %+v, %v; want 3 points at 5m", occ, err)
	}
	hm, err := f.svc.Heatmap(t.Context(), adminP, r, nf)
	if err != nil {
		t.Fatal(err)
	}
	if c := hm.Cells[0*24+11]; c.Samples != 1 || ptrVal(t, c.OccupancyPct) != 90 {
		t.Errorf("cell (1, 11) = %+v", c)
	}
	pk, err := f.svc.Peaks(t.Context(), adminP, r, nf)
	if err != nil {
		t.Fatal(err)
	}
	if len(pk.Cells) != 3 || pk.TimesFull != 1 {
		t.Errorf("peaks = %+v, want 3 cells and 1 full run", pk)
	}
}

func TestAnalytics_HourWindowIsHalfOpen(t *testing.T) {
	f := newSvcFixture(t)
	// Monday 2026-11-23 local: 07:55, 08:00, 17:55, 18:00.
	f.snap(t, f.lotID, "2026-11-23T11:55:00Z", 100, 280)
	f.snap(t, f.lotID, "2026-11-23T12:00:00Z", 100, 280)
	f.snap(t, f.lotID, "2026-11-23T21:55:00Z", 100, 280)
	f.snap(t, f.lotID, "2026-11-23T22:00:00Z", 100, 280)
	r := f.rng(t, "2026-11-17", "2026-11-26") // 1h buckets
	hf := hourFilters(8, 18)

	occ, err := f.svc.Occupancy(t.Context(), adminP, r, hf)
	if err != nil {
		t.Fatal(err)
	}
	if occ.Granularity != Gran1h || len(occ.Points) != 2 ||
		occ.Points[0].BucketStart != "2026-11-23T12:00:00Z" || occ.Points[1].BucketStart != "2026-11-23T21:00:00Z" {
		t.Fatalf("occupancy = %+v, want the 08:00 and 17:00 local buckets only", occ.Points)
	}
	hm, err := f.svc.Heatmap(t.Context(), adminP, r, hf)
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range []int{7, 18} {
		if c := hm.Cells[h]; c.OccupancyPct != nil || c.Samples != 0 {
			t.Errorf("hour %d = %+v, want blank", h, c)
		}
	}
	for _, h := range []int{8, 17} {
		if c := hm.Cells[h]; c.Samples != 1 {
			t.Errorf("hour %d = %+v, want 1 sample", h, c)
		}
	}
}

func TestAnalytics_WeekdaySevenIsSunday(t *testing.T) {
	f := newSvcFixture(t)
	f.snap(t, f.lotID, "2026-11-22T15:00:00Z", 100, 280) // Sunday 11:00 local
	f.snap(t, f.lotID, "2026-11-23T15:00:00Z", 100, 280) // Monday 11:00 local
	r := f.rng(t, "2026-11-22", "2026-11-23")
	sun := noFilters()
	sun.Weekdays = []int{7}

	hm, err := f.svc.Heatmap(t.Context(), adminP, r, sun)
	if err != nil {
		t.Fatal(err)
	}
	if c := hm.Cells[6*24+11]; c.Samples != 1 {
		t.Errorf("Sunday cell = %+v, want data", c)
	}
	if c := hm.Cells[0*24+11]; c.OccupancyPct != nil || c.Samples != 0 {
		t.Errorf("Monday cell = %+v, want blank", c)
	}
	occ, err := f.svc.Occupancy(t.Context(), adminP, r, sun)
	if err != nil {
		t.Fatal(err)
	}
	if occ.Granularity != Gran5m || len(occ.Points) != 1 || occ.Points[0].BucketStart != "2026-11-22T15:00:00Z" {
		t.Errorf("occupancy = %+v, want only the Sunday point", occ.Points)
	}
	day := sun
	day.Bucket = Gran1d
	occ, err = f.svc.Occupancy(t.Context(), adminP, r, day)
	if err != nil {
		t.Fatal(err)
	}
	if len(occ.Points) != 1 || occ.Points[0].BucketStart != "2026-11-22T04:00:00Z" {
		t.Errorf("1d occupancy = %+v, want only 2026-11-22", occ.Points)
	}
}

func TestAnalytics_HeatmapFilteredCellsAreBlank(t *testing.T) {
	f := newSvcFixture(t)
	f.snap(t, f.lotID, "2026-11-23T15:00:00Z", 100, 280) // Monday 11:00
	f.snap(t, f.lotID, "2026-11-24T15:00:00Z", 100, 280) // Tuesday 11:00
	flt := hourFilters(10, 12)
	flt.Weekdays = []int{1}
	hm, err := f.svc.Heatmap(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-24"), flt)
	if err != nil {
		t.Fatal(err)
	}
	if len(hm.Cells) != 168 {
		t.Fatalf("cells = %d, want 168", len(hm.Cells))
	}
	for i, c := range hm.Cells {
		if i == 11 {
			if c.Samples != 1 || c.OccupancyPct == nil {
				t.Errorf("cell (1, 11) = %+v, want data", c)
			}
			continue
		}
		if c.OccupancyPct != nil || c.Samples != 0 {
			t.Fatalf("cell %d = %+v, want blank", i, c)
		}
	}
}

func TestAnalytics_OccupancyBucketOverride(t *testing.T) {
	f := newSvcFixture(t)
	f.snap(t, f.lotID, "2026-11-23T14:00:00Z", 100, 280)
	f.snap(t, f.lotID, "2026-11-23T14:05:00Z", 100, 280)
	f.snap(t, f.lotID, "2026-11-25T14:00:00Z", 100, 280) // Wednesday

	short := noFilters()
	short.Bucket = Gran5m
	occ, err := f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-25"), short)
	if err != nil {
		t.Fatal(err)
	}
	if occ.Granularity != Gran5m || len(occ.Points) != 3 {
		t.Errorf("5m = %q with %d points, want 5m with 3", occ.Granularity, len(occ.Points))
	}

	wk := noFilters()
	wk.Bucket = Gran1w
	// 60 days ending 2026-11-26: the first week bucket starts on a Monday.
	occ, err = f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-09-28", "2026-11-26"), wk)
	if err != nil {
		t.Fatal(err)
	}
	if occ.Granularity != Gran1w || len(occ.Points) != 1 {
		t.Fatalf("1w = %q with %d points, want 1w with 1", occ.Granularity, len(occ.Points))
	}
	if p := occ.Points[0]; p.BucketStart != "2026-11-23T04:00:00Z" || p.Samples != 3 {
		t.Errorf("week point = %+v, want Monday 2026-11-23 00:00 local with 3 samples", p)
	}

	// A range that starts mid-week: the first bucket may precede from.
	occ, err = f.svc.Occupancy(t.Context(), adminP, f.rng(t, "2026-11-25", "2026-11-26"), wk)
	if err != nil {
		t.Fatal(err)
	}
	if len(occ.Points) != 1 || occ.Points[0].BucketStart != "2026-11-23T04:00:00Z" || occ.Points[0].Samples != 1 {
		t.Errorf("mid-week 1w = %+v, want the Monday bucket with only the in-range sample", occ.Points)
	}
}

func TestAnalytics_PeaksWeekdaysFilterCellsAndFullRuns(t *testing.T) {
	f := newSvcFixture(t)
	f.snap(t, f.lotID, "2026-11-23T14:00:00Z", 280, 280) // Monday full
	f.snap(t, f.lotID, "2026-11-24T14:00:00Z", 280, 280) // Tuesday full
	r := f.rng(t, "2026-11-23", "2026-11-24")

	all, err := f.svc.Peaks(t.Context(), adminP, r, peaksN(5))
	if err != nil {
		t.Fatal(err)
	}
	if all.TimesFull != 2 || len(all.Cells) != 2 {
		t.Fatalf("unfiltered = %+v, want 2 runs and 2 cells", all)
	}
	mon := peaksN(5)
	mon.Weekdays = []int{1}
	got, err := f.svc.Peaks(t.Context(), adminP, r, mon)
	if err != nil {
		t.Fatal(err)
	}
	if got.TimesFull != 1 || len(got.Cells) != 1 || got.Cells[0].Weekday != 1 {
		t.Errorf("monday = %+v, want 1 run and one weekday-1 cell", got)
	}
}

const bom = "\xEF\xBB\xBF"

type nopAudit struct{}

func (nopAudit) Record(context.Context, audit.Entry) error { return nil }

func TestAnalytics_PeaksCSVTimesFull(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.audit = nopAudit{}
	f.snap(t, f.lotID, "2026-11-23T14:00:00Z", 280, 280)
	f.snap(t, f.lotID, "2026-11-23T14:30:00Z", 280, 280)
	r := f.rng(t, "2026-11-23", "2026-11-23")

	body, _, err := f.svc.Export(t.Context(), adminP, TablePeaks, r, peaksN(5))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(strings.TrimPrefix(string(body), bom)), "\n")
	if strings.TrimSpace(lines[0]) != "rank,weekday,hour,occupancy_pct,samples,times_full" {
		t.Errorf("header = %q", lines[0])
	}
	for _, l := range lines[1:] {
		if !strings.HasSuffix(strings.TrimSpace(l), ",2") {
			t.Errorf("row %q does not end with times_full 2", l)
		}
	}

	// Zero ranked cells and 2 runs (a full snapshot always ranks its cell, so
	// this shape is built directly): one row ",,,,,2".
	tbl := peaksTable(Peaks{TimesFull: 2})
	var buf bytes.Buffer
	if err := WriteCSV(&buf, tbl.header, tbl.rows); err != nil {
		t.Fatal(err)
	}
	lines = strings.Split(strings.TrimSpace(strings.TrimPrefix(buf.String(), bom)), "\n")
	if len(lines) != 2 || strings.TrimSpace(lines[1]) != ",,,,,2" {
		t.Errorf("empty-cells csv = %q, want header plus ,,,,,2", lines)
	}
}

// resFilters is a reservation filter set with the group and lists given.
func resFilters(group string, statuses, reasons []string) Filters {
	f := noFilters()
	f.Group, f.Statuses, f.RefundReasons = group, statuses, reasons
	return f
}

func TestAnalytics_ReservationStatusFilter(t *testing.T) {
	f := newSvcFixture(t)
	const day = "2026-11-23T15:00:00Z"
	f.insertReservation(t, f.lotID, resSpec{status: "completed", confirmed: true, created: day})
	f.insertReservation(t, f.lotID, resSpec{status: "expired_no_show", confirmed: true, created: day})
	f.insertReservation(t, f.lotID, resSpec{status: "cancelled", confirmed: true, created: day})

	got, err := f.svc.Reservations(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"),
		resFilters("", []string{"completed"}, nil))
	if err != nil {
		t.Fatal(err)
	}
	want := ReservationCounters{Created: 1, Confirmed: 1, Completed: 1}
	if got.Totals.ReservationCounters != want {
		t.Errorf("totals = %+v, want %+v", got.Totals.ReservationCounters, want)
	}
	if got.Totals.NoShowRate == nil || *got.Totals.NoShowRate != 0 {
		t.Errorf("no_show_rate = %v, want 0", got.Totals.NoShowRate)
	}
}

func TestAnalytics_ReservationRefundReasonFilter(t *testing.T) {
	f := newSvcFixture(t)
	const day = "2026-11-23T15:00:00Z"
	f.insertReservation(t, f.lotID, resSpec{status: "cancelled", confirmed: true, created: day, RefundReason: "facility_closed"})
	f.insertReservation(t, f.lotID, resSpec{status: "cancelled", confirmed: true, created: day, RefundReason: "admin_override"})
	f.insertReservation(t, f.lotID, resSpec{status: "completed", confirmed: true, created: day})

	got, err := f.svc.Reservations(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"),
		resFilters("", nil, []string{"facility_closed"}))
	if err != nil {
		t.Fatal(err)
	}
	if got.Totals.Created != 1 || got.Totals.Completed != 0 {
		t.Errorf("totals = %+v, want only the facility_closed cancellation (NULL reasons drop out)", got.Totals)
	}
}

func TestAnalytics_ReservationConfirmedMeansEverConfirmed(t *testing.T) {
	f := newSvcFixture(t)
	f.insertReservation(t, f.lotID, resSpec{status: "completed", confirmed: true, created: "2026-11-23T15:00:00Z"})

	got, err := f.svc.Reservations(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"),
		resFilters("", []string{"completed"}, nil))
	if err != nil {
		t.Fatal(err)
	}
	if got.Totals.Confirmed != 1 {
		t.Errorf("confirmed = %d, want 1 under status completed", got.Totals.Confirmed)
	}
}

func TestAnalytics_ReservationStatusCounters(t *testing.T) {
	f := newSvcFixture(t)
	const day = "2026-11-23T15:00:00Z"
	f.insertReservation(t, f.lotID, resSpec{status: "pending_payment", created: day})
	f.insertReservation(t, f.lotID, resSpec{status: "confirmed", confirmed: true, created: day})
	f.insertReservation(t, f.lotID, resSpec{status: "checked_in", confirmed: true, created: day})
	f.insertReservation(t, f.lotID, resSpec{status: "expired_unpaid", created: day})

	got, err := f.svc.ReservationPeriods(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-23"),
		resFilters("day", nil, nil))
	if err != nil {
		t.Fatal(err)
	}
	want := ReservationStatusCounts{PendingPayment: 1, AwaitingArrival: 1, CheckedIn: 1, ExpiredUnpaid: 1}
	if got.Totals.ReservationStatusCounts != want {
		t.Errorf("totals = %+v, want %+v", got.Totals.ReservationStatusCounts, want)
	}
	if len(got.Periods) != 1 || got.Periods[0].ReservationStatusCounts != want {
		t.Errorf("periods = %+v, want one period with %+v", got.Periods, want)
	}
}

func periodDates(v ReservationPeriods) []string {
	out := make([]string, 0, len(v.Periods))
	for _, p := range v.Periods {
		out = append(out, p.PeriodStart+".."+p.PeriodEnd)
	}
	return out
}

func TestAnalytics_ReservationWeeksClipToRange(t *testing.T) {
	f := newSvcFixture(t)
	f.insertReservation(t, f.lotID, resSpec{status: "completed", confirmed: true, created: "2026-11-19T15:00:00Z"})
	f.insertReservation(t, f.lotID, resSpec{status: "completed", confirmed: true, created: "2026-12-01T15:00:00Z"})
	// The range ends after testNow, so it is parsed against a later clock.
	rng, err := ParseRange("2026-11-18", "2026-12-01", utc("2026-12-02T15:00:00Z"), f.loc)
	if err != nil {
		t.Fatal(err)
	}
	got, err := f.svc.ReservationPeriods(t.Context(), adminP, rng, resFilters("week", nil, nil))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"2026-11-18..2026-11-22", "2026-11-23..2026-11-29", "2026-11-30..2026-12-01"}
	if fmt.Sprint(periodDates(got)) != fmt.Sprint(want) {
		t.Fatalf("periods = %v, want %v", periodDates(got), want)
	}
	if got.Group != "week" || got.From != "2026-11-18" || got.To != "2026-12-01" {
		t.Errorf("header = %+v", got)
	}
	if c := []int64{got.Periods[0].Created, got.Periods[1].Created, got.Periods[2].Created}; fmt.Sprint(c) != "[1 0 1]" {
		t.Errorf("created per period = %v, want [1 0 1] (empty weeks are zeros)", c)
	}
	if got.Totals.Created != 2 {
		t.Errorf("totals.created = %d, want 2", got.Totals.Created)
	}
}

func TestAnalytics_ReservationMonths(t *testing.T) {
	f := newSvcFixture(t)
	f.insertReservation(t, f.lotID, resSpec{status: "completed", confirmed: true, created: "2026-10-20T15:00:00Z"})
	f.insertReservation(t, f.lotID, resSpec{status: "completed", confirmed: true, created: "2026-11-05T15:00:00Z"})

	got, err := f.svc.ReservationPeriods(t.Context(), adminP, f.rng(t, "2026-10-15", "2026-11-10"),
		resFilters("month", nil, nil))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"2026-10-15..2026-10-31", "2026-11-01..2026-11-10"}
	if fmt.Sprint(periodDates(got)) != fmt.Sprint(want) {
		t.Fatalf("periods = %v, want %v", periodDates(got), want)
	}
	if got.Periods[0].Created != 1 || got.Periods[1].Created != 1 {
		t.Errorf("periods = %+v", got.Periods)
	}
}

func TestAnalytics_ReservationLegacyEqualsM4(t *testing.T) {
	f := newSvcFixture(t)
	const day = "2026-11-23T15:00:00Z"
	a, au := f.insertReservation(t, f.lotID, resSpec{status: "completed", confirmed: true, created: day})
	f.insertFee(t, a, au, "succeeded", "2026-11-23T15:01:00Z", "")
	d, du := f.insertReservation(t, f.lotID, resSpec{status: "expired_no_show", confirmed: true, created: day})
	f.insertFee(t, d, du, "succeeded", "2026-11-23T15:01:00Z", "")
	f.insertReservation(t, f.lotID, resSpec{status: "pending_payment", created: day})

	r := f.rng(t, "2026-11-23", "2026-11-24")
	grouped, err := f.svc.ReservationPeriods(t.Context(), adminP, r, resFilters("day", nil, nil))
	if err != nil {
		t.Fatal(err)
	}
	legacy := grouped.Legacy()
	rate := 0.5
	wantDay := ReservationCounters{Created: 3, Confirmed: 2, Completed: 1, ExpiredNoShow: 1, FeeRevenueCents: 30000}
	want := ReservationMetrics{
		From: "2026-11-23", To: "2026-11-24",
		Totals: ReservationTotals{ReservationCounters: wantDay, NoShowRate: &rate},
		Days: []ReservationDay{
			{Date: "2026-11-23", ReservationCounters: wantDay},
			{Date: "2026-11-24"},
		},
	}
	if !reflect.DeepEqual(legacy, want) {
		t.Errorf("legacy = %+v, want %+v", legacy, want)
	}
	// The no-group read is the same value.
	view, err := f.svc.Reservations(t.Context(), adminP, r, noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(view, want) {
		t.Errorf("view = %+v, want %+v", view, want)
	}
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "pending_payment") || strings.Contains(string(raw), "period_start") {
		t.Errorf("legacy json carries a new key: %s", raw)
	}
}

func TestAnalytics_ReservationsCSVStableHeader(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.audit = nopAudit{}
	f.insertReservation(t, f.lotID, resSpec{status: "completed", confirmed: true, created: "2026-11-23T15:00:00Z"})
	f.insertReservation(t, f.lotID, resSpec{status: "confirmed", confirmed: true, created: "2026-11-23T15:00:00Z"})
	const header = "period_start,period_end,created,confirmed,pending_payment,awaiting_arrival,checked_in," +
		"completed,cancelled_with_refund,cancelled_without_refund,expired_unpaid,expired_no_show," +
		"fee_revenue_cents,fee_revenue_dop"
	r := f.rng(t, "2026-11-23", "2026-11-23")

	for name, fl := range map[string]Filters{
		"none":   noFilters(),
		"status": resFilters("day", []string{"completed"}, nil),
	} {
		body, _, err := f.svc.Export(t.Context(), adminP, TableReservations, r, fl)
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(strings.TrimSpace(strings.TrimPrefix(string(body), bom)), "\n")
		if strings.TrimSpace(lines[0]) != header {
			t.Errorf("%s: header = %q", name, lines[0])
		}
		if name == "status" {
			// completed is column 7; every other status column is 0.
			cols := strings.Split(strings.TrimSpace(lines[1]), ",")
			if cols[0] != "2026-11-23" || cols[1] != "2026-11-23" || cols[2] != "1" ||
				cols[4] != "0" || cols[5] != "0" || cols[6] != "0" || cols[7] != "1" || cols[10] != "0" || cols[11] != "0" {
				t.Errorf("status row = %q", lines[1])
			}
		}
	}
}

// insertDeskStay inserts an exited ticket stay admitted at the staff desk
// (migration 00016: issued_channel desk needs issued_by and plate_display).
func (f svcFixture) insertDeskStay(t *testing.T, lotID int64, at string) int64 {
	t.Helper()
	staff := testsupport.SeedDrivers(t, f.db, 1)[0].UserID
	var id int64
	err := f.db.App.QueryRow(t.Context(),
		`insert into stays (lot_id, credential_kind, ticket_code_hash, status, tariff_version_id,
		                    accepted_at, entered_at, exited_at, updated_at, issued_channel, issued_by, plate_display)
		 values ($1, 'ticket', sha256(gen_random_uuid()::text::bytea), 'exited',
		         (select id from tariff_versions where lot_id = $1 order by effective_from desc limit 1),
		         $2, $2, $2, $2, 'desk', $3, 'A123456')
		 returning id`, lotID, utc(at), staff).Scan(&id)
	if err != nil {
		t.Fatalf("insert desk stay: %v", err)
	}
	return id
}

// revFilters is a revenue filter set with the group and lists given.
func revFilters(group string, sources, methods []string) Filters {
	f := noFilters()
	f.Group, f.Sources, f.Methods = group, sources, methods
	return f
}

// seedMixedRevenue inserts one payment per source on 2026-11-23: a card fee
// 15000 (the only card payment: payments_gateway_check allows the gateway only
// for fees), a cash reservation stay 20000, a cash dispenser ticket 10000, a
// cash desk ticket 30000 and a cash employee-card stay 5000.
func (f svcFixture) seedMixedRevenue(t *testing.T) {
	t.Helper()
	f.insertEmployeeCard(t, f.lotID)
	r, u := f.insertReservation(t, f.lotID, resSpec{status: "confirmed", confirmed: true, created: "2026-11-23T15:00:00Z"})
	f.insertFee(t, r, u, "succeeded", "2026-11-23T15:01:00Z", "")
	f.insertParking(t, f.insertStay(t, f.lotID, "reservation", "2026-11-23T17:00:00Z"), "cash", 20000, "2026-11-23T17:30:00Z")
	f.insertParking(t, f.insertStay(t, f.lotID, "ticket", "2026-11-23T17:00:00Z"), "cash", 10000, "2026-11-23T17:30:00Z")
	f.insertParking(t, f.insertDeskStay(t, f.lotID, "2026-11-23T17:00:00Z"), "cash", 30000, "2026-11-23T17:30:00Z")
	f.insertParking(t, f.insertStay(t, f.lotID, "employee_card", "2026-11-23T17:00:00Z"), "cash", 5000, "2026-11-23T17:30:00Z")
}

func lineGross(v RevenueSummary) [3]int64 {
	var g [3]int64
	for i, l := range v.Lines {
		g[i] = l.GrossCents
	}
	return g
}

func TestAnalytics_RevenueSourceFilter(t *testing.T) {
	f := newSvcFixture(t)
	f.seedMixedRevenue(t)
	r := f.rng(t, "2026-11-23", "2026-11-23")
	cases := []struct {
		name    string
		sources []string
		want    [3]int64
	}{
		{"desk ticket", []string{"desk_ticket"}, [3]int64{0, 30000, 0}},
		{"device ticket", []string{"ticket"}, [3]int64{0, 10000, 0}},
		{"reservation", []string{"reservation"}, [3]int64{15000, 0, 20000}},
		{"both tickets", []string{"ticket", "desk_ticket"}, [3]int64{0, 40000, 0}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := f.svc.RevenueReport(t.Context(), adminP, r, revFilters("day", c.sources, nil))
			if err != nil {
				t.Fatal(err)
			}
			if len(got.Lines) != 3 {
				t.Fatalf("lines = %d, want 3", len(got.Lines))
			}
			if g := lineGross(got.RevenueSummary); g != c.want {
				t.Errorf("gross = %v, want %v", g, c.want)
			}
		})
	}
}

func TestAnalytics_RevenueMethodFilter(t *testing.T) {
	f := newSvcFixture(t)
	f.seedMixedRevenue(t)
	// A refund of the gateway fee on the same day.
	r, u := f.insertReservation(t, f.lotID, resSpec{status: "cancelled", confirmed: true, created: "2026-11-23T15:00:00Z"})
	p := f.insertFee(t, r, u, "refunded", "2026-11-23T15:01:00Z", "2026-11-23T16:00:00Z")
	f.insertRefund(t, p, "succeeded", "2026-11-23T16:00:00Z")
	rng := f.rng(t, "2026-11-23", "2026-11-23")

	cash, err := f.svc.RevenueReport(t.Context(), adminP, rng, revFilters("day", nil, []string{"cash"}))
	if err != nil {
		t.Fatal(err)
	}
	if g := lineGross(cash.RevenueSummary); g != [3]int64{0, 40000, 20000} {
		t.Errorf("cash gross = %v, want [0 40000 20000]", g)
	}
	if cash.Lines[0].RefundsCents != 0 || cash.TotalNetCents != 60000 {
		t.Errorf("cash fee refunds = %d total = %d, want 0 and 60000 (a card refund is not subtracted)",
			cash.Lines[0].RefundsCents, cash.TotalNetCents)
	}
	card, err := f.svc.RevenueReport(t.Context(), adminP, rng, revFilters("day", nil, []string{"gateway_sim"}))
	if err != nil {
		t.Fatal(err)
	}
	if card.Lines[0].GrossCents != 30000 || card.Lines[0].RefundsCents != 15000 || card.Lines[1].GrossCents != 0 || card.Lines[2].GrossCents != 0 {
		t.Errorf("card lines = %+v", card.Lines)
	}
}

func TestAnalytics_RevenueExclusionsHold(t *testing.T) {
	f := newSvcFixture(t)
	f.seedMixedRevenue(t)
	f.insertParking(t, f.insertStay(t, f.lotID, "ticket", "2026-11-23T17:00:00Z"), "none", 0, "2026-11-23T17:40:00Z")
	r := f.rng(t, "2026-11-23", "2026-11-23")
	for name, fl := range map[string]Filters{
		"none":    revFilters("day", nil, nil),
		"sources": revFilters("day", []string{"reservation", "ticket", "desk_ticket"}, nil),
		"cash":    revFilters("day", nil, []string{"cash"}),
		"card":    revFilters("day", nil, []string{"gateway_sim"}),
	} {
		got, err := f.svc.RevenueReport(t.Context(), adminP, r, fl)
		if err != nil {
			t.Fatal(err)
		}
		var payments int64
		for _, l := range got.Lines {
			payments += l.Payments
		}
		want := map[string]int64{"none": 4, "sources": 4, "cash": 3, "card": 1}[name]
		if payments != want {
			t.Errorf("%s: %d payments, want %d (employee-card and 0-cent exits never count)", name, payments, want)
		}
	}
}

func TestAnalytics_RevenueDayPeriods(t *testing.T) {
	f := newSvcFixture(t)
	r, u := f.insertReservation(t, f.lotID, resSpec{status: "cancelled", confirmed: true, created: "2026-11-23T15:00:00Z"})
	p := f.insertFee(t, r, u, "refunded", "2026-11-23T15:01:00Z", "2026-11-24T15:00:00Z")
	f.insertRefund(t, p, "succeeded", "2026-11-24T15:00:00Z")

	got, err := f.svc.RevenueReport(t.Context(), adminP, f.rng(t, "2026-11-23", "2026-11-24"), revFilters("day", nil, nil))
	if err != nil {
		t.Fatal(err)
	}
	if got.Group != "day" || len(got.Periods) != 2 {
		t.Fatalf("group %q periods %d, want day and 2", got.Group, len(got.Periods))
	}
	d1, d2 := got.Periods[0], got.Periods[1]
	if d1.PeriodStart != "2026-11-23" || d1.PeriodEnd != "2026-11-23" || d1.TotalNetCents != 15000 ||
		d2.PeriodStart != "2026-11-24" || d2.PeriodEnd != "2026-11-24" || d2.TotalNetCents != -15000 {
		t.Errorf("periods = %+v", got.Periods)
	}
	if len(d1.Lines) != 3 || len(d2.Lines) != 3 || d2.Lines[0].RefundsCents != 15000 {
		t.Errorf("period lines = %+v / %+v", d1.Lines, d2.Lines)
	}
	if got.TotalNetCents != d1.TotalNetCents+d2.TotalNetCents || got.Lines[0].GrossCents != 15000 || got.Lines[0].RefundsCents != 15000 {
		t.Errorf("range totals %d lines %+v do not equal the sum of the periods", got.TotalNetCents, got.Lines)
	}
}

func TestAnalytics_RevenueWeekPeriodsClipToRange(t *testing.T) {
	f := newSvcFixture(t)
	// from is a Wednesday, so the first week starts Monday 11-16, before from.
	f.insertParking(t, f.insertStay(t, f.lotID, "ticket", "2026-11-19T12:00:00Z"), "cash", 10000, "2026-11-19T12:30:00Z")
	f.insertParking(t, f.insertStay(t, f.lotID, "ticket", "2026-11-24T12:00:00Z"), "cash", 7000, "2026-11-24T12:30:00Z")
	got, err := f.svc.RevenueReport(t.Context(), adminP, f.rng(t, "2026-11-18", "2026-11-26"), revFilters("week", nil, nil))
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Periods) != 2 {
		t.Fatalf("periods = %+v", got.Periods)
	}
	a, b := got.Periods[0], got.Periods[1]
	if a.PeriodStart != "2026-11-18" || a.PeriodEnd != "2026-11-22" || a.TotalNetCents != 10000 ||
		b.PeriodStart != "2026-11-23" || b.PeriodEnd != "2026-11-26" || b.TotalNetCents != 7000 {
		t.Errorf("weeks = %+v", got.Periods)
	}
}

func TestAnalytics_RevenueLegacyEqualsM4(t *testing.T) {
	f := newSvcFixture(t)
	f.seedMixedRevenue(t)
	r := f.rng(t, "2026-11-23", "2026-11-23")
	grouped, err := f.svc.RevenueReport(t.Context(), adminP, r, noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if len(grouped.Periods) != 1 || grouped.Periods[0].PeriodStart != "2026-11-23" || grouped.Periods[0].PeriodEnd != "2026-11-23" {
		t.Errorf("no group must be one period = the range: %+v", grouped.Periods)
	}
	ticket, reservation := credTicket, credReservation
	want := RevenueSummary{
		From: "2026-11-23", To: "2026-11-23", TotalNetCents: 75000,
		Lines: []RevenueLine{
			{Kind: kindReservationFee, Payments: 1, GrossCents: 15000, NetCents: 15000},
			{Kind: kindParkingFee, CredentialKind: &ticket, Payments: 2, GrossCents: 40000, NetCents: 40000},
			{Kind: kindParkingFee, CredentialKind: &reservation, Payments: 1, GrossCents: 20000, NetCents: 20000},
		},
	}
	if got := grouped.Legacy(); !reflect.DeepEqual(got, want) {
		t.Errorf("legacy = %+v, want %+v", got, want)
	}
	view, err := f.svc.Revenue(t.Context(), adminP, r, noFilters())
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(view, want) {
		t.Errorf("view = %+v, want %+v", view, want)
	}
	raw, err := json.Marshal(grouped.Legacy())
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "periods") || strings.Contains(string(raw), "group") {
		t.Errorf("legacy json carries a new key: %s", raw)
	}
}

func TestAnalytics_RevenueCSVHasPeriods(t *testing.T) {
	f := newSvcFixture(t)
	f.svc.audit = nopAudit{}
	f.seedMixedRevenue(t)
	const header = "period_start,period_end,kind,credential_kind,payments,gross_cents,refunds_cents,net_cents,net_dop"
	r := f.rng(t, "2026-11-23", "2026-11-24")
	rows := func(fl Filters) []string {
		body, _, err := f.svc.Export(t.Context(), adminP, TableRevenue, r, fl)
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(strings.TrimSpace(strings.TrimPrefix(string(body), bom)), "\n")
		for i := range lines {
			lines[i] = strings.TrimSpace(lines[i])
		}
		return lines
	}
	plain := rows(noFilters())
	if plain[0] != header || len(plain) != 4 {
		t.Fatalf("no group: header %q, %d lines, want the D9 header and 3 rows", plain[0], len(plain))
	}
	for _, l := range plain[1:] {
		if !strings.HasPrefix(l, "2026-11-23,2026-11-24,") {
			t.Errorf("no-group row %q must span the range", l)
		}
	}
	if grouped := rows(revFilters("day", nil, nil)); len(grouped) != 7 || grouped[0] != header {
		t.Errorf("group day over 2 days = %d lines, want 1 header + 6 rows", len(grouped))
	}
}
