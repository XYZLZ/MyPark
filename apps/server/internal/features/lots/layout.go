package lots

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// Layout bounds (design D9): live levels per lot, live blocks per level.
const (
	maxLiveLevels = 20
	maxLiveBlocks = 20
)

// Unique keys of the layout tables; a 23505 on one is a taken code.
const (
	levelCodeKey = "lot_levels_lot_id_code_key"
	blockCodeKey = "lot_blocks_level_id_code_key"
)

// layoutCodePattern is the code rule of levels, blocks and spaces.
var layoutCodePattern = regexp.MustCompile(`^[A-Z0-9-]{1,10}$`)

// AdminBlock is the admin view of a block. FirstCode and LastCode are the
// first and last live space codes, null with no live space.
type AdminBlock struct {
	ID         uuid.UUID  `json:"id"`
	Code       string     `json:"code"`
	Name       string     `json:"name"`
	Sort       int        `json:"sort"`
	RetiredAt  *time.Time `json:"retired_at"`
	LiveSpaces int        `json:"live_spaces"`
	FirstCode  *string    `json:"first_code"`
	LastCode   *string    `json:"last_code"`
}

// AdminLevel is the admin view of a level with all its blocks, live and retired.
type AdminLevel struct {
	ID         uuid.UUID    `json:"id"`
	Code       string       `json:"code"`
	Name       string       `json:"name"`
	Sort       int          `json:"sort"`
	RetiredAt  *time.Time   `json:"retired_at"`
	LiveSpaces int          `json:"live_spaces"`
	Blocks     []AdminBlock `json:"blocks"`
}

// LevelInput is a level create or edit. Code is ignored on update. Name is
// already trimmed and Sort checked by the handler; Reason is the raw text.
type LevelInput struct {
	Code, Name string
	Sort       int
	Reason     string
}

// BlockInput is a block create or edit. LevelID and Code are used on create only.
type BlockInput struct {
	LevelID    uuid.UUID
	Code, Name string
	Sort       int
	Reason     string
}

// normalizeCode trims and upper-cases a staff-typed code, then checks it
// against the code pattern (422 code/pattern).
func normalizeCode(raw string) (string, error) {
	code := strings.ToUpper(strings.TrimSpace(raw))
	if !layoutCodePattern.MatchString(code) {
		return "", keyset.FieldError("code", "pattern", layoutCodePattern.String())
	}
	return code, nil
}

// layoutWrite runs fn in one transaction holding the layout locks in the D5
// order: lot row, then occupancy row (fn takes the level row, then the block
// rows). fn reports whether it changed the layout; a change is notified on
// commit so the live map refreshes. A reason is required.
func (a *Admin) layoutWrite(ctx context.Context, p authz.Principal, rawReason string,
	fn func(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, reason string) (changed bool, err error)) error {
	if err := admin.Require(p); err != nil {
		return err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return err
	}
	return a.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		q := dbgen.New(database.Conn(ctx, a.pool))
		pilot, err := admin.PilotLot(ctx, q)
		if err != nil {
			return err
		}
		if _, err := q.LockLotForClosure(ctx, pilot.ID); err != nil {
			return fmt.Errorf("lots: lock lot: %w", err)
		}
		if _, err := q.LockLotOccupancy(ctx, pilot.ID); err != nil {
			return fmt.Errorf("lots: lock occupancy: %w", err)
		}
		changed, err := fn(ctx, q, pilot.ID, a.clk.Now().Truncate(time.Microsecond), reason)
		if err != nil || !changed {
			return err
		}
		if err := q.NotifyLayoutChanged(ctx, strconv.FormatInt(pilot.ID, 10)); err != nil {
			return fmt.Errorf("lots: notify layout: %w", err)
		}
		return nil
	})
}

func (a *Admin) recordLayout(ctx context.Context, p authz.Principal, action, entityType, entityID, reason string, before, after map[string]any) error {
	uid := p.UserID
	return a.audit.Record(ctx, audit.Entry{
		Action: action, Actor: audit.ActorAdmin, ActorUserID: &uid,
		EntityType: entityType, EntityID: entityID, Reason: reason, Before: before, After: after,
	})
}

// ListLevels returns the whole layout tree, live and retired, ordered by sort
// then code. The tree is bounded, so it is not paginated.
func (a *Admin) ListLevels(ctx context.Context, p authz.Principal) ([]AdminLevel, error) {
	if err := admin.Require(p); err != nil {
		return nil, err
	}
	q := dbgen.New(database.Conn(ctx, a.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, err
	}
	return layoutTree(ctx, q, pilot.ID)
}

// layoutTree reads the levels with their blocks.
func layoutTree(ctx context.Context, q *dbgen.Queries, lotID int64) ([]AdminLevel, error) {
	levels, err := q.ListAdminLevels(ctx, lotID)
	if err != nil {
		return nil, fmt.Errorf("lots: list levels: %w", err)
	}
	blocks, err := q.ListAdminBlocks(ctx, lotID)
	if err != nil {
		return nil, fmt.Errorf("lots: list blocks: %w", err)
	}
	byLevel := make(map[int64][]AdminBlock, len(levels))
	for _, b := range blocks {
		ab := AdminBlock{
			ID: b.PublicID, Code: b.Code, Name: b.Name, Sort: int(b.Sort),
			RetiredAt: layoutTime(b.RetiredAt), LiveSpaces: int(b.LiveSpaces),
		}
		if b.LiveSpaces > 0 {
			first, last := b.FirstCode, b.LastCode
			ab.FirstCode, ab.LastCode = &first, &last
		}
		byLevel[b.LevelID] = append(byLevel[b.LevelID], ab)
	}
	out := make([]AdminLevel, len(levels))
	for i, l := range levels {
		bs := byLevel[l.ID]
		if bs == nil {
			bs = []AdminBlock{}
		}
		out[i] = AdminLevel{
			ID: l.PublicID, Code: l.Code, Name: l.Name, Sort: int(l.Sort),
			RetiredAt: layoutTime(l.RetiredAt), LiveSpaces: int(l.LiveSpaces), Blocks: bs,
		}
	}
	return out, nil
}

func layoutTime(t pgtype.Timestamptz) *time.Time {
	if !t.Valid {
		return nil
	}
	u := t.Time.UTC()
	return &u
}

func levelByID(ctx context.Context, q *dbgen.Queries, lotID int64, id uuid.UUID) (AdminLevel, error) {
	tree, err := layoutTree(ctx, q, lotID)
	if err != nil {
		return AdminLevel{}, err
	}
	for _, l := range tree {
		if l.ID == id {
			return l, nil
		}
	}
	return AdminLevel{}, fmt.Errorf("lots: level %s vanished after its write", id)
}

func blockByID(ctx context.Context, q *dbgen.Queries, lotID int64, id uuid.UUID) (AdminBlock, error) {
	tree, err := layoutTree(ctx, q, lotID)
	if err != nil {
		return AdminBlock{}, err
	}
	for _, l := range tree {
		for _, b := range l.Blocks {
			if b.ID == id {
				return b, nil
			}
		}
	}
	return AdminBlock{}, fmt.Errorf("lots: block %s vanished after its write", id)
}

func isUniqueViolation(err error, constraint string) bool {
	pgErr, ok := errors.AsType[*pgconn.PgError](err)
	return ok && pgErr.Code == "23505" && pgErr.ConstraintName == constraint
}

func limitReached(limit int) error {
	return apperr.Conflict(errcodes.LayoutLimitReached).WithDetails(map[string]any{"limit": limit})
}

func changedLayoutFields(oldName string, oldSort int32, name string, sort int) []string {
	changed := []string{}
	if oldName != name {
		changed = append(changed, "name")
	}
	if int(oldSort) != sort {
		changed = append(changed, "sort")
	}
	return changed
}

// CreateLevel adds a level. A code that exists, retired or not, is 409
// level.code_taken; a 21st live level is 409 layout.limit_reached.
func (a *Admin) CreateLevel(ctx context.Context, p authz.Principal, in LevelInput) (AdminLevel, error) {
	if err := admin.Require(p); err != nil {
		return AdminLevel{}, err
	}
	code, err := normalizeCode(in.Code)
	if err != nil {
		return AdminLevel{}, err
	}
	var out AdminLevel
	err = a.layoutWrite(ctx, p, in.Reason, func(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, reason string) (bool, error) {
		live, err := q.CountLiveLevels(ctx, lotID)
		if err != nil {
			return false, fmt.Errorf("lots: count levels: %w", err)
		}
		if live >= maxLiveLevels {
			return false, limitReached(maxLiveLevels)
		}
		_, err = q.InsertAdminLevel(ctx, dbgen.InsertAdminLevelParams{
			LotID: lotID, Code: code, Name: in.Name, Sort: int32(in.Sort), Now: pgtype.Timestamptz{Time: now, Valid: true},
		})
		if isUniqueViolation(err, levelCodeKey) {
			return false, apperr.Conflict(errcodes.LevelCodeTaken)
		}
		if err != nil {
			return false, fmt.Errorf("lots: insert level: %w", err)
		}
		tree, err := layoutTree(ctx, q, lotID)
		if err != nil {
			return false, err
		}
		for _, l := range tree {
			if l.Code == code {
				out = l
			}
		}
		return true, a.recordLayout(ctx, p, audit.LevelCreated, "level", code, reason,
			nil, map[string]any{"changed": []string{"code", "name", "sort"}})
	})
	if err != nil {
		return AdminLevel{}, err
	}
	return out, nil
}

// UpdateLevel renames or reorders a level. An edit that changes nothing is a
// success with no audit row and no notification.
func (a *Admin) UpdateLevel(ctx context.Context, p authz.Principal, id uuid.UUID, in LevelInput) (AdminLevel, error) {
	var out AdminLevel
	err := a.layoutWrite(ctx, p, in.Reason, func(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, reason string) (bool, error) {
		lv, err := q.LockLevelByPublicID(ctx, dbgen.LockLevelByPublicIDParams{PublicID: id, LotID: lotID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, apperr.NotFound(errcodes.LevelNotFound)
		}
		if err != nil {
			return false, fmt.Errorf("lots: lock level: %w", err)
		}
		if lv.RetiredAt.Valid {
			return false, apperr.Conflict(errcodes.LevelRetired)
		}
		changed := changedLayoutFields(lv.Name, lv.Sort, in.Name, in.Sort)
		if len(changed) > 0 {
			if err := q.UpdateAdminLevel(ctx, dbgen.UpdateAdminLevelParams{
				ID: lv.ID, Name: in.Name, Sort: int32(in.Sort), Now: pgtype.Timestamptz{Time: now, Valid: true},
			}); err != nil {
				return false, fmt.Errorf("lots: update level: %w", err)
			}
		}
		if out, err = levelByID(ctx, q, lotID, id); err != nil || len(changed) == 0 {
			return false, err
		}
		return true, a.recordLayout(ctx, p, audit.LevelUpdated, "level", lv.Code, reason,
			map[string]any{"name": lv.Name, "sort": lv.Sort}, map[string]any{"name": in.Name, "sort": in.Sort})
	})
	if err != nil {
		return AdminLevel{}, err
	}
	return out, nil
}

// RetireLevel retires a level and its live blocks. Only a level with no live
// space can retire (409 level.not_empty).
func (a *Admin) RetireLevel(ctx context.Context, p authz.Principal, id uuid.UUID, reason string) (AdminLevel, error) {
	var out AdminLevel
	err := a.layoutWrite(ctx, p, reason, func(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, reason string) (bool, error) {
		lv, err := q.LockLevelByPublicID(ctx, dbgen.LockLevelByPublicIDParams{PublicID: id, LotID: lotID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, apperr.NotFound(errcodes.LevelNotFound)
		}
		if err != nil {
			return false, fmt.Errorf("lots: lock level: %w", err)
		}
		if lv.RetiredAt.Valid {
			return false, apperr.Conflict(errcodes.LevelRetired)
		}
		blocks, err := q.LockLevelBlocks(ctx, lv.ID)
		if err != nil {
			return false, fmt.Errorf("lots: lock blocks: %w", err)
		}
		spaces, err := q.CountLevelLiveSpaces(ctx, lv.ID)
		if err != nil {
			return false, fmt.Errorf("lots: count level spaces: %w", err)
		}
		if spaces > 0 {
			return false, apperr.Conflict(errcodes.LevelNotEmpty)
		}
		ts := pgtype.Timestamptz{Time: now, Valid: true}
		retired := []string{}
		for _, b := range blocks {
			if b.RetiredAt.Valid {
				continue
			}
			if err := q.RetireAdminBlock(ctx, dbgen.RetireAdminBlockParams{ID: b.ID, Now: ts}); err != nil {
				return false, fmt.Errorf("lots: retire block: %w", err)
			}
			retired = append(retired, b.Code)
		}
		if err := q.RetireAdminLevel(ctx, dbgen.RetireAdminLevelParams{ID: lv.ID, Now: ts}); err != nil {
			return false, fmt.Errorf("lots: retire level: %w", err)
		}
		if out, err = levelByID(ctx, q, lotID, id); err != nil {
			return false, err
		}
		return true, a.recordLayout(ctx, p, audit.LevelRetired, "level", lv.Code, reason,
			map[string]any{"retired": false}, map[string]any{"retired": true, "blocks": retired})
	})
	if err != nil {
		return AdminLevel{}, err
	}
	return out, nil
}

// CreateBlock adds a block to a live level. An unknown level is 404, a retired
// one 409 level.retired; the code is unique per level including retired blocks.
func (a *Admin) CreateBlock(ctx context.Context, p authz.Principal, in BlockInput) (AdminBlock, error) {
	if err := admin.Require(p); err != nil {
		return AdminBlock{}, err
	}
	code, err := normalizeCode(in.Code)
	if err != nil {
		return AdminBlock{}, err
	}
	var out AdminBlock
	err = a.layoutWrite(ctx, p, in.Reason, func(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, reason string) (bool, error) {
		lv, err := q.LockLevelByPublicID(ctx, dbgen.LockLevelByPublicIDParams{PublicID: in.LevelID, LotID: lotID})
		if errors.Is(err, pgx.ErrNoRows) {
			return false, apperr.NotFound(errcodes.LevelNotFound)
		}
		if err != nil {
			return false, fmt.Errorf("lots: lock level: %w", err)
		}
		if lv.RetiredAt.Valid {
			return false, apperr.Conflict(errcodes.LevelRetired)
		}
		live, err := q.CountLiveBlocks(ctx, lv.ID)
		if err != nil {
			return false, fmt.Errorf("lots: count blocks: %w", err)
		}
		if live >= maxLiveBlocks {
			return false, limitReached(maxLiveBlocks)
		}
		_, err = q.InsertAdminBlock(ctx, dbgen.InsertAdminBlockParams{
			LevelID: lv.ID, Code: code, Name: in.Name, Sort: int32(in.Sort), Now: pgtype.Timestamptz{Time: now, Valid: true},
		})
		if isUniqueViolation(err, blockCodeKey) {
			return false, apperr.Conflict(errcodes.BlockCodeTaken)
		}
		if err != nil {
			return false, fmt.Errorf("lots: insert block: %w", err)
		}
		tree, err := layoutTree(ctx, q, lotID)
		if err != nil {
			return false, err
		}
		for _, l := range tree {
			if l.ID != in.LevelID {
				continue
			}
			for _, b := range l.Blocks {
				if b.Code == code {
					out = b
				}
			}
		}
		return true, a.recordLayout(ctx, p, audit.BlockCreated, "block", lv.Code+":"+code, reason,
			nil, map[string]any{"changed": []string{"code", "name", "sort"}})
	})
	if err != nil {
		return AdminBlock{}, err
	}
	return out, nil
}

// lockBlock takes the block's level row, then the block row (D5 order) and
// returns the block and its level code. A retired block is 409 block.retired.
func lockBlock(ctx context.Context, q *dbgen.Queries, lotID int64, id uuid.UUID) (dbgen.LockBlockByPublicIDRow, string, error) {
	levelID, err := q.FindBlockLevel(ctx, dbgen.FindBlockLevelParams{PublicID: id, LotID: lotID})
	if errors.Is(err, pgx.ErrNoRows) {
		return dbgen.LockBlockByPublicIDRow{}, "", apperr.NotFound(errcodes.BlockNotFound)
	}
	if err != nil {
		return dbgen.LockBlockByPublicIDRow{}, "", fmt.Errorf("lots: find block level: %w", err)
	}
	lv, err := q.LockLevelByID(ctx, levelID)
	if err != nil {
		return dbgen.LockBlockByPublicIDRow{}, "", fmt.Errorf("lots: lock level: %w", err)
	}
	bl, err := q.LockBlockByPublicID(ctx, dbgen.LockBlockByPublicIDParams{PublicID: id, LevelID: levelID})
	if err != nil {
		return dbgen.LockBlockByPublicIDRow{}, "", fmt.Errorf("lots: lock block: %w", err)
	}
	// A block under a retired level counts as retired: RetireLevel retires its
	// blocks in the same transaction, and the space endpoints name only
	// block.retired. Both rows are read after their locks, so a retire that
	// committed while this writer waited is seen here.
	if bl.RetiredAt.Valid || lv.RetiredAt.Valid {
		return bl, lv.Code, apperr.Conflict(errcodes.BlockRetired)
	}
	return bl, lv.Code, nil
}

// UpdateBlock renames or reorders a block; the code and level never change.
func (a *Admin) UpdateBlock(ctx context.Context, p authz.Principal, id uuid.UUID, in BlockInput) (AdminBlock, error) {
	var out AdminBlock
	err := a.layoutWrite(ctx, p, in.Reason, func(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, reason string) (bool, error) {
		bl, levelCode, err := lockBlock(ctx, q, lotID, id)
		if err != nil {
			return false, err
		}
		changed := changedLayoutFields(bl.Name, bl.Sort, in.Name, in.Sort)
		if len(changed) > 0 {
			if err := q.UpdateAdminBlock(ctx, dbgen.UpdateAdminBlockParams{
				ID: bl.ID, Name: in.Name, Sort: int32(in.Sort), Now: pgtype.Timestamptz{Time: now, Valid: true},
			}); err != nil {
				return false, fmt.Errorf("lots: update block: %w", err)
			}
		}
		if out, err = blockByID(ctx, q, lotID, id); err != nil || len(changed) == 0 {
			return false, err
		}
		return true, a.recordLayout(ctx, p, audit.BlockUpdated, "block", levelCode+":"+bl.Code, reason,
			map[string]any{"name": bl.Name, "sort": bl.Sort}, map[string]any{"name": in.Name, "sort": in.Sort})
	})
	if err != nil {
		return AdminBlock{}, err
	}
	return out, nil
}

// RetireBlock retires a block that holds no live space (409 block.not_empty).
func (a *Admin) RetireBlock(ctx context.Context, p authz.Principal, id uuid.UUID, reason string) (AdminBlock, error) {
	var out AdminBlock
	err := a.layoutWrite(ctx, p, reason, func(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, reason string) (bool, error) {
		bl, levelCode, err := lockBlock(ctx, q, lotID, id)
		if err != nil {
			return false, err
		}
		spaces, err := q.CountBlockLiveSpaces(ctx, bl.ID)
		if err != nil {
			return false, fmt.Errorf("lots: count block spaces: %w", err)
		}
		if spaces > 0 {
			return false, apperr.Conflict(errcodes.BlockNotEmpty)
		}
		if err := q.RetireAdminBlock(ctx, dbgen.RetireAdminBlockParams{ID: bl.ID, Now: pgtype.Timestamptz{Time: now, Valid: true}}); err != nil {
			return false, fmt.Errorf("lots: retire block: %w", err)
		}
		if out, err = blockByID(ctx, q, lotID, id); err != nil {
			return false, err
		}
		return true, a.recordLayout(ctx, p, audit.BlockRetired, "block", levelCode+":"+bl.Code, reason,
			map[string]any{"retired": false}, map[string]any{"retired": true})
	})
	if err != nil {
		return AdminBlock{}, err
	}
	return out, nil
}
