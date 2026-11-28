// Package lots holds the parking lot feature. In M0 it only seeds the single
// pilot lot and its spaces.
package lots

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// Pilot lot seed values. Latitude and longitude stay NULL until the real
// coordinates are confirmed (see the spec gaps).
const (
	seedSlug     = "zona-colonial"
	seedName     = "Parqueo Banreservas Zona Colonial"
	seedAddress  = "Calle Arzobispo Meriño No. 386, Zona Colonial, Santo Domingo"
	seedCapacity = 280

	// Placeholder layout (U-14): every level holds seedLevelSpaces spaces,
	// split into block A (the first seedBlockSpaces) and block B.
	seedLevelSpaces = 70
	seedBlockSpaces = 35
)

type seedLevel struct {
	code string
	name string
	sort int32
}

// seedLayout is the placeholder level list; the numbering is continuous
// (N1 = E001..E070, N2 = E071..E140, ...). Migration 00014 applies the same
// rule to a database that already has spaces.
var seedLayout = []seedLevel{
	{"N1", "Nivel 1", 1},
	{"N2", "Nivel 2", 2},
	{"N3", "Nivel 3", 3},
	{"N4", "Nivel 4", 4},
}

// blockFor returns the level and block codes of space number n (1-based).
func blockFor(n int) (level, block string) {
	i := n - 1
	level = seedLayout[i/seedLevelSpaces].code
	if i%seedLevelSpaces < seedBlockSpaces {
		return level, "A"
	}
	return level, "B"
}

// Seed creates the pilot lot, its levels and blocks, its spaces E001..E280
// and its occupancy row, and returns the lot id. It is idempotent: running it
// again returns the same lot and creates nothing new, and it keeps what an
// admin changed since (renamed levels, retired or added spaces): the lot
// capacity is recomputed from the live spaces, never reset to 280.
//
// Seed runs its statements on q as given; bind q to a transaction (or use
// SeedTx) to make the whole seed atomic.
func Seed(ctx context.Context, q *dbgen.Queries) (lotID int64, err error) {
	lotID, err = q.UpsertLotBySlug(ctx, dbgen.UpsertLotBySlugParams{
		Slug:     seedSlug,
		Name:     seedName,
		Address:  seedAddress,
		Capacity: seedCapacity,
	})
	if err != nil {
		return 0, fmt.Errorf("seed: upsert lot %s: %w", seedSlug, err)
	}
	blocks := make(map[string]int64, len(seedLayout)*2)
	for _, lv := range seedLayout {
		levelID, err := q.UpsertLevel(ctx, dbgen.UpsertLevelParams{LotID: lotID, Code: lv.code, Name: lv.name, Sort: lv.sort})
		if err != nil {
			return 0, fmt.Errorf("seed: upsert level %s: %w", lv.code, err)
		}
		for i, code := range []string{"A", "B"} {
			blockID, err := q.UpsertBlock(ctx, dbgen.UpsertBlockParams{
				LevelID: levelID, Code: code, Name: "Bloque " + code, Sort: int32(i + 1),
			})
			if err != nil {
				return 0, fmt.Errorf("seed: upsert block %s/%s: %w", lv.code, code, err)
			}
			blocks[lv.code+"/"+code] = blockID
		}
	}
	for i := range seedCapacity {
		code := spaceCode(i + 1)
		level, block := blockFor(i + 1)
		err := q.InsertSpace(ctx, dbgen.InsertSpaceParams{LotID: lotID, Code: code, BlockID: blocks[level+"/"+block]})
		if err != nil {
			return 0, fmt.Errorf("seed: insert space %s: %w", code, err)
		}
	}
	if err := q.InitLotOccupancy(ctx, lotID); err != nil {
		return 0, fmt.Errorf("seed: init occupancy: %w", err)
	}
	// The seed has no clock; the timestamp only stamps lots.updated_at.
	if _, err := q.SyncLotCapacity(ctx, dbgen.SyncLotCapacityParams{LotID: lotID, Now: pgtype.Timestamptz{Time: time.Now().UTC(), Valid: true}}); err != nil {
		return 0, fmt.Errorf("seed: sync capacity: %w", err)
	}
	return lotID, nil
}

// TxBeginner starts a transaction; *pgxpool.Pool and *pgx.Conn implement it.
type TxBeginner interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// SeedTx runs Seed in a single transaction on db, so a failed seed leaves
// nothing half-written.
func SeedTx(ctx context.Context, db TxBeginner) (lotID int64, err error) {
	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		lotID, err = Seed(ctx, dbgen.New(tx))
		return err
	})
	return lotID, err
}

// spaceCode formats space number n as E001, E002, ... E280.
func spaceCode(n int) string { return fmt.Sprintf("E%03d", n) }
