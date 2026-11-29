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
