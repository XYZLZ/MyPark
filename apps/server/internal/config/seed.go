package config

import (
	"bytes"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/go-playground/validator/v10"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/secretbox"
)

// Seed admin variable names (spec 13.1, OC-20).
const (
	EnvSeedAdminEmail     = "SEED_ADMIN_EMAIL"
	EnvSeedAdminFirstName = "SEED_ADMIN_FIRST_NAME"
	EnvSeedAdminLastName  = "SEED_ADMIN_LAST_NAME"
	EnvSeedAdminPassword  = "SEED_ADMIN_PASSWORD"
)

// SeedAdmin is the first admin cmd/seed creates. Build it with LoadSeedAdmin.
// String, GoString and LogValue are redacted: it holds an email, names and a
// password.
type SeedAdmin struct {
	email, firstName, lastName string
	password                   secret.String
}

// Email returns the normalized (trimmed, lowercase) address.
func (s SeedAdmin) Email() string { return s.email }

// FirstName returns the trimmed first name.
func (s SeedAdmin) FirstName() string { return s.firstName }

// LastName returns the trimmed last name.
func (s SeedAdmin) LastName() string { return s.lastName }

// Password returns the initial password. It is a secret.String so it cannot
// be printed by accident.
func (s SeedAdmin) Password() secret.String { return s.password }

// String renders a redacted value, so %v, %+v and %s never print credentials.
func (SeedAdmin) String() string { return "SeedAdmin{" + redacted + "}" }

// GoString renders the same redacted value for %#v.
func (s SeedAdmin) GoString() string { return s.String() }

// LogValue implements slog.LogValuer.
func (SeedAdmin) LogValue() slog.Value { return slog.StringValue(redacted) }

// rawSeed holds the seed variables after trimming, before validation.
type rawSeed struct {
	Email     string `env:"SEED_ADMIN_EMAIL" validate:"required,email,max=254"`
	FirstName string `env:"SEED_ADMIN_FIRST_NAME" validate:"required,min=1,max=60"`
	LastName  string `env:"SEED_ADMIN_LAST_NAME" validate:"required,min=1,max=80"`
	Password  string `env:"SEED_ADMIN_PASSWORD" validate:"required"`
}

// LoadSeedAdmin reads the first-admin variables. It returns ok=false with no
// error when SEED_ADMIN_EMAIL is unset, so the caller skips the admin seed
// with a warning. Once the email is set the rest must be valid, and with
// APP_ENV=production the public development password is refused. Errors name
// variables and never echo a value. Password policy (length, common list) is
// enforced where the account is created.
func LoadSeedAdmin(getenv func(string) string) (SeedAdmin, bool, error) {
	email := strings.ToLower(strings.TrimSpace(getenv(EnvSeedAdminEmail)))
	if email == "" {
		return SeedAdmin{}, false, nil
	}
	raw := rawSeed{
		Email:     email,
		FirstName: strings.TrimSpace(getenv(EnvSeedAdminFirstName)),
		LastName:  strings.TrimSpace(getenv(EnvSeedAdminLastName)),
		Password:  getenv(EnvSeedAdminPassword),
	}
	var errs []error
	if err := envValidator().Struct(raw); err != nil {
		verrs, ok := errors.AsType[validator.ValidationErrors](err)
		if !ok {
			return SeedAdmin{}, false, fmt.Errorf("invalid seed configuration: %w", err)
		}
		for _, fe := range verrs {
			// Every seed variable can hold PII or a secret: never echo one.
			errs = append(errs, envError(fe.Field(), true, fe))
		}
	}
	// Compare the plain value, not a decoded form: the password is not base64.
	// A padded copy of the dev password is the same public value.
	if valueOr(getenv(EnvAppEnv), DefaultEnv) == "production" && strings.TrimSpace(raw.Password) == DevSeedAdminPassword {
		errs = append(errs, fmt.Errorf("%s must not be the development default in production", EnvSeedAdminPassword))
	}
	if len(errs) > 0 {
		return SeedAdmin{}, false, fmt.Errorf("invalid seed configuration: %w", errors.Join(errs...))
	}
	return SeedAdmin{
		email: raw.Email, firstName: raw.FirstName, lastName: raw.LastName,
		password: secret.String(raw.Password),
	}, true, nil
}

// Simulator fleet seed variable names (design M2C-25).
const (
	EnvSeedSimulatorFleet   = "SEED_SIMULATOR_FLEET"
	EnvSimulatorFleetSecret = "SIMULATOR_FLEET_SECRET"
)

// SeedFleet is the configuration cmd/seed needs to provision the simulator
// fleet: the secretbox keyring that seals the device secrets, the card UID
// pepper and the fleet secret the device secrets derive from. When the fleet
// seed is disabled only Enabled is meaningful. String, GoString and LogValue
// are redacted.
type SeedFleet struct {
	enabled bool
	current secretbox.Key
	old     []secretbox.Key
	pepper  []byte
	fleet   secret.Bytes
}

// Enabled reports whether SEED_SIMULATOR_FLEET is true.
func (s SeedFleet) Enabled() bool { return s.enabled }

// SecretboxKeys returns the key that seals new secrets and the rotated-out keys.
func (s SeedFleet) SecretboxKeys() (current secretbox.Key, old []secretbox.Key) {
	return s.current, slices.Clone(s.old)
}

// CardUIDPepper returns a copy of the card UID pepper. Never log it.
func (s SeedFleet) CardUIDPepper() []byte { return slices.Clone(s.pepper) }

// FleetSecret returns a copy of the fleet secret as a redacting type.
func (s SeedFleet) FleetSecret() secret.Bytes { return slices.Clone(s.fleet) }

// String renders a redacted value, so %v, %+v and %s never print key material.
func (SeedFleet) String() string { return "SeedFleet{" + redacted + "}" }

// GoString renders the same redacted value for %#v.
func (s SeedFleet) GoString() string { return s.String() }

// LogValue implements slog.LogValuer.
func (SeedFleet) LogValue() slog.Value { return slog.StringValue(redacted) }

// LoadSeedFleet reads the simulator fleet seed variables. With
// SEED_SIMULATOR_FLEET unset or false it returns a disabled SeedFleet and
// ignores every other variable. When true it requires the secretbox keyring,
// CARD_UID_PEPPER and SIMULATOR_FLEET_SECRET (base64, at least 32 bytes each,
// the pepper rule), and with APP_ENV=production it refuses the committed dev
// values. Errors name variables and never include a value.
func LoadSeedFleet(getenv func(string) string) (SeedFleet, error) {
	flag := strings.TrimSpace(getenv(EnvSeedSimulatorFleet))
	if flag == "" {
		return SeedFleet{}, nil
	}
	enabled, err := strconv.ParseBool(flag)
	if err != nil {
		return SeedFleet{}, fmt.Errorf("%s must be true or false", EnvSeedSimulatorFleet)
	}
	if !enabled {
		return SeedFleet{}, nil
	}
	production := valueOr(getenv(EnvAppEnv), DefaultEnv) == "production"
	var errs []error
	current, old, err := ParseSecretboxKeys(getenv(EnvSecretboxKeyID), getenv(EnvSecretboxKey), getenv(EnvSecretboxOldKeys), production)
	if err != nil {
		errs = append(errs, err)
	}
	pepper, err := loadSecretVar(getenv, EnvCardUIDPepper, DevCardUIDPepper, production)
	if err != nil {
		errs = append(errs, err)
	}
	fleet, err := loadSecretVar(getenv, EnvSimulatorFleetSecret, DevSimulatorFleetSecret, production)
	if err != nil {
		errs = append(errs, err)
	}
	if len(errs) > 0 {
		return SeedFleet{}, fmt.Errorf("invalid seed configuration: %w", errors.Join(errs...))
	}
	return SeedFleet{enabled: true, current: current, old: old, pepper: pepper, fleet: secret.Bytes(fleet)}, nil
}

// loadSecretVar reads a required base64 variable of at least minPepperLen
// bytes and refuses the committed dev value in production.
func loadSecretVar(getenv func(string) string, name, dev string, production bool) ([]byte, error) {
	raw := strings.TrimSpace(getenv(name))
	if raw == "" {
		return nil, fmt.Errorf("%s is required", name)
	}
	b, err := decodeKey(name, raw, minPepperLen, false)
	if err != nil {
		return nil, err
	}
	if production && bytes.Equal(b, devBytes(dev)) {
		return nil, fmt.Errorf("%s must not be the development default in production", name)
	}
	return b, nil
}

// EnvSeedSimulatorDrivers enables the simulated driver seed (M3B-44).
const EnvSeedSimulatorDrivers = "SEED_SIMULATOR_DRIVERS"

// SeedDrivers is the configuration cmd/seed needs to provision the simulated
// drivers: the fleet secret their passwords derive from. When the seed is
// disabled only Enabled is meaningful. String, GoString and LogValue are
// redacted.
type SeedDrivers struct {
	enabled bool
	fleet   secret.Bytes
}

// Enabled reports whether SEED_SIMULATOR_DRIVERS is true.
func (s SeedDrivers) Enabled() bool { return s.enabled }

// FleetSecret returns a copy of the fleet secret as a redacting type.
func (s SeedDrivers) FleetSecret() secret.Bytes { return slices.Clone(s.fleet) }

// String renders a redacted value, so %v, %+v and %s never print the secret.
func (SeedDrivers) String() string { return "SeedDrivers{" + redacted + "}" }

// GoString renders the same redacted value for %#v.
func (s SeedDrivers) GoString() string { return s.String() }

// LogValue implements slog.LogValuer.
func (SeedDrivers) LogValue() slog.Value { return slog.StringValue(redacted) }

// LoadSeedDrivers reads the simulated driver seed variables. With
// SEED_SIMULATOR_DRIVERS unset or false it returns a disabled value and
// ignores every other variable. When true it refuses APP_ENV=production
// outright (the accounts have known emails and derivable passwords) and
// requires SIMULATOR_FLEET_SECRET under the fleet seed's rule. Errors name variables and never include a value.
func LoadSeedDrivers(getenv func(string) string) (SeedDrivers, error) {
	flag := strings.TrimSpace(getenv(EnvSeedSimulatorDrivers))
	if flag == "" {
		return SeedDrivers{}, nil
	}
	enabled, err := strconv.ParseBool(flag)
	if err != nil {
		return SeedDrivers{}, fmt.Errorf("%s must be true or false", EnvSeedSimulatorDrivers)
	}
	if !enabled {
		return SeedDrivers{}, nil
	}
	production := valueOr(getenv(EnvAppEnv), DefaultEnv) == "production"
	if production {
		// Known emails with a derivable password: development only (design R7).
		return SeedDrivers{}, fmt.Errorf("%s must not be true in production", EnvSeedSimulatorDrivers)
	}
	fleet, err := loadSecretVar(getenv, EnvSimulatorFleetSecret, DevSimulatorFleetSecret, production)
	if err != nil {
		return SeedDrivers{}, fmt.Errorf("invalid seed configuration: %w", err)
	}
	return SeedDrivers{enabled: true, fleet: secret.Bytes(fleet)}, nil
}

// EnvSeedHistoryWeeks sets how many weeks of synthetic analytics history
// cmd/seed writes (A21). Unset or 0 means off.
const EnvSeedHistoryWeeks = "SEED_HISTORY_WEEKS"

// maxSeedHistoryWeeks is the largest accepted SEED_HISTORY_WEEKS.
const maxSeedHistoryWeeks = 12

// SeedHistory is the analytics history seed configuration. The zero value is
// disabled.
type SeedHistory struct{ weeks int }

// Enabled reports whether a history is to be seeded.
func (s SeedHistory) Enabled() bool { return s.weeks > 0 }

// Weeks returns how many weeks of history to seed; 0 when disabled.
func (s SeedHistory) Weeks() int { return s.weeks }

// LoadSeedHistory reads SEED_HISTORY_WEEKS. Unset or 0 returns a disabled
// value. 1..12 enables the seed. Anything else is an error, and so is a
// positive value with APP_ENV=production (the accounts and stays are
// synthetic). Errors name the variable and never echo the value.
func LoadSeedHistory(getenv func(string) string) (SeedHistory, error) {
	raw := strings.TrimSpace(getenv(EnvSeedHistoryWeeks))
	if raw == "" {
		return SeedHistory{}, nil
	}
	weeks, err := strconv.Atoi(raw)
	if err != nil || weeks < 0 || weeks > maxSeedHistoryWeeks {
		return SeedHistory{}, fmt.Errorf("%s must be a whole number from 0 to %d", EnvSeedHistoryWeeks, maxSeedHistoryWeeks)
	}
	if weeks > 0 && valueOr(getenv(EnvAppEnv), DefaultEnv) == "production" {
		return SeedHistory{}, fmt.Errorf("%s must not be above 0 in production", EnvSeedHistoryWeeks)
	}
	return SeedHistory{weeks: weeks}, nil
}

// Demo seed variable names (M5 demo-ready base, D1 to D5).
const (
	EnvSeedDemoReset    = "SEED_DEMO_RESET"
	EnvSeedDemoStates   = "SEED_DEMO_STATES"
	EnvSeedDemoPassword = "SEED_DEMO_PASSWORD"
	// EnvMigratorDatabaseURL is the table owner's URL. cmd/migrate reads the
	// same variable; the demo reset needs the owner because mypark_app cannot
	// TRUNCATE.
	EnvMigratorDatabaseURL = "MIGRATOR_DATABASE_URL"
)

// minDemoPasswordLen is the shortest accepted SEED_DEMO_PASSWORD (D5).
const minDemoPasswordLen = 12

// SeedDemo is the configuration of the demo reset and the pre-staged demo
// states. The zero value is disabled. String, GoString and LogValue are
// redacted: it holds the owner connection URL and the demo password.
type SeedDemo struct {
	reset, states bool
	password      secret.String
	migratorURL   string
}

// Reset reports whether SEED_DEMO_RESET is true: truncate everything first.
func (s SeedDemo) Reset() bool { return s.reset }

// States reports whether SEED_DEMO_STATES is true.
func (s SeedDemo) States() bool { return s.states }

// Password returns the demo accounts' password. It is a secret.String so it
// cannot be printed by accident.
func (s SeedDemo) Password() secret.String { return s.password }

// MigratorURL returns the table owner's connection URL; empty unless Reset.
// It carries credentials: never log it.
func (s SeedDemo) MigratorURL() string { return s.migratorURL }

// String renders a redacted value, so %v, %+v and %s never print credentials.
func (SeedDemo) String() string { return "SeedDemo{" + redacted + "}" }

// GoString renders the same redacted value for %#v.
func (s SeedDemo) GoString() string { return s.String() }

// LogValue implements slog.LogValuer.
func (SeedDemo) LogValue() slog.Value { return slog.StringValue(redacted) }

// parseBoolVar reads an optional boolean variable: unset or blank is false.
func parseBoolVar(getenv func(string) string, name string) (bool, error) {
	raw := strings.TrimSpace(getenv(name))
	if raw == "" {
		return false, nil
	}
	v, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("%s must be true or false", name)
	}
	return v, nil
}

// LoadSeedDemo reads the demo seed variables. With both flags unset or false
// it returns a disabled value and ignores every other variable.
//
// SEED_DEMO_RESET=true deletes every row of the database, so it needs, all
// checked here before any connection is opened: APP_ENV set explicitly to
// "development" (the default is not trusted, and anything else, production
// included, is refused), a valid MIGRATOR_DATABASE_URL, SEED_ADMIN_EMAIL (the
// truncate deletes every admin) and SEED_SIMULATOR_FLEET=true (it deletes
// the devices and cards the simulator needs). SEED_DEMO_STATES=true is
// refused in production and needs SEED_DEMO_PASSWORD of at least 12
// characters. Errors name variables and never include a value.
func LoadSeedDemo(getenv func(string) string) (SeedDemo, error) {
	var errs []error
	reset, err := parseBoolVar(getenv, EnvSeedDemoReset)
	if err != nil {
		errs = append(errs, err)
	}
	states, err := parseBoolVar(getenv, EnvSeedDemoStates)
	if err != nil {
		errs = append(errs, err)
	}
	if len(errs) > 0 {
		return SeedDemo{}, fmt.Errorf("invalid seed configuration: %w", errors.Join(errs...))
	}
	out := SeedDemo{reset: reset, states: states}
	if reset {
		if strings.TrimSpace(getenv(EnvAppEnv)) != "development" {
			errs = append(errs, fmt.Errorf("%s must be set to development explicitly to run %s", EnvAppEnv, EnvSeedDemoReset))
		}
		if ownerURL, err := DatabaseURLFrom(getenv, EnvMigratorDatabaseURL); err != nil {
			errs = append(errs, err)
		} else {
			out.migratorURL = ownerURL
			// The reset empties the migrator's database and the seed then fills
			// DATABASE_URL's: they must be the same one.
			appURL, appErr := DatabaseURLFrom(getenv, EnvDatabaseURL)
			appID, appOK := dbIdentity(appURL)
			ownerID, ownerOK := dbIdentity(ownerURL)
			switch {
			case appErr != nil:
				errs = append(errs, appErr)
			case !appOK || !ownerOK || appID != ownerID:
				errs = append(errs, fmt.Errorf("%s and %s must point at the same host, port and database to run %s",
					EnvDatabaseURL, EnvMigratorDatabaseURL, EnvSeedDemoReset))
			}
		}
		if strings.TrimSpace(getenv(EnvSeedAdminEmail)) == "" {
			errs = append(errs, fmt.Errorf("%s is required with %s: the reset deletes every admin", EnvSeedAdminEmail, EnvSeedDemoReset))
		}
		if fleet, err := parseBoolVar(getenv, EnvSeedSimulatorFleet); err != nil || !fleet {
			errs = append(errs, fmt.Errorf("%s must be true with %s: the reset deletes the simulator devices and cards", EnvSeedSimulatorFleet, EnvSeedDemoReset))
		}
	}
	if states {
		if valueOr(getenv(EnvAppEnv), DefaultEnv) == "production" {
			errs = append(errs, fmt.Errorf("%s must not be true in production", EnvSeedDemoStates))
		}
		pw := getenv(EnvSeedDemoPassword)
		if utf8.RuneCountInString(strings.TrimSpace(pw)) < minDemoPasswordLen {
			errs = append(errs, fmt.Errorf("%s must have at least %d characters with %s", EnvSeedDemoPassword, minDemoPasswordLen, EnvSeedDemoStates))
		}
		out.password = secret.String(pw)
	}
	if len(errs) > 0 {
		return SeedDemo{}, fmt.Errorf("invalid seed configuration: %w", errors.Join(errs...))
	}
	return out, nil
}

// dbIdentity is the part of a connection URL that names a database: host,
// port and database name, as the connection itself reads them. Credentials
// are left out on purpose.
//
// It asks pgconn.ParseConfig, the parser the real connection uses, because
// net/url disagrees with it (a ";" in a query value, an "@" after the
// netloc), and a guard that parses differently from the connection fails
// open. It fails closed (ok=false, so the reset is refused) when the parse
// errors, when the URL lists several hosts, when the host is empty or a
// path (unix-socket URLs are refused since the demo target is TCP), and when
// the database name is empty: pgx then sends no database and PostgreSQL uses
// the user name, so two such URLs can agree here yet reach different databases.
//
// It also refuses any URL whose query names host, hostaddr, port, dbname,
// database or service, even when both URLs agree: those keys override the
// netloc, so the identity would no longer be readable from the URL alone.
func dbIdentity(raw string) (string, bool) {
	cfg, err := pgconn.ParseConfig(raw)
	if err != nil || cfg.Host == "" || strings.HasPrefix(cfg.Host, "/") || cfg.Database == "" {
		return "", false
	}
	// With sslmode=prefer (the default) pgconn adds a plaintext fallback to
	// the same host and port; only a fallback that names another one is a
	// multi-host URL.
	for _, fb := range cfg.Fallbacks {
		if fb.Host != cfg.Host || fb.Port != cfg.Port {
			return "", false
		}
	}
	if _, query, found := strings.Cut(raw, "?"); found {
		// Split on "&" only, like pgx: url.Query would drop a pair that holds ";".
		for pair := range strings.SplitSeq(query, "&") {
			key, _, _ := strings.Cut(pair, "=")
			if k, err := url.QueryUnescape(key); err == nil {
				key = k
			}
			switch strings.ToLower(key) {
			case "host", "hostaddr", "port", "dbname", "database", "service":
				return "", false
			}
		}
	}
	return fmt.Sprintf("%s:%d/%s", strings.ToLower(cfg.Host), cfg.Port, cfg.Database), true
}
