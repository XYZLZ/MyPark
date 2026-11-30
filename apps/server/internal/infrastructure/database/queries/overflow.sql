-- Admin overflow places (client changes, slice 1). Places are retired, never
-- deleted; the name is unique among live places, case-insensitive.

-- name: ListOverflowPlaces :many
-- Live or retired places, newest first, after the keyset cursor (created_at, public_id).
select id, public_id, lot_id, name, address, maps_url, latitude, longitude, capacity, active,
       created_at, updated_at, retired_at
from overflow_places
where lot_id = @lot_id
  and ((@retired::bool and retired_at is not null) or (not @retired::bool and retired_at is null))
  and (sqlc.narg('after_created')::timestamptz is null
       or (created_at, public_id) < (sqlc.narg('after_created')::timestamptz, sqlc.narg('after_id')::uuid))
order by created_at desc, public_id desc
limit @lim;

-- name: LockOverflowPlace :one
select id, public_id, lot_id, name, address, maps_url, latitude, longitude, capacity, active,
       created_at, updated_at, retired_at
from overflow_places
where public_id = @public_id and lot_id = @lot_id
for update;

-- name: CreateOverflowPlace :one
insert into overflow_places (lot_id, name, address, maps_url, latitude, longitude, capacity, active, created_at, updated_at)
values (@lot_id, @name, @address, sqlc.narg('maps_url'), sqlc.narg('latitude'), sqlc.narg('longitude'),
        @capacity, @active, @now, @now)
returning id, public_id, lot_id, name, address, maps_url, latitude, longitude, capacity, active,
          created_at, updated_at, retired_at;

-- name: UpdateOverflowPlace :one
-- A full replacement of the editable fields; an omitted optional field clears.
update overflow_places
set name = @name, address = @address, maps_url = sqlc.narg('maps_url'),
    latitude = sqlc.narg('latitude'), longitude = sqlc.narg('longitude'),
    capacity = @capacity, active = @active, updated_at = @now
where id = @id
returning id, public_id, lot_id, name, address, maps_url, latitude, longitude, capacity, active,
          created_at, updated_at, retired_at;

-- name: RetireOverflowPlace :one
update overflow_places
set retired_at = @now, updated_at = @now
where id = @id
returning id, public_id, lot_id, name, address, maps_url, latitude, longitude, capacity, active,
          created_at, updated_at, retired_at;

-- name: GetOverflowPlace :one
-- A place of the lot by public id, live or retired, without a lock (reads).
select id, public_id, lot_id, name, address, maps_url, latitude, longitude, capacity, active,
       created_at, updated_at, retired_at
from overflow_places
where public_id = @public_id and lot_id = @lot_id;

-- name: OverflowPlaceCounts :many
-- The two counts of every place answer, from one predicate. A pass counts
-- against the capacity while it is inside, or issued and not yet expired
-- (design 6.3); a place with none has no row (the caller reads 0).
select place_id,
       (count(*) filter (where status = 'inside'))::int as inside,
       (count(*) filter (where status = 'inside' or (status = 'issued' and expires_at > @now::timestamptz)))::int as issued_today
from overflow_passes
where place_id = any(@place_ids::bigint[]) and status in ('inside', 'issued')
group by place_id;

-- name: InsertOverflowPass :one
insert into overflow_passes (place_id, lot_id, plate_display, code_hash, delivery, status, issued_by, issued_at, expires_at, updated_at)
values (@place_id, @lot_id, @plate_display, @code_hash, @delivery, 'issued', @issued_by, @now, @expires_at, @now)
returning id, public_id;

-- name: LockOverflowPass :one
-- A pass of the lot by public id, locked for a status transition.
select id, status
from overflow_passes
where public_id = @public_id and lot_id = @lot_id
for update;

-- name: VoidOverflowPass :exec
update overflow_passes
set status = 'void', voided_at = @now, voided_by = @voided_by, updated_at = @now
where id = @id;

-- name: ListOverflowPasses :many
-- Passes with the name of the admin who issued them, newest first. pass_id
-- reads one pass; place_id reads a place's passes after the keyset cursor
-- (issued_at, id).
select p.id, p.public_id, pl.public_id as place_public_id, p.plate_display, p.delivery, p.status,
       p.issued_at, p.expires_at, p.checked_in_at, p.checked_out_at, p.voided_at,
       u.public_id as issued_by_public_id, btrim(u.first_name || ' ' || u.last_name)::text as issued_by_name
from overflow_passes p
join overflow_places pl on pl.id = p.place_id
join users u on u.id = p.issued_by
where (sqlc.narg('pass_id')::bigint is null or p.id = sqlc.narg('pass_id')::bigint)
  and (sqlc.narg('place_id')::bigint is null or p.place_id = sqlc.narg('place_id')::bigint)
  and (sqlc.narg('status')::text is null or p.status = sqlc.narg('status')::text)
  and (sqlc.narg('after_issued')::timestamptz is null
       or (p.issued_at, p.id) < (sqlc.narg('after_issued')::timestamptz, sqlc.narg('after_id')::bigint))
order by p.issued_at desc, p.id desc
limit @lim;

-- name: GetOverflowPassByCode :one
-- A scan: the pass behind a code hash, with the public id of its place (no
-- lock; the outcome is a snapshot, and a transition re-reads under its lock).
select p.id, p.public_id, p.place_id, pl.public_id as place_public_id, p.status, p.expires_at
from overflow_passes p
join overflow_places pl on pl.id = p.place_id
where p.code_hash = @code_hash;

-- name: LockAttendantPass :one
-- A pass of the attendant's own place by public id, locked for a status
-- transition. A pass of another place is the same no-row as a missing one.
select id, status, expires_at
from overflow_passes
where public_id = @public_id and place_id = @place_id
for update;

-- name: CheckInOverflowPass :exec
update overflow_passes
set status = 'inside', checked_in_at = @now, checked_in_by = @checked_in_by, updated_at = @now
where id = @id;

-- name: CheckOutOverflowPass :exec
update overflow_passes
set status = 'exited', checked_out_at = @now, checked_out_by = @checked_out_by, updated_at = @now
where id = @id;
