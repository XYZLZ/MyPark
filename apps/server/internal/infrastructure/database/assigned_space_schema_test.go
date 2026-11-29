package database_test

import (
	"errors"
	"io/fs"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// migrateTo14 returns a provider and a pool migrated to version 14 (just
// before the assigned space migration).
func migrateTo14(t *testing.T) (*goose.Provider, *pgxpool.Pool) {
	t.Helper()
	pool := testsupport.NewEmptyDB(t)
	fsys, err := fs.Sub(database.MigrationsFS, "migrations")
	if err != nil {
		t.Fatalf("sub fs: %v", err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, stdlib.OpenDBFromPool(pool), fsys)
	if err != nil {
		t.Fatalf("provider: %v", err)
	}
	if _, err := provider.UpTo(t.Context(), 14); err != nil {
		t.Fatalf("migrate to 14: %v", err)
	}
	return provider, pool
}

// spaceRsv inserts a reservation with its own driver and the given space,
// window and status. waitingSince may be nil.
func (f *m3Fixture) spaceRsv(t *testing.T, status, window string, spaceID, waitingSince any) (string, string) {
	t.Helper()
	userID, vehicleID := f.driver(t)
	r := f.newRsv(status)
	var nonce any
	if r.qrNonce != nil {
		nonce = r.qrNonce
	}
	_, err := f.pool.Exec(t.Context(), `insert into reservations (user_id, vehicle_id, lot_id, arrival_at, hold_window,
		status, fee_cents, tariff_version_id, policy_version_id, qr_nonce, payment_due_at, updated_at,
		confirmed_at, cancelled_at, cancelled_by, checked_in_at, expired_at, space_id, space_waiting_since)
		values ($1, $2, $3, lower($5::tstzrange) + interval '10 minutes', $5::tstzrange, $6, 15000, $7, $8, $9, $4, $4, $10, $11, $12, $13, $14, $15, $16)`,
		userID, vehicleID, f.lotID, rsvArrival, window, status, f.tariffID, f.policyID, nonce,
		r.confirmedAt, r.cancelledAt, r.cancelledBy, r.checkedInAt, r.expiredAt, spaceID, waitingSince)
	return pgCodeAndConstraint(t, err)
}

func (f *m3Fixture) firstSpace(t *testing.T) int64 {
	t.Helper()
	var id int64
	if err := f.pool.QueryRow(t.Context(), `select id from spaces where lot_id = $1 order by id limit 1`, f.lotID).Scan(&id); err != nil {
		t.Fatalf("first space: %v", err)
	}
	return id
}

func TestMigration_AssignedSpaceColumns(t *testing.T) {
	provider, pool := migrateTo14(t)
	ctx := t.Context()
	var lotID, userID, vehicleID, tariffID, policyID, resID int64
	for _, step := range []struct {
		dst  *int64
		sql  string
		args []any
	}{
		{&lotID, `insert into lots (slug, name, address, capacity) values ('l', 'L', 'A', 1) returning id`, nil},
		{&userID, `insert into users (email, first_name, last_name) values ('a@x.do', 'Ana', 'P') returning id`, nil},
		{&vehicleID, `insert into vehicles (user_id, plate_normalized, plate_display, make, model, color)
			values ($1, 'A1001', 'A1001', 'Kia', 'Rio', 'Rojo') returning id`, []any{&userID}},
		{&tariffID, `insert into tariff_versions (lot_id, effective_from, first_hour_cents, additional_hour_cents,
			exit_grace_min, post_payment_exit_min, daily_cap_cents, lost_ticket_cents, reservation_fee_cents)
			values ($1, now(), 100, 100, 15, 15, 1000, 500, 150) returning id`, []any{&lotID}},
		{&policyID, `insert into policy_versions (lot_id, effective_from, max_reservable_pct, booking_horizon_days,
			arrival_grace_min, early_arrival_min, payment_timeout_min, max_active_per_user, slot_min,
			noshow_block_threshold, noshow_window_days, noshow_block_days)
			values ($1, now(), 20, 7, 20, 15, 10, 1, 5, 3, 30, 7) returning id`, []any{&lotID}},
		{&resID, `insert into reservations (user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents,
			tariff_version_id, policy_version_id, qr_nonce, payment_due_at, updated_at, confirmed_at)
			values ($1, $2, $3, $4, $5::tstzrange, 'confirmed', 150, $6, $7, $8, $4, $4, $4) returning id`,
			[]any{&userID, &vehicleID, &lotID, rsvArrival, rsvWindow, &tariffID, &policyID, make([]byte, 16)}},
	} {
		args := make([]any, len(step.args))
		for i, a := range step.args {
			if p, ok := a.(*int64); ok {
				a = *p
			}
			args[i] = a
		}
		if err := pool.QueryRow(ctx, step.sql, args...).Scan(step.dst); err != nil {
			t.Fatalf("insert at v14: %v", err)
		}
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("migrate up: %v", err)
	}
	var accessible bool
	var spaceID, assignedAt, waitingSince any
	if err := pool.QueryRow(ctx, `select accessible_requested, space_id, space_assigned_at, space_waiting_since
		from reservations where id = $1`, resID).Scan(&accessible, &spaceID, &assignedAt, &waitingSince); err != nil {
		t.Fatalf("read migrated reservation: %v", err)
	}
	if accessible || spaceID != nil || assignedAt != nil || waitingSince != nil {
		t.Errorf("migrated row = %v %v %v %v, want false and nulls", accessible, spaceID, assignedAt, waitingSince)
	}
	var cols int
	if err := pool.QueryRow(ctx, `select count(*) from information_schema.columns where table_name = 'reservations'
		and column_name in ('space_id', 'accessible_requested', 'space_assigned_at', 'space_waiting_since')`).Scan(&cols); err != nil || cols != 4 {
		t.Fatalf("new columns = %d (err %v), want 4", cols, err)
	}
}

func TestAssignedSpace_OldStyleInsertDefaults(t *testing.T) {
	f := newM3Fixture(t)
	id := f.reservation(t, f.newRsv("confirmed"))
	var accessible bool
	var spaceID, assignedAt, waitingSince any
	if err := f.pool.QueryRow(t.Context(), `select accessible_requested, space_id, space_assigned_at, space_waiting_since
		from reservations where id = $1`, id).Scan(&accessible, &spaceID, &assignedAt, &waitingSince); err != nil {
		t.Fatalf("read: %v", err)
	}
	if accessible || spaceID != nil || assignedAt != nil || waitingSince != nil {
		t.Errorf("defaults = %v %v %v %v, want false and nulls", accessible, spaceID, assignedAt, waitingSince)
	}
}

func TestAssignedSpace_ExclusionConstraint(t *testing.T) {
	f := newM3Fixture(t)
	sp := f.firstSpace(t)
	const (
		w1 = "[2027-01-10T13:45:00Z,2027-01-10T14:20:00Z)"
		w2 = "[2027-01-10T14:00:00Z,2027-01-10T14:40:00Z)" // overlaps w1
		w3 = "[2027-01-10T14:20:00Z,2027-01-10T14:50:00Z)" // touches w1
	)
	if got, _ := f.spaceRsv(t, "confirmed", w1, sp, nil); got != "" {
		t.Fatalf("first confirmed: SQLSTATE %s", got)
	}
	const excl = "reservations_space_overlap_excl"
	for _, status := range []string{"confirmed", "checked_in"} {
		if got, name := f.spaceRsv(t, status, w2, sp, nil); got != sqlStateExclusionViolation || name != excl {
			t.Errorf("%s overlapping confirmed: %q %q, want %s %s", status, got, name, sqlStateExclusionViolation, excl)
		}
	}
	if got, _ := f.spaceRsv(t, "confirmed", w1, f.secondSpace(t), nil); got != "" {
		t.Errorf("same window on a second space: SQLSTATE %q, want none", got)
	}
	if got, _ := f.spaceRsv(t, "confirmed", w3, sp, nil); got != "" {
		t.Errorf("touching windows: SQLSTATE %q, want none", got)
	}
	if got, _ := f.spaceRsv(t, "cancelled", w2, sp, nil); got != "" {
		t.Errorf("cancelled overlapping: SQLSTATE %q, want none", got)
	}
	if got, _ := f.spaceRsv(t, "confirmed", w1, nil, nil); got != "" {
		t.Errorf("null space overlapping: SQLSTATE %q, want none", got)
	}
	if got, _ := f.spaceRsv(t, "confirmed", w1, nil, nil); got != "" {
		t.Errorf("second null space overlapping: SQLSTATE %q, want none", got)
	}
}

func TestAssignedSpace_WaitingCheck(t *testing.T) {
	f := newM3Fixture(t)
	sp := f.firstSpace(t)
	if got, name := f.spaceRsv(t, "confirmed", rsvWindow, sp, time.Now()); got != sqlStateCheckViolation || name != "reservations_space_waiting_check" {
		t.Errorf("space and waiting both set: %q %q, want %s reservations_space_waiting_check", got, name, sqlStateCheckViolation)
	}
	if got, _ := f.spaceRsv(t, "confirmed", rsvWindow, nil, time.Now()); got != "" {
		t.Errorf("waiting without a space: SQLSTATE %q, want none", got)
	}
}

func TestAlerts_OneOpenSpaceUnassigned(t *testing.T) {
	f := newM3Fixture(t)
	insertKind := func(kind, resID string) (string, string) {
		_, err := f.pool.Exec(t.Context(), `insert into reconciliation_alerts (lot_id, kind, details, opened_at)
			values ($1, $2, jsonb_build_object('reservation_id', $3::text), $4)`, f.lotID, kind, resID, time.Now())
		return pgCodeAndConstraint(t, err)
	}
	insert := func(resID string) string {
		code, _ := insertKind("space_unassigned", resID)
		return code
	}
	if got := insert("r1"); got != "" {
		t.Fatalf("first open: SQLSTATE %s", got)
	}
	if got, name := insertKind("space_unassigned", "r1"); got != sqlStateUniqueViolation || name != "reconciliation_alerts_open_space_key" {
		t.Errorf("second open, same reservation: %q %q, want %s reconciliation_alerts_open_space_key", got, name, sqlStateUniqueViolation)
	}
	if got, _ := insertKind("reservation_unadmitted", "r1"); got != "" {
		t.Errorf("other kind, same reservation: SQLSTATE %q, want none", got)
	}
	if got := insert("r2"); got != "" {
		t.Errorf("open for another reservation: SQLSTATE %q, want none", got)
	}
	if _, err := f.pool.Exec(t.Context(), `update reconciliation_alerts set resolved_at = $1
		where details->>'reservation_id' = 'r1'`, time.Now()); err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if got := insert("r1"); got != "" {
		t.Errorf("open after resolving: SQLSTATE %q, want none", got)
	}
}

func TestOutbox_NewTemplatesAllowed(t *testing.T) {
	f := newM3Fixture(t)
	n := 0
	insert := func(template string) string {
		n++
		_, err := f.pool.Exec(t.Context(), `insert into outbox_messages (template, locale, to_address, payload, dedupe_key)
			values ($1, 'en', 'a@x.do', '{}'::jsonb, $2)`, template, template+string(rune('a'+n)))
		return sqlStateOf(t, err)
	}
	for _, tpl := range []string{"reservation_space_changed", "reservation_space_pending", "refund_succeeded"} {
		if got := insert(tpl); got != "" {
			t.Errorf("template %s: SQLSTATE %q, want none", tpl, got)
		}
	}
	if got := insert("nope"); got != sqlStateCheckViolation {
		t.Errorf("unknown template: SQLSTATE %q, want %s", got, sqlStateCheckViolation)
	}
}

// pgCodeAndConstraint returns the SQLSTATE and constraint name of err, or
// empty strings when err is nil.
func pgCodeAndConstraint(t *testing.T, err error) (string, string) {
	t.Helper()
	if err == nil {
		return "", ""
	}
	pgErr, ok := errors.AsType[*pgconn.PgError](err)
	if !ok {
		t.Fatalf("non-postgres error: %v", err)
	}
	return pgErr.Code, pgErr.ConstraintName
}

func (f *m3Fixture) secondSpace(t *testing.T) int64 {
	t.Helper()
	var id int64
	if err := f.pool.QueryRow(t.Context(), `select id from spaces where lot_id = $1 order by id offset 1 limit 1`, f.lotID).Scan(&id); err != nil {
		t.Fatalf("second space: %v", err)
	}
	return id
}
