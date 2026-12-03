// Command seed creates the pilot parking lot, its 280 spaces, the initial
// legal documents, the default tariff, optionally the simulator fleet and its employee cards and, when none exists, the first admin in the database at
// DATABASE_URL. Seeding is DML only, so it runs as the app role mypark_app.
// It is idempotent and safe to run on every compose start.
package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/config"
	"github.com/XYZLZ/MyPark/apps/server/internal/demo"
	"github.com/XYZLZ/MyPark/apps/server/internal/devicefleet"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/analytics/seedhistory"
	auditpg "github.com/XYZLZ/MyPark/apps/server/internal/features/audit/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/auth"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/devices"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/legal"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/lots"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/vehicles"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/hashing"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/secretbox"
)

// seedMaxConns is enough: the seed runs in a single transaction.
const seedMaxConns = 2

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Getenv, os.Stdout, clock.System{}); err != nil {
		fmt.Fprintln(os.Stderr, "seed:", err)
		stop()
		os.Exit(1)
	}
}

// run seeds the pilot lot, the legal documents, the tariff, the simulator
// fleet (SEED_SIMULATOR_FLEET), the simulated drivers (SEED_SIMULATOR_DRIVERS) and the first admin in one
// transaction and logs the lot id. With SEED_HISTORY_WEEKS it then writes the analytics history in a second
// transaction. With SEED_DEMO_STATES it then writes the pre-staged demo states
// (demo.SeedStates) in a third one. With SEED_DEMO_RESET it first empties the database as the table
// owner (demo.Reset), behind the guards of config.LoadSeedDemo. All time comes
// from clk. The reset commits before the base seed starts, so a base seed
// that then fails leaves an empty database until the reset is run again.
// The admin variables are validated before
// anything is written, and the password is never logged.
func run(ctx context.Context, getenv func(string) string, stdout io.Writer, clk clock.Clock) error {
	url, err := config.DatabaseURLFrom(getenv, config.EnvDatabaseURL)
	if err != nil {
		return err
	}
	// The demo guards come first, so a refused reset reports its own reason and
	// has opened no connection.
	demoCfg, err := config.LoadSeedDemo(getenv)
	if err != nil {
		return err
	}
	admin, withAdmin, err := config.LoadSeedAdmin(getenv)
	if err != nil {
		return err
	}
	fleet, err := config.LoadSeedFleet(getenv)
	if err != nil {
		return err
	}
	drivers, err := config.LoadSeedDrivers(getenv)
	if err != nil {
		return err
	}
	// Validated here, before any write: production with weeks above 0 stops the run.
	history, err := config.LoadSeedHistory(getenv)
	if err != nil {
		return err
	}
	// The sealer is built here, where it is consumed; cmd/api wires its own in run().
	var sealer *secretbox.Sealer
	if fleet.Enabled() {
		current, old := fleet.SecretboxKeys()
		if sealer, err = secretbox.NewSealer(current, old...); err != nil {
			return fmt.Errorf("seed: secretbox keyring: %w", err)
		}
	}
	log := slog.New(slog.NewJSONHandler(stdout, nil))
	if !withAdmin {
		log.Warn("admin seed skipped: " + config.EnvSeedAdminEmail + " is not set")
	}

	if demoCfg.Reset() {
		tables, err := resetDemo(ctx, demoCfg.MigratorURL())
		if err != nil {
			return err
		}
		log.Info("demo reset applied", "tables", tables)
	}

	pool, err := database.NewPool(ctx, url, seedMaxConns)
	if err != nil {
		return err
	}
	defer pool.Close()

	deps := auth.SeedDeps{
		Hasher: hashing.NewArgon2id(hashing.DefaultParams, 1),
		Audit:  auditpg.NewRecorder(),
		Clock:  clk,
	}
	var lotID int64
	adminCreated := false
	var fleetResult devices.SeedResult
	cardsInserted := 0
	driversSeeded := 0
	err = database.NewTxRunner(pool).InTx(ctx, func(ctx context.Context) error {
		tx, err := database.MustTx(ctx)
		if err != nil {
			return err
		}
		if lotID, err = lots.Seed(ctx, dbgen.New(tx)); err != nil {
			return err
		}
		if err := legal.SeedDocuments(ctx, tx); err != nil {
			return err
		}
		if err := tariffs.SeedDefaults(ctx, dbgen.New(tx), lotID); err != nil {
			return err
		}
		if fleet.Enabled() {
			if fleetResult, err = devices.SeedFleet(ctx, dbgen.New(tx), sealer, lotID, fleet.FleetSecret()); err != nil {
				return err
			}
			if cardsInserted, err = gate.SeedCards(ctx, dbgen.New(tx), lotID, fleet.FleetSecret(), fleet.CardUIDPepper()); err != nil {
				return err
			}
		}
		if drivers.Enabled() {
			if driversSeeded, err = seedSimDrivers(ctx, log, deps, drivers.FleetSecret()); err != nil {
				return err
			}
		}
		if !withAdmin {
			return nil
		}
		adminCreated, err = auth.SeedFirstAdmin(ctx, deps, auth.SeedAdmin{
			Email: admin.Email(), FirstName: admin.FirstName(), LastName: admin.LastName(),
			Password: admin.Password(),
		})
		return err
	})
	if err != nil {
		return err
	}
	log.Info("seed applied", "lot_id", lotID)
	if fleet.Enabled() {
		log.Info("simulator fleet seeded", "inserted", fleetResult.Inserted, "resealed", fleetResult.Resealed)
		log.Info("employee cards seeded", "inserted", cardsInserted)
	}
	if drivers.Enabled() {
		log.Info("simulated drivers seeded", "created", driversSeeded)
	}
	if history.Enabled() {
		if err := seedAnalyticsHistory(ctx, log, pool, clk, lotID, history.Weeks()); err != nil {
			return err
		}
	}
	if demoCfg.States() {
		if err := seedDemoStates(ctx, log, pool, deps, lotID, clk.Now(), demoCfg.Password()); err != nil {
			return err
		}
	}
	switch {
	case !withAdmin:
	case adminCreated:
		log.Info("admin seeded")
	default:
		log.Info("admin seed skipped: an admin already exists")
	}
	return nil
}

// seedDemoStates writes the pre-staged demo states (SEED_DEMO_STATES) in their
// own transaction, after the base seed and the history. The log carries the
// public ids of the two rows and no account detail.
func seedDemoStates(ctx context.Context, log *slog.Logger, pool *pgxpool.Pool, deps auth.SeedDeps, lotID int64, now time.Time, password secret.String) error {
	res, err := demo.SeedStates(ctx, demo.StatesDeps{Tx: database.NewTxRunner(pool), Seed: deps}, lotID, now, password)
	if err != nil {
		return fmt.Errorf("seed: demo states: %w", err)
	}
	if res.Skipped {
		log.Info("demo states skipped: the demo accounts already exist")
		return nil
	}
	log.Info("demo states seeded", "no_show_id", res.NoShowID, "ticket_stay_id", res.TicketStayID)
	return nil
}

// resetDemo empties the database as the table owner on a one-connection
// pool that is closed before the base seed opens its own.
func resetDemo(ctx context.Context, migratorURL string) (int, error) {
	owner, err := database.NewPool(ctx, migratorURL, 1)
	if err != nil {
		return 0, err
	}
	defer owner.Close()
	tables, err := demo.Reset(ctx, owner)
	if err != nil {
		return 0, fmt.Errorf("seed: demo reset: %w", err)
	}
	return tables, nil
}

// seedAnalyticsHistory writes the analytics history (SEED_HISTORY_WEEKS, A21)
// in its own transaction, after the base seed has committed: a failure here
// never rolls back the lot or the admin.
func seedAnalyticsHistory(ctx context.Context, log *slog.Logger, pool *pgxpool.Pool, clk clock.Clock, lotID int64, weeks int) error {
	lot, err := dbgen.New(pool).GetAdminLot(ctx, lotID)
	if err != nil {
		return fmt.Errorf("seed: read the lot for the history: %w", err)
	}
	loc, err := time.LoadLocation(lot.Timezone)
	if err != nil {
		return fmt.Errorf("seed: lot time zone %q: %w", lot.Timezone, err)
	}
	res, err := seedhistory.Seed(ctx, database.NewTxRunner(pool), lotID, weeks, clk.Now(), loc)
	if err != nil {
		return err
	}
	if res.Skipped {
		log.Info("history seed skipped: the history marker already exists")
		return nil
	}
	log.Info("history seeded", "weeks", weeks, "start", res.Start, "end", res.End,
		"snapshots", res.Snapshots, "stays", res.Stays, "reservations", res.Reservations,
		"payments", res.Payments, "refunds", res.Refunds)
	return nil
}

// seedSimDrivers creates the simulated drivers and their one vehicle each
// (M3B-44) and returns how many drivers were new. Passwords derive from the
// fleet secret and only their hashes are stored.
func seedSimDrivers(ctx context.Context, log *slog.Logger, deps auth.SeedDeps, fleet secret.Bytes) (int, error) {
	created := 0
	for n := 1; n <= devicefleet.SimDriverCount; n++ {
		email := devicefleet.SimDriverEmail(n)
		isNew, err := auth.SeedDriver(ctx, deps, auth.SeedDriverInput{
			Email: email, FirstName: "Sim", LastName: fmt.Sprintf("Driver %02d", n),
			Password:     devicefleet.SimDriverPassword(fleet, email),
			TermsVersion: legal.InitialVersion, PrivacyVersion: legal.InitialVersion,
		})
		if err != nil {
			return created, fmt.Errorf("seed simulated driver %d: %w", n, err)
		}
		if isNew {
			created++
		}
		ownerID, isDriver, err := auth.SeedDriverID(ctx, email)
		if err != nil {
			return created, err
		}
		if !isDriver {
			// A live non-driver account holds the address: leave it alone. No email in the log.
			log.Warn("simulated driver skipped: its address is held by an account that is not a driver", "driver", n)
			continue
		}
		err = vehicles.SeedVehicle(ctx, ownerID, devicefleet.SimDriverPlate(n), "Toyota", "Corolla", "Gris", deps.Clock.Now())
		if err != nil {
			return created, err
		}
	}
	return created, nil
}
