package monitoring

import (
	"context"
	"log/slog"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// Deps are the collaborators of a Service.
type Deps struct {
	Tx    database.TxRunnerPort
	Pool  *pgxpool.Pool
	Audit audit.Recorder
	Fees  payments.Fees
	Clock clock.Clock
	Log   *slog.Logger
}

// Service answers the admin alert views and runs the alert actions of the
// pilot lot.
type Service struct {
	tx    database.TxRunnerPort
	pool  *pgxpool.Pool
	audit audit.Recorder
	fees  payments.Fees
	clk   clock.Clock
	log   *slog.Logger
}

// New returns a Service.
func New(d Deps) *Service {
	log := d.Log
	if log == nil {
		log = slog.Default()
	}
	return &Service{tx: d.Tx, pool: d.Pool, audit: d.Audit, fees: d.Fees, clk: d.Clock, log: log}
}

// read runs fn for an admin inside one transaction bounded by the admin
// statement timeout, so a slow read answers an error instead of queueing.
func (s *Service) read(ctx context.Context, p authz.Principal, fn func(ctx context.Context, q *dbgen.Queries) error) error {
	if err := admin.Require(p); err != nil {
		return err
	}
	return s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		return fn(ctx, dbgen.New(database.Conn(ctx, s.pool)))
	})
}
