package database_test

import (
	"context"
	"errors"
	"io/fs"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const (
	sqlStateExclusionViolation = "23P01"

	// notifyWait bounds the wait for a notification that must arrive;
	// quietWait bounds the wait for one that must not.
	notifyWait = 5 * time.Second
	quietWait  = 400 * time.Millisecond
)

func TestMigration_SensorStateBackfill(t *testing.T) {
	pool := testsupport.NewEmptyDB(t)
	fsys, err := fs.Sub(database.MigrationsFS, "migrations")
	if err != nil {
		t.Fatalf("sub fs: %v", err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, stdlib.OpenDBFromPool(pool), fsys)
	if err != nil {
		t.Fatalf("provider: %v", err)
	}
	if _, err := provider.UpTo(t.Context(), 11); err != nil {
		t.Fatalf("migrate to 11: %v", err)
	}
	ctx := t.Context()
	var lotID int64
	if err := pool.QueryRow(ctx, `insert into lots (slug, name, address, capacity) values ('l', 'L', 'A', 10) returning id`).Scan(&lotID); err != nil {
		t.Fatalf("insert lot: %v", err)
	}
	for code, status := range map[string]string{"A1": "free", "A2": "occupied", "A3": "out_of_service"} {
		if _, err := pool.Exec(ctx, `insert into spaces (lot_id, code, status) values ($1, $2, $3)`, lotID, code, status); err != nil {
			t.Fatalf("insert space %s: %v", code, err)
		}
	}
	if _, err := provider.UpTo(ctx, 12); err != nil {
		t.Fatalf("migrate to 12: %v", err)
	}
	rows, err := pool.Query(ctx, `select code, sensor_state from spaces order by code`)
	if err != nil {
		t.Fatalf("query: %v", err)
	}
	defer rows.Close()
	got := map[string]*string{}
	for rows.Next() {
		var code string
		var state *string
		if err := rows.Scan(&code, &state); err != nil {
			t.Fatalf("scan: %v", err)
		}
		got[code] = state
	}
	for code, want := range map[string]string{"A1": "free", "A2": "occupied"} {
		if got[code] == nil || *got[code] != want {
			t.Errorf("sensor_state of %s = %v, want %s", code, got[code], want)
		}
	}
	if got["A3"] != nil {
		t.Errorf("sensor_state of out_of_service space = %q, want NULL", *got["A3"])
	}
}

func TestLotClosures_NoOverlap(t *testing.T) {
	f := newM3Fixture(t)
	day := func(d int) string {
		return time.Date(2027, 2, d, 12, 0, 0, 0, time.UTC).Format(time.RFC3339)
	}
	insert := func(from, to string) (string, string) {
		_, err := f.pool.Exec(t.Context(), `insert into lot_closures (lot_id, period, reason, created_by)
			values ($1, tstzrange($2::timestamptz, $3::timestamptz, '[)'), 'maintenance', $4)`, f.lotID, from, to, f.userID)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) {
			return pgErr.Code, pgErr.ConstraintName
		}
		if err != nil {
			t.Fatalf("insert closure: %v", err)
		}
		return "", ""
	}
	if code, _ := insert(day(1), day(3)); code != "" {
		t.Fatalf("first closure: SQLSTATE %s", code)
	}
	code, name := insert(day(2), day(4))
	if code != sqlStateExclusionViolation || name != "lot_closures_no_overlap" {
		t.Errorf("overlapping closure: %s %q, want %s lot_closures_no_overlap", code, name, sqlStateExclusionViolation)
	}
	// [a,b) and [b,c) do not overlap.
	if code, _ := insert(day(3), day(5)); code != "" {
		t.Errorf("adjacent closure: SQLSTATE %s, want none", code)
	}
	// A cancelled closure no longer blocks.
	if _, err := f.pool.Exec(t.Context(), `update lot_closures set cancelled_at = $1, cancelled_by = $2
		where lower(period) = $3::timestamptz`, time.Now(), f.userID, day(1)); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if code, _ := insert(day(1), day(2)); code != "" {
		t.Errorf("closure over a cancelled one: SQLSTATE %s, want none", code)
	}
	// cancelled_at and cancelled_by go together.
	if got := execCode(t, f.pool, `update lot_closures set cancelled_at = $1 where cancelled_at is null`, time.Now()); got != sqlStateCheckViolation {
		t.Errorf("cancelled_at without cancelled_by: SQLSTATE %q, want %s", got, sqlStateCheckViolation)
	}
}

func TestAlerts_KindsAndOpenUniques(t *testing.T) {
	f := newM3Fixture(t)
	insert := func(kind, details string) string {
		_, err := f.pool.Exec(t.Context(), `insert into reconciliation_alerts (lot_id, kind, details, opened_at)
			values ($1, $2, $3::jsonb, $4)`, f.lotID, kind, details, time.Now())
		return sqlStateOf(t, err)
	}
	resolve := func(kind string) {
		t.Helper()
		if _, err := f.pool.Exec(t.Context(), `update reconciliation_alerts set resolved_at = $1 where kind = $2`, time.Now(), kind); err != nil {
			t.Fatalf("resolve %s: %v", kind, err)
		}
	}

	if got := insert("bogus", `{}`); got != sqlStateCheckViolation {
		t.Errorf("unknown kind: SQLSTATE %q, want %s", got, sqlStateCheckViolation)
	}
	if got := insert("sensor_drift", `{}`); got != "" {
		t.Fatalf("sensor_drift: SQLSTATE %s", got)
	}
	if got := insert("sensor_drift", `{}`); got != sqlStateUniqueViolation {
		t.Errorf("second open sensor_drift: SQLSTATE %q, want %s", got, sqlStateUniqueViolation)
	}
	resolve("sensor_drift")
	if got := insert("sensor_drift", `{}`); got != "" {
		t.Errorf("sensor_drift after resolving: SQLSTATE %q, want none", got)
	}

	if got := insert("stay_overrun", `{"stay_id":"s1"}`); got != "" {
		t.Fatalf("stay_overrun: SQLSTATE %s", got)
	}
	if got := insert("stay_overrun", `{"stay_id":"s2"}`); got != "" {
		t.Errorf("stay_overrun for another stay: SQLSTATE %q, want none", got)
	}
	if got := insert("stay_overrun", `{"stay_id":"s1"}`); got != sqlStateUniqueViolation {
		t.Errorf("second open stay_overrun for one stay: SQLSTATE %q, want %s", got, sqlStateUniqueViolation)
	}
	resolve("stay_overrun")
	if got := insert("stay_overrun", `{"stay_id":"s1"}`); got != "" {
		t.Errorf("stay_overrun after resolving: SQLSTATE %q, want none", got)
	}
}

// listen returns a connection subscribed to channel, separate from the pool
// connection that writes.
func listen(t *testing.T, f *m3Fixture, channel string) func(wait time.Duration) (string, bool) {
	t.Helper()
	conn, err := f.pool.Acquire(t.Context())
	if err != nil {
		t.Fatalf("acquire: %v", err)
	}
	t.Cleanup(func() {
		// UNLISTEN so the connection returns to the pool clean.
		_, _ = conn.Exec(t.Context(), "unlisten *")
		conn.Release()
	})
	if _, err := conn.Exec(t.Context(), "listen "+channel); err != nil {
		t.Fatalf("listen: %v", err)
	}
	return func(wait time.Duration) (string, bool) {
		ctx, cancel := context.WithTimeout(t.Context(), wait)
		defer cancel()
		n, err := conn.Conn().WaitForNotification(ctx)
		if err != nil {
			return "", false
		}
		return n.Payload, true
	}
}

func TestTrigger_ReservationChanged(t *testing.T) {
	f := newM3Fixture(t)
	next := listen(t, f, "reservation_changed")

	id := f.reservation(t, f.newRsv("pending_payment"))
	var publicID string
	if err := f.pool.QueryRow(t.Context(), "select public_id::text from reservations where id = $1", id).Scan(&publicID); err != nil {
		t.Fatalf("public id: %v", err)
	}
	want := strconv.FormatInt(f.lotID, 10) + ":" + publicID + ":pending_payment"
	if got, ok := next(notifyWait); !ok || got != want {
		t.Fatalf("insert notification = %q, %v; want %q", got, ok, want)
	}

	if _, err := f.pool.Exec(t.Context(), `update reservations set status = 'cancelled', cancelled_at = $2,
		cancelled_by = 'driver' where id = $1`, id, rsvArrival.Add(-time.Hour)); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	want = strconv.FormatInt(f.lotID, 10) + ":" + publicID + ":cancelled"
	if got, ok := next(notifyWait); !ok || got != want {
		t.Fatalf("status notification = %q, %v; want %q", got, ok, want)
	}
	if got, ok := next(quietWait); ok {
		t.Errorf("extra notification %q after one status change", got)
	}

	if _, err := f.pool.Exec(t.Context(), `update reservations set updated_at = $2 where id = $1`, id, rsvArrival); err != nil {
		t.Fatalf("touch: %v", err)
	}
	if got, ok := next(quietWait); ok {
		t.Errorf("notification %q for an updated_at-only change", got)
	}
}

func TestTrigger_AlertChanged(t *testing.T) {
	f := newM3Fixture(t)
	next := listen(t, f, "alert_changed")

	var publicID string
	if err := f.pool.QueryRow(t.Context(), `insert into reconciliation_alerts (lot_id, kind, details, opened_at)
		values ($1, 'sensor_drift', '{}', $2) returning public_id::text`, f.lotID, time.Now()).Scan(&publicID); err != nil {
		t.Fatalf("insert alert: %v", err)
	}
	want := strconv.FormatInt(f.lotID, 10) + ":" + publicID
	if got, ok := next(notifyWait); !ok || got != want {
		t.Fatalf("insert notification = %q, %v; want %q", got, ok, want)
	}
	if got, ok := next(quietWait); ok {
		t.Errorf("extra notification %q after an insert", got)
	}

	if _, err := f.pool.Exec(t.Context(), `update reconciliation_alerts set resolved_at = $1 where public_id::text = $2`, time.Now(), publicID); err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if got, ok := next(notifyWait); !ok || got != want {
		t.Fatalf("resolve notification = %q, %v; want %q", got, ok, want)
	}
	if got, ok := next(quietWait); ok {
		t.Errorf("extra notification %q after one resolve", got)
	}
}
