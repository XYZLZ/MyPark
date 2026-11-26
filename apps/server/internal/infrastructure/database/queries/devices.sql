-- name: GetDeviceByPublicID :one
select * from devices
where public_id = @public_id;

-- name: TouchDeviceLastSeen :exec
-- Throttled to one write per device per 30 s so heartbeats do not churn the row.
update devices
set last_seen_at = sqlc.arg(now)::timestamptz
where id = @id
  and (last_seen_at is null or last_seen_at < sqlc.arg(now)::timestamptz - interval '30 seconds');

-- name: GetFleetDevice :one
select id, secret_ciphertext, secret_key_id
from devices
where public_id = @public_id;

-- name: InsertFleetDevice :execrows
insert into devices (public_id, lot_id, kind, name, secret_ciphertext, secret_key_id)
values (@public_id, @lot_id, @kind, @name, @secret_ciphertext, @secret_key_id)
on conflict (public_id) do nothing;

-- name: UpdateDeviceSecret :exec
update devices
set secret_ciphertext = @secret_ciphertext, secret_key_id = @secret_key_id
where id = @id;

-- name: GetDeviceEvent :one
select * from device_events
where device_id = @device_id and event_id = @event_id;

-- name: InsertDeviceEvent :exec
-- received_at takes its default, the database clock (now()), so the retention
-- floor follows one clock and a caller cannot back-date evidence.
insert into device_events (lot_id, device_id, event_id, type, occurred_at, body_sha256, payload, response)
values (@lot_id, @device_id, @event_id, @type, @occurred_at, @body_sha256, @payload, @response);

-- name: PurgeDeviceEvents :one
select purge_device_events(@batch)::bigint;

-- name: ListAdminDevices :many
-- The admin list never reads the secret columns. Newest first on
-- (created_at, public_id); the cursor is the last row of the page.
select public_id, kind, name, status, last_seen_at, created_at, revoked_at
from devices
where lot_id = @lot_id
  and (sqlc.narg('kind')::text is null or kind = sqlc.narg('kind')::text)
  and (sqlc.narg('status')::text is null or status = sqlc.narg('status')::text)
  and (sqlc.narg('after_at')::timestamptz is null
       or (created_at, public_id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::uuid))
order by created_at desc, public_id desc
limit @page_size;

-- name: InsertDevice :one
-- A device registered by an admin. created_at is the application clock.
insert into devices (lot_id, kind, name, secret_ciphertext, secret_key_id, created_at)
values (@lot_id, @kind, @name, @secret_ciphertext, @secret_key_id, @now)
returning public_id;

-- name: GetDeviceForUpdate :one
-- Locks the row so a rotate and a disable of one device serialize. The secret
-- columns are not read.
select id, public_id, kind, name, status, last_seen_at, created_at, revoked_at
from devices
where lot_id = @lot_id and public_id = @public_id
for update;

-- name: RotateDeviceSecret :execrows
update devices
set secret_ciphertext = @secret_ciphertext, secret_key_id = @secret_key_id
where id = @id and status = 'active';

-- name: RevokeDevice :execrows
update devices
set status = 'revoked', revoked_at = @now
where id = @id and status = 'active';
