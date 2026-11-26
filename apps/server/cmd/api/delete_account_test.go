package main

import (
	"net/http"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// deleteMe sends the driver's account-deletion request.
func (e *suspendEnv) deleteMe(token string) raceResult {
	return e.send(jsonReq(http.MethodDelete, "/v1/me", map[string]any{"password": fixturePassword}), token)
}

// withPasswordFor gives the owner of the public id the fixture password.
func (e *suspendEnv) withPasswordFor(publicID string) {
	e.t.Helper()
	if _, err := e.db.Super.Exec(e.t.Context(),
		`update users set password_hash = $2 where public_id = $1`, publicID, e.hash); err != nil {
		e.t.Fatalf("set password: %v", err)
	}
}

// accountState is what a blocked deletion must leave alone: the status, the
// name, the live vehicles and sessions, and the absence of a deletion audit row.
func (e *suspendEnv) accountState(publicID string) string {
	e.t.Helper()
	var s string
	if err := e.db.Super.QueryRow(e.t.Context(), `
		select concat_ws('|', u.status, u.first_name,
		       (select count(*) from vehicles v where v.user_id = u.id and v.deleted_at is null),
		       (select count(*) from auth_sessions a where a.user_id = u.id and a.revoked_at is null),
		       (select count(*) from audit_log where action = 'user.deleted' and entity_id = u.public_id::text))
		from users u where u.public_id = $1`, publicID).Scan(&s); err != nil {
		e.t.Fatal(err)
	}
	return s
}

// cancelledWithRefund leaves a driver whose confirmed reservation the driver
// cancelled, with one pending refund. It returns the reservation id, the
// owner's public id and a token.
func (e *suspendEnv) cancelledWithRefund() (id, owner, tok string) {
	e.t.Helper()
	id, tok = e.paid(arrivalTomorrow)
	if code, body := e.cancel(tok, id); code != http.StatusOK {
		e.t.Fatalf("cancel = %d %v", code, body)
	}
	if n := e.count(`select count(*) from refunds f join payments p on p.id = f.payment_id
	                  join reservations r on r.id = p.reservation_id where r.public_id = $1 and f.status = 'pending'`, id); n != 1 {
		e.t.Fatalf("pending refunds = %d, want 1", n)
	}
	return id, e.ownerOf(id), tok
}

// setRefund applies set to the refund of the reservation.
func (e *suspendEnv) setRefund(id, set string) {
	e.t.Helper()
	if _, err := e.db.Super.Exec(e.t.Context(), `update refunds f set `+set+` from payments p, reservations r
		where p.id = f.payment_id and r.id = p.reservation_id and r.public_id = $1`, id); err != nil {
		e.t.Fatal(err)
	}
}

// M4-39, C16: the deletion refuses while a booking, a payment or a refund is
// in flight, names every reason in the fixed order, and changes nothing.
func TestDelete_BlockedReasons(t *testing.T) {
	e := newSuspendEnv(t)
	for _, tc := range []struct {
		name  string
		setup func() (owner, tok string)
		want  []any // nil: the deletion succeeds
	}{
		{"confirmed", func() (string, string) {
			d := testsupport.SeedDrivers(t, e.db, 1)[0]
			e.confirmedFor(d, arrivalTomorrow)
			return d.PublicID.String(), e.token(d)
		}, []any{"active_reservation"}},
		{"checked_in", func() (string, string) {
			s := e.inside()
			return s.d.PublicID.String(), e.token(s.d)
		}, []any{"active_reservation"}},
		{"pending_payment with a pending fee", func() (string, string) {
			id, tok := e.payTimeout()
			return e.ownerOf(id), tok
		}, []any{"active_reservation", "pending_payment"}},
		{"cancelled with a pending refund", func() (string, string) {
			_, owner, tok := e.cancelledWithRefund()
			return owner, tok
		}, []any{"pending_refund"}},
		{"cancelled with a succeeded refund", func() (string, string) {
			id, owner, tok := e.cancelledWithRefund()
			e.setRefund(id, `status = 'succeeded', succeeded_at = now(), provider_ref = 'sim-refund'`)
			return owner, tok
		}, nil},
		{"completed", func() (string, string) {
			s := e.inside()
			e.clk.Advance(5 * time.Minute)
			wantOpen(t, s.exitCred(s.qr), s.stay)
			if p := s.exitPass(); p.Result != "ack" {
				t.Fatalf("exit pass = %+v, want ack", p)
			}
			s.wantCompleted(e.clk.Now())
			return s.d.PublicID.String(), e.token(s.d)
		}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			owner, tok := tc.setup()
			e.withPasswordFor(owner)
			before := e.accountState(owner)
			got := e.deleteMe(tok)
			if tc.want == nil {
				if got.code != http.StatusNoContent {
					t.Fatalf("delete = %d %v, want 204", got.code, got.body)
				}
				if s := e.userStatus(owner); s != "deleted" {
					t.Errorf("user status = %s, want deleted", s)
				}
				return
			}
			if got.code != http.StatusConflict || errCode(got.body) != "account.deletion_blocked" {
				t.Fatalf("delete = %d %v, want 409 account.deletion_blocked", got.code, got.body)
			}
			if r := field(got.body, "error.details.reasons"); !reflect.DeepEqual(r, tc.want) {
				t.Errorf("reasons = %v, want %v", r, tc.want)
			}
			if after := e.accountState(owner); after != before {
				t.Errorf("a blocked deletion changed the account: %q -> %q", before, after)
			}
		})
	}
}

// U6: a refund that failed for good does not block the deletion.
func TestDelete_FailedRefundDoesNotBlock(t *testing.T) {
	e := newSuspendEnv(t)
	id, owner, tok := e.cancelledWithRefund()
	e.setRefund(id, `status = 'failed', failed_at = now()`)
	e.withPasswordFor(owner)
	if got := e.deleteMe(tok); got.code != http.StatusNoContent {
		t.Fatalf("delete = %d %v, want 204", got.code, got.body)
	}
	if got := e.userStatus(owner); got != "deleted" {
		t.Errorf("user status = %s, want deleted", got)
	}
}

// A booking that holds the driver's row FOR SHARE (as Create does) commits
// while the deletion waits for the row FOR UPDATE: the deletion then reads the
// committed reservation and refuses. It waits on pg_stat_activity, never on a
// sleep.
func TestDelete_WaitsForBookingThenBlocks(t *testing.T) {
	e := newSuspendEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	e.withPasswordFor(d.PublicID.String())
	tok := e.token(d)
	start, end := time.Date(2026, 12, 1, 14, 50, 0, 0, time.UTC), time.Date(2026, 12, 1, 15, 25, 0, 0, time.UTC)

	booking, err := e.db.Super.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = booking.Rollback(t.Context()) }()
	if _, err := booking.Exec(t.Context(), `select 1 from users where id = $1 for share`, d.UserID); err != nil {
		t.Fatal(err)
	}
	if _, err := booking.Exec(t.Context(),
		`insert into reservations (user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents,
		                           tariff_version_id, policy_version_id, payment_due_at, created_at, updated_at)
		 select $1, v.id, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'pending_payment', 15000,
		        (select id from tariff_versions where lot_id = $2 order by effective_from desc limit 1),
		        (select id from policy_versions where lot_id = $2 order by effective_from desc limit 1),
		        $6::timestamptz + interval '10 minutes', $6, $6
		 from vehicles v where v.public_id = $7`,
		d.UserID, e.lotID, time.Date(2026, 12, 1, 15, 5, 0, 0, time.UTC), start, end, rsvNow, d.VehicleID); err != nil {
		t.Fatal(err)
	}

	res := make(chan raceResult, 1)
	go func() { res <- e.deleteMe(tok) }()
	e.waitLockWaiters(1) // the deletion waits for the user row
	if err := booking.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	got := <-res
	if got.code != http.StatusConflict || errCode(got.body) != "account.deletion_blocked" ||
		!reflect.DeepEqual(field(got.body, "error.details.reasons"), []any{"active_reservation"}) {
		t.Fatalf("delete = %d %v, want 409 [active_reservation]", got.code, got.body)
	}
	if s := e.userStatus(d.PublicID.String()); s != "active" {
		t.Errorf("user status = %s, want active", s)
	}
}

// A create racing a delete of the same driver either commits first and blocks
// the deletion, or loses to it and is refused 401 (C15, F3). Never a deleted
// account that owns a live reservation, and never a deadlock (a 500).
func TestDelete_RacesCreate(t *testing.T) {
	e := newSuspendEnv(t)
	outcomes := map[string]int{}
	for round := range 20 {
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		e.withPasswordFor(d.PublicID.String())
		tok := e.token(d)
		start := make(chan struct{})
		var create, del raceResult
		var wg sync.WaitGroup
		wg.Go(func() {
			<-start
			create = e.send(jsonReq(http.MethodPost, "/v1/reservations", (&rsvEnv{lotEnv: e.lotEnv}).createBody(d, arrival1502)), tok)
		})
		wg.Go(func() {
			<-start
			del = e.deleteMe(tok)
		})
		close(start)
		wg.Wait()

		live := e.count(`select count(*) from reservations where user_id = $1 and status in ('pending_payment', 'confirmed')`, d.UserID)
		switch c := errCode(create.body); {
		case del.code == http.StatusConflict && errCode(del.body) == "account.deletion_blocked" && create.code == http.StatusCreated:
			if live != 1 {
				t.Fatalf("round %d: blocked deletion but %d live reservations", round, live)
			}
			outcomes["create first, deletion blocked"]++
		case del.code == http.StatusNoContent && create.code == http.StatusUnauthorized &&
			(c == "auth.unauthenticated" || c == "auth.session_revoked"):
			if live != 0 {
				t.Fatalf("round %d: a deleted account holds %d live reservations", round, live)
			}
			outcomes["deletion first, create refused"]++
		default:
			t.Fatalf("round %d: delete = %d %v, create = %d %v; want 409 with 201, or 204 with 401",
				round, del.code, del.body, create.code, create.body)
		}
	}
	t.Logf("outcomes: %v", outcomes)
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}
