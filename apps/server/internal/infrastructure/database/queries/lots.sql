-- name: UpsertLotBySlug :one
-- Inserts the lot or updates its descriptive fields, and always returns its
-- id (do nothing would return no row on conflict). updated_at changes only
-- when a value actually changed. latitude and longitude are not touched.
insert into lots (slug, name, address, capacity)
values (@slug, @name, @address, @capacity)
on conflict (slug) do update
set name = excluded.name,
    address = excluded.address,
    capacity = excluded.capacity,
    updated_at = case
        when (lots.name, lots.address, lots.capacity)
            is distinct from (excluded.name, excluded.address, excluded.capacity)
        then now()
        else lots.updated_at
    end
returning id;

-- name: InsertSpace :exec
insert into spaces (lot_id, code)
values (@lot_id, @code)
on conflict (lot_id, code) do nothing;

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
-- Every space of the lot with the sensor's last reading (admin view).
select code, kind, status, sensor_state, sensor_updated_at
from spaces
where lot_id = @lot_id
order by code;

-- name: GetSpaceForUpdate :one
-- Locks the space row after the lot occupancy row (plan P2 lock order).
select code, kind, status, sensor_state, sensor_updated_at
from spaces
where lot_id = @lot_id and code = @code
for update;

-- name: SetSpaceStatus :exec
update spaces
set status = @status
where lot_id = @lot_id and code = @code;
