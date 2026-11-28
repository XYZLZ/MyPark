-- name: UpsertLotBySlug :one
-- Inserts the lot or updates its descriptive fields, and always returns its
-- id (do nothing would return no row on conflict). updated_at changes only
-- when a value actually changed. latitude and longitude are not touched, and
-- neither is capacity once the lot exists: it follows the live spaces
-- (SyncLotCapacity), so a seed re-run never undoes an admin change.
insert into lots (slug, name, address, capacity)
values (@slug, @name, @address, @capacity)
on conflict (slug) do update
set name = excluded.name,
    address = excluded.address,
    updated_at = case
        when (lots.name, lots.address)
            is distinct from (excluded.name, excluded.address)
        then now()
        else lots.updated_at
    end
returning id;

-- name: UpsertLevel :one
-- Seed insert: an existing (lot, code) level is left as it is (an admin may
-- have renamed it) and its id is returned. Seed-only, not for admin creates:
-- under concurrent seeds the insert may lose the race and the select may
-- return no row.
with ins as (
    insert into lot_levels (lot_id, code, name, sort)
    values (@lot_id, @code, @name, @sort)
    on conflict (lot_id, code) do nothing
    returning id
)
select id from ins
union all
select id from lot_levels where lot_id = @lot_id and code = @code
limit 1;

-- name: UpsertBlock :one
-- Seed insert, same rule as UpsertLevel: seed-only, not for admin creates
-- (concurrent seeds may return no row).
with ins as (
    insert into lot_blocks (level_id, code, name, sort)
    values (@level_id, @code, @name, @sort)
    on conflict (level_id, code) do nothing
    returning id
)
select id from ins
union all
select id from lot_blocks where level_id = @level_id and code = @code
limit 1;

-- name: InsertSpace :exec
-- Seed insert only: it does nothing on a taken code. Admin creates use their
-- own insert so a duplicate code is reported.
insert into spaces (lot_id, code, block_id)
values (@lot_id, @code, @block_id)
on conflict (lot_id, code) do nothing;

-- name: SyncLotCapacity :one
-- The lot capacity is the number of live (not retired) spaces, out-of-service
-- ones included. updated_at moves to @now only when the value changes.
update lots
set capacity = live.n,
    updated_at = case when lots.capacity is distinct from live.n then @now::timestamptz else lots.updated_at end
from (
    select count(*)::int as n from spaces
    where lot_id = @lot_id and retired_at is null
) live
where lots.id = @lot_id
returning lots.capacity;

-- name: CountSpacesByLot :one
select count(*) from spaces
where lot_id = @lot_id;

-- name: InitLotOccupancy :exec
insert into lot_occupancy (lot_id)
values (@lot_id)
on conflict do nothing;

-- name: GetLotIDByPublicID :one
select id from lots
where public_id = @public_id;

-- name: ListLots :many
select public_id, name, slug from lots
order by id;

-- name: GetLotByPublicID :one
select id, public_id, slug, name, address,
       latitude, longitude,
       timezone, capacity, status, opening_hours
from lots
where public_id = @public_id;

-- name: ListLotIDs :many
-- The boundary job walks every lot and compares the version it last saw.
select lot_id, version from lot_occupancy
order by lot_id;

-- name: GetPilotLot :one
-- Admin endpoints act on the pilot lot: the lowest id (plan P10).
select id, public_id, timezone from lots
order by id
limit 1;

-- name: GetAdminLot :one
-- The admin view of a lot. Closures are read separately.
select public_id, name, address, latitude, longitude,
       timezone, capacity, status, opening_hours
from lots
where id = @id;

-- name: GetAdminLotForUpdate :one
-- The same row, locked FOR NO KEY UPDATE: the admin edit reads the current
-- values to name the fields it changes, and a closure schedule takes the
-- same lock first in the lock order (plan P2).
select public_id, name, address, latitude, longitude,
       timezone, capacity, status, opening_hours
from lots
where id = @id
for no key update;

-- name: LockLotForClosure :one
-- A closure schedule's first lock (plan P2): the lot row FOR NO KEY UPDATE.
-- It conflicts with the create's FOR SHARE (LockLotForBooking), so a booking
-- and a closure of the same lot serialize; FK inserts are not blocked.
select id from lots
where id = @id
for no key update;

-- name: UpdateLotDetails :exec
-- Business time comes from the caller (@now), never now().
update lots
set name = @name,
    address = @address,
    latitude = @latitude,
    longitude = @longitude,
    opening_hours = @opening_hours,
    updated_at = @now
where id = @id;

-- name: ListAdminSpaces :many
-- One keyset page of the lot's spaces ordered by code, with the sensor's last
-- reading (admin view). status, prefix and after_code are optional; the prefix
-- uses starts_with, so no LIKE wildcard needs escaping.
select code, kind, status, sensor_state, sensor_updated_at
from spaces
where lot_id = @lot_id
  and (sqlc.narg('status')::text is null or status = sqlc.narg('status')::text)
  and (sqlc.narg('prefix')::text is null or starts_with(code, sqlc.narg('prefix')::text))
  and (sqlc.narg('after_code')::text is null or code > sqlc.narg('after_code')::text)
order by code
limit @page_size;

-- name: GetSpaceForUpdate :one
-- Locks the space row after the lot occupancy row (plan P2 lock order).
select code, kind, status, sensor_state, sensor_updated_at, retired_at
from spaces
where lot_id = @lot_id and code = @code
for update;

-- name: SetSpaceStatus :exec
update spaces
set status = @status
where lot_id = @lot_id and code = @code;

-- name: SetLotStatus :execrows
-- Opens or closes the lot for a closure (P6). Only an actual change counts:
-- the caller bumps the occupancy version when a row changed.
update lots
set status = @status, updated_at = @now
where id = @id and status <> @status;

-- name: GetLotClosureState :one
-- The boundary job's read: the lot status and whether a live closure holds
-- @now. Run unlocked to find a mismatch, then again under the lot lock.
select l.status,
       exists (
           select 1 from lot_closures c
           where c.lot_id = l.id and c.cancelled_at is null and c.period @> @now::timestamptz
       )::bool as closed_now
from lots l
where l.id = @id;

-- name: InsertLotClosure :one
-- A live closure of [starts_at, ends_at), open-ended when ends_at is null.
-- lot_closures_no_overlap answers 23P01 for an overlap.
insert into lot_closures (lot_id, period, reason, created_by)
values (@lot_id, tstzrange(@starts_at::timestamptz, sqlc.narg('ends_at')::timestamptz, '[)'), @reason, @created_by)
returning id, public_id, lower(period)::timestamptz as starts_at, upper(period)::timestamptz as ends_at,
          reason, created_at, cancelled_at;

-- name: GetLotClosureForUpdate :one
-- End and cancel lock the closure after the lot and occupancy rows (P2).
select id, public_id, lower(period)::timestamptz as starts_at, upper(period)::timestamptz as ends_at,
       reason, created_at, cancelled_at
from lot_closures
where lot_id = @lot_id and public_id = @public_id
for update;

-- name: EndLotClosure :exec
-- Ends an active closure at @now: its period becomes [lower, @now).
update lot_closures
set period = tstzrange(lower(period), @now::timestamptz, '[)')
where id = @id;

-- name: CancelLotClosure :exec
update lot_closures
set cancelled_at = @now, cancelled_by = @cancelled_by
where id = @id and cancelled_at is null;

-- name: ActiveClosure :one
-- The live closure of the lot holding @now (at most one: no overlap).
select id, public_id, lower(period)::timestamptz as starts_at, upper(period)::timestamptz as ends_at,
       reason, created_at, cancelled_at
from lot_closures
where lot_id = @lot_id and cancelled_at is null and period @> @now::timestamptz;

-- name: NextClosure :one
-- The first live closure of the lot starting after @now.
select id, public_id, lower(period)::timestamptz as starts_at, upper(period)::timestamptz as ends_at,
       reason, created_at, cancelled_at
from lot_closures
where lot_id = @lot_id and cancelled_at is null and lower(period) > @now::timestamptz
order by lower(period)
limit 1;

-- name: ListUpcomingClosures :many
-- Upcoming closures, soonest first, after the keyset cursor (start, id).
select id, public_id, lower(period)::timestamptz as starts_at, upper(period)::timestamptz as ends_at,
       reason, created_at, cancelled_at
from lot_closures
where lot_id = @lot_id and cancelled_at is null and lower(period) > @now::timestamptz
  and (sqlc.narg('after_start')::timestamptz is null
       or (lower(period), public_id) > (sqlc.narg('after_start')::timestamptz, sqlc.narg('after_id')::uuid))
order by lower(period), public_id
limit @lim;

-- name: ListClosuresNewestFirst :many
-- Every closure (state null), the active one or the past ones (ended, or
-- cancelled), newest start first, after the keyset cursor (start, id).
select id, public_id, lower(period)::timestamptz as starts_at, upper(period)::timestamptz as ends_at,
       reason, created_at, cancelled_at
from lot_closures
where lot_id = @lot_id
  and (sqlc.narg('state')::text is null
       or (sqlc.narg('state')::text = 'active' and cancelled_at is null and period @> @now::timestamptz)
       or (sqlc.narg('state')::text = 'past' and (cancelled_at is not null or upper(period) <= @now::timestamptz)))
  and (sqlc.narg('after_start')::timestamptz is null
       or (lower(period), public_id) < (sqlc.narg('after_start')::timestamptz, sqlc.narg('after_id')::uuid))
order by lower(period) desc, public_id desc
limit @lim;

-- name: NotifyLayoutChanged :exec
-- Sent on commit by every level, block or space create, edit or retire. The
-- payload is the lot id; the hub answers with a full spaces frame.
select pg_notify('space_layout_changed', @payload::text);
