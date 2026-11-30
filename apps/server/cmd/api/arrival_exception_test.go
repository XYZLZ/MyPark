package main

import (
	"net/http"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/availability"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const reopenReason = "Cliente retrasado por un accidente"

var (
	// missedNow is inside no hold window of arrivalInWindow (13:50 to 14:25).
	// A reopen of 15 minutes from here is [14:30, 14:50), lot time 10:50.
	missedNow = time.Date(2026, 12, 1, 14, 31, 20, 0, time.UTC)
	// jobNow is when the no-show job runs, right after the window closed.
	jobNow = time.Date(2026, 12, 1, 14, 26, 0, 0, time.UTC)
)

func (c adminRsvCalls) reopenBody(id string, body any) (int, map[string]any) {
	c.e.t.Helper()
	rec := c.e.serve(jsonReq(http.MethodPost, "/v1/admin/reservations/"+id+"/arrival-exceptions", body), c.admin.token)
	return rec.Code, decodeBody(c.e.t, rec)
}

// reopen posts the reopen of id; minutes 0 leaves reopen_minutes out.
func (c adminRsvCalls) reopen(id string, minutes int) (int, map[string]any) {
	c.e.t.Helper()
	body := map[string]any{"reason": reopenReason}
	if minutes != 0 {
		body["reopen_minutes"] = minutes
	}
	return c.reopenBody(id, body)
}

// missed books and pays for d (arrival 14:05, window 13:50 to 14:25) with the
// hold open, then lets it be missed. With noShow the job expires it at jobNow.
// The clock ends at at, so mint the admin token after calling it.
func (e *feeEnv) missed(d testsupport.Driver, noShow bool, at time.Time) (id, qr string) {
	e.t.Helper()
	id = e.reserve(d, arrivalInWindow)
	tok := e.token(d)
	e.wantPay(tok, id, "key-reopen-0001")
	rec := e.serve(jsonReq(http.MethodGet, "/v1/reservations/"+id+"/qr", nil), tok)
	qr, _ = field(decodeBody(e.t, rec), "data.token").(string)
	if rec.Code != http.StatusOK || qr == "" {
		e.t.Fatalf("qr = %d %s", rec.Code, rec.Body)
	}
	if noShow {
		e.clk.Set(jobNow)
		if n := e.expireNoShows(); n != 1 {
			e.t.Fatalf("expired = %d, want 1", n)
		}
	}
	e.clk.Set(at)
	return id, qr
}

// holdWindow reads the stored hold window, expired_at and reopened_at of id.
func (e *feeEnv) holdWindow(id string) (start, end time.Time, expiredAt, reopenedAt *time.Time) {
	e.t.Helper()
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select lower(hold_window), upper(hold_window), expired_at, reopened_at from reservations where public_id = $1`, id).
		Scan(&start, &end, &expiredAt, &reopenedAt); err != nil {
		e.t.Fatal(err)
	}
	return start, end, expiredAt, reopenedAt
}

// reopenedEmail reads the reservation_reopened outbox payload of id.
func (e *feeEnv) reopenedEmail(id string) map[string]any {
	e.t.Helper()
	var payload map[string]any
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select payload from outbox_messages where template = 'reservation_reopened' and dedupe_key = $1`,
		"reservation_reopened:"+id).Scan(&payload); err != nil {
		e.t.Fatalf("reopen email of %s: %v", id, err)
	}
	return payload
}

func (e *feeEnv) exceptions(id string) int {
	e.t.Helper()
	return e.count(`select count(*) from arrival_exceptions x join reservations r on r.id = x.reservation_id where r.public_id = $1`, id)
}

func wantNotEligible(t *testing.T, code int, body map[string]any, reason string) {
	t.Helper()
	if code != http.StatusConflict || errCode(body) != "arrival_exception.not_eligible" || field(body, "error.details.reason") != reason {
		t.Fatalf("reopen = %d %v, want 409 arrival_exception.not_eligible reason %s", code, body, reason)
	}
}

func TestReopen_FromNoShow(t *testing.T) {
	e := newQREnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, qr := e.missed(d, true, missedNow)
	if st := e.status(id); st != "expired_no_show" {
		t.Fatalf("status before = %s, want expired_no_show", st)
	}
	if h := e.held(); h != 0 {
		t.Fatalf("slots holding before = %d, want 0 (the job released them)", h)
	}
	c := newAdminRsvCalls(e.feeEnv)

	code, body := c.reopen(id, 15)
	if code != http.StatusCreated {
		t.Fatalf("reopen = %d %v, want 201", code, body)
	}
	if field(body, "data.id") != id || field(body, "data.status") != "confirmed" {
		t.Errorf("answer = %v, want the reservation confirmed", body)
	}
	start, end, expiredAt, reopenedAt := e.holdWindow(id)
	if !start.Equal(time.Date(2026, 12, 1, 14, 30, 0, 0, time.UTC)) || !end.Equal(time.Date(2026, 12, 1, 14, 50, 0, 0, time.UTC)) {
		t.Errorf("window = [%v, %v), want [14:30, 14:50)", start, end)
	}
	if expiredAt != nil || reopenedAt == nil || !reopenedAt.Equal(missedNow) {
		t.Errorf("expired_at = %v reopened_at = %v, want nil and %v", expiredAt, reopenedAt, missedNow)
	}
	space, waiting, assignedAt := e.spaceState(id)
	if space != "E001" || waiting || assignedAt == nil || !assignedAt.Equal(missedNow) {
		t.Errorf("space = %q waiting = %v assigned_at = %v, want E001 assigned now", space, waiting, assignedAt)
	}
	if h := e.held(); h != 4 {
		t.Errorf("slot rows holding = %d, want 4 (14:30 to 14:45)", h)
	}
	mail := e.reopenedEmail(id)
	if mail["window_end"] != "10:50" || mail["space_code"] != "E001" {
		t.Errorf("email = %v, want window_end 10:50 and space E001", mail)
	}
	if n := e.exceptions(id); n != 1 {
		t.Errorf("arrival_exceptions = %d, want 1", n)
	}
	var prevStatus string
	var minutes int
	if err := e.db.Super.QueryRow(t.Context(),
		`select previous_status, reopen_minutes from arrival_exceptions x join reservations r on r.id = x.reservation_id where r.public_id = $1`, id).
		Scan(&prevStatus, &minutes); err != nil || prevStatus != "expired_no_show" || minutes != 15 {
		t.Errorf("exception row = %q %d (%v), want expired_no_show 15", prevStatus, minutes, err)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "reservation.arrival_exception", id)
	if row.ActorKind != "admin" || row.ActorUserID == nil || *row.ActorUserID != c.admin.userID || row.Reason != reopenReason ||
		row.Before["status"] != "expired_no_show" || row.After["status"] != "confirmed" || row.After["block_lifted"] != false {
		t.Errorf("audit = %+v", row)
	}
	e.invariants()

	// The same QR works again at the entry gate.
	wantQROpen(t, e.present(qr))
	if st := e.status(id); st != "checked_in" {
		t.Errorf("status after the gate = %s, want checked_in", st)
	}
}

func TestReopen_EmailWindowEndAligned(t *testing.T) {
	e := newQREnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, _ := e.missed(d, true, time.Date(2026, 12, 1, 14, 30, 0, 0, time.UTC))
	if code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 0); code != http.StatusCreated {
		t.Fatalf("reopen = %d %v", code, body)
	}
	if got := e.reopenedEmail(id)["window_end"]; got != "10:45" {
		t.Errorf("window_end = %v, want 10:45 (default 15 minutes, lot time)", got)
	}
}

func TestReopen_FromConfirmedClosedWindow(t *testing.T) {
	e := newQREnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, _ := e.missed(d, false, missedNow) // the job has not run
	if st := e.status(id); st != "confirmed" || e.held() != 7 {
		t.Fatalf("before: status %s holding %d, want confirmed and 7 slot rows", st, e.held())
	}
	c := newAdminRsvCalls(e.feeEnv)

	if code, body := c.reopen(id, 15); code != http.StatusCreated {
		t.Fatalf("reopen = %d %v, want 201", code, body)
	}
	if h := e.held(); h != 4 {
		t.Errorf("slot rows holding = %d, want 4 (old window released, new held)", h)
	}
	if row := testsupport.AssertAudited(t, e.db.Super, "reservation.arrival_exception", id); row.Before["space"] != "E001" || row.After["space"] != "E001" {
		t.Errorf("audit space before %v after %v, want E001 both", row.Before["space"], row.After["space"])
	}
	e.invariants()
}

func TestReopen_Eligibility(t *testing.T) {
	t.Run("too late", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, true, time.Date(2026, 12, 1, 16, 6, 0, 0, time.UTC)) // arrival 14:05 + 2h01m
		code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15)
		wantNotEligible(t, code, body, "too_late")
		if n := e.exceptions(id); n != 0 {
			t.Errorf("arrival_exceptions = %d, want 0", n)
		}
	})
	t.Run("window open", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, false, rsvNow)
		code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15)
		wantNotEligible(t, code, body, "window_open")
	})
	t.Run("status", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, true, missedNow)
		if _, err := e.db.Super.Exec(t.Context(),
			`update reservations set status = 'cancelled', expired_at = null, cancelled_at = $2, cancelled_by = 'driver' where public_id = $1`, id, missedNow); err != nil {
			t.Fatal(err)
		}
		code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15)
		wantNotEligible(t, code, body, "status")
	})
	t.Run("account", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, true, missedNow)
		if _, err := e.db.Super.Exec(t.Context(), `update users set status = 'suspended' where id = $1`, d.UserID); err != nil {
			t.Fatal(err)
		}
		code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15)
		wantNotEligible(t, code, body, "account")
	})
	t.Run("second reopen", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, true, missedNow)
		if code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15); code != http.StatusCreated {
			t.Fatalf("first reopen = %d %v", code, body)
		}
		e.clk.Set(time.Date(2026, 12, 1, 14, 55, 0, 0, time.UTC)) // the reopened window closed, the job expires it again
		if n := e.expireNoShows(); n != 1 {
			t.Fatalf("second expiry = %d, want 1", n)
		}
		code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15)
		if code != http.StatusConflict || errCode(body) != "arrival_exception.exists" {
			t.Fatalf("second reopen = %d %v, want 409 arrival_exception.exists", code, body)
		}
		e.invariants()
	})
	t.Run("unknown reservation", func(t *testing.T) {
		e := newQREnv(t)
		code, body := newAdminRsvCalls(e.feeEnv).reopen("018f0000-0000-7000-8000-000000000000", 15)
		if code != http.StatusNotFound || errCode(body) != "reservation.not_found" {
			t.Fatalf("reopen = %d %v, want 404 reservation.not_found", code, body)
		}
	})
	t.Run("validation", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, true, missedNow)
		c := newAdminRsvCalls(e.feeEnv)
		code, body := c.reopen(id, 7)
		if code != http.StatusUnprocessableEntity || errCode(body) != "validation.failed" {
			t.Errorf("reopen_minutes 7 = %d %v, want 422 validation.failed", code, body)
		}
		for _, m := range []int{0, 3, 35} {
			code, body = c.reopenBody(id, map[string]any{"reason": reopenReason, "reopen_minutes": m})
			if code != http.StatusUnprocessableEntity || errCode(body) != "validation.failed" {
				t.Errorf("explicit reopen_minutes %d = %d %v, want 422 validation.failed", m, code, body)
			}
		}
		code, body = c.reopenBody(id, map[string]any{"reason": "ab"})
		if code != http.StatusUnprocessableEntity || errCode(body) != "admin.reason_required" {
			t.Errorf("reason ab = %d %v, want 422 admin.reason_required", code, body)
		}
		if st := e.status(id); st != "expired_no_show" {
			t.Errorf("status = %s, want unchanged", st)
		}
	})
}

func TestReopen_CapacityAndClosure(t *testing.T) {
	newWindowStart := time.Date(2026, 12, 1, 14, 30, 0, 0, time.UTC)
	newWindowEnd := time.Date(2026, 12, 1, 14, 50, 0, 0, time.UTC)
	t.Run("capacity", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, true, missedNow)
		holders := testsupport.SeedDrivers(t, e.db, 84)
		testsupport.SeedReservations(t, e.db, e.lotID, holders, newWindowStart.Add(10*time.Minute), newWindowStart, newWindowEnd, rsvNow)
		testsupport.HoldSlots(t, e.db, e.lotID, newWindowStart, newWindowEnd, 84)

		code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15)
		if code != http.StatusConflict || errCode(body) != "reservation.capacity_reached" {
			t.Fatalf("reopen = %d %v, want 409 reservation.capacity_reached", code, body)
		}
		if st := e.status(id); st != "expired_no_show" || e.exceptions(id) != 0 {
			t.Errorf("status = %s exceptions = %d, want nothing written", st, e.exceptions(id))
		}
		testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
	})
	t.Run("closure", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, true, missedNow)
		c := newAdminRsvCalls(e.feeEnv)
		end := newWindowEnd.Add(time.Hour)
		testsupport.InsertClosure(t, e.db.App, e.lotID, newWindowStart.Add(10*time.Minute), &end, c.admin.userID)

		code, body := c.reopen(id, 15)
		if code != http.StatusConflict || errCode(body) != "reservation.facility_closed" {
			t.Fatalf("reopen = %d %v, want 409 reservation.facility_closed", code, body)
		}
		if st := e.status(id); st != "expired_no_show" || e.exceptions(id) != 0 {
			t.Errorf("status = %s exceptions = %d, want nothing written", st, e.exceptions(id))
		}
		testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
	})
	t.Run("lot closed", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, true, missedNow)
		if _, err := e.db.Super.Exec(t.Context(), `update lots set status = 'closed' where id = $1`, e.lotID); err != nil {
			t.Fatal(err)
		}
		code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15)
		if code != http.StatusConflict || errCode(body) != "reservation.lot_closed" {
			t.Fatalf("reopen = %d %v, want 409 reservation.lot_closed", code, body)
		}
	})
}

func TestReopen_DriverBookedAgain(t *testing.T) {
	e := newQREnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, _ := e.missed(d, true, missedNow)
	e.reserve(d, "2026-12-01T20:02:00Z") // another pending reservation of the same driver

	code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15)
	if code != http.StatusConflict || errCode(body) != "reservation.active_exists" {
		t.Fatalf("reopen = %d %v, want 409 reservation.active_exists", code, body)
	}
	if st := e.status(id); st != "expired_no_show" || e.exceptions(id) != 0 {
		t.Errorf("status = %s exceptions = %d, want nothing written", st, e.exceptions(id))
	}
	e.invariants()
}

func TestReopen_NoFreeSpaceWaits(t *testing.T) {
	e := newQREnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, _ := e.missed(d, true, missedNow)
	if _, err := e.db.Super.Exec(t.Context(), `update spaces set status = 'occupied' where lot_id = $1`, e.lotID); err != nil {
		t.Fatal(err)
	}

	if code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15); code != http.StatusCreated {
		t.Fatalf("reopen = %d %v, want 201", code, body)
	}
	space, waiting, assignedAt := e.spaceState(id)
	if space != "" || !waiting || assignedAt != nil {
		t.Errorf("space = %q waiting = %v assigned_at = %v, want waiting with no space", space, waiting, assignedAt)
	}
	if n, reason := e.spaceAlerts(id); n != 1 || reason != "no_space" {
		t.Errorf("alerts = %d %q, want one no_space", n, reason)
	}
	if got := e.reopenedEmail(id)["space_pending"]; got != "1" {
		t.Errorf("email space_pending = %v, want 1", got)
	}
	e.invariants()
}

// thirdNoShow gives d two earlier no-shows, books and pays a third, and lets
// the job expire it, which blocks the driver. The clock ends at missedNow.
func (e *feeEnv) thirdNoShow(d testsupport.Driver) (id string) {
	e.t.Helper()
	id = e.reserve(d, arrivalInWindow)
	e.wantPay(e.token(d), id, "key-reopen-0001")
	e.priorNoShows(id)
	e.clk.Set(jobNow)
	if n := e.expireNoShows(); n != 1 {
		e.t.Fatalf("expired = %d, want 1", n)
	}
	if e.blockedUntil(d) == nil {
		e.t.Fatal("the third no-show did not block the driver")
	}
	e.clk.Set(missedNow)
	return id
}

func (e *feeEnv) blockedUntil(d testsupport.Driver) *time.Time {
	e.t.Helper()
	var until *time.Time
	if err := e.db.Super.QueryRow(e.t.Context(), `select reservation_blocked_until from users where id = $1`, d.UserID).Scan(&until); err != nil {
		e.t.Fatal(err)
	}
	return until
}

func TestReopen_LiftsBlockOnlyWhenThisExpirySetIt(t *testing.T) {
	t.Run("lifted", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id := e.thirdNoShow(d)
		c := newAdminRsvCalls(e.feeEnv)
		if code, body := c.reopen(id, 15); code != http.StatusCreated {
			t.Fatalf("reopen = %d %v, want 201", code, body)
		}
		if until := e.blockedUntil(d); until != nil {
			t.Errorf("blocked until %v, want lifted", until)
		}
		row := testsupport.AssertAudited(t, e.db.Super, "reservation.arrival_exception", id)
		if row.After["block_lifted"] != true {
			t.Errorf("audit after = %v, want block_lifted true", row.After)
		}
		// The block no longer refuses a booking: the driver now holds the reopened
		// reservation, so the create stops at active_exists instead of the block.
		code, body := (&rsvEnv{lotEnv: e.lotEnv}).post(e.token(d), "/v1/reservations",
			map[string]any{"lot_id": e.publicID, "vehicle_id": d.VehicleID.String(), "arrival_at": "2026-12-02T10:02:00Z"})
		if code != http.StatusConflict || errCode(body) != "reservation.active_exists" {
			t.Errorf("create = %d %v, want 409 reservation.active_exists, not the block", code, body)
		}
		e.invariants()
	})
	t.Run("a later block is kept", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id := e.thirdNoShow(d)
		later := missedNow.Add(20 * 24 * time.Hour)
		if _, err := e.db.Super.Exec(t.Context(), `update users set reservation_blocked_until = $2 where id = $1`, d.UserID, later); err != nil {
			t.Fatal(err)
		}
		if code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15); code != http.StatusCreated {
			t.Fatalf("reopen = %d %v, want 201", code, body)
		}
		if until := e.blockedUntil(d); until == nil || !until.Equal(later) {
			t.Errorf("blocked until %v, want kept at %v", until, later)
		}
		row := testsupport.AssertAudited(t, e.db.Super, "reservation.arrival_exception", id)
		if row.After["block_lifted"] != false {
			t.Errorf("audit after = %v, want block_lifted false", row.After)
		}
	})
}

// reservedIn reports the reserved flag of the space with code in the layout.
func reservedIn(t *testing.T, l availability.Layout, code string) bool {
	t.Helper()
	for _, s := range l.Spaces {
		if s.Code == code {
			return s.Reserved
		}
	}
	t.Fatalf("%s not in the layout", code)
	return false
}

// The reopen's BumpLot also notifies the layout: clients see the new space
// reserved in a full frame. E001 is occupied by a car, so the chooser takes
// E002, which no earlier frame showed reserved.
func TestReopen_SendsFullFrame(t *testing.T) {
	e := newSpacesFrameEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, _ := e.missed(d, true, missedNow)
	testsupport.SetSpaceStatus(t, e.db, e.lotID, "E001", "occupied", missedNow)

	if code, body := newAdminRsvCalls(e.feeEnv).reopen(id, 15); code != http.StatusCreated {
		t.Fatalf("reopen = %d %v, want 201", code, body)
	}
	if space, _, _ := e.spaceState(id); space != "E002" {
		t.Fatalf("space = %q, want E002", space)
	}
	for range 6 {
		if reservedIn(t, e.nextFull(), "E002") {
			return
		}
	}
	t.Error("no full frame with E002 reserved after the reopen")
}

// priorNoShows copies the reservation id twice as no-shows of 9 and 5 days ago,
// so the next expiry is the driver's third inside the policy window.
func (e *feeEnv) priorNoShows(id string) {
	e.t.Helper()
	for _, ago := range []int{9, 5} {
		if _, err := e.db.App.Exec(e.t.Context(), `insert into reservations (user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents, tariff_version_id,
		            policy_version_id, payment_due_at, created_at, updated_at, confirmed_at, qr_nonce, expired_at)
		        select user_id, vehicle_id, lot_id, arrival_at - $2 * interval '1 day',
		               tstzrange(lower(hold_window) - $2 * interval '1 day', upper(hold_window) - $2 * interval '1 day', '[)'),
		               'expired_no_show', fee_cents, tariff_version_id, policy_version_id, payment_due_at, created_at, updated_at,
		               confirmed_at, qr_nonce, $3::timestamptz - $2 * interval '1 day'
		        from reservations where public_id = $1`, id, ago, e.clk.Now()); err != nil {
			e.t.Fatal(err)
		}
	}
}
