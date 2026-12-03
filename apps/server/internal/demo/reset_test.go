package demo_test

import (
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/demo"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/lots"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

func publicTables(t *testing.T, pool *pgxpool.Pool) []string {
	t.Helper()
	rows, err := pool.Query(t.Context(), `select tablename from pg_tables where schemaname = 'public' order by 1`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var names []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		names = append(names, n)
	}
	return names
}

func count(t *testing.T, pool *pgxpool.Pool, table string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(t.Context(), `select count(*) from "`+table+`"`).Scan(&n); err != nil {
		t.Fatalf("count %s: %v", table, err)
	}
	return n
}

func seedSomething(t *testing.T, db *testsupport.TestDB) {
	t.Helper()
	if _, err := lots.Seed(t.Context(), dbgen.New(db.App)); err != nil {
		t.Fatalf("lots.Seed: %v", err)
	}
}

func TestReset_TruncatesEveryTableButGoose(t *testing.T) {
	db := testsupport.NewTestDB(t)
	seedSomething(t, db)
	if count(t, db.Super, "lots") == 0 {
		t.Fatal("precondition: lots is empty")
	}
	gooseBefore := count(t, db.Super, "goose_db_version")
	if gooseBefore == 0 {
		t.Fatal("precondition: goose_db_version is empty")
	}

	tables, err := demo.Reset(t.Context(), db.Migrator)
	if err != nil {
		t.Fatalf("Reset: %v", err)
	}
	names := publicTables(t, db.Super)
	if tables != len(names)-1 {
		t.Errorf("Reset reported %d tables, want %d (every table but goose_db_version)", tables, len(names)-1)
	}
	for _, n := range names {
		got := count(t, db.Super, n)
		if n == "goose_db_version" {
			if got != gooseBefore {
				t.Errorf("goose_db_version rows = %d, want %d unchanged", got, gooseBefore)
			}
			continue
		}
		if got != 0 {
			t.Errorf("%s rows = %d, want 0", n, got)
		}
	}
}

func TestReset_RestartsIdentity(t *testing.T) {
	db := testsupport.NewTestDB(t)
	first, err := lots.Seed(t.Context(), dbgen.New(db.App))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := demo.Reset(t.Context(), db.Migrator); err != nil {
		t.Fatalf("Reset: %v", err)
	}
	again, err := lots.Seed(t.Context(), dbgen.New(db.App))
	if err != nil {
		t.Fatal(err)
	}
	if again != 1 || first != 1 {
		t.Errorf("lot ids = %d then %d, want 1 and 1 after the identity restart", first, again)
	}
}

func TestReset_AsAppRoleFails(t *testing.T) {
	db := testsupport.NewTestDB(t)
	seedSomething(t, db)
	before := count(t, db.Super, "lots")
	if _, err := demo.Reset(t.Context(), db.App); err == nil {
		t.Fatal("Reset as mypark_app succeeded, want a permission error")
	}
	if got := count(t, db.Super, "lots"); got != before || before == 0 {
		t.Errorf("lots rows = %d, want %d: a failed reset must leave the rows", got, before)
	}
}
