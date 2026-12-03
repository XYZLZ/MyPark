package demo

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

// tablesSQL lists every table of the public schema except goose's version
// table, quoted for use as identifiers.
const tablesSQL = `select format('%I', tablename) from pg_tables
	where schemaname = 'public' and tablename <> 'goose_db_version' order by 1`

// Reset deletes every row of every table in the public schema except
// goose_db_version and restarts every identity, in one transaction and one
// TRUNCATE ... CASCADE. It returns how many tables it emptied.
//
// It needs the table owner: mypark_app has no TRUNCATE and no DELETE on the
// ledger tables, so called with the app pool it fails and changes nothing.
// The caller (cmd/seed) must already have passed config.LoadSeedDemo, whose
// guards refuse anything but an explicit APP_ENV=development. Reset itself
// trusts its caller and never logs.
func Reset(ctx context.Context, owner *pgxpool.Pool) (tables int, err error) {
	tx, err := owner.Begin(ctx)
	if err != nil {
		return 0, fmt.Errorf("demo: begin reset: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	rows, err := tx.Query(ctx, tablesSQL)
	if err != nil {
		return 0, fmt.Errorf("demo: list tables: %w", err)
	}
	var names []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			rows.Close()
			return 0, fmt.Errorf("demo: scan table name: %w", err)
		}
		names = append(names, name)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, fmt.Errorf("demo: list tables: %w", err)
	}
	if len(names) == 0 {
		return 0, fmt.Errorf("demo: no tables to reset: is the schema migrated?")
	}
	if _, err := tx.Exec(ctx, "truncate table "+strings.Join(names, ", ")+" restart identity cascade"); err != nil {
		return 0, fmt.Errorf("demo: truncate: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, fmt.Errorf("demo: commit reset: %w", err)
	}
	return len(names), nil
}
