package monitoring

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/alerts"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/ops"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// admin returns an admin principal backed by a real user row (resolved_by and
// the audit actor reference users).
func (f fixture) admin(t *testing.T) authz.Principal {
	t.Helper()
	return authz.Principal{UserID: testsupport.SeedDrivers(t, f.db, 1)[0].UserID, Role: authz.RoleAdmin}
}

func (f fixture) refundAlert(t *testing.T) uuid.UUID {
	t.Helper()
	return f.alert(t, f.lotID, alerts.KindRefundFailed, map[string]string{
		"reason": "duplicate_charge", "payment_id": uuid.NewString()}, testNow.Add(-time.Hour))
}

func (f fixture) auditRows(t *testing.T) int {
	t.Helper()
	var n int
	if err := f.db.Super.QueryRow(t.Context(), `select count(*) from audit_log where action = 'alert.resolved'`).Scan(&n); err != nil {
		t.Fatalf("count audit: %v", err)
	}
	return n
}

func wantCode(t *testing.T, err error, want errcodes.Code) *apperr.Error {
	t.Helper()
	var ae *apperr.Error
	if !errors.As(err, &ae) || ae.Code != want {
		t.Fatalf("err = %v, want code %s", err, want)
	}
	return ae
}

func TestResolve_WritesNoteAndAudit(t *testing.T) {
	f := newFixture(t)
	adm := f.admin(t)
	id := f.refundAlert(t)

	got, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, "  Refunded by hand at the bank  ")
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if got.State != "resolved" || got.ResolvedAt == nil || !got.ResolvedAt.Equal(testNow) ||
		got.ResolutionNote == nil || *got.ResolutionNote != "Refunded by hand at the bank" ||
		got.ResolvedBy == nil || got.Automatic {
		t.Fatalf("detail = %+v", got)
	}

	var by *int64
	var note *string
	var at time.Time
	if err := f.db.Super.QueryRow(t.Context(),
		`select resolved_by, resolution_note, resolved_at from reconciliation_alerts where public_id = $1`, id).Scan(&by, &note, &at); err != nil {
		t.Fatal(err)
	}
	if by == nil || *by != adm.UserID || note == nil || *note != "Refunded by hand at the bank" || !at.Equal(testNow) {
		t.Errorf("row = %v %v %v", by, note, at)
	}

	var entityType, entityID, reason string
	var actor int64
	var before, after []byte
	if err := f.db.Super.QueryRow(t.Context(),
		`select entity_type, entity_id, actor_user_id, before, after, reason from audit_log where action = 'alert.resolved'`).
		Scan(&entityType, &entityID, &actor, &before, &after, &reason); err != nil {
		t.Fatalf("audit row: %v", err)
	}
	if entityType != "reconciliation_alert" || entityID != id.String() || actor != adm.UserID || reason != "Refunded by hand at the bank" {
		t.Errorf("audit = %s %s %d %q", entityType, entityID, actor, reason)
	}
	var b, a map[string]string
	_ = json.Unmarshal(before, &b)
	_ = json.Unmarshal(after, &a)
	if b["state"] != "open" || len(b) != 1 || a["state"] != "resolved" || a["kind"] != "refund_failed" || a["reason"] != "duplicate_charge" || len(a) != 3 {
		t.Errorf("before %v after %v", b, a)
	}
	if n := f.auditRows(t); n != 1 {
		t.Errorf("audit rows = %d", n)
	}
}

func TestResolve_NoteRules(t *testing.T) {
	f := newFixture(t)
	adm := f.admin(t)
	id := f.refundAlert(t)
	for _, note := range []string{"  ab ", "", strings.Repeat("é", 501)} {
		_, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, note)
		ae := wantCode(t, err, errcodes.AdminReasonRequired)
		if ae.Details["min"] != 3 || ae.Details["max"] != 500 {
			t.Errorf("details = %v", ae.Details)
		}
	}
	var open int
	if err := f.db.Super.QueryRow(t.Context(), `select count(*) from reconciliation_alerts where resolved_at is null`).Scan(&open); err != nil || open != 1 {
		t.Errorf("open = %d, %v", open, err)
	}
	if n := f.auditRows(t); n != 0 {
		t.Errorf("audit rows = %d", n)
	}
	// 500 runes is allowed.
	if _, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, strings.Repeat("é", 500)); err != nil {
		t.Errorf("500 runes: %v", err)
	}
}

func TestResolve_AlreadyResolved(t *testing.T) {
	f := newFixture(t)
	adm := f.admin(t)
	id := f.refundAlert(t)
	if _, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, "first note"); err != nil {
		t.Fatal(err)
	}
	_, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, "second note")
	ae := wantCode(t, err, errcodes.AlertAlreadyResolved)
	if got, _ := ae.Details["resolved_at"].(string); got != testNow.Format(time.RFC3339) {
		t.Errorf("details = %v", ae.Details)
	}
	if n := f.auditRows(t); n != 1 {
		t.Errorf("audit rows = %d", n)
	}
}

func TestResolve_ConcurrentOnlyOneWins(t *testing.T) {
	f := newFixture(t)
	adm := f.admin(t)
	id := f.refundAlert(t)
	errs := make([]error, 2)
	var wg sync.WaitGroup
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, errs[i] = f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, "concurrent note")
		}()
	}
	wg.Wait()
	ok, conflict := 0, 0
	for _, err := range errs {
		var ae *apperr.Error
		switch {
		case err == nil:
			ok++
		case errors.As(err, &ae) && ae.Code == errcodes.AlertAlreadyResolved:
			conflict++
		default:
			t.Errorf("unexpected error: %v", err)
		}
	}
	if ok != 1 || conflict != 1 {
		t.Errorf("ok = %d, conflict = %d", ok, conflict)
	}
	if n := f.auditRows(t); n != 1 {
		t.Errorf("audit rows = %d", n)
	}
}

func (f fixture) driftSince(t *testing.T) *time.Time {
	t.Helper()
	var since *time.Time
	if err := f.db.Super.QueryRow(t.Context(),
		`select drift_since from reconciliation_state where lot_id = $1`, f.lotID).Scan(&since); err != nil {
		t.Fatalf("drift_since: %v", err)
	}
	return since
}

func (f fixture) setDriftSince(t *testing.T, at time.Time) {
	t.Helper()
	if _, err := f.db.Super.Exec(t.Context(),
		`insert into reconciliation_state (lot_id, drift_since) values ($1, $2)
		 on conflict (lot_id) do update set drift_since = excluded.drift_since`, f.lotID, at); err != nil {
		t.Fatalf("set drift_since: %v", err)
	}
}

func TestResolve_DriftClearsStateFirst(t *testing.T) {
	f := newFixture(t)
	adm := f.admin(t)
	f.setDriftSince(t, testNow.Add(-15*time.Minute))
	id := f.alert(t, f.lotID, alerts.KindSensorDrift, map[string]string{"occupied": "4", "sensor_occupied": "0"}, testNow.Add(-5*time.Minute))

	if _, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, "Sensors recalibrated"); err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if got := f.driftSince(t); got != nil {
		t.Errorf("drift_since = %v, want null", got)
	}

	// An already-resolved drift alert: 409, and the state clear rolls back.
	f.setDriftSince(t, testNow.Add(-3*time.Minute))
	_, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, "Again")
	_ = wantCode(t, err, errcodes.AlertAlreadyResolved)
	got := f.driftSince(t)
	if got == nil || !got.Equal(testNow.Add(-3*time.Minute)) {
		t.Errorf("drift_since after 409 = %v, want unchanged", got)
	}
}

func TestResolve_DriftRaceWithReconciler(t *testing.T) {
	f := newFixture(t)
	adm := f.admin(t)
	f.setDriftSince(t, testNow.Add(-15*time.Minute))
	id := f.alert(t, f.lotID, alerts.KindSensorDrift, nil, testNow.Add(-5*time.Minute))

	// A reconciler-like transaction holds the state row lock first.
	tx, err := f.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(t.Context(),
		`update reconciliation_state set drift_since = drift_since where lot_id = $1`, f.lotID); err != nil {
		t.Fatalf("hold state lock: %v", err)
	}

	done := make(chan error, 1)
	go func() {
		_, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, "Race with the job")
		done <- err
	}()

	// The resolve must be waiting on a lock (polled as superuser: the App role
	// cannot see other backends' wait events).
	deadline := time.Now().Add(5 * time.Second)
	for {
		var waiting int
		if err := f.db.Super.QueryRow(t.Context(),
			`select count(*) from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("resolve never waited on the state row lock")
		}
		time.Sleep(10 * time.Millisecond)
	}
	select {
	case err := <-done:
		t.Fatalf("resolve finished while the state lock was held: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("resolve after the lock was released: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("resolve did not finish after the lock was released")
	}
	if got := f.driftSince(t); got != nil {
		t.Errorf("drift_since = %v, want null", got)
	}
}

func TestResolve_DriftQuietPeriod(t *testing.T) {
	f := newFixture(t)
	adm := f.admin(t)
	if _, err := f.db.App.Exec(t.Context(), `update lot_occupancy set occupied = 4 where lot_id = $1`, f.lotID); err != nil {
		t.Fatal(err)
	}
	f.setDriftSince(t, testNow.Add(-15*time.Minute))
	id := f.alert(t, f.lotID, alerts.KindSensorDrift, map[string]string{"occupied": "4", "sensor_occupied": "0"}, testNow.Add(-5*time.Minute))
	if _, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, "Looked at the lot"); err != nil {
		t.Fatal(err)
	}

	clk := testsupport.NewFakeClock(testNow)
	rec := ops.NewReconciler(f.db.App, clk, slog.New(slog.NewTextHandler(io.Discard, nil)))
	open := func() int {
		var n int
		if err := f.db.Super.QueryRow(t.Context(),
			`select count(*) from reconciliation_alerts where lot_id = $1 and kind = 'sensor_drift' and resolved_at is null`, f.lotID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	for _, step := range []struct {
		at   time.Duration
		open int
	}{{1 * time.Minute, 0}, {10 * time.Minute, 0}, {11 * time.Minute, 1}} {
		clk.Set(testNow.Add(step.at))
		if err := rec.Run(t.Context()); err != nil {
			t.Fatalf("run at +%v: %v", step.at, err)
		}
		if got := open(); got != step.open {
			t.Fatalf("open drift alerts at +%v = %d, want %d", step.at, got, step.open)
		}
		if step.at == time.Minute {
			since := f.driftSince(t)
			if since == nil || !since.Equal(testNow.Add(time.Minute)) {
				t.Fatalf("drift_since at +1m = %v", since)
			}
		}
	}
}

func TestResolve_NotifiesAlertChanged(t *testing.T) {
	f := newFixture(t)
	adm := f.admin(t)
	id := f.refundAlert(t)
	conn, err := f.db.App.Acquire(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = conn.Exec(context.Background(), "unlisten *")
		conn.Release()
	})
	if _, err := conn.Exec(t.Context(), "listen alert_changed"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, id, "Notify test"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	n, err := conn.Conn().WaitForNotification(ctx)
	if err != nil {
		t.Fatalf("no alert_changed: %v", err)
	}
	if want := strconv.FormatInt(f.lotID, 10) + ":" + id.String(); n.Payload != want {
		t.Errorf("payload = %q, want %q", n.Payload, want)
	}
}

func TestResolve_NotFoundAndForbidden(t *testing.T) {
	f := newFixture(t)
	adm := f.admin(t)
	other := f.otherLot(t)
	foreign := f.alert(t, other, alerts.KindRefundFailed, nil, testNow)
	_, err := f.svc.ResolveAlert(t.Context(), adm, f.lotID, foreign, "Not mine")
	_ = wantCode(t, err, errcodes.AlertNotFound)
	_, err = f.svc.ResolveAlert(t.Context(), adm, f.lotID, uuid.New(), "Unknown")
	_ = wantCode(t, err, errcodes.AlertNotFound)

	own := f.refundAlert(t)
	_, err = f.svc.ResolveAlert(t.Context(), driverP, f.lotID, own, "A driver")
	_ = wantCode(t, err, errcodes.AuthForbidden)
}
