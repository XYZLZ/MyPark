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

// detail reads the admin detail of id.
func (c adminRsvCalls) detail(id string) map[string]any {
	c.e.t.Helper()
	code, body := c.get("/v1/admin/reservations/" + id)
	if code != http.StatusOK {
		c.e.t.Fatalf("detail %s = %d %v, want 200", id, code, body)
	}
	return body
}

func (e *feeEnv) arrivalAt(id string) time.Time {
	e.t.Helper()
	var at time.Time
	if err := e.db.Super.QueryRow(e.t.Context(), `select arrival_at from reservations where public_id = $1`, id).Scan(&at); err != nil {
		e.t.Fatal(err)
	}
	return at
}

func TestAdminDetail_ReopenableUntil(t *testing.T) {
	t.Run("expired_no_show then excused", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, true, missedNow)
		arrival := e.arrivalAt(id)
		e.clk.Set(arrival.Add(time.Hour))
		c := newAdminRsvCalls(e.feeEnv)
		body := c.detail(id)
		if got, want := field(body, "data.reopenable_until"), arrival.Add(2*time.Hour).UTC().Format(time.RFC3339); got != want {
			t.Errorf("reopenable_until = %v, want %s", got, want)
		}
		if got := field(body, "data.arrival_exception"); got != nil {
			t.Errorf("arrival_exception = %v, want null", got)
		}
		if code, b := c.reopen(id, 15); code != http.StatusCreated {
			t.Fatalf("reopen = %d %v", code, b)
		}
		body = c.detail(id)
		if got := field(body, "data.reopenable_until"); got != nil {
			t.Errorf("reopenable_until after the exception = %v, want null", got)
		}
		if field(body, "data.arrival_exception.reason") != reopenReason || field(body, "data.arrival_exception.previous_status") != "expired_no_show" ||
			field(body, "data.arrival_exception.reopen_minutes") != float64(15) || field(body, "data.arrival_exception.reservation_id") != id {
			t.Errorf("arrival_exception = %v", field(body, "data.arrival_exception"))
		}
		if field(body, "data.arrival_exception.created_by.id") != c.admin.public.String() {
			t.Errorf("created_by = %v, want the admin", field(body, "data.arrival_exception.created_by"))
		}
		// The POST answer carries the same fields.
		if st := field(body, "data.arrival_exception.reservation_status"); st != "confirmed" {
			t.Errorf("reservation_status = %v, want confirmed", st)
		}
	})
	t.Run("confirmed with a closed window", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, false, missedNow)
		body := newAdminRsvCalls(e.feeEnv).detail(id)
		if got := field(body, "data.reopenable_until"); got == nil {
			t.Errorf("reopenable_until = null, want arrival + 2h for a closed confirmed window")
		}
	})
	t.Run("confirmed with an open window", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, false, rsvNow)
		if got := field(newAdminRsvCalls(e.feeEnv).detail(id), "data.reopenable_until"); got != nil {
			t.Errorf("reopenable_until = %v, want null while the window is open", got)
		}
	})
	t.Run("past arrival + 2h", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, _ := e.missed(d, true, time.Date(2026, 12, 1, 16, 6, 0, 0, time.UTC))
		if got := field(newAdminRsvCalls(e.feeEnv).detail(id), "data.reopenable_until"); got != nil {
			t.Errorf("reopenable_until = %v, want null after arrival + 2h", got)
		}
	})
	t.Run("checked in", func(t *testing.T) {
		e := newQREnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id, qr := e.missed(d, false, rsvNow)
		wantQROpen(t, e.present(qr))
		body := newAdminRsvCalls(e.feeEnv).detail(id)
		if field(body, "data.status") != "checked_in" || field(body, "data.reopenable_until") != nil {
			t.Errorf("checked-in detail = %v %v, want null reopenable_until", field(body, "data.status"), field(body, "data.reopenable_until"))
		}
	})
}

func TestListArrivalExceptions(t *testing.T) {
	e := newQREnv(t)
	ds := testsupport.SeedDrivers(t, e.db, 2)
	first, _ := e.missed(ds[0], true, missedNow)
	// The second driver is booked and missed in the same run, then excused a bit later.
	e.clk.Set(rsvNow)
	second := e.reserve(ds[1], arrivalInWindow)
	e.wantPay(e.token(ds[1]), second, "key-reopen-0002")
	e.clk.Set(jobNow)
	if n := e.expireNoShows(); n != 1 {
		t.Fatalf("expired = %d, want 1", n)
	}
	c := newAdminRsvCalls(e.feeEnv)
	e.clk.Set(missedNow)
	if code, b := c.reopen(first, 15); code != http.StatusCreated {
		t.Fatalf("reopen first = %d %v", code, b)
	}
	e.clk.Set(missedNow.Add(2 * time.Minute))
	if code, b := c.reopen(second, 15); code != http.StatusCreated {
		t.Fatalf("reopen second = %d %v", code, b)
	}

	code, body := c.get("/v1/admin/arrival-exceptions")
	if code != http.StatusOK {
		t.Fatalf("list = %d %v, want 200", code, body)
	}
	rows, _ := body["data"].([]any)
	if len(rows) != 2 {
		t.Fatalf("rows = %v, want 2", body["data"])
	}
	r0, _ := rows[0].(map[string]any)
	r1, _ := rows[1].(map[string]any)
	if r0["reservation_id"] != second || r1["reservation_id"] != first {
		t.Errorf("order = %v, %v; want the newest (second) first", r0["reservation_id"], r1["reservation_id"])
	}
	var given, family string
	if err := e.db.Super.QueryRow(t.Context(), `select first_name, last_name from users where id = $1`, ds[1].UserID).Scan(&given, &family); err != nil {
		t.Fatal(err)
	}
	if r0["driver_name"] != given+" "+family {
		t.Errorf("driver_name = %v, want %q", r0["driver_name"], given+" "+family)
	}
	if field(r0, "created_by.name") != "Fixture User" || field(r0, "created_by.id") != c.admin.public.String() {
		t.Errorf("created_by = %v, want the admin Fixture User", r0["created_by"])
	}
	if r0["reason"] != reopenReason || r0["previous_status"] != "expired_no_show" || r0["reservation_status"] != "confirmed" ||
		field(r0, "reopened_window.start") == nil || field(r0, "reopened_window.end") == nil || r0["plate_display"] == "" {
		t.Errorf("row = %v", r0)
	}

	// The lot day of both is 2026-12-01 (10:31 lot time).
	if code, body := c.get("/v1/admin/arrival-exceptions?from=2026-12-01&to=2026-12-01"); code != http.StatusOK || len(ids(body)) != 2 {
		t.Errorf("day filter = %d %v, want both", code, body)
	}
	for _, q := range []string{"?from=2026-12-02", "?to=2026-11-30"} {
		if code, body := c.get("/v1/admin/arrival-exceptions" + q); code != http.StatusOK || len(ids(body)) != 0 {
			t.Errorf("filter %s = %d %v, want none", q, code, body)
		}
	}
	// Paging: one row a page, the cursor leads to the other.
	code, p1 := c.get("/v1/admin/arrival-exceptions?limit=1")
	cur, _ := field(p1, "meta.page.next_cursor").(string)
	if code != http.StatusOK || len(ids(p1)) != 1 || cur == "" {
		t.Fatalf("page 1 = %d %v, want 1 row and a cursor", code, p1)
	}
	code, p2 := c.get("/v1/admin/arrival-exceptions?limit=1&cursor=" + cur)
	if code != http.StatusOK || len(ids(p2)) != 1 || ids(p2)[0] == ids(p1)[0] || field(p2, "meta.page.next_cursor") != nil {
		t.Errorf("page 2 = %d %v, want the other row and no cursor", code, p2)
	}
	// to before from is 422 on to, rule after, param from.
	code, bad := c.get("/v1/admin/arrival-exceptions?from=2026-12-02&to=2026-12-01")
	d, _ := bad["error"].(map[string]any)["details"].(map[string]any)
	fs, _ := d["fields"].([]any)
	f0, _ := fs[0].(map[string]any)
	if code != http.StatusUnprocessableEntity || errCode(bad) != "validation.failed" || f0["field"] != "to" || f0["rule"] != "after" || f0["param"] != "from" {
		t.Errorf("to before from = %d %v, want 422 field to rule after param from", code, bad)
	}
	if code, bad := c.get("/v1/admin/arrival-exceptions?cursor=zzz"); code != http.StatusUnprocessableEntity {
		t.Errorf("bad cursor = %d %v, want 422", code, bad)
	}
}
