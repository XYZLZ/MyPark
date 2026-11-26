package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const (
	suspendReason = "Uso indebido de la cuenta"
	// arrivalTomorrow is a day after arrival1502: its hold window does not
	// hold rsvNow.
	arrivalTomorrow = "2026-12-02T15:02:00Z"
)

// suspendEnv is a qrEnv (clock at rsvNow, simulated gateway, the lot's
// devices) with an admin signed in.
type suspendEnv struct {
	*qrEnv
	admin principal
}

func newSuspendEnv(t *testing.T) *suspendEnv {
	t.Helper()
	e := &suspendEnv{qrEnv: newQREnv(t)}
	e.signInAdmin()
	return e
}

// signInAdmin mints a fresh admin, so its token is valid at the clock's now.
func (e *suspendEnv) signInAdmin() {
	e.admin = e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
}

func (e *suspendEnv) userAction(action, publicID string, body any) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq(http.MethodPost, "/v1/admin/users/"+publicID+"/"+action, body), e.admin.token)
	return rec.Code, decodeBody(e.t, rec)
}

func (e *suspendEnv) suspend(publicID string) (int, map[string]any) {
	e.t.Helper()
	return e.userAction("suspend", publicID, map[string]any{"reason": suspendReason})
}

func (e *suspendEnv) reactivate(publicID string) (int, map[string]any) {
	e.t.Helper()
	return e.userAction("reactivate", publicID, map[string]any{"reason": "Revisión completada"})
}

// withPassword gives a seeded driver the fixture password and returns the
// driver's email, so the test can log in.
func (e *suspendEnv) withPassword(d testsupport.Driver) string {
	e.t.Helper()
	var email string
	if err := e.db.Super.QueryRow(e.t.Context(),
		`update users set password_hash = $2 where id = $1 returning email`, d.UserID, e.hash).Scan(&email); err != nil {
		e.t.Fatalf("set password: %v", err)
	}
	return email
}

func (e *suspendEnv) login(email, kind string) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq(http.MethodPost, "/v1/auth/login", map[string]any{
		"email": email, "password": fixturePassword, "client_kind": kind}), "")
	return rec.Code, decodeBody(e.t, rec)
}

// confirmedFor reserves and pays for d and returns the reservation id.
func (e *suspendEnv) confirmedFor(d testsupport.Driver, arrival string) string {
	e.t.Helper()
	id, tok := e.reserve(d, arrival), e.token(d)
	if code, body, _ := e.pay(tok, id, "key-suspend-0001", goodCard()); code != http.StatusOK {
		e.t.Fatalf("pay = %d %v", code, body)
	}
	return id
}

// ownerOf returns the public id of the driver of reservation id.
func (e *suspendEnv) ownerOf(id string) string {
	e.t.Helper()
	var pub string
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select u.public_id::text from users u join reservations r on r.user_id = u.id where r.public_id = $1`, id).Scan(&pub); err != nil {
		e.t.Fatal(err)
	}
	return pub
}

func (e *suspendEnv) userStatus(publicID string) string {
	e.t.Helper()
	var s string
	if err := e.db.Super.QueryRow(e.t.Context(), `select status from users where public_id = $1`, publicID).Scan(&s); err != nil {
		e.t.Fatal(err)
	}
	return s
}

// liveSessions counts the user's sessions that are not revoked.
func (e *suspendEnv) liveSessions(userID int64) int {
	return e.count(`select count(*) from auth_sessions where user_id = $1 and revoked_at is null`, userID)
}

func (e *suspendEnv) auditRows(action, publicID string) int {
	return e.count(`select count(*) from audit_log where action = $1 and entity_id = $2`, action, publicID)
}

func TestSuspend_CancelsConfirmedWithRefund(t *testing.T) {
	e := newSuspendEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	email := e.withPassword(d)
	id := e.confirmedFor(d, arrivalTomorrow)
	tok := e.token(d)
	version := e.version()

	code, body := e.suspend(d.PublicID.String())
	if code != http.StatusOK {
		t.Fatalf("suspend = %d %v, want 200", code, body)
	}
	var refundID string
	if err := e.db.App.QueryRow(t.Context(),
		`select public_id::text from refunds where status = 'pending' and amount_cents = 15000 and reason = 'admin_override'`).Scan(&refundID); err != nil {
		t.Fatalf("want one pending full admin_override refund: %v", err)
	}
	for path, want := range map[string]any{
		"data.user.id": d.PublicID.String(), "data.user.status": "suspended",
		"data.cancelled_reservation_id": id, "data.refund_id": refundID,
		"data.user.active_reservation_id": nil,
	} {
		if got := field(body, path); got != want {
			t.Errorf("%s = %v, want %v", path, got, want)
		}
	}
	if n := e.count(`select count(*) from reservations where public_id = $1 and status = 'cancelled'
	                 and cancelled_by = 'admin' and refund_reason = 'admin_override'`, id); n != 1 {
		t.Errorf("want the reservation cancelled by admin with admin_override")
	}
	email1, ok := e.cancelEmail(id)
	if !ok {
		t.Fatal("no reservation_cancelled email")
	}
	if email1["cancelled_by"] != "admin" || email1["refund_status"] != "pending" || email1["refund_reason"] != "admin_override" {
		t.Errorf("email payload = %v, want admin pending admin_override", email1)
	}
	if n := e.liveSessions(d.UserID); n != 0 {
		t.Errorf("live sessions = %d, want none", n)
	}
	if n := e.count(`select count(*) from auth_sessions where user_id = $1 and revoked_reason <> 'account_suspended'`, d.UserID); n != 0 {
		t.Errorf("%d sessions revoked with another reason, want account_suspended", n)
	}
	// F3: the old token's session is revoked; a fresh login is refused as suspended.
	rec := e.serve(jsonReq(http.MethodGet, "/v1/reservations", nil), tok)
	if rec.Code != http.StatusUnauthorized || errCode(decodeBody(t, rec)) != "auth.session_revoked" {
		t.Errorf("old token = %d %s, want 401 auth.session_revoked", rec.Code, rec.Body)
	}
	if code, body := e.login(email, "web"); code != http.StatusForbidden || errCode(body) != "auth.account_suspended" {
		t.Errorf("login = %d %v, want 403 auth.account_suspended", code, body)
	}

	row := testsupport.AssertAudited(t, e.db.Super, "user.suspended", d.PublicID.String())
	wantAfter := map[string]any{"status": "suspended", "cancelled_reservation_id": id, "refund_id": refundID}
	if row.ActorKind != "admin" || row.ActorUserID == nil || *row.ActorUserID != e.admin.userID || row.Reason != suspendReason ||
		!reflect.DeepEqual(row.Before, map[string]any{"status": "active"}) || !reflect.DeepEqual(row.After, wantAfter) {
		t.Errorf("audit = %+v, want before active, after %v", row, wantAfter)
	}
	// F17: exactly one audit row, no detail read and no reservation row.
	if n := e.count(`select count(*) from audit_log where actor_user_id = $1`, e.admin.userID); n != 1 {
		t.Errorf("audit rows by the admin = %d, want 1", n)
	}
	if v := e.version(); v != version {
		t.Errorf("lot version = %d, want unchanged %d (the window is tomorrow)", v, version)
	}
	if n := e.held(); n != 0 {
		t.Errorf("slots still held: %d rows", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestSuspend_AfterArrivalStillRefunds(t *testing.T) {
	e := newSuspendEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.confirmedFor(d, arrival1502)
	e.clk.Set(time.Date(2026, 12, 1, 15, 10, 0, 0, time.UTC)) // past arrival_at 15:05, the window still open
	e.signInAdmin()
	version := e.version()

	code, body := e.suspend(d.PublicID.String())
	if code != http.StatusOK || field(body, "data.cancelled_reservation_id") != id || field(body, "data.refund_id") == nil {
		t.Fatalf("suspend = %d %v, want 200 with the reservation and a refund", code, body)
	}
	if n := e.count(`select count(*) from refunds where status = 'pending' and amount_cents = 15000 and reason = 'admin_override'`); n != 1 {
		t.Errorf("admin_override full refunds = %d, want 1", n)
	}
	if n := e.count(`select count(*) from reservations where public_id = $1 and refund_reason = 'admin_override'`, id); n != 1 {
		t.Error("want refund_reason admin_override")
	}
	if v := e.version(); v != version+1 {
		t.Errorf("lot version = %d, want %d", v, version+1)
	}
	e.invariants()
}

func TestSuspend_PendingNoCharge(t *testing.T) {
	e := newSuspendEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.reserve(d, arrival1502)

	code, body := e.suspend(d.PublicID.String())
	if code != http.StatusOK || field(body, "data.cancelled_reservation_id") != id || field(body, "data.refund_id") != nil {
		t.Fatalf("suspend = %d %v, want 200 with the reservation and no refund", code, body)
	}
	if n := e.count(`select count(*) from reservations where public_id = $1 and status = 'cancelled'
	                 and cancelled_by = 'admin' and refund_reason is null`, id); n != 1 {
		t.Error("want the reservation cancelled by admin with no refund reason")
	}
	if n := e.count(`select count(*) from refunds`); n != 0 {
		t.Errorf("refund rows = %d, want none", n)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "user.suspended", d.PublicID.String())
	if want := map[string]any{"status": "suspended", "cancelled_reservation_id": id}; !reflect.DeepEqual(row.After, want) {
		t.Errorf("audit after = %v, want %v", row.After, want)
	}
	if n := e.held(); n != 0 {
		t.Errorf("slots still held: %d rows", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestSuspend_PendingFeeInFlight(t *testing.T) {
	e := newSuspendEnv(t)
	id, tok := e.payTimeout()
	owner := e.ownerOf(id)
	held := e.held()

	code, body := e.suspend(owner)
	if code != http.StatusConflict || errCode(body) != "payment.in_progress" {
		t.Fatalf("suspend = %d %v, want 409 payment.in_progress", code, body)
	}
	if got := e.userStatus(owner); got != "active" {
		t.Errorf("user status = %s, want active", got)
	}
	if got := e.status(id); got != "pending_payment" {
		t.Errorf("reservation status = %s, want pending_payment", got)
	}
	if n := e.held(); n != held {
		t.Errorf("held rows = %d, want unchanged %d", n, held)
	}
	if n := e.auditRows("user.suspended", owner); n != 0 {
		t.Errorf("audit rows = %d, want none", n)
	}
	if rec := e.serve(jsonReq(http.MethodGet, "/v1/reservations/"+id, nil), tok); rec.Code != http.StatusOK {
		t.Errorf("the driver's session = %d, want still live", rec.Code)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestSuspend_CheckedInUntouched(t *testing.T) {
	e := newSuspendEnv(t)
	s := e.inside()

	code, body := e.suspend(s.d.PublicID.String())
	if code != http.StatusOK || field(body, "data.cancelled_reservation_id") != nil || field(body, "data.user.status") != "suspended" {
		t.Fatalf("suspend = %d %v, want 200 suspended with nothing cancelled", code, body)
	}
	if got := e.status(s.id); got != "checked_in" {
		t.Errorf("reservation status = %s, want checked_in", got)
	}
	// The car inside can still leave.
	e.clk.Advance(5 * time.Minute)
	wantOpen(t, s.exitCred(s.qr), s.stay)
	if p := s.exitPass(); p.Result != "ack" {
		t.Fatalf("exit pass = %+v, want ack", p)
	}
	s.wantCompleted(e.clk.Now())
	e.invariants()
}

func TestSuspend_Rules(t *testing.T) {
	e := newSuspendEnv(t)
	other := e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	pending := e.mint(userSpec{role: authz.RoleDriver, status: "pending_verification"})
	deleted := testsupport.SeedDrivers(t, e.db, 1)[0]
	if _, err := e.db.Super.Exec(t.Context(),
		`update users set status = 'deleted', deleted_at = $2 where id = $1`, deleted.UserID, rsvNow); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, id, role, status string
	}{
		{"admin", other.public.String(), "admin", "active"},
		{"pending", pending.public.String(), "driver", "pending_verification"},
		{"deleted", deleted.PublicID.String(), "driver", "deleted"},
	} {
		code, body := e.suspend(tc.id)
		if code != http.StatusConflict || errCode(body) != "user.not_suspendable" ||
			field(body, "error.details.role") != tc.role || field(body, "error.details.status") != tc.status {
			t.Errorf("%s: suspend = %d %v, want 409 user.not_suspendable {%s %s}", tc.name, code, body, tc.role, tc.status)
		}
		if got := e.userStatus(tc.id); got != tc.status {
			t.Errorf("%s: status = %s, want unchanged", tc.name, got)
		}
	}
	if code, body := e.suspend("0198f3c2-0000-7000-8000-000000000000"); code != http.StatusNotFound || errCode(body) != "user.not_found" {
		t.Errorf("unknown = %d %v, want 404 user.not_found", code, body)
	}
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	if code, body := e.userAction("suspend", d.PublicID.String(), map[string]any{"reason": "x"}); code != http.StatusUnprocessableEntity ||
		errCode(body) != "admin.reason_required" {
		t.Errorf("short reason = %d %v, want 422 admin.reason_required", code, body)
	}

	// Suspending twice: the second call is a 200 with no new audit row.
	for range 2 {
		code, body := e.suspend(d.PublicID.String())
		if code != http.StatusOK || field(body, "data.user.status") != "suspended" ||
			field(body, "data.cancelled_reservation_id") != nil || field(body, "data.refund_id") != nil {
			t.Fatalf("suspend = %d %v, want 200 suspended", code, body)
		}
	}
	if n := e.auditRows("user.suspended", d.PublicID.String()); n != 1 {
		t.Errorf("user.suspended rows = %d, want 1", n)
	}
	if n := e.count(`select count(*) from audit_log where action = 'user.viewed'`); n != 0 {
		t.Errorf("user.viewed rows = %d, want none (F17)", n)
	}
}

func TestReactivate(t *testing.T) {
	e := newSuspendEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	email := e.withPassword(d)
	code, body := e.login(email, "mobile")
	refresh, _ := field(body, "data.refresh_token").(string)
	if code != http.StatusOK || refresh == "" {
		t.Fatalf("login = %d %v", code, body)
	}
	pub := d.PublicID.String()
	if code, body := e.suspend(pub); code != http.StatusOK {
		t.Fatalf("suspend = %d %v", code, body)
	}

	for range 2 {
		code, body := e.reactivate(pub)
		if code != http.StatusOK || field(body, "data.id") != pub || field(body, "data.status") != "active" {
			t.Fatalf("reactivate = %d %v, want 200 active", code, body)
		}
	}
	row := testsupport.AssertAudited(t, e.db.Super, "user.reactivated", pub)
	if row.ActorKind != "admin" || row.Reason != "Revisión completada" ||
		!reflect.DeepEqual(row.Before, map[string]any{"status": "suspended"}) || !reflect.DeepEqual(row.After, map[string]any{"status": "active"}) {
		t.Errorf("audit = %+v, want suspended -> active", row)
	}
	// The sessions stay revoked: the old refresh token is refused, a new login works.
	rec := e.serve(jsonReq(http.MethodPost, "/v1/auth/refresh", map[string]any{"refresh_token": refresh}), "")
	if rec.Code != http.StatusUnauthorized || errCode(decodeBody(t, rec)) != "auth.session_revoked" {
		t.Errorf("old refresh = %d %s, want 401 auth.session_revoked", rec.Code, rec.Body)
	}
	if code, body := e.login(email, "web"); code != http.StatusOK {
		t.Errorf("login after reactivation = %d %v, want 200", code, body)
	}

	gone := testsupport.SeedDrivers(t, e.db, 1)[0]
	if _, err := e.db.Super.Exec(t.Context(),
		`update users set status = 'deleted', deleted_at = $2 where id = $1`, gone.UserID, rsvNow); err != nil {
		t.Fatal(err)
	}
	if code, body := e.reactivate(gone.PublicID.String()); code != http.StatusConflict || errCode(body) != "user.not_suspendable" ||
		field(body, "error.details.status") != "deleted" {
		t.Errorf("reactivate deleted = %d %v, want 409 user.not_suspendable", code, body)
	}
	if n := e.count(`select count(*) from audit_log where action = 'user.viewed'`); n != 0 {
		t.Errorf("user.viewed rows = %d, want none (F17)", n)
	}
}

// raceResult is one HTTP answer of a goroutine, decoded without t.
type raceResult struct {
	code int
	body map[string]any
}

func (e *suspendEnv) send(req *http.Request, token string) raceResult {
	req.Header.Set("Authorization", "Bearer "+token)
	req.RemoteAddr = "203.0.113.7:5555"
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	var body map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	return raceResult{rec.Code, body}
}

// A create racing a suspend of the same driver either commits first and is
// cancelled by the suspension, or is refused (C14, F3). Never a suspended
// driver with a live reservation, and never a deadlock (which would be a 500).
func TestSuspend_RacesCreate(t *testing.T) {
	e := newSuspendEnv(t)
	outcomes := map[string]int{}
	for round := range 20 {
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		tok := e.token(d)
		start := make(chan struct{})
		var create, suspend raceResult
		var wg sync.WaitGroup
		wg.Go(func() {
			<-start
			create = e.send(jsonReq(http.MethodPost, "/v1/reservations", (&rsvEnv{lotEnv: e.lotEnv}).createBody(d, arrival1502)), tok)
		})
		wg.Go(func() {
			<-start
			suspend = e.send(jsonReq(http.MethodPost, "/v1/admin/users/"+d.PublicID.String()+"/suspend",
				map[string]any{"reason": suspendReason}), e.admin.token)
		})
		close(start)
		wg.Wait()

		if suspend.code != http.StatusOK || field(suspend.body, "data.user.status") != "suspended" {
			t.Fatalf("round %d: suspend = %d %v, want 200 suspended", round, suspend.code, suspend.body)
		}
		switch c := errCode(create.body); {
		case create.code == http.StatusCreated:
			id := field(create.body, "data.id")
			if got := field(suspend.body, "data.cancelled_reservation_id"); got != id {
				t.Errorf("round %d: suspend cancelled %v, want the created %v", round, got, id)
			}
			outcomes["created then cancelled"]++
		case create.code == http.StatusForbidden && c == "auth.account_suspended":
			outcomes["refused under the lock"]++
		case create.code == http.StatusUnauthorized && c == "auth.session_revoked":
			outcomes["refused at authentication"]++
		default:
			t.Fatalf("round %d: create = %d %v, want 201, 403 auth.account_suspended or 401 auth.session_revoked",
				round, create.code, create.body)
		}
		if n := e.count(`select count(*) from reservations where user_id = $1 and status in ('pending_payment', 'confirmed')`, d.UserID); n != 0 {
			t.Fatalf("round %d: a suspended driver holds %d live reservations", round, n)
		}
	}
	t.Logf("outcomes: %v", outcomes)
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

// waitLockWaiters polls until n backends of the test database wait on a
// lock. It reads as the superuser, who sees every backend's wait event. The
// waiter's lock_timeout is 1 s, so it polls tightly.
func (e *suspendEnv) waitLockWaiters(n int) {
	e.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		var got int
		if err := e.db.Super.QueryRow(e.t.Context(),
			`select count(*) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`).Scan(&got); err != nil {
			e.t.Fatal(err)
		}
		if got >= n {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	e.t.Fatalf("timed out waiting for %d blocked backends", n)
}

// A user row that changes after the authentication but before the create's
// user lock is caught under that lock (C14): the create waits on the lot row
// the test holds, and the change commits with the release.
func TestCreate_RefusesDeletedUserUnderLock(t *testing.T) {
	for _, tc := range []struct {
		name, update string
		status       int
		code         string
	}{
		{"deleted", `update users set status = 'deleted', deleted_at = $2 where id = $1`, http.StatusUnauthorized, "auth.unauthenticated"},
		{"suspended", `update users set status = 'suspended' where id = $1 and $2::timestamptz is not null`, http.StatusForbidden, "auth.account_suspended"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newSuspendEnv(t)
			d := testsupport.SeedDrivers(t, e.db, 1)[0]
			tok := e.token(d)

			hold, err := e.db.Super.Begin(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = hold.Rollback(t.Context()) }()
			if _, err := hold.Exec(t.Context(), `select 1 from lots where id = $1 for update`, e.lotID); err != nil {
				t.Fatal(err)
			}
			res := make(chan raceResult, 1)
			go func() {
				res <- e.send(jsonReq(http.MethodPost, "/v1/reservations", (&rsvEnv{lotEnv: e.lotEnv}).createBody(d, arrival1502)), tok)
			}()
			e.waitLockWaiters(1) // authenticated, waiting on the lot
			if _, err := hold.Exec(t.Context(), tc.update, d.UserID, rsvNow); err != nil {
				t.Fatal(err)
			}
			if err := hold.Commit(t.Context()); err != nil {
				t.Fatal(err)
			}
			got := <-res
			if got.code != tc.status || errCode(got.body) != tc.code {
				t.Fatalf("create = %d %v, want %d %s", got.code, got.body, tc.status, tc.code)
			}
			if n := e.count(`select count(*) from reservations where user_id = $1`, d.UserID); n != 0 {
				t.Errorf("reservation rows = %d, want none", n)
			}
		})
	}
}

// The C14 retry, made deterministic: a booking that holds the driver's row
// FOR SHARE (as Create does) commits while the suspension waits for that row,
// after the suspension found no live reservation. The re-check after the lock
// sees it, the attempt rolls back, and the second attempt cancels it.
func TestSuspend_RetriesWhenCreateCommitsUnderIt(t *testing.T) {
	e := newSuspendEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	start, end := time.Date(2026, 12, 1, 14, 50, 0, 0, time.UTC), time.Date(2026, 12, 1, 15, 25, 0, 0, time.UTC)

	booking, err := e.db.Super.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = booking.Rollback(t.Context()) }()
	if _, err := booking.Exec(t.Context(), `select 1 from users where id = $1 for share`, d.UserID); err != nil {
		t.Fatal(err)
	}
	var id string
	if err := booking.QueryRow(t.Context(),
		`insert into reservations (user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents,
		                           tariff_version_id, policy_version_id, payment_due_at, created_at, updated_at)
		 select $1, v.id, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'pending_payment', 15000,
		        (select id from tariff_versions where lot_id = $2 order by effective_from desc limit 1),
		        (select id from policy_versions where lot_id = $2 order by effective_from desc limit 1),
		        $6::timestamptz + interval '10 minutes', $6, $6
		 from vehicles v where v.public_id = $7
		 returning public_id::text`,
		d.UserID, e.lotID, time.Date(2026, 12, 1, 15, 5, 0, 0, time.UTC), start, end, rsvNow, d.VehicleID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err := booking.Exec(t.Context(),
		`insert into reservation_slot_loads (lot_id, slot_start, held)
		 select $1, s, 1 from generate_series($2::timestamptz, $3::timestamptz - interval '5 minutes', interval '5 minutes') s
		 on conflict (lot_id, slot_start) do update set held = reservation_slot_loads.held + 1`,
		e.lotID, start, end); err != nil {
		t.Fatal(err)
	}

	res := make(chan raceResult, 1)
	go func() {
		res <- e.send(jsonReq(http.MethodPost, "/v1/admin/users/"+d.PublicID.String()+"/suspend",
			map[string]any{"reason": suspendReason}), e.admin.token)
	}()
	e.waitLockWaiters(1) // the suspension found nothing and waits for the user row
	if err := booking.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	got := <-res
	if got.code != http.StatusOK || field(got.body, "data.cancelled_reservation_id") != id || field(got.body, "data.user.status") != "suspended" {
		t.Fatalf("suspend = %d %v, want 200 that cancelled %s", got.code, got.body, id)
	}
	if s := e.status(id); s != "cancelled" {
		t.Errorf("reservation status = %s, want cancelled", s)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "user.suspended", d.PublicID.String())
	if row.After["cancelled_reservation_id"] != id {
		t.Errorf("audit after = %v, want the cancelled reservation", row.After)
	}
	if n := e.held(); n != 0 {
		t.Errorf("slots still held: %d rows", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}
