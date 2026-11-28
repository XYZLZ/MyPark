package lots_test

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/lots"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const seedCapacity = 280

func TestSeed_Creates280Spaces(t *testing.T) {
	pool := testsupport.NewDB(t)
	ctx := t.Context()
	q := dbgen.New(pool)

	lotID, err := lots.Seed(ctx, q)
	if err != nil {
		t.Fatalf("Seed: %v", err)
	}
	n, err := q.CountSpacesByLot(ctx, lotID)
	if err != nil {
		t.Fatalf("CountSpacesByLot: %v", err)
	}
	if n != seedCapacity {
		t.Errorf("spaces = %d, want %d", n, seedCapacity)
	}

	var first, last string
	err = pool.QueryRow(ctx, "select min(code), max(code) from spaces where lot_id = $1", lotID).Scan(&first, &last)
	if err != nil {
		t.Fatalf("select codes: %v", err)
	}
	if first != "E001" || last != "E280" {
		t.Errorf("codes = %s..%s, want E001..E280", first, last)
	}

	var occupied int32
	err = pool.QueryRow(ctx, "select occupied from lot_occupancy where lot_id = $1", lotID).Scan(&occupied)
	if err != nil {
		t.Fatalf("select lot_occupancy: %v", err)
	}
	if occupied != 0 {
		t.Errorf("occupied = %d, want 0", occupied)
	}

	var slug, name string
	var capacity int32
	var latNull bool
	err = pool.QueryRow(ctx, "select slug, name, capacity, latitude is null from lots where id = $1", lotID).
		Scan(&slug, &name, &capacity, &latNull)
	if err != nil {
		t.Fatalf("select lot: %v", err)
	}
	if slug != "zona-colonial" || name != "Parqueo Banreservas Zona Colonial" || capacity != seedCapacity || !latNull {
		t.Errorf("lot = (%q, %q, %d, latitude null %v), want seed values", slug, name, capacity, latNull)
	}
}

// TestSeed_Idempotent covers review focus 3: a compose restart re-runs the
// seed, which must not duplicate the lot or its spaces.
func TestSeed_Idempotent(t *testing.T) {
	pool := testsupport.NewDB(t)
	ctx := t.Context()

	first, err := lots.SeedTx(ctx, pool)
	if err != nil {
		t.Fatalf("first SeedTx: %v", err)
	}
	second, err := lots.SeedTx(ctx, pool)
	if err != nil {
		t.Fatalf("second SeedTx: %v", err)
	}
	if first != second {
		t.Errorf("lot IDs = %d then %d, want the same lot", first, second)
	}
	assertCount(t, pool, "select count(*) from lots", 1)
	assertCount(t, pool, "select count(*) from spaces", seedCapacity)
	assertCount(t, pool, "select count(*) from lot_levels", 4)
	assertCount(t, pool, "select count(*) from lot_blocks", 8)
	assertCount(t, pool, "select count(*) from lot_occupancy", 1)
}

// TestSeed_AsAppRole checks the seed runs with DML-only privileges, as
// cmd/seed does in production (DATABASE_URL is the mypark_app role).
func TestSeed_AsAppRole(t *testing.T) {
	pool := testsupport.NewDB(t)
	ctx := t.Context()
	conn, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatalf("acquire: %v", err)
	}
	defer conn.Release()
	if _, err := conn.Exec(ctx, "set role mypark_app"); err != nil {
		t.Fatalf("set role: %v", err)
	}
	defer conn.Exec(ctx, "reset role") //nolint:errcheck // best effort before release

	if _, err := lots.Seed(ctx, dbgen.New(conn)); err != nil {
		t.Fatalf("Seed as mypark_app: %v", err)
	}
}

func assertCount(t *testing.T, pool *pgxpool.Pool, query string, want int64) {
	t.Helper()
	var got int64
	if err := pool.QueryRow(t.Context(), query).Scan(&got); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	if got != want {
		t.Errorf("%s = %d, want %d", query, got, want)
	}
}

func TestSeed_CreatesLayout(t *testing.T) {
	pool := testsupport.NewDB(t)
	ctx := t.Context()

	lotID, err := lots.SeedTx(ctx, pool)
	if err != nil {
		t.Fatalf("SeedTx: %v", err)
	}
	assertCount(t, pool, "select count(*) from lot_levels", 4)
	assertCount(t, pool, "select count(*) from lot_blocks", 8)
	assertCount(t, pool, "select count(*) from spaces where block_id is not null and retired_at is null", seedCapacity)

	for code, want := range map[string]string{
		"E001": "N1/A", "E035": "N1/A", "E036": "N1/B", "E070": "N1/B",
		"E071": "N2/A", "E140": "N2/B", "E141": "N3/A", "E210": "N3/B",
		"E211": "N4/A", "E246": "N4/B", "E280": "N4/B",
	} {
		var got string
		err := pool.QueryRow(ctx, `select lv.code || '/' || bl.code from spaces s
			join lot_blocks bl on bl.id = s.block_id join lot_levels lv on lv.id = bl.level_id
			where s.lot_id = $1 and s.code = $2`, lotID, code).Scan(&got)
		if err != nil || got != want {
			t.Errorf("%s -> %q (err %v), want %s", code, got, err, want)
		}
	}
	var capacity int32
	if err := pool.QueryRow(ctx, "select capacity from lots where id = $1", lotID).Scan(&capacity); err != nil || capacity != seedCapacity {
		t.Errorf("capacity = %d (err %v), want %d", capacity, err, seedCapacity)
	}
}

// TestSeed_KeepsAdminChanges covers a compose or deploy re-run after an admin
// retired and added spaces: the seed must not undo either, nor reset the
// capacity to 280.
func TestSeed_KeepsAdminChanges(t *testing.T) {
	pool := testsupport.NewDB(t)
	ctx := t.Context()
	q := dbgen.New(pool)

	lotID, err := lots.SeedTx(ctx, pool)
	if err != nil {
		t.Fatalf("SeedTx: %v", err)
	}
	if _, err := pool.Exec(ctx, `insert into spaces (lot_id, code, block_id)
		select $1, 'S001', bl.id from lot_blocks bl join lot_levels lv on lv.id = bl.level_id
		where lv.lot_id = $1 and lv.code = 'N1' and bl.code = 'A'`, lotID); err != nil {
		t.Fatalf("insert S001: %v", err)
	}
	if _, err := pool.Exec(ctx, `update spaces set retired_at = $2 where lot_id = $1 and code = 'E002'`, lotID, time.Now()); err != nil {
		t.Fatalf("retire E002: %v", err)
	}
	if _, err := pool.Exec(ctx, `update lot_levels set name = 'Sótano' where lot_id = $1 and code = 'N1'`, lotID); err != nil {
		t.Fatalf("rename N1: %v", err)
	}
	if _, err := q.SyncLotCapacity(ctx, dbgen.SyncLotCapacityParams{LotID: lotID, Now: pgtype.Timestamptz{Time: time.Now(), Valid: true}}); err != nil {
		t.Fatalf("SyncLotCapacity: %v", err)
	}

	if _, err := lots.SeedTx(ctx, pool); err != nil {
		t.Fatalf("second SeedTx: %v", err)
	}
	var capacity int32
	if err := pool.QueryRow(ctx, "select capacity from lots where id = $1", lotID).Scan(&capacity); err != nil || capacity != seedCapacity {
		t.Errorf("capacity = %d (err %v), want %d (280 - 1 + 1)", capacity, err, seedCapacity)
	}
	assertCount(t, pool, "select count(*) from spaces where code = 'E002' and retired_at is not null", 1)
	assertCount(t, pool, "select count(*) from spaces where code = 'S001' and retired_at is null", 1)
	assertCount(t, pool, "select count(*) from spaces", seedCapacity+1)
	assertCount(t, pool, "select count(*) from lot_levels where code = 'N1' and name = 'Sótano'", 1)
	assertCount(t, pool, "select count(*) from lot_levels", 4)
	assertCount(t, pool, "select count(*) from lot_blocks", 8)
}

// TestSeed_KeepsCapacityAfterRetire retires one space and nothing else: a seed
// that reset the capacity to 280 would be caught here (279 expected).
func TestSeed_KeepsCapacityAfterRetire(t *testing.T) {
	pool := testsupport.NewDB(t)
	ctx := t.Context()
	q := dbgen.New(pool)

	lotID, err := lots.SeedTx(ctx, pool)
	if err != nil {
		t.Fatalf("SeedTx: %v", err)
	}
	if _, err := pool.Exec(ctx, `update spaces set retired_at = $2 where lot_id = $1 and code = 'E002'`, lotID, time.Now()); err != nil {
		t.Fatalf("retire E002: %v", err)
	}
	got, err := q.SyncLotCapacity(ctx, dbgen.SyncLotCapacityParams{LotID: lotID, Now: pgtype.Timestamptz{Time: time.Now(), Valid: true}})
	if err != nil || got != seedCapacity-1 {
		t.Fatalf("SyncLotCapacity = %d (err %v), want %d", got, err, seedCapacity-1)
	}
	if _, err := lots.SeedTx(ctx, pool); err != nil {
		t.Fatalf("second SeedTx: %v", err)
	}
	var capacity int32
	if err := pool.QueryRow(ctx, "select capacity from lots where id = $1", lotID).Scan(&capacity); err != nil || capacity != seedCapacity-1 {
		t.Errorf("capacity = %d (err %v), want %d", capacity, err, seedCapacity-1)
	}
	assertCount(t, pool, "select count(*) from lot_levels", 4)
	assertCount(t, pool, "select count(*) from lot_blocks", 8)
}
