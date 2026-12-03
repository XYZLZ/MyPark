package config_test

import (
	"fmt"
	"log/slog"
	"strings"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/config"
)

func seedEnv(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestLoadSeedAdmin_UnsetSkips_ProductionRefusesDevPassword(t *testing.T) {
	// Unset email: skip, no error, in any environment.
	for _, appEnv := range []string{"", "development", "production"} {
		_, ok, err := config.LoadSeedAdmin(seedEnv(map[string]string{"APP_ENV": appEnv}))
		if ok || err != nil {
			t.Errorf("APP_ENV=%q unset: ok=%v err=%v, want skip", appEnv, ok, err)
		}
	}
	full := func(appEnv, pw string) map[string]string {
		return map[string]string{
			"APP_ENV": appEnv, "SEED_ADMIN_EMAIL": " Admin@MyPark.local ", "SEED_ADMIN_FIRST_NAME": " MyPark ",
			"SEED_ADMIN_LAST_NAME": "Admin", "SEED_ADMIN_PASSWORD": pw,
		}
	}
	s, ok, err := config.LoadSeedAdmin(seedEnv(full("development", config.DevSeedAdminPassword)))
	if err != nil || !ok {
		t.Fatalf("development with the dev password: ok=%v err=%v", ok, err)
	}
	if s.Email() != "admin@mypark.local" || s.FirstName() != "MyPark" || s.LastName() != "Admin" || s.Password().Reveal() != config.DevSeedAdminPassword {
		t.Errorf("accessors = %q %q %q", s.Email(), s.FirstName(), s.LastName())
	}
	_, ok, err = config.LoadSeedAdmin(seedEnv(full("production", config.DevSeedAdminPassword)))
	if ok || err == nil || !strings.Contains(err.Error(), "SEED_ADMIN_PASSWORD") {
		t.Fatalf("production with the dev password: ok=%v err=%v, want a refusal naming the variable", ok, err)
	}
	if strings.Contains(err.Error(), config.DevSeedAdminPassword) {
		t.Errorf("error echoes the password: %v", err)
	}
	if _, ok, err := config.LoadSeedAdmin(seedEnv(full("production", "A-real-prod-secret-91"))); err != nil || !ok {
		t.Errorf("production with its own password: ok=%v err=%v", ok, err)
	}
}

func TestLoadSeedAdmin_ValidationNamesVariablesWithoutValues(t *testing.T) {
	base := func() map[string]string {
		return map[string]string{
			"SEED_ADMIN_EMAIL": "admin@mypark.local", "SEED_ADMIN_FIRST_NAME": "MyPark",
			"SEED_ADMIN_LAST_NAME": "Admin", "SEED_ADMIN_PASSWORD": "Some-long-secret-77",
		}
	}
	for name, tc := range map[string]struct {
		key, val, want string
	}{
		"bad email":      {"SEED_ADMIN_EMAIL", "not-an-email", "SEED_ADMIN_EMAIL"},
		"missing first":  {"SEED_ADMIN_FIRST_NAME", "", "SEED_ADMIN_FIRST_NAME"},
		"blank last":     {"SEED_ADMIN_LAST_NAME", "   ", "SEED_ADMIN_LAST_NAME"},
		"long first":     {"SEED_ADMIN_FIRST_NAME", strings.Repeat("a", 61), "SEED_ADMIN_FIRST_NAME"},
		"long last":      {"SEED_ADMIN_LAST_NAME", strings.Repeat("a", 81), "SEED_ADMIN_LAST_NAME"},
		"missing secret": {"SEED_ADMIN_PASSWORD", "", "SEED_ADMIN_PASSWORD"},
	} {
		m := base()
		m[tc.key] = tc.val
		_, ok, err := config.LoadSeedAdmin(seedEnv(m))
		if ok || err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: ok=%v err=%v", name, ok, err)
			continue
		}
		if strings.Contains(err.Error(), "Some-long-secret-77") || strings.Contains(err.Error(), "not-an-email") {
			t.Errorf("%s: error echoes a value: %v", name, err)
		}
	}
}

func TestSeedAdmin_Redacted(t *testing.T) {
	s, ok, err := config.LoadSeedAdmin(seedEnv(map[string]string{
		"SEED_ADMIN_EMAIL": "admin@mypark.local", "SEED_ADMIN_FIRST_NAME": "MyPark",
		"SEED_ADMIN_LAST_NAME": "Admin", "SEED_ADMIN_PASSWORD": config.DevSeedAdminPassword,
	}))
	if err != nil || !ok {
		t.Fatal(ok, err)
	}
	for _, verb := range []string{"%v", "%+v", "%#v", "%s"} {
		for _, val := range []any{s, &s} {
			out := fmt.Sprintf(verb, val)
			if strings.Contains(out, config.DevSeedAdminPassword) || strings.Contains(out, "admin@mypark.local") {
				t.Errorf("%s leaks: %s", verb, out)
			}
		}
	}
}

func TestLoadSeedDrivers(t *testing.T) {
	env := seedEnv
	for _, v := range []string{"", "false"} {
		d, err := config.LoadSeedDrivers(env(map[string]string{"SEED_SIMULATOR_DRIVERS": v, "SIMULATOR_FLEET_SECRET": "!!"}))
		if err != nil || d.Enabled() {
			t.Errorf("flag %q: enabled=%v err=%v, want disabled and no error", v, d.Enabled(), err)
		}
	}
	d, err := config.LoadSeedDrivers(env(map[string]string{"SEED_SIMULATOR_DRIVERS": "true", "SIMULATOR_FLEET_SECRET": config.DevSimulatorFleetSecret}))
	if err != nil || !d.Enabled() || len(d.FleetSecret().Reveal()) != 32 {
		t.Fatalf("enabled: %v %v", d.Enabled(), err)
	}
	if s := fmt.Sprintf("%v %+v %#v %s", d, d, d, d); strings.Contains(s, "WXDX") {
		t.Errorf("SeedDrivers prints its secret: %s", s)
	}
	_, err = config.LoadSeedDrivers(env(map[string]string{"SEED_SIMULATOR_DRIVERS": "true", "APP_ENV": "production", "SIMULATOR_FLEET_SECRET": config.DevSimulatorFleetSecret}))
	if err == nil || !strings.Contains(err.Error(), "must not be true in production") {
		t.Errorf("production with the dev secret: err = %v", err)
	}
	_, err = config.LoadSeedDrivers(env(map[string]string{"SEED_SIMULATOR_DRIVERS": "true"}))
	if err == nil || !strings.Contains(err.Error(), "SIMULATOR_FLEET_SECRET is required") {
		t.Errorf("missing secret: err = %v", err)
	}
}

func TestLoadSeedDrivers_RefusedInProductionWhateverTheSecret(t *testing.T) {
	_, err := config.LoadSeedDrivers(seedEnv(map[string]string{
		"SEED_SIMULATOR_DRIVERS": "true", "APP_ENV": "production", "SIMULATOR_FLEET_SECRET": b64(32, 9),
	}))
	if err == nil || !strings.Contains(err.Error(), "SEED_SIMULATOR_DRIVERS must not be true in production") {
		t.Errorf("production with a custom secret: err = %v", err)
	}
	if err == nil || strings.Contains(err.Error(), b64(32, 9)) {
		t.Errorf("error echoes the secret: %v", err)
	}
}

func TestLoadSeedHistory(t *testing.T) {
	for _, v := range []string{"", "0", " 0 "} {
		h, err := config.LoadSeedHistory(seedEnv(map[string]string{"SEED_HISTORY_WEEKS": v}))
		if err != nil || h.Enabled() || h.Weeks() != 0 {
			t.Errorf("%q: enabled=%v weeks=%d err=%v, want off", v, h.Enabled(), h.Weeks(), err)
		}
	}
	for v, want := range map[string]int{"8": 8, "1": 1, "12": 12} {
		h, err := config.LoadSeedHistory(seedEnv(map[string]string{"SEED_HISTORY_WEEKS": v}))
		if err != nil || !h.Enabled() || h.Weeks() != want {
			t.Errorf("%q: enabled=%v weeks=%d err=%v, want %d", v, h.Enabled(), h.Weeks(), err, want)
		}
	}
	for _, v := range []string{"13", "-1", "x", "1.5"} {
		_, err := config.LoadSeedHistory(seedEnv(map[string]string{"SEED_HISTORY_WEEKS": v}))
		if err == nil || !strings.Contains(err.Error(), "SEED_HISTORY_WEEKS") || strings.Contains(err.Error(), v+" ") {
			t.Errorf("%q: err = %v, want one naming SEED_HISTORY_WEEKS", v, err)
		}
	}
	_, err := config.LoadSeedHistory(seedEnv(map[string]string{"SEED_HISTORY_WEEKS": "8", "APP_ENV": "production"}))
	if err == nil || !strings.Contains(err.Error(), "SEED_HISTORY_WEEKS") {
		t.Errorf("production with 8: err = %v, want a refusal", err)
	}
	h, err := config.LoadSeedHistory(seedEnv(map[string]string{"SEED_HISTORY_WEEKS": "0", "APP_ENV": "production"}))
	if err != nil || h.Enabled() {
		t.Errorf("production with 0: enabled=%v err=%v, want off", h.Enabled(), err)
	}
}

const demoMigratorURL = "postgres://mypark_migrator:m1grat0r-s3cret@db.internal:5432/mypark"
const demoAppURL = "postgres://mypark_app:4pp-s3cret@db.internal:5432/mypark"

// demoResetEnv is a complete, valid reset configuration.
func demoResetEnv(over map[string]string) map[string]string {
	env := map[string]string{
		"APP_ENV": "development", "SEED_DEMO_RESET": "true",
		"DATABASE_URL": demoAppURL, "MIGRATOR_DATABASE_URL": demoMigratorURL, "SEED_ADMIN_EMAIL": "admin@mypark.local",
		"SEED_SIMULATOR_FLEET": "true",
	}
	for k, v := range over {
		env[k] = v
	}
	return env
}

func TestLoadSeedDemo_UnsetIsDisabledAndIgnoresTheRest(t *testing.T) {
	s, err := config.LoadSeedDemo(seedEnv(map[string]string{"APP_ENV": "production"}))
	if err != nil || s.Reset() || s.States() {
		t.Fatalf("unset: reset=%v states=%v err=%v, want disabled", s.Reset(), s.States(), err)
	}
	if _, err := config.LoadSeedDemo(seedEnv(map[string]string{"SEED_DEMO_RESET": "maybe"})); err == nil ||
		!strings.Contains(err.Error(), "SEED_DEMO_RESET") {
		t.Errorf("garbage flag error = %v, want one naming SEED_DEMO_RESET", err)
	}
	s, err = config.LoadSeedDemo(seedEnv(demoResetEnv(nil)))
	if err != nil || !s.Reset() || s.MigratorURL() != demoMigratorURL {
		t.Fatalf("valid reset: reset=%v err=%v", s.Reset(), err)
	}
}

func TestLoadSeedDemo_ResetNeedsExplicitDevelopment(t *testing.T) {
	for _, appEnv := range []string{"", "  ", "production", "staging", "test", "Development"} {
		_, err := config.LoadSeedDemo(seedEnv(demoResetEnv(map[string]string{"APP_ENV": appEnv})))
		if err == nil || !strings.Contains(err.Error(), "APP_ENV") {
			t.Errorf("APP_ENV=%q: error = %v, want one naming APP_ENV", appEnv, err)
		}
	}
	// Absent key, not just an empty one: the default must not stand in.
	env := demoResetEnv(nil)
	delete(env, "APP_ENV")
	if _, err := config.LoadSeedDemo(seedEnv(env)); err == nil || !strings.Contains(err.Error(), "APP_ENV") {
		t.Errorf("APP_ENV absent: error = %v, want one naming APP_ENV", err)
	}
}

func TestLoadSeedDemo_ResetNeedsMigratorURLAndAdminEmail(t *testing.T) {
	for _, tc := range []struct{ name, bad, want string }{
		{"url unset", "", "MIGRATOR_DATABASE_URL"},
		{"url garbage", "s3cret-not-a-url", "MIGRATOR_DATABASE_URL"},
	} {
		_, err := config.LoadSeedDemo(seedEnv(demoResetEnv(map[string]string{"MIGRATOR_DATABASE_URL": tc.bad})))
		if err == nil || !strings.Contains(err.Error(), tc.want) || (tc.bad != "" && strings.Contains(err.Error(), tc.bad)) {
			t.Errorf("%s: error = %v", tc.name, err)
		}
	}
	for _, email := range []string{"", "   "} {
		_, err := config.LoadSeedDemo(seedEnv(demoResetEnv(map[string]string{"SEED_ADMIN_EMAIL": email})))
		if err == nil || !strings.Contains(err.Error(), "SEED_ADMIN_EMAIL") {
			t.Errorf("SEED_ADMIN_EMAIL=%q: error = %v", email, err)
		}
	}
}

func TestLoadSeedDemo_ResetRequiresFleet(t *testing.T) {
	for _, v := range []string{"", "false", "0"} {
		_, err := config.LoadSeedDemo(seedEnv(demoResetEnv(map[string]string{"SEED_SIMULATOR_FLEET": v})))
		if err == nil || !strings.Contains(err.Error(), "SEED_SIMULATOR_FLEET") {
			t.Errorf("SEED_SIMULATOR_FLEET=%q: error = %v", v, err)
		}
	}
}

func TestLoadSeedDemo_ResetRefusalsNeverEchoValues(t *testing.T) {
	_, err := config.LoadSeedDemo(seedEnv(demoResetEnv(map[string]string{"APP_ENV": "production-s3cret"})))
	if err == nil || strings.Contains(err.Error(), "production-s3cret") || strings.Contains(err.Error(), "m1grat0r") {
		t.Errorf("error = %v, want one that echoes no value", err)
	}
}

func TestLoadSeedDemo_StatesRefusedInProduction(t *testing.T) {
	env := map[string]string{"APP_ENV": "production", "SEED_DEMO_STATES": "true", "SEED_DEMO_PASSWORD": "a-long-enough-password"}
	_, err := config.LoadSeedDemo(seedEnv(env))
	if err == nil || !strings.Contains(err.Error(), "SEED_DEMO_STATES") {
		t.Fatalf("error = %v, want one naming SEED_DEMO_STATES", err)
	}
	env["SEED_DEMO_STATES"] = "false"
	if _, err := config.LoadSeedDemo(seedEnv(env)); err != nil {
		t.Errorf("states off in production: %v", err)
	}
}

func TestLoadSeedDemo_StatesNeedPasswordOf12(t *testing.T) {
	env := func(pw string) map[string]string {
		return map[string]string{"SEED_DEMO_STATES": "true", "SEED_DEMO_PASSWORD": pw}
	}
	for _, pw := range []string{"", "elevenchars", strings.Repeat(" ", 14), "  elevenchars  "} {
		_, err := config.LoadSeedDemo(seedEnv(env(pw)))
		if err == nil || !strings.Contains(err.Error(), "SEED_DEMO_PASSWORD") || (pw != "" && strings.Contains(err.Error(), pw)) {
			t.Errorf("password %q: error = %v", pw, err)
		}
	}
	s, err := config.LoadSeedDemo(seedEnv(env("twelve-chars")))
	if err != nil || !s.States() || s.Password().Reveal() != "twelve-chars" {
		t.Fatalf("12 chars: states=%v err=%v", s.States(), err)
	}
}

func TestSeedDemo_StringRedacts(t *testing.T) {
	s, err := config.LoadSeedDemo(seedEnv(demoResetEnv(map[string]string{
		"SEED_DEMO_STATES": "true", "SEED_DEMO_PASSWORD": "demo-pw-s3cret-x",
	})))
	if err != nil {
		t.Fatal(err)
	}
	var buf strings.Builder
	slog.New(slog.NewJSONHandler(&buf, nil)).Info("cfg", "demo", s)
	outs := []string{buf.String()}
	for _, verb := range []string{"%v", "%+v", "%#v", "%s"} {
		for _, val := range []any{s, &s} {
			outs = append(outs, fmt.Sprintf(verb, val))
		}
	}
	for _, out := range outs {
		if strings.Contains(out, "demo-pw-s3cret-x") || strings.Contains(out, "m1grat0r") || strings.Contains(out, "db.internal") {
			t.Errorf("output leaks: %s", out)
		}
	}
}

func TestLoadSeedDemo_ResetRefusesDifferentDatabases(t *testing.T) {
	for _, tc := range []struct{ name, appURL string }{
		{"database name differs", "postgres://mypark_app:4pp-s3cret@db.internal:5432/other"},
		{"host differs", "postgres://mypark_app:4pp-s3cret@prod.internal:5432/mypark"},
		{"port differs", "postgres://mypark_app:4pp-s3cret@db.internal:6543/mypark"},
	} {
		_, err := config.LoadSeedDemo(seedEnv(demoResetEnv(map[string]string{"DATABASE_URL": tc.appURL})))
		if err == nil || !strings.Contains(err.Error(), "DATABASE_URL") || !strings.Contains(err.Error(), "MIGRATOR_DATABASE_URL") {
			t.Errorf("%s: error = %v, want one naming both variables", tc.name, err)
			continue
		}
		for _, leak := range []string{"4pp-s3cret", "m1grat0r", "prod.internal", "other"} {
			if strings.Contains(err.Error(), leak) {
				t.Errorf("%s: error echoes %q: %v", tc.name, leak, err)
			}
		}
	}
	// Same database with different credentials and an explicit default port is fine.
	env := demoResetEnv(map[string]string{"DATABASE_URL": "postgres://x:y@DB.internal/mypark?sslmode=disable"})
	if _, err := config.LoadSeedDemo(seedEnv(env)); err != nil {
		t.Errorf("same database, other credentials: %v", err)
	}
}

// pgx applies query parameters after the URL's netloc, so these keys can send
// the connection somewhere the netloc does not show: the guard fails closed.
func TestLoadSeedDemo_ResetRefusesConnectionOverridesInTheQuery(t *testing.T) {
	const app, owner = "postgres://mypark_app:4pp-s3cret@db.internal:5432/mypark", demoMigratorURL
	for _, tc := range []struct{ name, appURL, ownerURL string }{
		{"host on one side", app + "?host=prod.internal", owner},
		{"host on the owner side", app, owner + "?host=prod.internal"},
		{"port", app + "?port=6543", owner},
		{"hostaddr", app, owner + "?hostaddr=10.0.0.9"},
		{"dbname", app + "?dbname=other", owner},
		{"database", app, owner + "?database=other"},
		{"service", app + "?service=prod", owner},
		{"same host on both sides", app + "?host=prod.internal", owner + "?host=prod.internal"},
		{"key case", app + "?HOST=prod.internal", owner},
		{"after other params", app + "?sslmode=disable&Port=6543", owner},
		{"unix socket", app, "postgres:///mypark?host=/var/run/postgresql"},
		{"semicolon in a query value", "postgres://db.internal/mypark?dbname=prod;x", owner},
		{"semicolon, owner side", app, "postgres://mypark_migrator@db.internal/mypark?dbname=prod;x"},
		{"at sign after the query mark", "postgres://db.internal?x=@evil.internal", owner},
		{"at sign after the fragment mark", "postgres://db.internal#@evil.internal", owner},
		{"at sign, owner side", app, "postgres://db.internal?x=@evil.internal"},
		{"multi-host", "postgres://mypark_app@db.internal:5432,other.internal:5432/mypark", owner},
		{"multi-host, owner side", app, "postgres://mypark_migrator@db.internal:5432,other.internal:5432/mypark"},
	} {
		_, err := config.LoadSeedDemo(seedEnv(demoResetEnv(map[string]string{
			"DATABASE_URL": tc.appURL, "MIGRATOR_DATABASE_URL": tc.ownerURL,
		})))
		if err == nil || !strings.Contains(err.Error(), "DATABASE_URL") || !strings.Contains(err.Error(), "MIGRATOR_DATABASE_URL") {
			t.Errorf("%s: error = %v, want one naming both variables", tc.name, err)
			continue
		}
		for _, leak := range []string{"4pp-s3cret", "m1grat0r", "prod.internal", "6543", "10.0.0.9", "/var/run", "evil.internal", "other.internal", "prod;x"} {
			if strings.Contains(err.Error(), leak) {
				t.Errorf("%s: error echoes %q: %v", tc.name, leak, err)
			}
		}
	}
}

// With no database name pgx leaves the startup message without one and
// PostgreSQL uses the user name instead, so the URL alone does not name the
// database: the guard fails closed.
func TestLoadSeedDemo_ResetRefusesAnEmptyDatabaseName(t *testing.T) {
	for _, tc := range []struct{ name, appURL, ownerURL string }{
		{"two users, no database", "postgres://mypark_app@db.internal:5432", "postgres://mypark_migrator@db.internal:5432"},
		{"at-sign forms with other query strings", "postgres://db.internal?x=@evil.internal", "postgres://db.internal?y=@evil.internal"},
		{"same user, no database on both sides", "postgres://mypark_app@db.internal:5432", "postgres://mypark_app@db.internal:5432/"},
	} {
		_, err := config.LoadSeedDemo(seedEnv(demoResetEnv(map[string]string{
			"DATABASE_URL": tc.appURL, "MIGRATOR_DATABASE_URL": tc.ownerURL,
		})))
		if err == nil || !strings.Contains(err.Error(), "DATABASE_URL") || !strings.Contains(err.Error(), "MIGRATOR_DATABASE_URL") {
			t.Errorf("%s: error = %v, want one naming both variables", tc.name, err)
			continue
		}
		for _, leak := range []string{"mypark_app", "mypark_migrator", "db.internal", "evil.internal"} {
			if strings.Contains(err.Error(), leak) {
				t.Errorf("%s: error echoes %q: %v", tc.name, leak, err)
			}
		}
	}
}
