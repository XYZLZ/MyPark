package main

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net/url"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/config"
	"github.com/XYZLZ/MyPark/apps/server/internal/devicefleet"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/hashing"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport/fakeclock"
)

func TestRun_MissingDatabaseURL(t *testing.T) {
	err := run(t.Context(), func(string) string { return "" }, io.Discard, clock.System{})
	if err == nil || !strings.Contains(err.Error(), "DATABASE_URL is required") {
		t.Fatalf("run error = %v, want one naming DATABASE_URL", err)
	}
}

func TestRun_InvalidDatabaseURL(t *testing.T) {
	env := map[string]string{"DATABASE_URL": "s3cret-not-a-url"}
	err := run(t.Context(), func(k string) string { return env[k] }, io.Discard, clock.System{})
	if err == nil || !strings.Contains(err.Error(), "DATABASE_URL must be a valid URL") {
		t.Fatalf("run error = %v, want one naming DATABASE_URL", err)
	}
	if strings.Contains(err.Error(), "s3cret") {
		t.Errorf("error echoes the secret value: %v", err)
	}
}

func TestSeed_InsertsLegalDocumentsIdempotently(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := map[string]string{"DATABASE_URL": db.AppURL}
	for range 2 {
		if err := run(t.Context(), func(k string) string { return env[k] }, io.Discard, clock.System{}); err != nil {
			t.Fatalf("run: %v", err)
		}
	}
	var docs, lots int
	if err := db.App.QueryRow(t.Context(), "select count(*) from legal_documents").Scan(&docs); err != nil {
		t.Fatalf("count legal_documents: %v", err)
	}
	if err := db.App.QueryRow(t.Context(), "select count(*) from lots").Scan(&lots); err != nil {
		t.Fatalf("count lots: %v", err)
	}
	if docs != 2 || lots != 1 {
		t.Errorf("legal_documents = %d, lots = %d, want 2 and 1", docs, lots)
	}
}

func TestSeedCommand_SeedsTariff(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := map[string]string{"DATABASE_URL": db.AppURL}
	for range 2 {
		if err := run(t.Context(), func(k string) string { return env[k] }, io.Discard, clock.System{}); err != nil {
			t.Fatalf("run: %v", err)
		}
	}
	for _, table := range []string{"tariff_versions", "policy_versions"} {
		var n int
		err := db.App.QueryRow(t.Context(),
			"select count(*) from "+table+" v join lots l on l.id = v.lot_id where l.slug = 'zona-colonial'").Scan(&n)
		if err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		if n != 1 {
			t.Errorf("%s rows for the pilot lot = %d, want 1", table, n)
		}
	}
}

func adminSeedEnv(dbURL string) map[string]string {
	return map[string]string{
		"DATABASE_URL": dbURL, "SEED_ADMIN_EMAIL": "admin@mypark.local", "SEED_ADMIN_FIRST_NAME": "MyPark",
		"SEED_ADMIN_LAST_NAME": "Admin", "SEED_ADMIN_PASSWORD": config.DevSeedAdminPassword,
	}
}

func TestSeed_CreatesFirstAdminOnce(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := adminSeedEnv(db.AppURL)
	var out bytes.Buffer
	for range 2 {
		if err := run(t.Context(), func(k string) string { return env[k] }, &out, clock.System{}); err != nil {
			t.Fatalf("run: %v", err)
		}
	}
	var admins int
	var hash string
	if err := db.App.QueryRow(t.Context(),
		"select count(*), coalesce(max(password_hash), '') from users where role = 'admin' and status = 'active'").Scan(&admins, &hash); err != nil {
		t.Fatal(err)
	}
	if admins != 1 || !strings.HasPrefix(hash, "$argon2id$") {
		t.Errorf("admins = %d, hash is argon2id = %v", admins, strings.HasPrefix(hash, "$argon2id$"))
	}
	if !strings.Contains(out.String(), "admin seeded") || !strings.Contains(out.String(), "admin seed skipped") {
		t.Errorf("logs = %s", out.String())
	}
}

func TestCmdSeed_PasswordNeverLogged(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := adminSeedEnv(db.AppURL)
	var out bytes.Buffer
	for range 2 {
		if err := run(t.Context(), func(k string) string { return env[k] }, &out, clock.System{}); err != nil {
			t.Fatalf("run: %v", err)
		}
	}
	if s := out.String(); strings.Contains(s, config.DevSeedAdminPassword) || strings.Contains(s, "admin@mypark.local") {
		t.Errorf("stdout leaks the seed credentials: %s", s)
	}
}

func TestSeed_WithoutAdminEnvSkipsWithWarning(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := map[string]string{"DATABASE_URL": db.AppURL}
	var out bytes.Buffer
	if err := run(t.Context(), func(k string) string { return env[k] }, &out, clock.System{}); err != nil {
		t.Fatalf("run: %v", err)
	}
	var users int
	if err := db.App.QueryRow(t.Context(), "select count(*) from users").Scan(&users); err != nil || users != 0 {
		t.Errorf("users = %d, err = %v", users, err)
	}
	if !strings.Contains(out.String(), "WARN") || !strings.Contains(out.String(), "SEED_ADMIN_EMAIL") {
		t.Errorf("want a warning naming SEED_ADMIN_EMAIL, got %s", out.String())
	}
}

func TestSeed_ProductionRefusesDevAdminPasswordAndWritesNothing(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := adminSeedEnv(db.AppURL)
	env["APP_ENV"] = "production"
	err := run(t.Context(), func(k string) string { return env[k] }, io.Discard, clock.System{})
	if err == nil || !strings.Contains(err.Error(), "SEED_ADMIN_PASSWORD") || strings.Contains(err.Error(), config.DevSeedAdminPassword) {
		t.Fatalf("run error = %v", err)
	}
	var lots int
	if err := db.App.QueryRow(t.Context(), "select count(*) from lots").Scan(&lots); err != nil || lots != 0 {
		t.Errorf("lots = %d, err = %v: a refused seed must write nothing", lots, err)
	}
}

func fleetSeedEnv(dbURL, flag string) map[string]string {
	return map[string]string{
		"DATABASE_URL": dbURL, "SEED_SIMULATOR_FLEET": flag,
		"SECRETBOX_KEY": config.DevSecretboxKey, "SECRETBOX_KEY_ID": "k1",
		"CARD_UID_PEPPER": config.DevCardUIDPepper, "SIMULATOR_FLEET_SECRET": config.DevSimulatorFleetSecret,
	}
}

func TestSeedCommand_SeedsFleetWhenEnabled(t *testing.T) {
	for _, tc := range []struct {
		flag            string
		want, wantCards int
	}{{"true", 6, 31}, {"false", 0, 0}} {
		t.Run(tc.flag, func(t *testing.T) {
			db := testsupport.NewTestDB(t)
			env := fleetSeedEnv(db.AppURL, tc.flag)
			var out bytes.Buffer
			for range 2 {
				if err := run(t.Context(), func(k string) string { return env[k] }, &out, clock.System{}); err != nil {
					t.Fatalf("run: %v", err)
				}
			}
			var n int
			if err := db.App.QueryRow(t.Context(), "select count(*) from devices").Scan(&n); err != nil || n != tc.want {
				t.Errorf("devices = %d, %v, want %d", n, err, tc.want)
			}
			if err := db.App.QueryRow(t.Context(), "select count(*) from employee_cards").Scan(&n); err != nil || n != tc.wantCards {
				t.Errorf("employee_cards = %d, %v, want %d", n, err, tc.wantCards)
			}
			secrets := [][]byte{[]byte(config.DevSimulatorFleetSecret), []byte(config.DevSecretboxKey), []byte(config.DevCardUIDPepper)}
			fleet := secret.Bytes(mustB64(t, config.DevSimulatorFleetSecret))
			for _, d := range devicefleet.Devices() {
				s := devicefleet.DeviceSecret(fleet, d.PublicID).Reveal()
				secrets = append(secrets, []byte(base64.StdEncoding.EncodeToString(s)),
					[]byte(base64.RawURLEncoding.EncodeToString(s)), []byte(hex.EncodeToString(s)))
			}
			for _, c := range devicefleet.Cards() {
				secrets = append(secrets, []byte(devicefleet.CardUID(fleet, c.Code)))
			}
			for _, s := range secrets {
				if bytes.Contains(out.Bytes(), s) {
					t.Errorf("seed output contains secret material %q...", s[:6])
				}
			}
		})
	}
}

func TestSeedCommand_FleetEnabledWithBadConfigWritesNothing(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := fleetSeedEnv(db.AppURL, "true")
	env["SIMULATOR_FLEET_SECRET"] = ""
	if err := run(t.Context(), func(k string) string { return env[k] }, io.Discard, clock.System{}); err == nil {
		t.Fatal("run succeeded with SIMULATOR_FLEET_SECRET unset")
	}
	var n int
	if err := db.App.QueryRow(t.Context(), "select count(*) from lots").Scan(&n); err != nil || n != 0 {
		t.Errorf("lots = %d, %v, want 0 (validate before writing)", n, err)
	}
}

func mustB64(t *testing.T, s string) []byte {
	t.Helper()
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func driversSeedEnv(dbURL string) map[string]string {
	return map[string]string{
		"DATABASE_URL": dbURL, "SEED_SIMULATOR_DRIVERS": "true",
		"SIMULATOR_FLEET_SECRET": config.DevSimulatorFleetSecret,
	}
}

func TestSeed_SimDriversIdempotent(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := driversSeedEnv(db.AppURL)
	var out bytes.Buffer
	for range 2 {
		if err := run(t.Context(), func(k string) string { return env[k] }, &out, clock.System{}); err != nil {
			t.Fatalf("run: %v", err)
		}
		if _, err := db.Super.Exec(t.Context(), "update users set status = 'suspended' where email = $1", devicefleet.SimDriverEmail(3)); err != nil {
			t.Fatal(err)
		}
	}
	var users, vehicles, accepted int
	err := db.App.QueryRow(t.Context(), `select count(*), (select count(*) from vehicles),
		count(*) filter (where terms_version is not null and privacy_version is not null)
		from users where email like 'sim-driver-%@mypark.test'`).Scan(&users, &vehicles, &accepted)
	if err != nil {
		t.Fatal(err)
	}
	if users != 20 || vehicles != 20 || accepted != 20 {
		t.Errorf("users=%d vehicles=%d legal accepted=%d, want 20 each", users, vehicles, accepted)
	}
	var status, hash string
	if err := db.App.QueryRow(t.Context(), "select status, password_hash from users where email = $1", devicefleet.SimDriverEmail(3)).Scan(&status, &hash); err != nil {
		t.Fatal(err)
	}
	if status != "suspended" {
		t.Errorf("re-running the seed reset a change: status = %q", status)
	}
	pw := devicefleet.SimDriverPassword(secret.Bytes(mustB64(t, config.DevSimulatorFleetSecret)), devicefleet.SimDriverEmail(3)).Reveal()
	ok, _, err := hashing.NewArgon2id(hashing.DefaultParams, 1).Verify(t.Context(), hash, pw)
	if err != nil || !ok || strings.Contains(hash, pw) {
		t.Errorf("stored hash does not verify the derived password (ok=%v err=%v)", ok, err)
	}
	if strings.Contains(out.String(), pw) || strings.Contains(out.String(), config.DevSimulatorFleetSecret) {
		t.Errorf("seed output leaks the password or the fleet secret")
	}
}

func TestSeed_SimDriversRefuseDevSecretInProduction(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := driversSeedEnv(db.AppURL)
	env["APP_ENV"] = "production"
	if err := run(t.Context(), func(k string) string { return env[k] }, io.Discard, clock.System{}); err == nil {
		t.Fatal("run accepted the dev fleet secret in production")
	}
}

func TestSeed_SimDriversRefusedInProductionWithCustomSecret(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := driversSeedEnv(db.AppURL)
	env["APP_ENV"] = "production"
	env["SIMULATOR_FLEET_SECRET"] = base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))
	if err := run(t.Context(), func(k string) string { return env[k] }, io.Discard, clock.System{}); err == nil {
		t.Fatal("run seeded simulated drivers in production")
	}
	var n int
	if err := db.App.QueryRow(t.Context(), "select count(*) from users").Scan(&n); err != nil || n != 0 {
		t.Errorf("users = %d, %v, want 0", n, err)
	}
}

func TestSeed_SimDriverEmailHeldByAnAdminGetsNoVehicle(t *testing.T) {
	db := testsupport.NewTestDB(t)
	email := devicefleet.SimDriverEmail(5)
	if _, err := db.Super.Exec(t.Context(), `insert into users (email, password_hash, first_name, last_name, role, status, locale, email_verified_at)
		values ($1, 'x', 'Some', 'Admin', 'admin', 'active', 'en', now())`, email); err != nil {
		t.Fatal(err)
	}
	env := driversSeedEnv(db.AppURL)
	var out bytes.Buffer
	if err := run(t.Context(), func(k string) string { return env[k] }, &out, clock.System{}); err != nil {
		t.Fatalf("run: %v", err)
	}
	var vehicles int
	if err := db.App.QueryRow(t.Context(), "select count(*) from vehicles v join users u on u.id = v.user_id where u.email = $1", email).Scan(&vehicles); err != nil || vehicles != 0 {
		t.Errorf("vehicles on the admin account = %d, %v, want 0", vehicles, err)
	}
	if err := db.App.QueryRow(t.Context(), "select count(*) from vehicles").Scan(&vehicles); err != nil || vehicles != 19 {
		t.Errorf("vehicles = %d, %v, want 19", vehicles, err)
	}
	if !strings.Contains(out.String(), "not a driver") || strings.Contains(out.String(), email) {
		t.Errorf("want a warning without the email, got %s", out.String())
	}
}

func TestSeedRun_HistoryFlag(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := map[string]string{"DATABASE_URL": db.AppURL}
	seedRun := func(env map[string]string) (string, error) {
		var out bytes.Buffer
		err := run(t.Context(), func(k string) string { return env[k] }, &out, clock.System{})
		return out.String(), err
	}
	count := func(sql string) int {
		var n int
		if err := db.App.QueryRow(t.Context(), sql).Scan(&n); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		return n
	}

	// Unset: no history, no history log.
	out, err := seedRun(env)
	if err != nil {
		t.Fatalf("run without history: %v", err)
	}
	if strings.Contains(out, "history") || count("select count(*) from occupancy_snapshots") != 0 {
		t.Errorf("history ran while SEED_HISTORY_WEEKS was unset: %s", out)
	}

	env["SEED_HISTORY_WEEKS"] = "1"
	out, err = seedRun(env)
	if err != nil {
		t.Fatalf("run with history: %v", err)
	}
	if !strings.Contains(out, `"msg":"history seeded"`) || !strings.Contains(out, `"snapshots":2016`) {
		t.Errorf("want a history seeded log with 2016 snapshots, got %s", out)
	}
	if n := count("select count(*) from occupancy_snapshots"); n != 2016 {
		t.Errorf("snapshots = %d, want 2016", n)
	}

	out, err = seedRun(env)
	if err != nil {
		t.Fatalf("second run with history: %v", err)
	}
	if !strings.Contains(out, "history seed skipped") || strings.Contains(out, "history seeded") {
		t.Errorf("want history seed skipped, got %s", out)
	}
	if n := count("select count(*) from occupancy_snapshots"); n != 2016 {
		t.Errorf("snapshots after the second run = %d, want 2016", n)
	}
}

func TestSeedRun_HistoryRefusedInProduction(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := map[string]string{"DATABASE_URL": db.AppURL, "APP_ENV": "production", "SEED_HISTORY_WEEKS": "1"}
	err := run(t.Context(), func(k string) string { return env[k] }, io.Discard, clock.System{})
	if err == nil || !strings.Contains(err.Error(), "SEED_HISTORY_WEEKS") {
		t.Fatalf("run error = %v, want one naming SEED_HISTORY_WEEKS", err)
	}
	var lots int
	if err := db.App.QueryRow(t.Context(), "select count(*) from lots").Scan(&lots); err != nil || lots != 0 {
		t.Errorf("lots = %d, %v: the run wrote before it refused", lots, err)
	}
}

// demoT is the fixed clock the reset tests run on.
var demoT = time.Date(2026, time.December, 10, 15, 0, 0, 0, time.UTC)

const sentinelEmail = "sentinel@mypark.test"

// resetEnv is a complete reset configuration against db. SEED_SIMULATOR_DRIVERS
// stays unset so the admin is the first user (id 1).
func resetEnv(db *testsupport.TestDB) map[string]string {
	env := adminSeedEnv(db.AppURL)
	for k, v := range fleetSeedEnv(db.AppURL, "true") {
		env[k] = v
	}
	env["APP_ENV"] = "development"
	env["SEED_DEMO_RESET"] = "true"
	env["MIGRATOR_DATABASE_URL"] = db.MigratorURL
	env["SEED_HISTORY_WEEKS"] = "1"
	env["SEED_DEMO_STATES"] = "true"
	env["SEED_DEMO_PASSWORD"] = "mypark-demo-2026"
	return env
}

func seedRunAt(t *testing.T, env map[string]string, now time.Time) (string, error) {
	t.Helper()
	var out bytes.Buffer
	err := run(t.Context(), func(k string) string { return env[k] }, &out, fakeclock.New(now))
	return out.String(), err
}

func insertSentinelUser(t *testing.T, db *testsupport.TestDB) {
	t.Helper()
	_, err := db.Super.Exec(t.Context(), `insert into users (email, first_name, last_name, role, status, locale)
		values ($1, 'Sen', 'Tinel', 'driver', 'active', 'es-DO')`, sentinelEmail)
	if err != nil {
		t.Fatalf("sentinel user: %v", err)
	}
}

func sentinelCount(t *testing.T, db *testsupport.TestDB) int {
	t.Helper()
	var n int
	if err := db.Super.QueryRow(t.Context(), "select count(*) from users where email = $1", sentinelEmail).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// seedFingerprint is the row count of every table but goose_db_version, plus
// the offset from T (seconds) of every seeded timestamp that must not follow
// the wall clock. Task 4 extends it with the pre-staged rows.
func seedFingerprint(t *testing.T, db *testsupport.TestDB, now time.Time) map[string]any {
	t.Helper()
	fp := map[string]any{}
	rows, err := db.Super.Query(t.Context(), `select tablename from pg_tables
		where schemaname = 'public' and tablename <> 'goose_db_version' order by 1`)
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		tables = append(tables, n)
	}
	rows.Close()
	for _, tbl := range tables {
		var n int
		if err := db.Super.QueryRow(t.Context(), `select count(*) from "`+tbl+`"`).Scan(&n); err != nil {
			t.Fatalf("count %s: %v", tbl, err)
		}
		fp["count:"+tbl] = n
	}
	offsets := func(key, sql string) {
		rs, err := db.Super.Query(t.Context(), sql)
		if err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		defer rs.Close()
		var got []string
		for rs.Next() {
			var ts time.Time
			if err := rs.Scan(&ts); err != nil {
				t.Fatal(err)
			}
			got = append(got, fmt.Sprint(int64(ts.Sub(now).Seconds())))
		}
		sort.Strings(got)
		fp[key] = fmt.Sprint(got)
	}
	offsets("users.created_at", "select created_at from users")
	offsets("stays.entered_at", "select entered_at from stays where entered_at is not null")
	offsets("reservations.created_at", "select created_at from reservations")
	// The pre-staged demo states (Task 4): every time at its offset from T,
	// plus the accounts and the place by name.
	rowsOf := func(key, sql string) {
		rs, err := db.Super.Query(t.Context(), sql)
		if err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		defer rs.Close()
		var got []string
		for rs.Next() {
			var s string
			if err := rs.Scan(&s); err != nil {
				t.Fatal(err)
			}
			got = append(got, s)
		}
		sort.Strings(got)
		fp[key] = fmt.Sprint(got)
	}
	rowsOf("noshow", fmt.Sprintf(`select status||'|'||(extract(epoch from arrival_at - '%[1]s'::timestamptz))::bigint::text||'|'||
		(extract(epoch from expired_at - '%[1]s'::timestamptz))::bigint::text from reservations where status = 'expired_no_show'`, now.Format(time.RFC3339)))
	rowsOf("ticket stay", fmt.Sprintf(`select status||'|'||(extract(epoch from entered_at - '%s'::timestamptz))::bigint::text
		from stays where credential_kind = 'ticket'`, now.Format(time.RFC3339)))
	rowsOf("demo accounts", `select email||'|'||role||'|'||status from users where email like '%@mypark.test'`)
	rowsOf("places", `select name||'|'||capacity::text from overflow_places`)
	return fp
}

func requireSameFingerprint(t *testing.T, a, b map[string]any) {
	t.Helper()
	for k, va := range a {
		if vb := b[k]; fmt.Sprint(va) != fmt.Sprint(vb) {
			t.Errorf("fingerprint %s: %v then %v", k, va, vb)
		}
	}
	if len(a) != len(b) {
		t.Errorf("fingerprint sizes differ: %d then %d", len(a), len(b))
	}
}

func TestSeedRun_ResetRefusedInProductionWritesNothing(t *testing.T) {
	db := testsupport.NewTestDB(t)
	insertSentinelUser(t, db)
	env := resetEnv(db)
	env["APP_ENV"] = "production"
	out, err := seedRunAt(t, env, demoT)
	if err == nil || !strings.Contains(err.Error(), "APP_ENV") {
		t.Fatalf("run error = %v, want one naming APP_ENV", err)
	}
	if sentinelCount(t, db) != 1 {
		t.Error("the sentinel user was deleted by a refused reset")
	}
	if strings.Contains(out, "seed applied") || strings.Contains(out, "demo reset applied") {
		t.Errorf("a refused reset logged work: %s", out)
	}
}

func TestSeedRun_ResetRefusedWithUnsetAppEnv(t *testing.T) {
	db := testsupport.NewTestDB(t)
	insertSentinelUser(t, db)
	env := resetEnv(db)
	delete(env, "APP_ENV")
	out, err := seedRunAt(t, env, demoT)
	if err == nil || !strings.Contains(err.Error(), "APP_ENV") {
		t.Fatalf("run error = %v, want one naming APP_ENV", err)
	}
	if sentinelCount(t, db) != 1 || strings.Contains(out, "seed applied") {
		t.Errorf("an unset APP_ENV must write nothing (out: %s)", out)
	}
}

func TestSeedRun_ResetRequiresItsVariables(t *testing.T) {
	db := testsupport.NewTestDB(t)
	insertSentinelUser(t, db)
	for _, drop := range []string{"SEED_ADMIN_EMAIL", "MIGRATOR_DATABASE_URL", "SEED_SIMULATOR_FLEET"} {
		env := resetEnv(db)
		delete(env, drop)
		out, err := seedRunAt(t, env, demoT)
		if err == nil || !strings.Contains(err.Error(), drop) {
			t.Errorf("without %s: error = %v", drop, err)
		}
		if sentinelCount(t, db) != 1 || strings.Contains(out, "seed applied") {
			t.Errorf("without %s: the run wrote something (out: %s)", drop, out)
		}
	}
}

func TestSeedRun_ResetTwiceGivesSameState(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := resetEnv(db)
	var prints []map[string]any
	for range 2 {
		out, err := seedRunAt(t, env, demoT)
		if err != nil {
			t.Fatalf("run: %v", err)
		}
		if !strings.Contains(out, "demo reset applied") {
			t.Fatalf("want a demo reset applied log, got %s", out)
		}
		if !strings.Contains(out, "demo states seeded") {
			t.Fatalf("want a demo states seeded log, got %s", out)
		}
		prints = append(prints, seedFingerprint(t, db, demoT))
	}
	requireSameFingerprint(t, prints[0], prints[1])
	var adminID, lotID int64
	if err := db.Super.QueryRow(t.Context(), "select id from users where role = 'admin'").Scan(&adminID); err != nil {
		t.Fatal(err)
	}
	if err := db.Super.QueryRow(t.Context(), "select min(id) from lots").Scan(&lotID); err != nil {
		t.Fatal(err)
	}
	if adminID != 1 || lotID != 1 {
		t.Errorf("admin id = %d, lot id = %d, want 1 and 1 after the identity restart", adminID, lotID)
	}
	if prints[0]["noshow"] == "[]" || prints[0]["ticket stay"] == "[]" || prints[0]["demo accounts"] == "[]" {
		t.Errorf("the fingerprint saw no demo states: %v", prints[0])
	}
	if prints[0]["users.created_at"] == "[]" || prints[0]["stays.entered_at"] == "[]" {
		t.Errorf("the fingerprint saw no seeded rows: %v", prints[0])
	}
}

func TestSeedRun_ResetAfterDemoActivityGivesSameState(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := resetEnv(db)
	if _, err := seedRunAt(t, env, demoT); err != nil {
		t.Fatalf("first run: %v", err)
	}
	first := seedFingerprint(t, db, demoT)

	insertSentinelUser(t, db)
	ctx := t.Context()
	var uid, lotID int64
	if err := db.Super.QueryRow(ctx, "select id from users where email = $1", sentinelEmail).Scan(&uid); err != nil {
		t.Fatal(err)
	}
	if err := db.Super.QueryRow(ctx, "select min(id) from lots").Scan(&lotID); err != nil {
		t.Fatal(err)
	}
	for _, q := range []struct {
		name string
		sql  string
		args []any
	}{
		{"lot_closure", `insert into lot_closures (lot_id, period, reason, created_by)
			values ($1, tstzrange(now(), now() + interval '1 hour'), 'demo activity', $2)`, []any{lotID, uid}},
		{"audit_log", `insert into audit_log (actor_kind, actor_user_id, action) values ('user', $1, 'demo.activity')`, []any{uid}},
		{"outbox", `insert into outbox_messages (template, locale, to_address, payload, dedupe_key)
			values ('verify_email', 'es-DO', $1, '{}'::jsonb, 'demo-activity')`, []any{sentinelEmail}},
		{"auth_session", `insert into auth_sessions (user_id, client_kind, absolute_expires_at)
			values ($1, 'web', now() + interval '1 day')`, []any{uid}},
	} {
		if _, err := db.Super.Exec(ctx, q.sql, q.args...); err != nil {
			t.Fatalf("activity %s: %v", q.name, err)
		}
	}
	if _, err := seedRunAt(t, env, demoT); err != nil {
		t.Fatalf("second run: %v", err)
	}
	if sentinelCount(t, db) != 0 {
		t.Error("the driver registered between runs survived the reset")
	}
	requireSameFingerprint(t, first, seedFingerprint(t, db, demoT))
}

func TestSeedRun_ResetNeverLogsSecrets(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := resetEnv(db)
	env["SEED_DEMO_PASSWORD"] = "demo-pw-s3cret-x"
	// The test DB password is short and common ("test"), so it is no needle.
	// application_name rides in the migrator URL and is a marker only that
	// URL carries: if the URL ever reaches the log, the marker does too.
	const marker = "mpk-migrator-marker-7f3a91"
	env["MIGRATOR_DATABASE_URL"] = db.MigratorURL + "&application_name=" + marker
	out, err := seedRunAt(t, env, demoT)
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	secrets := []string{config.DevSeedAdminPassword, "demo-pw-s3cret-x", config.DevSimulatorFleetSecret, config.DevSecretboxKey, marker, env["MIGRATOR_DATABASE_URL"]}
	for _, s := range secrets {
		if strings.Contains(out, s) {
			t.Errorf("stdout leaks a secret: %q", s)
		}
	}
}

func TestSeedRun_ResetRefusesDifferentDatabasesWritesNothing(t *testing.T) {
	db := testsupport.NewTestDB(t)
	insertSentinelUser(t, db)
	for _, tc := range []struct{ name, host, path string }{
		{"database name differs", "", "/some_other_db"},
		{"host differs", "other-host.invalid", ""},
	} {
		u, err := url.Parse(db.AppURL)
		if err != nil {
			t.Fatal(err)
		}
		if tc.host != "" {
			u.Host = tc.host + ":" + u.Port()
		}
		if tc.path != "" {
			u.Path = tc.path
		}
		env := resetEnv(db)
		env["DATABASE_URL"] = u.String()
		out, err := seedRunAt(t, env, demoT)
		if err == nil || !strings.Contains(err.Error(), "DATABASE_URL") || !strings.Contains(err.Error(), "MIGRATOR_DATABASE_URL") {
			t.Errorf("%s: error = %v, want one naming both variables", tc.name, err)
		}
		if sentinelCount(t, db) != 1 || strings.Contains(out, "seed applied") || strings.Contains(out, "demo reset applied") {
			t.Errorf("%s: the run wrote something (out: %s)", tc.name, out)
		}
	}
}

// F12: LoadSeedDemo already refuses the states in production (D2), so this
// passes from the start. It stays as a run-level regression guard.
func TestSeedRun_StatesRefusedInProduction(t *testing.T) {
	db := testsupport.NewTestDB(t)
	env := map[string]string{
		"DATABASE_URL": db.AppURL, "APP_ENV": "production",
		"SEED_DEMO_STATES": "true", "SEED_DEMO_PASSWORD": "mypark-demo-2026",
	}
	out, err := seedRunAt(t, env, demoT)
	if err == nil || !strings.Contains(err.Error(), "SEED_DEMO_STATES") {
		t.Fatalf("run error = %v, want one naming SEED_DEMO_STATES", err)
	}
	var users int
	if err := db.Super.QueryRow(t.Context(), "select count(*) from users").Scan(&users); err != nil {
		t.Fatal(err)
	}
	if users != 0 || strings.Contains(out, "seed applied") || strings.Contains(out, "demo states") {
		t.Errorf("a refused states run wrote something (users %d, out: %s)", users, out)
	}
}
