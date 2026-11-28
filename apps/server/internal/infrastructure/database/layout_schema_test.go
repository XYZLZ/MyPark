package database_test

import (
	"fmt"
	"io/fs"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// migrateTo13 returns a provider and a pool migrated to version 13 (just
// before the layout migration).
func migrateTo13(t *testing.T) (*goose.Provider, *pgxpool.Pool) {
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
	if _, err := provider.UpTo(t.Context(), 13); err != nil {
		t.Fatalf("migrate to 13: %v", err)
	}
	return provider, pool
}

func TestMigration_LayoutBackfill(t *testing.T) {
	provider, pool := migrateTo13(t)
	ctx := t.Context()
	var lotID int64
	if err := pool.QueryRow(ctx, `insert into lots (slug, name, address, capacity) values ('l', 'L', 'A', 280) returning id`).Scan(&lotID); err != nil {
		t.Fatalf("insert lot: %v", err)
	}
	for n := 1; n <= 280; n++ {
		status := "free"
		if n == 10 {
			status = "out_of_service"
		}
		if _, err := pool.Exec(ctx, `insert into spaces (lot_id, code, status) values ($1, $2, $3)`,
			lotID, fmt.Sprintf("E%03d", n), status); err != nil {
			t.Fatalf("insert space %d: %v", n, err)
		}
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("migrate up: %v", err)
	}

	var levels, blocks int
	if err := pool.QueryRow(ctx, `select (select count(*) from lot_levels), (select count(*) from lot_blocks)`).Scan(&levels, &blocks); err != nil {
		t.Fatalf("count: %v", err)
	}
	if levels != 4 || blocks != 8 {
		t.Errorf("levels, blocks = %d, %d; want 4, 8", levels, blocks)
	}
	var nulls int
	if err := pool.QueryRow(ctx, `select count(*) from spaces where block_id is null`).Scan(&nulls); err != nil || nulls != 0 {
		t.Errorf("spaces without block = %d (err %v), want 0", nulls, err)
	}
	for code, want := range map[string]string{
		"E001": "N1/A", "E035": "N1/A", "E036": "N1/B", "E070": "N1/B",
		"E071": "N2/A", "E105": "N2/A", "E106": "N2/B", "E140": "N2/B",
		"E141": "N3/A", "E211": "N4/A", "E245": "N4/A", "E246": "N4/B", "E280": "N4/B",
	} {
		var got string
		err := pool.QueryRow(ctx, `select lv.code || '/' || bl.code from spaces s
			join lot_blocks bl on bl.id = s.block_id join lot_levels lv on lv.id = bl.level_id
			where s.code = $1`, code).Scan(&got)
		if err != nil || got != want {
			t.Errorf("%s -> %q (err %v), want %s", code, got, err, want)
		}
	}
	var distinctSizes int
	if err := pool.QueryRow(ctx, `select count(distinct n) from (select count(*) n from spaces group by block_id) c`).Scan(&distinctSizes); err != nil || distinctSizes != 1 {
		t.Errorf("blocks hold different space counts (distinct %d, err %v)", distinctSizes, err)
	}
	var status string
	if err := pool.QueryRow(ctx, `select status from spaces where code = 'E010'`).Scan(&status); err != nil || status != "out_of_service" {
		t.Errorf("E010 status = %q (err %v), want out_of_service", status, err)
	}
	var retired int
	if err := pool.QueryRow(ctx, `select count(*) from spaces where retired_at is not null`).Scan(&retired); err != nil || retired != 0 {
		t.Errorf("retired spaces = %d (err %v), want 0", retired, err)
	}
}

func TestMigration_LayoutBackfillRefusesOddCode(t *testing.T) {
	for _, bad := range []string{"X1", "E000", "E281", "e001"} {
		t.Run(bad, func(t *testing.T) {
			provider, pool := migrateTo13(t)
			ctx := t.Context()
			var lotID int64
			if err := pool.QueryRow(ctx, `insert into lots (slug, name, address, capacity) values ('l', 'L', 'A', 2) returning id`).Scan(&lotID); err != nil {
				t.Fatalf("insert lot: %v", err)
			}
			for _, code := range []string{"E001", bad} {
				if _, err := pool.Exec(ctx, `insert into spaces (lot_id, code) values ($1, $2)`, lotID, code); err != nil {
					t.Fatalf("insert space %s: %v", code, err)
				}
			}
			_, err := provider.Up(ctx)
			if err == nil {
				t.Fatalf("migration 00014 accepted code %s", bad)
			}
			if want := "00014: space " + bad + " does not fit the U-14 layout"; !strings.Contains(err.Error(), want) {
				t.Errorf("error = %v, want it to contain %q", err, want)
			}
			ver, verr := provider.GetDBVersion(ctx)
			if verr != nil || ver != 13 {
				t.Errorf("version = %d (err %v), want 13", ver, verr)
			}
		})
	}
}

func TestLayout_Constraints(t *testing.T) {
	pool := testsupport.NewDB(t)
	ctx := t.Context()
	var lotID int64
	if err := pool.QueryRow(ctx, `insert into lots (slug, name, address, capacity) values ('l', 'L', 'A', 1) returning id`).Scan(&lotID); err != nil {
		t.Fatalf("insert lot: %v", err)
	}
	if got := execCode(t, pool, `insert into lot_levels (lot_id, code, name, sort) values ($1, 'n1', 'Nivel', 1)`, lotID); got != "23514" {
		t.Errorf("lower-case level code: SQLSTATE %q, want 23514", got)
	}
	if got := execCode(t, pool, `insert into lot_levels (lot_id, code, name, sort) values ($1, 'N1', 'Nivel', 1000)`, lotID); got != "23514" {
		t.Errorf("sort 1000: SQLSTATE %q, want 23514", got)
	}
	if got := execCode(t, pool, `insert into lot_levels (lot_id, code, name, sort) values ($1, 'N1', 'Nivel', 1)`, lotID); got != "" {
		t.Fatalf("insert level: SQLSTATE %q", got)
	}
	if got := execCode(t, pool, `insert into lot_levels (lot_id, code, name, sort) values ($1, 'N1', 'Otro', 2)`, lotID); got != "23505" {
		t.Errorf("duplicate level: SQLSTATE %q, want 23505", got)
	}
	var levelID int64
	if err := pool.QueryRow(ctx, `select id from lot_levels where lot_id = $1`, lotID).Scan(&levelID); err != nil {
		t.Fatalf("level id: %v", err)
	}
	if got := execCode(t, pool, `insert into lot_blocks (level_id, code, name, sort) values ($1, 'A', 'Bloque A', 1)`, levelID); got != "" {
		t.Fatalf("insert block: SQLSTATE %q", got)
	}
	if got := execCode(t, pool, `insert into lot_blocks (level_id, code, name, sort) values ($1, 'A', 'Bloque A', 1)`, levelID); got != "23505" {
		t.Errorf("duplicate block: SQLSTATE %q, want 23505", got)
	}
	if got := execCode(t, pool, `insert into spaces (lot_id, code, block_id) values ($1, 'e1', (select id from lot_blocks limit 1))`, lotID); got != "23514" {
		t.Errorf("lower-case space code: SQLSTATE %q, want 23514", got)
	}
	if got := execCode(t, pool, `insert into spaces (lot_id, code) values ($1, 'E001')`, lotID); got != "23502" {
		t.Errorf("space without block: SQLSTATE %q, want 23502", got)
	}

	const place = `insert into overflow_places (lot_id, name, address, capacity, latitude, longitude)
		values ($1, $2, 'Calle 1', 10, $3, $4)`
	if got := execCode(t, pool, place, lotID, "Norte", 18.5, nil); got != "23514" {
		t.Errorf("latitude without longitude: SQLSTATE %q, want 23514", got)
	}
	if got := execCode(t, pool, place, lotID, "Norte", nil, nil); got != "" {
		t.Fatalf("insert place: SQLSTATE %q", got)
	}
	if got := execCode(t, pool, place, lotID, "norte", nil, nil); got != "23505" {
		t.Errorf("second live place 'norte': SQLSTATE %q, want 23505", got)
	}
	if got := execCode(t, pool, `update overflow_places set retired_at = '2026-11-28T00:00:00Z' where lot_id = $1`, lotID); got != "" {
		t.Fatalf("retire place: SQLSTATE %q", got)
	}
	if got := execCode(t, pool, place, lotID, "norte", nil, nil); got != "" {
		t.Errorf("place name after retire: SQLSTATE %q, want success", got)
	}
	if got := execCode(t, pool, `insert into overflow_places (lot_id, name, address, capacity) values ($1, 'Z', 'A', 0)`, lotID); got != "23514" {
		t.Errorf("capacity 0: SQLSTATE %q, want 23514", got)
	}
}
