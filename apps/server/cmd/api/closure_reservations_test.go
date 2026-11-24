package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	notificationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/notifications/postgres"
	paymentspg "github.com/XYZLZ/MyPark/apps/server/internal/features/payments/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	reservationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/reservations/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// closer runs a closure transaction the way the lot closure schedule does
// (plan P2, preflight F1): lots FOR NO KEY UPDATE, then lot_occupancy, then
// the closure insert, then CancelForClosure, under the admin limits.
type closer struct {
	e    *feeEnv
	svc  *reservations.Service
	repo *reservationspg.Repo
	tx   *database.TxRunner
	by   int64 // created_by of the closures
}

func newCloser(e *feeEnv) *closer {
	e.t.Helper()
	repo := reservationspg.NewRepo(e.db.App)
	tx := database.NewTxRunner(e.db.App)
	svc := reservations.NewService(reservations.Deps{
		Tx: tx, Repo: repo, Clock: e.clk, Log: slogOf(e.logs),
		Fees: paymentspg.NewRepo(e.db.App), Notify: notificationspg.NewNotifier(e.clk), QRKey: e.cfg.QRHMACKey(),
	})
	admin := testsupport.SeedDrivers(e.t, e.db, 1)[0]
	return &closer{e: e, svc: svc, repo: repo, tx: tx, by: admin.UserID}
}

// close schedules a closure of [start, end) (open-ended when end is nil) and
// cancels the reservations it overlaps. Safe to call from any goroutine.
func (c *closer) close(ctx context.Context, start time.Time, end *time.Time) (confirmed, pending int, err error) {
	err = c.tx.InTx(ctx, func(ctx context.Context) error {
		if err := c.repo.SetTxLimits(ctx); err != nil {
			return err
		}
		tx, err := database.MustTx(ctx)
		if err != nil {
			return err
		}
		q := dbgen.New(tx)
		if _, err := q.LockLotForClosure(ctx, c.e.lotID); err != nil {
			return fmt.Errorf("lock lot: %w", err)
		}
		if _, err := q.LockLotOccupancy(ctx, c.e.lotID); err != nil {
			return fmt.Errorf("lock occupancy: %w", err)
		}
		if _, err := tx.Exec(ctx,
			`insert into lot_closures (lot_id, period, reason, created_by)
			 values ($1, tstzrange($2::timestamptz, $3::timestamptz, '[)'), 'Mantenimiento programado', $4)`,
			c.e.lotID, start, end, c.by); err != nil {
			return fmt.Errorf("insert closure: %w", err)
		}
		confirmed, pending, err = c.svc.CancelForClosure(ctx, c.e.lotID, start, end, c.e.clk.Now())
		return err
	})
	return confirmed, pending, err
}

func (e *feeEnv) cancelledEmail(id string) map[string]string {
	e.t.Helper()
	var raw []byte
	if err := e.db.App.QueryRow(e.t.Context(),
		`select payload from outbox_messages where dedupe_key = $1`, "reservation_cancelled:"+id).Scan(&raw); err != nil {
		e.t.Fatalf("cancel email of %s: %v", id, err)
	}
	var p map[string]any
	if err := json.Unmarshal(raw, &p); err != nil {
		e.t.Fatal(err)
	}
	out := map[string]string{}
	for _, k := range []string{"refund_status", "refund_reason", "cancelled_by"} {
		out[k], _ = p[k].(string)
	}
	return out
}

func at(h, m int) time.Time { return time.Date(2026, 12, 1, h, m, 0, 0, time.UTC) }

func TestCancelForClosure_ConfirmedAndPending(t *testing.T) {
	e := newFeeEnv(t)
	c := newCloser(e)
	in1, _ := e.paid("2026-12-01T16:32:00Z")
	in2, _ := e.paid("2026-12-01T17:02:00Z")
	pend := e.reserve(testsupport.SeedDrivers(t, e.db, 1)[0], "2026-12-01T17:32:00Z")
	out, _ := e.paid("2026-12-01T19:02:00Z") // window 18:50-19:25, after the closure

	end := at(18, 0)
	confirmed, pending, err := c.close(t.Context(), at(16, 0), &end)
	if err != nil || confirmed != 2 || pending != 1 {
		t.Fatalf("CancelForClosure = (%d, %d, %v), want (2, 1, nil)", confirmed, pending, err)
	}
	for _, id := range []string{in1, in2} {
		if n := e.count(`select count(*) from reservations where public_id = $1 and status = 'cancelled'
		                 and cancelled_by = 'system' and refund_reason = 'facility_closed' and cancelled_at = $2`, id, rsvNow); n != 1 {
			t.Errorf("%s: want cancelled by system, facility_closed, at now", id)
		}
		if n := e.count(`select count(*) from refunds f join payments p on p.id = f.payment_id
		                 join reservations r on r.id = p.reservation_id
		                 where r.public_id = $1 and f.status = 'pending' and f.reason = 'facility_closed'
		                   and f.amount_cents = r.fee_cents`, id); n != 1 {
			t.Errorf("%s: want one pending facility_closed refund of the fee", id)
		}
		want := map[string]string{"refund_status": "pending", "refund_reason": "facility_closed", "cancelled_by": "system"}
		if got := e.cancelledEmail(id); fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("%s: email payload = %v, want %v", id, got, want)
		}
	}
	if n := e.count(`select count(*) from reservations where public_id = $1 and status = 'cancelled'
	                 and cancelled_by = 'system' and refund_reason is null`, pend); n != 1 {
		t.Error("the pending reservation must be cancelled by system with no refund reason")
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'reservation_cancelled'`); n != 2 {
		t.Errorf("cancel emails = %d, want 2 (none for the unpaid one)", n)
	}
	if got := e.status(out); got != "confirmed" {
		t.Errorf("reservation outside the closure = %s, want confirmed", got)
	}
	if n := e.count(`select count(*) from refunds`); n != 2 {
		t.Errorf("refunds = %d, want 2", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestCancelForClosure_OpenEndedPeriod(t *testing.T) {
	e := newFeeEnv(t)
	c := newCloser(e)
	before, _ := e.paid(arrival1502) // window 14:50-15:25
	soon, _ := e.paid("2026-12-01T17:02:00Z")
	later, _ := e.paid("2026-12-06T10:02:00Z")
	pend := e.reserve(testsupport.SeedDrivers(t, e.db, 1)[0], "2026-12-07T09:02:00Z")

	confirmed, pending, err := c.close(t.Context(), at(16, 0), nil)
	if err != nil || confirmed != 2 || pending != 1 {
		t.Fatalf("CancelForClosure = (%d, %d, %v), want (2, 1, nil)", confirmed, pending, err)
	}
	for _, id := range []string{soon, later, pend} {
		if got := e.status(id); got != "cancelled" {
			t.Errorf("%s = %s, want cancelled", id, got)
		}
	}
	if got := e.status(before); got != "confirmed" {
		t.Errorf("reservation before the closure = %s, want confirmed", got)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestCancelForClosure_BumpsWhenAWindowHoldsNow(t *testing.T) {
	e := newFeeEnv(t)
	c := newCloser(e)
	id, _ := e.paid(arrivalInWindow) // window 13:50-14:25 holds rsvNow
	var v0 int64
	if err := e.db.App.QueryRow(t.Context(), `select version from lot_occupancy where lot_id = $1`, e.lotID).Scan(&v0); err != nil {
		t.Fatal(err)
	}
	end := at(15, 0)
	if confirmed, pending, err := c.close(t.Context(), at(14, 0), &end); err != nil || confirmed != 1 || pending != 0 {
		t.Fatalf("CancelForClosure = (%d, %d, %v), want (1, 0, nil)", confirmed, pending, err)
	}
	if got := e.status(id); got != "cancelled" {
		t.Errorf("status = %s, want cancelled", got)
	}
	if n := e.count(`select count(*) from lot_occupancy where lot_id = $1 and version = $2`, e.lotID, v0+1); n != 1 {
		t.Error("want exactly one version bump")
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestCancelForClosure_PendingWithFeeInFlight(t *testing.T) {
	e := newFeeEnv(t)
	c := newCloser(e)
	id, _ := e.payTimeout() // window 14:50-15:25, charge pending

	end := at(16, 0)
	if confirmed, pending, err := c.close(t.Context(), at(14, 0), &end); err != nil || confirmed != 0 || pending != 1 {
		t.Fatalf("CancelForClosure = (%d, %d, %v), want (0, 1, nil)", confirmed, pending, err)
	}
	if n := e.count(`select count(*) from reservations where public_id = $1 and status = 'cancelled'
	                 and cancelled_by = 'system' and refund_reason is null`, id); n != 1 {
		t.Fatal("want the reservation cancelled by system, no refund reason yet")
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'reservation_cancelled'`); n != 0 {
		t.Errorf("cancel emails = %d, want none for an unpaid reservation", n)
	}

	rec, _ := e.reconciler()
	e.clk.Advance(61 * time.Second)
	if n, err := rec.Run(t.Context(), e.clk.Now()); err != nil || n != 1 {
		t.Fatalf("reconcile = %d, %v; want 1", n, err)
	}
	if n := e.count(`select count(*) from payments p join reservations r on r.id = p.reservation_id
	                 where r.public_id = $1 and p.status = 'succeeded'`, id); n != 1 {
		t.Error("want the late charge recorded as succeeded")
	}
	if n := e.count(`select count(*) from refunds f join payments p on p.id = f.payment_id
	                 join reservations r on r.id = p.reservation_id
	                 where r.public_id = $1 and f.status = 'pending' and f.reason = 'facility_closed'
	                   and f.amount_cents = p.amount_cents`, id); n != 1 {
		t.Error("want one pending facility_closed refund of the full charge")
	}
	if n := e.count(`select count(*) from reservations where public_id = $1 and refund_reason = 'facility_closed'`, id); n != 1 {
		t.Error("the reservation's refund_reason must match the refund (P13)")
	}
	if strings.Contains(e.logs.String(), "level=ERROR") {
		t.Errorf("an expected closure path logged an error:\n%s", e.logs)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestCreate_RefusesOverlappingClosure(t *testing.T) {
	e := newFeeEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	tok := e.token(d)
	end := rsvNow.Add(4 * time.Hour)
	testsupport.InsertClosure(t, e.db.App, e.lotID, rsvNow.Add(2*time.Hour), &end, d.UserID)
	r := &rsvEnv{lotEnv: e.lotEnv}

	inside := map[string]any{"lot_id": e.publicID, "vehicle_id": d.VehicleID.String(), "arrival_at": "2026-12-01T17:02:00Z"}
	wantError(t, e.serve(jsonReq(http.MethodPost, "/v1/reservations/quote", inside), tok), http.StatusConflict, "reservation.facility_closed")
	wantError(t, e.serve(jsonReq(http.MethodPost, "/v1/reservations", inside), tok), http.StatusConflict, "reservation.facility_closed")
	if n := e.count(`select count(*) from reservations`); n != 0 {
		t.Errorf("reservations = %d, want none", n)
	}

	code, body := r.post(tok, "/v1/reservations", r.createBody(d, "2026-12-01T19:02:00Z"))
	if code != http.StatusCreated {
		t.Fatalf("create after the closure = %d %v, want 201", code, body)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

// The deterministic half of the race: a create meeting a closure transaction
// that holds the lot row waits for it, then sees the committed closure (its
// overlap check is a statement after the lock) and is refused.
func TestCreate_WaitsForAClosureInProgress(t *testing.T) {
	e := newFeeEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	tok := e.token(d)
	req := jsonReq(http.MethodPost, "/v1/reservations",
		map[string]any{"lot_id": e.publicID, "vehicle_id": d.VehicleID.String(), "arrival_at": "2026-12-01T17:02:00Z"})

	tx, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(t.Context())) }()
	if _, err := dbgen.New(tx).LockLotForClosure(t.Context(), e.lotID); err != nil {
		t.Fatal(err)
	}

	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- e.serve(req, tok) }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var waiting int
		if err := e.db.Super.QueryRow(t.Context(), `select count(*) from pg_stat_activity
			where datname = current_database() and wait_event_type = 'Lock' and query like '%for share of l%'`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting == 1 {
			break
		}
		select {
		case rec := <-done:
			t.Fatalf("create did not wait for the closure's lot lock: %d %s", rec.Code, rec.Body)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("create never blocked on the lot row")
		}
		time.Sleep(5 * time.Millisecond)
	}
	end := at(18, 0)
	testsupport.InsertClosure(t, tx, e.lotID, at(16, 0), &end, d.UserID)
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	wantError(t, <-done, http.StatusConflict, "reservation.facility_closed")
}

// Review Focus 2: a booking racing a closure either commits first and is
// cancelled by it, or meets the closure and is refused. Never a live
// reservation inside a live closure, never a deadlock or a 500.
func TestCreate_RacesClosure(t *testing.T) {
	e := newFeeEnv(t)
	c := newCloser(e)
	drivers := testsupport.SeedDrivers(t, e.db, 20)
	base := at(16, 0)
	created, refused := 0, 0
	for i, d := range drivers {
		tok := e.token(d)
		start := base.Add(time.Duration(i) * time.Hour)
		end := start.Add(30 * time.Minute)
		arrival := start.Add(17 * time.Minute).Format(time.RFC3339) // window overlaps [start, end)
		req := jsonReq(http.MethodPost, "/v1/reservations",
			map[string]any{"lot_id": e.publicID, "vehicle_id": d.VehicleID.String(), "arrival_at": arrival})

		var (
			wg      sync.WaitGroup
			ready   = make(chan struct{})
			rec     *httptest.ResponseRecorder
			closeEr error
		)
		wg.Go(func() { <-ready; rec = e.serve(req, tok) })
		wg.Go(func() {
			<-ready
			// The stagger sweeps the closure's start across the create's run.
			time.Sleep(time.Duration(i) * time.Millisecond)
			_, _, closeEr = c.close(t.Context(), start, &end)
		})
		close(ready)
		wg.Wait()

		if closeEr != nil {
			t.Fatalf("round %d: closure tx: %v", i, closeEr)
		}
		switch body := decodeBody(t, rec); {
		case rec.Code == http.StatusCreated:
			created++
		case rec.Code == http.StatusConflict && errCode(body) == "reservation.facility_closed":
			refused++
		default:
			t.Fatalf("round %d: create = %d %v, want 201 or 409 reservation.facility_closed", i, rec.Code, body)
		}
	}
	t.Logf("created then cancelled: %d, refused: %d", created, refused)
	if n := e.count(`select count(*) from reservations r join lot_closures c
	                 on c.lot_id = r.lot_id and c.cancelled_at is null and c.period && r.hold_window
	                 where r.status in ('pending_payment', 'confirmed')`); n != 0 {
		t.Errorf("%d live reservations overlap a live closure", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}
