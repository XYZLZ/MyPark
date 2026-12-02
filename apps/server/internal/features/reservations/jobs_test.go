package reservations_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	notificationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/notifications/postgres"
	paymentspg "github.com/XYZLZ/MyPark/apps/server/internal/features/payments/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	reservationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/reservations/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

var jobsNow = time.Date(2026, 12, 1, 15, 0, 0, 0, time.UTC)

type jobEnv struct {
	t    *testing.T
	db   *testsupport.TestDB
	lot  int64
	jobs *reservations.Jobs
}

// hookRepo runs before locks the candidate, so a test can act between the
// job's unlocked list and its lock.
type hookRepo struct {
	reservations.Repo
	before func(id int64)
}

func (r *hookRepo) LockDueUnpaid(ctx context.Context, id int64, now time.Time) (reservations.ApplyRow, bool, error) {
	if r.before != nil {
		r.before(id)
	}
	return r.Repo.LockDueUnpaid(ctx, id, now)
}

func newJobEnv(t *testing.T, hook func(id int64)) *jobEnv {
	t.Helper()
	db := testsupport.NewTestDB(t)
	clk := testsupport.NewFakeClock(jobsNow)
	var repo reservations.Repo = reservationspg.NewRepo(db.App)
	if hook != nil {
		repo = &hookRepo{Repo: repo, before: hook}
	}
	return &jobEnv{t: t, db: db, lot: testsupport.SeedPilotLot(t, db), jobs: reservations.NewJobs(reservations.Deps{
		Tx: database.NewTxRunner(db.App), Repo: repo, Clock: clk, Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Fees: paymentspg.NewRepo(db.App), Notify: notificationspg.NewNotifier(clk),
	})}
}

func (e *jobEnv) exec(sql string, args ...any) {
	e.t.Helper()
	if _, err := e.db.App.Exec(e.t.Context(), sql, args...); err != nil {
		e.t.Fatal(err)
	}
}

// rsv inserts a reservation of the driver whose window is [end-35m, end),
// holding its slots when it is pending_payment or confirmed.
func (e *jobEnv) rsv(d testsupport.Driver, status string, due, end time.Time) int64 {
	e.t.Helper()
	var id int64
	if err := e.db.App.QueryRow(e.t.Context(),
		`insert into reservations (user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents,
		        tariff_version_id, policy_version_id, payment_due_at, created_at, updated_at, confirmed_at, qr_nonce, expired_at)
		 select $1, v.id, $2, $4::timestamptz - interval '20 minutes', tstzrange($4::timestamptz - interval '35 minutes', $4, '[)'),
		        $3, 15000, (select id from tariff_versions where lot_id = $2 order by effective_from desc limit 1),
		        (select id from policy_versions where lot_id = $2 order by effective_from desc limit 1), $5, $5, $5,
		        case when $3 = 'confirmed' then $5::timestamptz end, case when $3 = 'confirmed' then '\x00112233445566778899aabbccddeeff'::bytea end,
		        case when $3 like 'expired%' then $5::timestamptz end
		 from vehicles v where v.public_id = $6 returning id`,
		d.UserID, e.lot, status, end, due, d.VehicleID).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	if status == "pending_payment" || status == "confirmed" {
		e.exec(`insert into reservation_slot_loads (lot_id, slot_start, held)
		        select $1, s, 1 from generate_series($2::timestamptz - interval '35 minutes', $2::timestamptz - interval '5 minutes', interval '5 minutes') s
		        on conflict (lot_id, slot_start) do update set held = reservation_slot_loads.held + 1`, e.lot, end)
	}
	return id
}

func (e *jobEnv) status(id int64) (status string) {
	e.t.Helper()
	if err := e.db.App.QueryRow(e.t.Context(), `select status from reservations where id = $1`, id).Scan(&status); err != nil {
		e.t.Fatal(err)
	}
	return status
}

func (e *jobEnv) count(sql string, args ...any) (n int) {
	e.t.Helper()
	if err := e.db.App.QueryRow(e.t.Context(), sql, args...).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func (e *jobEnv) held() int {
	return e.count(`select coalesce(sum(held), 0)::int from reservation_slot_loads`)
}
func (e *jobEnv) version() int {
	return e.count(`select version from lot_occupancy where lot_id = $1`, e.lot)
}

// fee inserts a reservation fee attempt in the given status.
func (e *jobEnv) fee(rsvID int64, d testsupport.Driver, status string) {
	e.t.Helper()
	e.exec(`insert into payments (kind, method, amount_cents, status, idempotency_key, reservation_id, user_id,
	                              client_key, request_fingerprint, card_brand, card_last4, failure_code, failed_at)
	        values ('reservation_fee', 'gateway_sim', 15000, $1, $2, $3, $4, 'key-jobs-0001', $5, 'visa', '4242',
	                case when $1 = 'failed' then 'card_declined' end, case when $1 = 'failed' then now() end)`,
		status, "rsv-fee:"+uuid.NewString(), rsvID, d.UserID, make([]byte, 32))
}

func (e *jobEnv) done() {
	testsupport.AssertSlotInvariant(e.t, e.db.App, e.lot)
}

func run(t *testing.T, f func(context.Context, time.Time) (int, error), want int) {
	t.Helper()
	if n, err := f(t.Context(), jobsNow); err != nil || n != want {
		t.Fatalf("job = %d, %v; want %d, nil", n, err, want)
	}
}

func TestExpireUnpaid(t *testing.T) {
	e := newJobEnv(t, nil)
	d := testsupport.SeedDrivers(t, e.db, 2)
	due := e.rsv(d[0], "pending_payment", jobsNow, jobsNow.Add(time.Hour))
	later := e.rsv(d[1], "pending_payment", jobsNow.Add(time.Second), jobsNow.Add(time.Hour))
	before := e.version()
	run(t, e.jobs.ExpireUnpaid, 1)
	if s := e.status(due); s != "expired_unpaid" {
		t.Errorf("due status = %s, want expired_unpaid", s)
	}
	if s := e.status(later); s != "pending_payment" {
		t.Errorf("not yet due status = %s, want pending_payment", s)
	}
	if n := e.count(`select count(*) from reservations where id = $1 and expired_at = $2 and refund_reason is null`, due, jobsNow); n != 1 {
		t.Error("want expired_at = now and no refund reason")
	}
	if got := e.held(); got != 7 {
		t.Errorf("held = %d, want 7 (one reservation's 7 slots released)", got)
	}
	if v := e.version(); v != before {
		t.Errorf("lot version %d -> %d, expiry jobs never bump", before, v)
	}
	e.done()
}

func TestExpireUnpaid_SkipsPendingAttempt(t *testing.T) {
	e := newJobEnv(t, nil)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.rsv(d, "pending_payment", jobsNow, jobsNow.Add(time.Hour))
	e.fee(id, d, "pending")
	run(t, e.jobs.ExpireUnpaid, 0)
	if s := e.status(id); s != "pending_payment" {
		t.Fatalf("status = %s, want pending_payment while a charge may be in flight", s)
	}
	e.exec(`update payments set status = 'failed', failure_code = 'card_declined', failed_at = now() where reservation_id = $1`, id)
	run(t, e.jobs.ExpireUnpaid, 1)
	if s := e.status(id); s != "expired_unpaid" {
		t.Errorf("status = %s, want expired_unpaid once the attempt failed", s)
	}
	e.done()
}

func TestExpireUnpaid_RaceWithPay(t *testing.T) {
	var e *jobEnv
	var d testsupport.Driver
	e = newJobEnv(t, func(id int64) { e.fee(id, d, "pending") })
	d = testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.rsv(d, "pending_payment", jobsNow, jobsNow.Add(time.Hour))
	// The attempt commits after the job listed the row and before it locks it.
	run(t, e.jobs.ExpireUnpaid, 0)
	if s := e.status(id); s != "pending_payment" {
		t.Errorf("status = %s, want pending_payment: the re-check under the lock sees the attempt", s)
	}
	e.done()
}

func TestExpireNoShows_AtUpperExactly(t *testing.T) {
	e := newJobEnv(t, nil)
	d := testsupport.SeedDrivers(t, e.db, 2)
	closed := e.rsv(d[0], "confirmed", jobsNow.Add(-time.Hour), jobsNow)
	open := e.rsv(d[1], "confirmed", jobsNow.Add(-time.Hour), jobsNow.Add(5*time.Minute))
	before := e.version()
	if n, err := e.jobs.ExpireNoShows(t.Context(), jobsNow.Add(-time.Second)); err != nil || n != 0 {
		t.Fatalf("upper - 1s: expired %d, %v; want 0", n, err)
	}
	run(t, e.jobs.ExpireNoShows, 1)
	if s := e.status(closed); s != "expired_no_show" {
		t.Errorf("now == upper: status = %s, want expired_no_show", s)
	}
	if s := e.status(open); s != "confirmed" {
		t.Errorf("upper > now: status = %s, want confirmed", s)
	}
	if got := e.held(); got != 7 {
		t.Errorf("held = %d, want 7", got)
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'reservation_no_show' and user_id = $1
	                  and not payload ? 'blocked_until'`, d[0].UserID); n != 1 {
		t.Errorf("no-show emails = %d, want 1 without blocked_until", n)
	}
	if v := e.version(); v != before {
		t.Errorf("lot version %d -> %d, expiry jobs never bump", before, v)
	}
	// The queue claims nothing twice.
	run(t, e.jobs.ExpireNoShows, 0)
	e.done()
}

// seedNoShows gives the driver n expired_no_show reservations, each ageDays old.
func (e *jobEnv) seedNoShows(d testsupport.Driver, n, ageDays int) {
	e.t.Helper()
	for range n {
		id := e.rsv(d, "expired_no_show", jobsNow.AddDate(0, 0, -ageDays), jobsNow.AddDate(0, 0, -ageDays))
		e.exec(`update reservations set expired_at = $2 where id = $1`, id, jobsNow.AddDate(0, 0, -ageDays))
	}
}

func (e *jobEnv) blockedUntil(d testsupport.Driver) (until *time.Time) {
	e.t.Helper()
	if err := e.db.App.QueryRow(e.t.Context(), `select reservation_blocked_until from users where id = $1`, d.UserID).Scan(&until); err != nil {
		e.t.Fatal(err)
	}
	return until
}

func TestNoShow_BlocksAfterThreshold(t *testing.T) {
	e := newJobEnv(t, nil)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	e.seedNoShows(d, 2, 5)
	if u := e.blockedUntil(d); u != nil {
		t.Fatalf("blocked before the third no-show: %v", u)
	}
	e.rsv(d, "confirmed", jobsNow.Add(-time.Hour), jobsNow)
	run(t, e.jobs.ExpireNoShows, 1)
	want := jobsNow.AddDate(0, 0, 7)
	if u := e.blockedUntil(d); u == nil || !u.Equal(want) {
		t.Errorf("blocked until %v, want %v", u, want)
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'reservation_no_show' and payload ->> 'blocked_until' = '2026-12-08 11:00'`); n != 1 {
		t.Error("the email must carry blocked_until (lot time)")
	}
	e.done()
}

func TestNoShow_WindowAndGreatest(t *testing.T) {
	e := newJobEnv(t, nil)
	old := testsupport.SeedDrivers(t, e.db, 1)[0]
	e.seedNoShows(old, 2, 31)
	e.rsv(old, "confirmed", jobsNow.Add(-time.Hour), jobsNow)
	run(t, e.jobs.ExpireNoShows, 1)
	if u := e.blockedUntil(old); u != nil {
		t.Errorf("no-shows 31 days old counted: blocked until %v", u)
	}

	kept := testsupport.SeedDrivers(t, e.db, 1)[0]
	e.seedNoShows(kept, 2, 5)
	later := jobsNow.AddDate(0, 0, 20)
	e.exec(`update users set reservation_blocked_until = $2 where id = $1`, kept.UserID, later)
	e.rsv(kept, "confirmed", jobsNow.Add(-time.Hour), jobsNow)
	run(t, e.jobs.ExpireNoShows, 1)
	if u := e.blockedUntil(kept); u == nil || !u.Equal(later) {
		t.Errorf("blocked until %v, want the later existing block %v", u, later)
	}
	e.done()
}

func TestNoShow_CapturedPolicy(t *testing.T) {
	e := newJobEnv(t, nil)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	e.seedNoShows(d, 1, 5)
	e.rsv(d, "confirmed", jobsNow.Add(-time.Hour), jobsNow) // captures the seeded policy (threshold 3)
	e.exec(`insert into policy_versions (lot_id, effective_from, max_reservable_pct, booking_horizon_days, arrival_grace_min,
	            early_arrival_min, payment_timeout_min, max_active_per_user, slot_min, noshow_block_threshold, noshow_window_days,
	            noshow_block_days, created_by)
	        select lot_id, $2, max_reservable_pct, booking_horizon_days, arrival_grace_min, early_arrival_min, payment_timeout_min,
	               max_active_per_user, slot_min, 2, noshow_window_days, noshow_block_days, created_by
	        from policy_versions where lot_id = $1 order by effective_from desc limit 1`, e.lot, jobsNow.Add(-time.Minute))
	run(t, e.jobs.ExpireNoShows, 1)
	if u := e.blockedUntil(d); u != nil {
		t.Errorf("blocked until %v: the newer threshold 2 applied instead of the captured 3", u)
	}
	e.done()
}

func TestJobs_Batches(t *testing.T) {
	e := newJobEnv(t, nil)
	for _, d := range testsupport.SeedDrivers(t, e.db, 450) {
		e.rsv(d, "pending_payment", jobsNow.Add(-time.Minute), jobsNow.Add(time.Hour))
	}
	run(t, e.jobs.ExpireUnpaid, 450)
	if got := e.held(); got != 0 {
		t.Errorf("held = %d, want 0", got)
	}
	e.done()
}

// listenLot returns a connection LISTENing on lot_changed.
func (e *jobEnv) listenLot() *pgxpool.Conn {
	e.t.Helper()
	conn, err := e.db.App.Acquire(e.t.Context())
	if err != nil {
		e.t.Fatal(err)
	}
	e.t.Cleanup(conn.Release)
	if _, err := conn.Exec(e.t.Context(), `listen lot_changed`); err != nil {
		e.t.Fatal(err)
	}
	return conn
}

func (e *jobEnv) tick(b *reservations.HoldBoundary, now time.Time, want int) {
	e.t.Helper()
	if n, err := b.Tick(e.t.Context(), now); err != nil || n != want {
		e.t.Fatalf("Tick(%s) = %d, %v; want %d, nil", now.Format("15:04:05"), n, err, want)
	}
}

func newBoundary(e *jobEnv) *reservations.HoldBoundary {
	return reservations.NewHoldBoundary(e.db.App, slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func TestHoldBoundaryJob(t *testing.T) {
	t.Run("crossing a window bound", func(t *testing.T) {
		e := newJobEnv(t, nil)
		d := testsupport.SeedDrivers(t, e.db, 2)
		end := jobsNow.Add(time.Hour) // window [15:25, 16:00)
		e.rsv(d[0], "confirmed", jobsNow, end)
		e.rsv(d[1], "pending_payment", jobsNow, end) // never a hold
		conn := e.listenLot()
		b := newBoundary(e)
		v := e.version()

		e.tick(b, jobsNow, 1) // first tick after start
		e.tick(b, jobsNow.Add(time.Minute), 0)
		if got := e.version(); got != v+1 {
			t.Fatalf("version = %d, want %d", got, v+1)
		}
		e.tick(b, end.Add(-35*time.Minute), 1) // lower bound is inclusive
		e.tick(b, end.Add(-time.Minute), 0)
		if got := e.version(); got != v+2 {
			t.Fatalf("version = %d, want %d", got, v+2)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		for i := 1; i <= 2; i++ {
			n, err := conn.Conn().WaitForNotification(ctx)
			if want := fmt.Sprintf("%d:%d", e.lot, v+i); err != nil || n.Payload != want {
				t.Fatalf("notification %d = %+v, %v; want %s", i, n, err, want)
			}
		}
		e.tick(b, end, 1) // upper bound is exclusive
		e.tick(b, end.Add(time.Hour), 0)
		if got := e.version(); got != v+3 {
			t.Errorf("version = %d, want %d", got, v+3)
		}
		e.done()
	})
	t.Run("one window ending as another starts", func(t *testing.T) {
		e := newJobEnv(t, nil)
		d := testsupport.SeedDrivers(t, e.db, 2)
		first := jobsNow.Add(time.Hour) // [15:25, 16:00)
		e.rsv(d[0], "confirmed", jobsNow, first)
		e.rsv(d[1], "confirmed", jobsNow, first.Add(35*time.Minute)) // [16:00, 16:35)
		b := newBoundary(e)
		e.tick(b, first.Add(-30*time.Minute), 1)
		e.tick(b, first.Add(-time.Minute), 0)
		e.tick(b, first, 0) // 1 hold before and after: nothing visible changed
		e.tick(b, first.Add(35*time.Minute), 1)
	})
}

func TestReminders(t *testing.T) {
	arrival := jobsNow.Add(2 * time.Hour)
	end := arrival.Add(20 * time.Minute)
	newRem := func(t *testing.T) (*jobEnv, int64) {
		e := newJobEnv(t, nil)
		d := testsupport.SeedDrivers(t, e.db, 5)
		id := e.rsv(d[0], "confirmed", jobsNow, end) // confirmed at jobsNow
		// Not reminded: cancelled, expired, checked in, booked 20 min ahead.
		can := e.rsv(d[1], "confirmed", jobsNow, end)
		e.exec(`update reservations set status = 'cancelled', cancelled_at = $2, cancelled_by = 'driver' where id = $1`, can, jobsNow)
		ns := e.rsv(d[2], "confirmed", jobsNow, end)
		e.exec(`update reservations set status = 'expired_no_show', expired_at = $2 where id = $1`, ns, jobsNow)
		ci := e.rsv(d[3], "confirmed", jobsNow, end)
		e.exec(`update reservations set status = 'checked_in', checked_in_at = $2 where id = $1`, ci, jobsNow)
		late := e.rsv(d[4], "confirmed", jobsNow, end)
		e.exec(`update reservations set confirmed_at = arrival_at - interval '20 minutes' where id = $1`, late)
		return e, id
	}
	at := func(e *jobEnv, d time.Duration, want int) {
		t := e.t
		t.Helper()
		if n, err := e.jobs.Reminders(t.Context(), arrival.Add(d)); err != nil || n != want {
			t.Fatalf("Reminders(arrival%+v) = %d, %v; want %d, nil", d, n, err, want)
		}
	}
	e, id := newRem(t)
	at(e, -31*time.Minute, 0)
	at(e, -30*time.Minute, 1)
	at(e, -30*time.Minute, 0) // deduplicated
	at(e, -10*time.Minute, 0)
	var pub uuid.UUID
	var payload string
	var locale string
	if err := e.db.App.QueryRow(t.Context(), `select public_id from reservations where id = $1`, id).Scan(&pub); err != nil {
		t.Fatal(err)
	}
	if err := e.db.Super.QueryRow(t.Context(),
		`select payload::text, locale from outbox_messages where dedupe_key = $1 and template = 'reservation_reminder'`,
		"reservation_reminder:"+pub.String()).Scan(&payload, &locale); err != nil {
		t.Fatalf("outbox row: %v", err)
	}
	for _, want := range []string{`"arrival_at": "2026-12-01 13:00"`, `"reservation_id": "` + pub.String() + `"`, `"window"`} {
		if !strings.Contains(payload, want) {
			t.Errorf("payload %s lacks %s", payload, want)
		}
	}
	if strings.Contains(payload, "qr_token") {
		t.Error("a reminder carries no QR token")
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'reservation_reminder'`); n != 1 {
		t.Errorf("reminders queued = %d, want 1", n)
	}
	// A cancelled reservation after the first run is never reminded.
	e2, id2 := newRem(t)
	e2.exec(`update reservations set status = 'cancelled', cancelled_at = $2, cancelled_by = 'driver' where id = $1`, id2, jobsNow)
	at(e2, -30*time.Minute, 0)
}

// txBump stands for a confirm or cancel transaction: it publishes (version
// bump) on its own, which the boundary job must notice.
func (e *jobEnv) txBump() {
	e.t.Helper()
	e.exec(`update lot_occupancy set version = version + 1 where lot_id = $1`, e.lot)
}

func TestHoldBoundaryJob_AnotherTransactionPublished(t *testing.T) {
	t0 := jobsNow // 15:00
	t.Run("confirm then a window closing", func(t *testing.T) {
		e := newJobEnv(t, nil)
		d := testsupport.SeedDrivers(t, e.db, 2)
		e.rsv(d[0], "confirmed", t0, t0.Add(5*time.Minute)) // [14:30, 15:05)
		b := newBoundary(e)
		e.tick(b, t0, 1) // count 1
		e.rsv(d[1], "confirmed", t0, t0.Add(10*time.Minute))
		e.txBump() // the confirm at 15:02 published count 2
		v := e.version()
		e.tick(b, t0.Add(5*time.Minute), 1) // first window closed: count 1 again, but clients hold 2
		if got := e.version(); got != v+1 {
			t.Errorf("version = %d, want %d", got, v+1)
		}
		e.tick(b, t0.Add(6*time.Minute), 0)
	})
	t.Run("cancel then a window opening", func(t *testing.T) {
		e := newJobEnv(t, nil)
		d := testsupport.SeedDrivers(t, e.db, 2)
		first := e.rsv(d[0], "confirmed", t0, t0.Add(5*time.Minute)) // [14:30, 15:05)
		e.rsv(d[1], "confirmed", t0, t0.Add(40*time.Minute))         // [15:05, 15:40)
		b := newBoundary(e)
		e.tick(b, t0, 1)
		e.exec(`update reservations set status = 'cancelled', cancelled_at = $2, cancelled_by = 'driver' where id = $1`, first, t0)
		e.txBump() // the cancel at 15:02 published count 0
		v := e.version()
		e.tick(b, t0.Add(5*time.Minute), 1) // second window opened: count 1 again
		if got := e.version(); got != v+1 {
			t.Errorf("version = %d, want %d", got, v+1)
		}
	})
	t.Run("a quiet lot is not bumped", func(t *testing.T) {
		e := newJobEnv(t, nil)
		d := testsupport.SeedDrivers(t, e.db, 1)
		e.rsv(d[0], "confirmed", t0, t0.Add(time.Hour))
		b := newBoundary(e)
		e.tick(b, t0, 1)
		v := e.version()
		for i := 1; i <= 3; i++ {
			e.tick(b, t0.Add(time.Duration(i)*30*time.Second), 0)
		}
		if got := e.version(); got != v {
			t.Errorf("version = %d, want unchanged %d", got, v)
		}
	})
}

// listenLayout returns a connection LISTENing on space_layout_changed.
func (e *jobEnv) listenLayout() *pgxpool.Conn {
	e.t.Helper()
	conn, err := e.db.App.Acquire(e.t.Context())
	if err != nil {
		e.t.Fatal(err)
	}
	e.t.Cleanup(conn.Release)
	if _, err := conn.Exec(e.t.Context(), `listen space_layout_changed`); err != nil {
		e.t.Fatal(err)
	}
	return conn
}

// layoutNotified reports whether a layout notification for the lot arrives
// within wait.
func (e *jobEnv) layoutNotified(conn *pgxpool.Conn, wait time.Duration) bool {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(e.t.Context(), wait)
	defer cancel()
	n, err := conn.Conn().WaitForNotification(ctx)
	if err != nil {
		return false
	}
	if want := fmt.Sprint(e.lot); n.Payload != want {
		e.t.Fatalf("layout notification payload = %q, want %s", n.Payload, want)
	}
	return true
}

// assign puts a reservation on the space of the lot.
func (e *jobEnv) assign(id int64, code string) {
	e.t.Helper()
	e.exec(`update reservations set space_id = (select id from spaces where lot_id = $2 and code = $3),
	        space_assigned_at = confirmed_at where id = $1`, id, e.lot, code)
}

// One window closes on E001 as another opens on E002: the hold count stays 1,
// but the reserved spaces changed, so the job sends a full layout frame once.
func TestHoldBoundary_ReservedDigest(t *testing.T) {
	e := newJobEnv(t, nil)
	d := testsupport.SeedDrivers(t, e.db, 2)
	first := jobsNow.Add(time.Hour) // A on E001: [15:25, 16:00)
	a := e.rsv(d[0], "confirmed", jobsNow, first)
	b := e.rsv(d[1], "confirmed", jobsNow, first.Add(35*time.Minute)) // B on E002: [16:00, 16:35)
	e.assign(a, "E001")
	e.assign(b, "E002")
	conn := e.listenLayout()
	job := newBoundary(e)

	e.tick(job, first.Add(-time.Hour), 1) // first look: the layout is sent once, whatever the digest
	if !e.layoutNotified(conn, 5*time.Second) {
		t.Error("no layout notification on the first tick")
	}
	e.tick(job, first.Add(-36*time.Minute), 0)
	e.tick(job, first.Add(-35*time.Minute), 1) // A opens: the digest goes from "" to E001, the hold count 0 to 1
	if !e.layoutNotified(conn, 5*time.Second) {
		t.Error("no layout notification when E001 became reserved")
	}
	e.tick(job, first.Add(-time.Minute), 0)
	e.tick(job, first, 1) // 1 hold before and after, but E001 -> E002
	if !e.layoutNotified(conn, 5*time.Second) {
		t.Error("no layout notification when the reserved space changed with the count")
	}
	e.tick(job, first.Add(time.Minute), 0)
	if e.layoutNotified(conn, 300*time.Millisecond) {
		t.Error("layout notified with no change")
	}
	e.tick(job, first.Add(35*time.Minute), 1) // B closes: the digest goes from E002 to "" with the count 1 to 0
	if !e.layoutNotified(conn, 5*time.Second) {
		t.Error("no layout notification when the last reserved space was released")
	}
}

// A reminder names the space the reservation holds at send time, or says it
// is still waiting for one (preflight F24; producers never write map_url, F4).
func TestReminders_CarrySpace(t *testing.T) {
	arrival := jobsNow.Add(2 * time.Hour)
	end := arrival.Add(20 * time.Minute)
	e := newJobEnv(t, nil)
	d := testsupport.SeedDrivers(t, e.db, 2)
	with := e.rsv(d[0], "confirmed", jobsNow, end)
	without := e.rsv(d[1], "confirmed", jobsNow, end)
	e.assign(with, "E001")
	if n, err := e.jobs.Reminders(t.Context(), arrival.Add(-30*time.Minute)); err != nil || n != 2 {
		t.Fatalf("Reminders = %d, %v; want 2", n, err)
	}
	var wantLevelCode, wantLevelName, wantBlockName string
	if err := e.db.Super.QueryRow(t.Context(),
		`select lv.code, lv.name, b.name from spaces s join lot_blocks b on b.id = s.block_id
		 join lot_levels lv on lv.id = b.level_id where s.lot_id = $1 and s.code = 'E001'`, e.lot).
		Scan(&wantLevelCode, &wantLevelName, &wantBlockName); err != nil {
		t.Fatalf("layout of E001: %v", err)
	}
	payload := func(id int64) map[string]string {
		var raw []byte
		if err := e.db.Super.QueryRow(t.Context(),
			`select o.payload from outbox_messages o join reservations r on o.dedupe_key = 'reservation_reminder:' || r.public_id::text
			 where r.id = $1`, id).Scan(&raw); err != nil {
			t.Fatalf("outbox row of %d: %v", id, err)
		}
		m := map[string]string{}
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	p := payload(with)
	if p["space_code"] != "E001" || p["level_code"] != wantLevelCode || p["level_name"] != wantLevelName || p["block_name"] != wantBlockName || p["space_pending"] != "" {
		t.Errorf("assigned reminder = %v", p)
	}
	if _, has := p["map_url"]; has {
		t.Error("a producer must not write map_url")
	}
	p = payload(without)
	if p["space_pending"] != "1" || p["space_code"] != "" || p["level_code"] != "" {
		t.Errorf("waiting reminder = %v", p)
	}
}

// reopen puts a reservation back to confirmed with the window [end-20m, end), its
// slots held again, as an arrival exception leaves it (D6).
func (e *jobEnv) reopen(id int64, end time.Time) {
	e.t.Helper()
	e.exec(`update reservations set status = 'confirmed', expired_at = null, reopened_at = $2,
	            hold_window = tstzrange($2::timestamptz - interval '20 minutes', $2, '[)')
	        where id = $1`, id, end)
	e.exec(`insert into reservation_slot_loads (lot_id, slot_start, held)
	        select $1, s, 1 from generate_series($2::timestamptz - interval '20 minutes', $2::timestamptz - interval '5 minutes', interval '5 minutes') s
	        on conflict (lot_id, slot_start) do update set held = reservation_slot_loads.held + 1`, e.lot, end)
}

func TestNoShow_SkipsReopenedUntilNewWindowCloses(t *testing.T) {
	e := newJobEnv(t, nil)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.rsv(d, "confirmed", jobsNow.Add(-time.Hour), jobsNow.Add(-30*time.Minute))
	run(t, e.jobs.ExpireNoShows, 1)
	end := jobsNow.Add(20 * time.Minute) // the new window closes 20 minutes from the first run
	e.reopen(id, end)
	if n, err := e.jobs.ExpireNoShows(t.Context(), end.Add(-time.Minute)); err != nil || n != 0 {
		t.Fatalf("job one minute before the new window closes = %d, %v; want 0", n, err)
	}
	if s := e.status(id); s != "confirmed" {
		t.Fatalf("status = %s, want confirmed", s)
	}
	if n, err := e.jobs.ExpireNoShows(t.Context(), end); err != nil || n != 1 {
		t.Fatalf("job at the new window end = %d, %v; want 1", n, err)
	}
	if s := e.status(id); s != "expired_no_show" {
		t.Errorf("status = %s, want expired_no_show", s)
	}
	e.done()
}

func TestNoShow_ReopenedSendsSecondEmail(t *testing.T) {
	e := newJobEnv(t, nil)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.rsv(d, "confirmed", jobsNow.Add(-time.Hour), jobsNow.Add(-30*time.Minute))
	run(t, e.jobs.ExpireNoShows, 1)
	end := jobsNow.Add(20 * time.Minute)
	e.reopen(id, end)
	if n, err := e.jobs.ExpireNoShows(t.Context(), end); err != nil || n != 1 {
		t.Fatalf("second expiry = %d, %v; want 1", n, err)
	}
	var pub string
	if err := e.db.App.QueryRow(t.Context(), `select public_id::text from reservations where id = $1`, id).Scan(&pub); err != nil {
		t.Fatal(err)
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'reservation_no_show' and user_id = $1`, d.UserID); n != 2 {
		t.Fatalf("no-show emails = %d, want 2", n)
	}
	for _, key := range []string{"reservation_no_show:" + pub, "reservation_no_show:" + pub + ":reopened"} {
		if n := e.count(`select count(*) from outbox_messages where dedupe_key = $1`, key); n != 1 {
			t.Errorf("emails with key %s = %d, want 1", key, n)
		}
	}
	// One reservation, counted once, however many times it expired.
	if n := e.count(`select count(*) from reservations where user_id = $1 and status = 'expired_no_show'`, d.UserID); n != 1 {
		t.Errorf("no-show rows = %d, want 1", n)
	}
	e.done()
}

func TestNoShow_ReopenedCountsOnceTowardBlock(t *testing.T) {
	t.Run("one earlier no-show never reaches the threshold", func(t *testing.T) {
		e := newJobEnv(t, nil)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		e.seedNoShows(d, 1, 5)
		id := e.rsv(d, "confirmed", jobsNow.Add(-time.Hour), jobsNow.Add(-30*time.Minute))
		run(t, e.jobs.ExpireNoShows, 1)
		end := jobsNow.Add(20 * time.Minute)
		e.reopen(id, end)
		if n, err := e.jobs.ExpireNoShows(t.Context(), end); err != nil || n != 1 {
			t.Fatalf("second expiry = %d, %v; want 1", n, err)
		}
		if u := e.blockedUntil(d); u != nil {
			t.Errorf("blocked until %v: the reservation counted twice (2 rows would be 3 no-shows)", u)
		}
		e.done()
	})
	t.Run("two earlier no-shows block once at the threshold", func(t *testing.T) {
		e := newJobEnv(t, nil)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		e.seedNoShows(d, 2, 5)
		id := e.rsv(d, "confirmed", jobsNow.Add(-time.Hour), jobsNow.Add(-30*time.Minute))
		run(t, e.jobs.ExpireNoShows, 1)
		if u := e.blockedUntil(d); u == nil {
			t.Fatal("the third no-show did not block the driver")
		}
		// The reopen lifts the block it set; the second expiry sets it again.
		e.exec(`update users set reservation_blocked_until = null where id = $1`, d.UserID)
		end := jobsNow.Add(20 * time.Minute)
		e.reopen(id, end)
		if n, err := e.jobs.ExpireNoShows(t.Context(), end); err != nil || n != 1 {
			t.Fatalf("second expiry = %d, %v; want 1", n, err)
		}
		if u, want := e.blockedUntil(d), end.AddDate(0, 0, 7); u == nil || !u.Equal(want) {
			t.Errorf("blocked until %v, want %v", u, want)
		}
		if n := e.count(`select count(*) from reservations where user_id = $1 and status = 'expired_no_show'`, d.UserID); n != 3 {
			t.Errorf("no-show rows = %d, want 3 (the reopened one counts once)", n)
		}
		e.done()
	})
}
