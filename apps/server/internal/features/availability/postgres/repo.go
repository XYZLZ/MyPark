// Package postgres is the PostgreSQL adapter of the availability feature.
package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/availability"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// Repo implements availability.Repo over dbgen.
type Repo struct{ pool *pgxpool.Pool }

var _ availability.Repo = (*Repo)(nil)

// NewRepo returns a Repo that reads through pool, or through the transaction
// carried by the context when there is one.
func NewRepo(pool *pgxpool.Pool) *Repo { return &Repo{pool: pool} }

// Counts implements availability.Repo.
func (r *Repo) Counts(ctx context.Context, lotID int64) (availability.SnapshotInput, error) {
	row, err := dbgen.New(database.Conn(ctx, r.pool)).GetLotSnapshot(ctx, lotID)
	if err != nil {
		return availability.SnapshotInput{}, fmt.Errorf("availability: snapshot of lot %d: %w", lotID, err)
	}
	return availability.SnapshotInput{
		LotPublicID:  row.PublicID,
		Capacity:     int(row.Capacity),
		OutOfService: int(row.OutOfService),
		Occupied:     int(row.Occupied),
		LotClosed:    row.Status == "closed",
		Version:      row.Version,
		UpdatedAt:    row.UpdatedAt.Time,
	}, nil
}

// Spaces implements availability.Repo: the live spaces in map order, and the
// live levels with their blocks. The two reads are separate statements, so a
// layout change between them can leave a space whose level is missing; every
// layout change sends a full frame afterwards, which corrects it.
func (r *Repo) Spaces(ctx context.Context, lotID int64, now time.Time) (availability.Layout, error) {
	q := dbgen.New(database.Conn(ctx, r.pool))
	rows, err := q.ListSpaceLayout(ctx, dbgen.ListSpaceLayoutParams{LotID: lotID, Now: pgtype.Timestamptz{Time: now, Valid: true}})
	if err != nil {
		return availability.Layout{}, fmt.Errorf("availability: spaces of lot %d: %w", lotID, err)
	}
	blocks, err := q.ListLiveLevelsBlocks(ctx, lotID)
	if err != nil {
		return availability.Layout{}, fmt.Errorf("availability: levels of lot %d: %w", lotID, err)
	}
	out := availability.Layout{
		Levels: []availability.LevelRef{},
		Spaces: make([]availability.SpaceState, len(rows)),
	}
	for _, b := range blocks {
		if n := len(out.Levels); n == 0 || out.Levels[n-1].Code != b.LevelCode {
			out.Levels = append(out.Levels, availability.LevelRef{
				Code: b.LevelCode, Name: b.LevelName, Blocks: []availability.BlockRef{},
			})
		}
		lv := &out.Levels[len(out.Levels)-1]
		lv.Blocks = append(lv.Blocks, availability.BlockRef{Code: b.BlockCode, Name: b.BlockName})
	}
	for i, row := range rows {
		out.Spaces[i] = availability.SpaceState{
			Code: row.Code, State: row.Status, Kind: row.Kind,
			Level: row.LevelCode, Block: row.BlockCode, Reserved: row.Reserved,
		}
	}
	return out, nil
}
