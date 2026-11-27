package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/ops"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
	paymentspg "github.com/XYZLZ/MyPark/apps/server/internal/features/payments/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/simulator"
)

// driftSeed is the pinned sensor_drift seed (N18, F8). A probe ran driftScenario for seeds 1..50: seeds 1..14
// lose the gap within minutes of m0, 15 is the first that holds both episodes. Seed 15: m0 is 14:15Z (15 fake
// minutes in), the first alert opens at m0+10, the resolve follows the m0+12 run, the second drift_since is
// m0+13 and the second alert opens at m0+23 (a 24-minute episode that spans the resolve).
const driftSeed uint64 = 15

// minuteClock is the reconciler's clock: the test moves it one fake minute at
// a time, independent of where the engine last stepped.
type minuteClock struct{ now time.Time }

func (c *minuteClock) Now() time.Time { return c.now }

// driftScenario runs the sensor_drift scenario with the seed, calls the
// reconciler once per fake minute and checks the alert rules (M4-20): none
// before the drift has lasted ten minutes, one at ten, still one afterwards,
// and after a resolve a fresh ten-minute wait before the next one. It returns
// a description of the first rule that failed, or "" when all held.
func driftScenario(t *testing.T, seed uint64) string {
	t.Helper()
	start := time.Date(2026, 11, 20, 14, 0, 0, 0, time.UTC) // Friday 10:00 local
	r := newScenarioRig(t, start)
	clk := &minuteClock{now: start}
	rec := ops.NewReconciler(r.d.pool, clk, slog.New(slog.DiscardHandler))
	r.start(simulator.ScenarioSensorDrift, seed)

	count := func(q string, args ...any) int {
		var n int
		if err := r.db.App.QueryRow(t.Context(), q, args...).Scan(&n); err != nil {
			t.Fatalf("count: %v", err)
		}
		return n
	}
	driftSince := func() *time.Time {
		var s *time.Time
		err := r.db.App.QueryRow(t.Context(),
			`select drift_since from reconciliation_state where lot_id = $1`, r.lotID).Scan(&s)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			t.Fatalf("drift_since: %v", err)
		}
		return s
	}
	open := func() int {
		return count(`select count(*) from reconciliation_alerts where kind = 'sensor_drift' and lot_id = $1 and resolved_at is null`, r.lotID)
	}
	total := func() int {
		return count(`select count(*) from reconciliation_alerts where kind = 'sensor_drift' and lot_id = $1`, r.lotID)
	}
	alertSince := func() string {
		var s string
		if err := r.db.App.QueryRow(t.Context(),
			`select details->>'since' from reconciliation_alerts where kind = 'sensor_drift' and lot_id = $1 and resolved_at is null`, r.lotID).Scan(&s); err != nil {
			return "<" + err.Error() + ">"
		}
		return s
	}
	step := func() time.Time {
		clk.now = clk.now.Add(time.Minute)
		r.pace.runTo(t, clk.now)
		if err := rec.Run(t.Context()); err != nil {
			t.Fatalf("reconcile at %s: %v", clk.now, err)
		}
		return clk.now
	}
	stamp := func(at time.Time) string { return at.UTC().Format(time.RFC3339) }

	const horizon = 90 // virtual minutes
	var m0 time.Time
	for i := 0; i < horizon && m0.IsZero(); i++ {
		step()
		if s := driftSince(); s != nil {
			m0 = *s
		}
	}
	if m0.IsZero() {
		return "the drift never started within the horizon"
	}

	// First half: the drift must hold, with no alert until ten minutes.
	for k := 1; k <= 12; k++ {
		now := step()
		if got := driftSince(); got == nil || !got.Equal(m0) {
			return fmt.Sprintf("m0+%d: the drift ended or moved (drift_since %v, m0 %s)", k, got, stamp(m0))
		}
		if k < 10 {
			if n := total(); n != 0 {
				return fmt.Sprintf("m0+%d (%s): %d sensor_drift alerts, want 0", k, stamp(now), n)
			}
			continue
		}
		if n, all := open(), total(); n != 1 || all != 1 {
			return fmt.Sprintf("m0+%d (%s): %d open and %d total, want exactly one", k, stamp(now), n, all)
		}
		if k == 10 {
			if s := alertSince(); s != stamp(m0) {
				return fmt.Sprintf("alert details.since = %s, want m0 %s", s, stamp(m0))
			}
		}
	}

	// Resolve through the endpoint: drift_since clears, and the next alert
	// waits for a new ten-minute run of drift.
	var alertID string
	if err := r.db.App.QueryRow(t.Context(),
		`select public_id::text from reconciliation_alerts where kind = 'sensor_drift' and lot_id = $1 and resolved_at is null`, r.lotID).Scan(&alertID); err != nil {
		t.Fatalf("find the alert: %v", err)
	}
	// Minted now: a token minted at the start would have expired.
	admin := r.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	resolved := r.serve(jsonReq(http.MethodPost, "/v1/admin/reconciliation/"+alertID+"/resolve", map[string]any{"note": monitoringNote}), admin.token)
	if resolved.Code != http.StatusOK {
		t.Fatalf("resolve = %d %s, want 200", resolved.Code, resolved.Body)
	}
	if got := driftSince(); got != nil {
		return fmt.Sprintf("after the resolve drift_since = %v, want null", got)
	}
	if open() != 0 {
		return "the alert is still open after the resolve"
	}

	var since2 *time.Time
	for k := 13; k <= 40; k++ {
		now := step()
		if since2 == nil {
			if since2 = driftSince(); since2 == nil {
				return fmt.Sprintf("m0+%d: the drift ended before it started again", k)
			}
			if n := total(); n != 1 {
				return fmt.Sprintf("m0+%d: %d alerts in total, want the first one only", k, n)
			}
			continue
		}
		if got := driftSince(); got == nil || !got.Equal(*since2) {
			return fmt.Sprintf("m0+%d: the second drift ended or moved (%v)", k, got)
		}
		held := now.Sub(*since2)
		if held < ops.DriftHold {
			if n := total(); n != 1 {
				return fmt.Sprintf("m0+%d (held %s): %d alerts in total, want 1", k, held, n)
			}
			continue
		}
		if n, all := open(), total(); n != 1 || all != 2 {
			return fmt.Sprintf("m0+%d (held %s): %d open and %d total, want one new alert", k, held, n, all)
		}
		if s := alertSince(); s != stamp(*since2) {
			return fmt.Sprintf("second alert details.since = %s, want %s", s, stamp(*since2))
		}
		t.Logf("sensor_drift seed %d: m0 %s, resolved after m0+12, second drift_since %s, second alert at %s", seed, stamp(m0), stamp(*since2), stamp(now))
		return ""
	}
	return "the second alert never opened"
}

// TestScenario_SensorDriftOpensOneAlert: the sensor_drift scenario makes the
// sensors disagree with the stay counter; the reconciler opens one alert after
// ten minutes, never a second for the same episode, and a new one only after
// the admin resolves it and the drift lasts ten more minutes (M4 exit criterion).
//
// driftSeed documents how the seed was pinned.
func TestScenario_SensorDriftOpensOneAlert(t *testing.T) {
	if msg := driftScenario(t, driftSeed); msg != "" {
		t.Fatal(msg)
	}
}

// TestScenario_LateChargeSettledByRefund: the duplicate_charge case. Payment A
// is marked not_submitted, the driver pays again (B) and the reservation
// confirms, then the stalled charge of A lands and raises the alert. The admin
// refunds A from the alert; the refund processor returns the money, and the
// state of A, B and the reservation does not move.
func TestScenario_LateChargeSettledByRefund(t *testing.T) {
	e := newMonitoringEnv(t)
	f := e.pendingAttempt(arrival1502) // attempt A
	e.markNotSubmitted()
	var keyA, publicA string
	if err := e.db.App.QueryRow(t.Context(),
		`select idempotency_key, public_id::text from payments where id = $1`, f.paymentID).Scan(&keyA, &publicA); err != nil {
		t.Fatal(err)
	}
	var userID int64
	if err := e.db.App.QueryRow(t.Context(), `select user_id from reservations where id = $1`, f.rsvRow).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	var paymentB int64
	if err := database.NewTxRunner(e.db.App).InTx(t.Context(), func(ctx context.Context) error {
		a, _, err := paymentspg.NewRepo(e.db.App).StartAttempt(ctx, payments.AttemptInput{
			ReservationID: f.rsvRow, UserID: userID, AmountCents: 15000, ClientKey: "key-apply-0002",
			Fingerprint: make([]byte, 32), Brand: "visa", Last4: "4242", Now: e.clk.Now(),
		})
		paymentB = a.ID
		return err
	}); err != nil {
		t.Fatalf("second attempt: %v", err)
	}
	if err := f.svc.Apply(t.Context(), paymentB, succeeded); err != nil {
		t.Fatal(err)
	}
	res, err := e.gw.inner.Charge(t.Context(), payments.ChargeRequest{
		IdempotencyKey: keyA, AmountCents: 15000,
		Card: &payments.Card{Number: "4242424242424242", ExpMonth: 12, ExpYear: 2030, CVC: "123"},
	})
	if err != nil || res.Outcome != payments.ChargeSucceeded {
		t.Fatalf("late charge = %+v, %v", res, err)
	}
	if err := f.svc.Apply(t.Context(), f.paymentID, res); !errors.Is(err, payments.ErrSuccessAfterFinal) {
		t.Fatalf("apply of the late charge = %v, want ErrSuccessAfterFinal", err)
	}

	// The alert the flow raised.
	var alert string
	if err := e.db.App.QueryRow(t.Context(),
		`select public_id::text from reconciliation_alerts
		 where kind = 'refund_failed' and details->>'reason' = 'duplicate_charge' and details->>'payment_id' = $1 and resolved_at is null`,
		publicA).Scan(&alert); err != nil {
		t.Fatalf("want one open duplicate_charge alert naming payment A: %v", err)
	}
	code, body := e.call(http.MethodGet, "/v1/admin/reconciliation/"+alert, nil)
	if code != http.StatusOK || field(body, "data.refund.eligible") != true || field(body, "data.refund.payment_id") != publicA {
		t.Fatalf("alert detail = %d %v, want an eligible refund of %s", code, body, publicA)
	}

	code, body = e.call(http.MethodPost, "/v1/admin/payments/"+publicA+"/refund",
		map[string]any{"reason": refundNote, "alert_id": alert})
	if code != http.StatusOK || field(body, "data.refund.status") != "pending" || field(body, "data.refund.amount_cents") != 15000.0 {
		t.Fatalf("refund = %d %v, want 200 with a pending 15000 refund", code, body)
	}
	if code, body = e.call(http.MethodGet, "/v1/admin/reconciliation/"+alert, nil); code != http.StatusOK || field(body, "data.state") != "resolved" {
		t.Fatalf("alert after the refund = %d %v, want resolved", code, body)
	}

	if n, err := e.processor(e.simGateway(&refundGateway{})).Run(t.Context(), e.clk.Now()); err != nil || n != 1 {
		t.Fatalf("refund processor = %d, %v; want 1 settled", n, err)
	}
	if c := e.count(`select count(*) from refunds where payment_id = $1 and status = 'succeeded' and amount_cents = 15000`, f.paymentID); c != 1 {
		t.Errorf("succeeded refunds of A = %d, want 1", c)
	}
	if c := e.count(`select count(*) from payments where id = $1 and status = 'failed' and failure_code = 'not_submitted'`, f.paymentID); c != 1 {
		t.Error("payment A must stay failed/not_submitted")
	}
	if c := e.count(`select count(*) from sim_gateway_charges where provider_ref = $1 and refunded_at is not null and refund_provider_ref is not null`, res.ProviderRef); c != 1 {
		t.Error("want the charge of A refunded once at the gateway")
	}
	if c := e.count(`select count(*) from payments where id = $1 and status = 'succeeded'`, paymentB); c != 1 {
		t.Error("payment B must stay succeeded")
	}
	if c := e.count(`select count(*) from refunds`); c != 1 {
		t.Errorf("refunds = %d, want only the one of A", c)
	}
	if got := e.status(f.rsvID); got != "confirmed" {
		t.Errorf("reservation = %s, want confirmed", got)
	}
	if c := e.count(`select count(*) from outbox_messages o join refunds r on o.dedupe_key = 'refund_succeeded:' || r.public_id
	                 where o.template = 'refund_succeeded'`); c != 1 {
		t.Errorf("refund_succeeded emails = %d, want 1", c)
	}

	// Revenue of the day counts the fee of B only: the refunded charge of A never counted.
	code, body = e.call(http.MethodGet, "/v1/admin/analytics/revenue?from=2026-12-01&to=2026-12-01", nil)
	if code != http.StatusOK || field(body, "data.total_net_cents") != 15000.0 {
		t.Errorf("revenue = %d %v, want total_net_cents 15000", code, body)
	}
}
