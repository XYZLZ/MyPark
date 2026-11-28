-- Admin levels and blocks (client changes, slice 1). Seed-only upserts live in
-- lots.sql's seed section; these are the staff-facing reads and writes. Writers
-- take the lot locks first, then the level row, then the block rows (D5).

-- name: ListAdminLevels :many
-- Every level of the lot, live and retired, with its live space count.
select lv.id, lv.public_id, lv.code, lv.name, lv.sort, lv.retired_at,
       (select count(*) from spaces s
          join lot_blocks b on b.id = s.block_id
         where b.level_id = lv.id and s.retired_at is null)::int as live_spaces
from lot_levels lv
where lv.lot_id = @lot_id
order by lv.sort, lv.code;

-- name: ListAdminBlocks :many
-- Every block of the lot's levels with its live space count and the first and
-- last live space codes (empty with no live space).
select bl.id, bl.public_id, bl.level_id, bl.code, bl.name, bl.sort, bl.retired_at,
       count(s.id)::int as live_spaces,
       coalesce(min(s.code), '')::text as first_code,
       coalesce(max(s.code), '')::text as last_code
from lot_blocks bl
join lot_levels lv on lv.id = bl.level_id
left join spaces s on s.block_id = bl.id and s.retired_at is null
where lv.lot_id = @lot_id
group by bl.id
order by bl.sort, bl.code;

-- name: LockLevelByPublicID :one
select id, code, name, sort, retired_at
from lot_levels
where public_id = @public_id and lot_id = @lot_id
for update;

-- name: LockLevelByID :one
select id, code, name, sort, retired_at
from lot_levels
where id = @id
for update;

-- name: FindBlockLevel :one
-- The level of a block, read without a lock so the writer can take the level
-- row before the block row.
select bl.level_id
from lot_blocks bl
join lot_levels lv on lv.id = bl.level_id
where bl.public_id = @public_id and lv.lot_id = @lot_id;

-- name: LockBlockByPublicID :one
select id, level_id, code, name, sort, retired_at
from lot_blocks
where public_id = @public_id and level_id = @level_id
for update;

-- name: LockLevelBlocks :many
select id, code, retired_at
from lot_blocks
where level_id = @level_id
order by sort, code
for update;

-- name: CountLiveLevels :one
select count(*)::int from lot_levels where lot_id = @lot_id and retired_at is null;

-- name: CountLiveBlocks :one
select count(*)::int from lot_blocks where level_id = @level_id and retired_at is null;

-- name: CountLevelLiveSpaces :one
select count(*)::int
from spaces s
join lot_blocks b on b.id = s.block_id
where b.level_id = @level_id and s.retired_at is null;

-- name: CountBlockLiveSpaces :one
select count(*)::int from spaces where block_id = @block_id and retired_at is null;

-- name: InsertAdminLevel :one
insert into lot_levels (lot_id, code, name, sort, created_at, updated_at)
values (@lot_id, @code, @name, @sort, @now, @now)
returning id;

-- name: UpdateAdminLevel :exec
update lot_levels set name = @name, sort = @sort, updated_at = @now where id = @id;

-- name: RetireAdminLevel :exec
update lot_levels set retired_at = @now, updated_at = @now where id = @id;

-- name: InsertAdminBlock :one
insert into lot_blocks (level_id, code, name, sort, created_at, updated_at)
values (@level_id, @code, @name, @sort, @now, @now)
returning id;

-- name: UpdateAdminBlock :exec
update lot_blocks set name = @name, sort = @sort, updated_at = @now where id = @id;

-- name: RetireAdminBlock :exec
update lot_blocks set retired_at = @now, updated_at = @now where id = @id;
