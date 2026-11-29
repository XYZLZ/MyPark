-- name: GetLotSnapshot :one
-- One read for the availability snapshot (design §11.2): the lot, its
-- occupancy counter and the out-of-service count. Pending entries are not
-- counted here; the entry decision counts them under the lot lock.
select l.public_id, l.capacity, l.status,
       o.occupied, o.version, o.updated_at,
       (select count(*) from spaces s where s.lot_id = l.id and s.status = 'out_of_service' and s.retired_at is null)::int as out_of_service
from lots l
join lot_occupancy o on o.lot_id = l.id
where l.id = @lot_id;

-- name: ListSpaceLayout :many
-- The live spaces of the lot with their level and block codes, in the order
-- the map shows them: level sort and code, block sort and code, then space
-- code. No device or stay data (M2C-7). Retired spaces are left out.
-- reserved is true while a confirmed reservation assigned to the space has its
-- hold window open at @now (half-open, as the effective holds count it).
select s.code, s.status, s.kind, lv.code as level_code, b.code as block_code,
       exists (
           select 1 from reservations r
           where r.space_id = s.id and r.status = 'confirmed'
             and r.hold_window @> @now::timestamptz
       ) as reserved
from spaces s
join lot_blocks b on b.id = s.block_id
join lot_levels lv on lv.id = b.level_id
where s.lot_id = @lot_id and s.retired_at is null
order by lv.sort, lv.code, b.sort, b.code, s.code;

-- name: ListLiveLevelsBlocks :many
-- One row per live block that holds at least one live space, with its level,
-- ordered by level sort and code, then block sort and code. A level with no
-- such block does not appear.
select lv.code as level_code, lv.name as level_name,
       b.code as block_code, b.name as block_name
from lot_blocks b
join lot_levels lv on lv.id = b.level_id
where lv.lot_id = @lot_id and lv.retired_at is null and b.retired_at is null
  and exists (select 1 from spaces s where s.block_id = b.id and s.retired_at is null)
order by lv.sort, lv.code, b.sort, b.code;
