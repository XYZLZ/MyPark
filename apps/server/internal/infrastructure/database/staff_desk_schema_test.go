package database_test

import (
	"io/fs"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// migrateTo15 returns a provider and a pool migrated to version 15 (just
// before the staff desk migration).
func migrateTo15(t *testing.T) (*goose.Provider, *pgxpool.Pool) {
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
	if _, err := provider.UpTo(t.Context(), 15); err != nil {
		t.Fatalf("migrate to 15: %v", err)
	}
	return provider, pool
}

// wantConstraint runs sql and asserts the SQLSTATE and constraint name. An
// empty code means the statement must succeed.
func wantConstraint(t *testing.T, pool *pgxpool.Pool, label, code, constraint, sql string, args ...any) {
	t.Helper()
	e := pgError(t, pool, sql, args...)
	if code == "" {
		if e != nil {
			t.Errorf("%s: error %s (%s), want success", label, e.Code, e.ConstraintName)
		}
		return
	}
	if e == nil {
		t.Errorf("%s: succeeded, want %s %s", label, code, constraint)
		return
	}
	if e.Code != code || e.ConstraintName != constraint {
		t.Errorf("%s: got %s %q (%s), want %s %q", label, e.Code, e.ConstraintName, e.Message, code, constraint)
	}
}

// deskFixture adds an admin, an overflow place and a stay helper on top of
// the reservations fixture.
type deskFixture struct {
	*m3Fixture
	adminID, placeID int64
	hashSeq          byte
}

func newDeskFixture(t *testing.T) *deskFixture {
	t.Helper()
	f := &deskFixture{m3Fixture: newM3Fixture(t)}
	ctx := t.Context()
	if err := f.pool.QueryRow(ctx, `insert into users (email, first_name, last_name, role)
		values ('admin@x.do', 'Ada', 'M', 'admin') returning id`).Scan(&f.adminID); err != nil {
		t.Fatalf("insert admin: %v", err)
	}
	if err := f.pool.QueryRow(ctx, `insert into overflow_places (lot_id, name, address, capacity)
		values ($1, 'Plaza A', 'Calle 1', 10) returning id`, f.lotID).Scan(&f.placeID); err != nil {
		t.Fatalf("insert place: %v", err)
	}
	return f
}

func (f *deskFixture) hash() []byte {
	f.hashSeq++
	b := make([]byte, 32)
	b[0] = f.hashSeq
	return b
}

func TestMigration_StaffDeskOldInsertsStillWork(t *testing.T) {
	provider, pool := migrateTo15(t)
	ctx := t.Context()
	var lotID, userID, vehicleID, tariffID, policyID, resID, stayID int64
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
		{&stayID, `insert into stays (lot_id, credential_kind, ticket_code_hash, status, tariff_version_id, entered_at)
			values ($1, 'ticket', $2, 'active', $3, now()) returning id`, []any{&lotID, make([]byte, 32), &tariffID}},
	} {
		args := make([]any, len(step.args))
		for i, a := range step.args {
			if p, ok := a.(*int64); ok {
				a = *p
			}
			args[i] = a
		}
		if err := pool.QueryRow(ctx, step.sql, args...).Scan(step.dst); err != nil {
			t.Fatalf("insert at v15: %v", err)
		}
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("migrate up: %v", err)
	}
	var channel string
	var issuedBy, plate, reopenedAt any
	if err := pool.QueryRow(ctx, `select issued_channel, issued_by, plate_display from stays where id = $1`, stayID).
		Scan(&channel, &issuedBy, &plate); err != nil {
		t.Fatalf("read migrated stay: %v", err)
	}
	if channel != "device" || issuedBy != nil || plate != nil {
		t.Errorf("migrated stay = %q %v %v, want device and nulls", channel, issuedBy, plate)
	}
	var role string
	var place any
	if err := pool.QueryRow(ctx, `select role, attendant_place_id from users where id = $1`, userID).Scan(&role, &place); err != nil {
		t.Fatalf("read migrated user: %v", err)
	}
	if role != "driver" || place != nil {
		t.Errorf("migrated user = %q %v, want driver and null", role, place)
	}
	if err := pool.QueryRow(ctx, `select reopened_at from reservations where id = $1`, resID).Scan(&reopenedAt); err != nil || reopenedAt != nil {
		t.Errorf("migrated reservation reopened_at = %v (err %v), want null", reopenedAt, err)
	}

	// Inserts shaped like the old code (no new columns) still work after Up.
	wantConstraint(t, pool, "old stay insert", "", "", `insert into stays (lot_id, credential_kind, ticket_code_hash, status,
		tariff_version_id, entered_at) values ($1, 'ticket', $2, 'active', $3, now())`, lotID, append(make([]byte, 31), 9), tariffID)
	wantConstraint(t, pool, "old user insert", "", "", `insert into users (email, first_name, last_name, role)
		values ('b@x.do', 'Beto', 'Q', 'driver')`)
	wantConstraint(t, pool, "old admin insert", "", "", `insert into users (email, first_name, last_name, role)
		values ('c@x.do', 'Cora', 'R', 'admin')`)
	var user2, vehicle2 int64
	if err := pool.QueryRow(ctx, `insert into users (email, first_name, last_name) values ('d@x.do', 'Dani', 'S') returning id`).Scan(&user2); err != nil {
		t.Fatalf("insert second user: %v", err)
	}
	if err := pool.QueryRow(ctx, `insert into vehicles (user_id, plate_normalized, plate_display, make, model, color)
		values ($1, 'A1002', 'A1002', 'Kia', 'Rio', 'Rojo') returning id`, user2).Scan(&vehicle2); err != nil {
		t.Fatalf("insert second vehicle: %v", err)
	}
	wantConstraint(t, pool, "old reservation insert", "", "", `insert into reservations (user_id, vehicle_id, lot_id, arrival_at,
		hold_window, status, fee_cents, tariff_version_id, policy_version_id, qr_nonce, payment_due_at, updated_at, confirmed_at)
		values ($1, $2, $3, $4, '[2027-02-10T13:45:00Z,2027-02-10T14:20:00Z)', 'confirmed', 150, $5, $6, $7, $4, $4, $4)`,
		user2, vehicle2, lotID, rsvArrival.AddDate(0, 1, 0), tariffID, policyID, make([]byte, 16))
}

func TestUsers_AttendantNeedsPlace(t *testing.T) {
	f := newDeskFixture(t)
	const ins = `insert into users (email, first_name, last_name, role, attendant_place_id) values ($1, 'Ana', 'P', $2, $3)`
	wantConstraint(t, f.pool, "attendant without place", sqlStateCheckViolation, "users_attendant_place_check", ins, "a1@x.do", "attendant", nil)
	wantConstraint(t, f.pool, "driver with place", sqlStateCheckViolation, "users_attendant_place_check", ins, "a2@x.do", "driver", f.placeID)
	wantConstraint(t, f.pool, "admin with place", sqlStateCheckViolation, "users_attendant_place_check", ins, "a3@x.do", "admin", f.placeID)
	wantConstraint(t, f.pool, "unknown role", sqlStateCheckViolation, "users_role_check", ins, "a4@x.do", "staff", nil)
	wantConstraint(t, f.pool, "attendant with place", "", "", ins, "a5@x.do", "attendant", f.placeID)
	wantConstraint(t, f.pool, "attendant with unknown place", "23503", "users_attendant_place_id_fkey", ins, "a6@x.do", "attendant", int64(999999))
}

func TestReservations_ReopenedWindowCheck(t *testing.T) {
	f := newDeskFixture(t)
	const ins = `insert into reservations (user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents,
		tariff_version_id, policy_version_id, qr_nonce, payment_due_at, updated_at, confirmed_at, reopened_at)
		values ($1, $2, $3, $4, $5::tstzrange, 'confirmed', 150, $6, $7, $8, $4, $4, $4, $9)`
	run := func(label, window string, reopenedAt any, code string) {
		t.Helper()
		userID, vehicleID := f.driver(t)
		wantConstraint(t, f.pool, label, code, "reservations_window_check", ins, userID, vehicleID, f.lotID,
			rsvArrival, window, f.tariffID, f.policyID, make([]byte, 16), reopenedAt)
	}
	after := "[2027-01-10T14:05:00Z,2027-01-10T14:30:00Z)"
	reopened := rsvArrival.Add(30 * time.Minute)
	run("window after arrival, not reopened", after, nil, sqlStateCheckViolation)
	run("window after arrival, reopened", after, reopened, "")
	run("window around arrival, not reopened", rsvWindow, nil, "")
	run("window around arrival, reopened", rsvWindow, reopened, "")
	run("(] bounds, not reopened", "(2027-01-10T13:45:00Z,2027-01-10T14:20:00Z]", nil, sqlStateCheckViolation)
	run("(] bounds, reopened", "(2027-01-10T14:05:00Z,2027-01-10T14:30:00Z]", reopened, sqlStateCheckViolation)
	run("[] bounds, reopened", "[2027-01-10T14:05:00Z,2027-01-10T14:30:00Z]", reopened, sqlStateCheckViolation)
}

func TestArrivalExceptions_OnePerReservation(t *testing.T) {
	f := newDeskFixture(t)
	rid := f.reservation(t, f.newRsv("confirmed"))
	other := f.reservation(t, f.newRsv("expired_no_show"))
	const ins = `insert into arrival_exceptions (lot_id, reservation_id, reason, reopen_minutes, previous_status,
		previous_window, reopened_window, created_by, created_at)
		values ($1, $2, $3, $4, 'confirmed', $5::tstzrange, $6::tstzrange, $7, $8)`
	add := func(label, code, constraint string, reservationID int64, reason string, minutes int) {
		t.Helper()
		wantConstraint(t, f.pool, label, code, constraint, ins, f.lotID, reservationID, reason, minutes,
			rsvWindow, "[2027-01-10T14:05:00Z,2027-01-10T14:30:00Z)", f.adminID, rsvArrival)
	}
	add("first exception", "", "", rid, "Traffic jam", 15)
	add("second for the same reservation", sqlStateUniqueViolation, "arrival_exceptions_reservation_id_key", rid, "Again", 15)
	add("another reservation", "", "", other, "Bridge closed", 30)
	r3 := f.newRsv("confirmed")
	r3.userID, r3.vehicleID = f.driver(t)
	third := f.reservation(t, r3)
	add("minutes 7", sqlStateCheckViolation, "arrival_exceptions_reopen_minutes_check", third, "Traffic jam", 7)
	add("minutes 35", sqlStateCheckViolation, "arrival_exceptions_reopen_minutes_check", third, "Traffic jam", 35)
	add("minutes 0", sqlStateCheckViolation, "arrival_exceptions_reopen_minutes_check", third, "Traffic jam", 0)
	add("reason too short", sqlStateCheckViolation, "arrival_exceptions_reason_check", third, "ab", 15)
	add("reason too long", sqlStateCheckViolation, "arrival_exceptions_reason_check", third, repeat('x', 501), 15)
	wantConstraint(t, f.pool, "previous status", sqlStateCheckViolation, "arrival_exceptions_previous_status_check",
		`insert into arrival_exceptions (lot_id, reservation_id, reason, reopen_minutes, previous_status,
		previous_window, reopened_window, created_by, created_at)
		values ($1, $2, 'Traffic jam', 15, 'cancelled', $3::tstzrange, $3::tstzrange, $4, $5)`,
		f.lotID, third, rsvWindow, f.adminID, rsvArrival)

	if code := execCode(t, f.pool, `update arrival_exceptions set reason = 'edited' where reservation_id = $1`, rid); code != sqlStateInsufficientPrivilege {
		t.Errorf("update as mypark_app: SQLSTATE %q, want %s", code, sqlStateInsufficientPrivilege)
	}
	if code := execCode(t, f.pool, `delete from arrival_exceptions where reservation_id = $1`, rid); code != sqlStateInsufficientPrivilege {
		t.Errorf("delete as mypark_app: SQLSTATE %q, want %s", code, sqlStateInsufficientPrivilege)
	}
}

func repeat(c byte, n int) string {
	b := make([]byte, n)
	for i := range b {
		b[i] = c
	}
	return string(b)
}

func TestStays_DeskColumns(t *testing.T) {
	f := newDeskFixture(t)
	const ins = `insert into stays (lot_id, credential_kind, ticket_code_hash, employee_card_id, status, tariff_version_id,
		entered_at, issued_channel, issued_by, plate_display)
		values ($1, $2, $3, $4, 'active', $5, now(), $6, $7, $8)`
	var cardID int64
	if err := f.pool.QueryRow(t.Context(), `insert into employee_cards (lot_id, card_uid_hash, holder_name, employee_code)
		values ($1, $2, 'Empleado Prueba', 'E1') returning id`, f.lotID, make([]byte, 32)).Scan(&cardID); err != nil {
		t.Fatalf("insert card: %v", err)
	}
	run := func(label, code, constraint, kind, channel string, issuedBy, plate any) {
		t.Helper()
		var hash, card any
		if kind == "ticket" {
			hash = f.hash()
		} else {
			card = cardID
		}
		wantConstraint(t, f.pool, label, code, constraint, ins, f.lotID, kind, hash, card, f.tariffID, channel, issuedBy, plate)
	}
	run("desk without issued_by", sqlStateCheckViolation, "stays_desk_check", "ticket", "desk", nil, "A123456")
	run("desk without plate_display", sqlStateCheckViolation, "stays_desk_check", "ticket", "desk", f.adminID, nil)
	run("desk with employee_card", sqlStateCheckViolation, "stays_desk_ticket_check", "employee_card", "desk", f.adminID, "A123456")
	run("device with plate_display only", sqlStateCheckViolation, "stays_desk_check", "ticket", "device", nil, "A123456")
	run("device with issued_by only", sqlStateCheckViolation, "stays_desk_check", "ticket", "device", f.adminID, nil)
	run("device with issued_by and plate_display", sqlStateCheckViolation, "stays_desk_check", "ticket", "device", f.adminID, "A123456")
	run("plate_display too short", sqlStateCheckViolation, "stays_plate_display_check", "ticket", "desk", f.adminID, "A")
	run("unknown channel", sqlStateCheckViolation, "stays_issued_channel_check", "ticket", "kiosk", nil, nil)
	run("desk ticket", "", "", "ticket", "desk", f.adminID, "A123456")
	run("device ticket", "", "", "ticket", "device", nil, nil)
	run("device card", "", "", "employee_card", "device", nil, nil)
}

func TestOverflowPasses_StatusChecks(t *testing.T) {
	f := newDeskFixture(t)
	second := int64(0)
	if err := f.pool.QueryRow(t.Context(), `insert into overflow_places (lot_id, name, address, capacity)
		values ($1, 'Plaza B', 'Calle 2', 5) returning id`, f.lotID).Scan(&second); err != nil {
		t.Fatalf("insert second place: %v", err)
	}
	const ins = `insert into overflow_passes (place_id, lot_id, plate_display, code_hash, delivery, status, issued_by,
		issued_at, expires_at, updated_at, checked_in_at, checked_in_by, checked_out_at, checked_out_by, voided_at, voided_by)
		values ($1, $2, 'A123456', $3, $4, $5, $6, $7, $7, $7, $8, $9, $10, $11, $12, $13)`
	now := rsvArrival
	run := func(label, code, constraint, delivery, status string, hash []byte, args ...any) {
		t.Helper()
		// args: checked_in_at, checked_in_by, checked_out_at, checked_out_by, voided_at, voided_by
		all := append([]any{f.placeID, f.lotID, hash, delivery, status, f.adminID, now}, args...)
		wantConstraint(t, f.pool, label, code, constraint, ins, all...)
	}
	n := []any{nil, nil, nil, nil, nil, nil}
	run("issued", "", "", "email", "issued", f.hash(), n...)
	run("inside without checked_in_at", sqlStateCheckViolation, "overflow_passes_inside_check", "print", "inside", f.hash(),
		nil, f.adminID, nil, nil, nil, nil)
	run("inside without checked_in_by", sqlStateCheckViolation, "overflow_passes_inside_check", "print", "inside", f.hash(),
		now, nil, nil, nil, nil, nil)
	run("inside", "", "", "print", "inside", f.hash(), now, f.adminID, nil, nil, nil, nil)
	run("exited without checked_out", sqlStateCheckViolation, "overflow_passes_exited_check", "print", "exited", f.hash(),
		now, f.adminID, nil, nil, nil, nil)
	run("exited without checked_in", sqlStateCheckViolation, "overflow_passes_inside_check", "print", "exited", f.hash(),
		nil, nil, now, f.adminID, nil, nil)
	run("exited", "", "", "print", "exited", f.hash(), now, f.adminID, now, f.adminID, nil, nil)
	run("void without voided_by", sqlStateCheckViolation, "overflow_passes_void_check", "print", "void", f.hash(),
		nil, nil, nil, nil, now, nil)
	run("void without voided_at", sqlStateCheckViolation, "overflow_passes_void_check", "print", "void", f.hash(),
		nil, nil, nil, nil, nil, f.adminID)
	run("void", "", "", "print", "void", f.hash(), nil, nil, nil, nil, now, f.adminID)
	run("unknown status", sqlStateCheckViolation, "overflow_passes_status_check", "print", "lost", f.hash(), n...)
	run("unknown delivery", sqlStateCheckViolation, "overflow_passes_delivery_check", "sms", "issued", f.hash(), n...)
	run("short hash", sqlStateCheckViolation, "overflow_passes_code_hash_check", "print", "issued", make([]byte, 16), n...)

	dup := f.hash()
	run("hash first use", "", "", "print", "issued", dup, n...)
	run("duplicate code_hash", sqlStateUniqueViolation, "overflow_passes_code_hash_key", "print", "issued", dup, n...)

	// The same plate may hold passes at two places: only the hash is unique.
	wantConstraint(t, f.pool, "same plate at another place", "", "", ins, second, f.lotID, f.hash(), "print", "issued",
		f.adminID, now, nil, nil, nil, nil, nil, nil)

	if code := execCode(t, f.pool, `delete from overflow_passes where place_id = $1`, f.placeID); code != sqlStateInsufficientPrivilege {
		t.Errorf("delete as mypark_app: SQLSTATE %q, want %s", code, sqlStateInsufficientPrivilege)
	}
	if code := execCode(t, f.pool, `update overflow_passes set status = 'void', voided_at = $1, voided_by = $2 where status = 'issued'`,
		now, f.adminID); code != "" {
		t.Errorf("update as mypark_app: SQLSTATE %q, want none (passes change status)", code)
	}
}

func TestOutbox_StaffDeskTemplatesAllowed(t *testing.T) {
	f := newM3Fixture(t)
	n := 0
	const ins = `insert into outbox_messages (template, locale, to_address, payload, dedupe_key)
		values ($1, 'en', 'a@x.do', '{}'::jsonb, $2)`
	next := func(template string) (string, string) {
		n++
		return template, template + string(rune('a'+n))
	}
	for _, tpl := range []string{
		"verify_email", "password_reset", "password_changed", "account_exists", "admin_invite",
		"reservation_confirmed", "reservation_reminder", "reservation_cancelled", "reservation_no_show",
		"refund_succeeded", "reservation_space_changed", "reservation_space_pending",
		"reservation_reopened", "desk_ticket", "overflow_pass", "attendant_invite",
	} {
		tp, key := next(tpl)
		wantConstraint(t, f.pool, "template "+tpl, "", "", ins, tp, key)
	}
	tp, key := next("nope")
	wantConstraint(t, f.pool, "unknown template", sqlStateCheckViolation, "outbox_messages_template_check", ins, tp, key)
}

func TestStaffDesk_PartialIndexPredicates(t *testing.T) {
	f := newM3Fixture(t)
	for index, predicate := range map[string]string{
		"stays_desk_idx":                     "issued_channel = 'desk'",
		"overflow_passes_open_idx":           "status = ANY",
		"users_attendant_place_idx":          "attendant_place_id IS NOT NULL",
		"arrival_exceptions_lot_created_idx": "",
	} {
		var def string
		if err := f.pool.QueryRow(t.Context(), `select indexdef from pg_indexes where indexname = $1`, index).Scan(&def); err != nil {
			t.Fatalf("index %s: %v", index, err)
		}
		hasWhere := strings.Contains(def, " WHERE ")
		if predicate == "" {
			if hasWhere {
				t.Errorf("%s = %s, want no predicate", index, def)
			}
			continue
		}
		if !hasWhere || !strings.Contains(def, predicate) {
			t.Errorf("%s = %s, want a WHERE containing %q", index, def, predicate)
		}
	}
}
