-- name: GetUserProfileByID :one
select id, public_id, email, first_name, last_name, phone, role, status, locale,
       email_verified_at, terms_version, terms_accepted_at, privacy_version,
       privacy_accepted_at, created_at
from users
where id = @id and deleted_at is null;

-- name: UpdateUserLegalAcceptance :exec
update users
set terms_version = @terms_version,
    terms_accepted_at = @now,
    privacy_version = @privacy_version,
    privacy_accepted_at = @now,
    updated_at = @now
where id = @id and deleted_at is null;

-- name: UpdateUserProfile :one
-- Partial profile update. A null narg leaves the column as it is; phone is
-- written only when @set_phone is true, so a null phone clears it.
update users
set first_name = coalesce(sqlc.narg('first_name'), first_name),
    last_name = coalesce(sqlc.narg('last_name'), last_name),
    locale = coalesce(sqlc.narg('locale'), locale),
    phone = case when @set_phone::boolean then sqlc.narg('phone') else phone end,
    updated_at = @now
where id = @id and deleted_at is null
returning id, public_id, email, first_name, last_name, phone, role, status, locale,
          email_verified_at, terms_version, terms_accepted_at, privacy_version,
          privacy_accepted_at, created_at;

-- name: AnonymizeUserProfile :execrows
-- The profile half of account deletion (spec 7.8). The auth-owned columns
-- (email, password, status, deleted_at) follow in EraseAuthUser, in the same
-- transaction.
update users
set first_name = 'deleted',
    last_name = 'deleted',
    phone = null,
    updated_at = @now
where id = @id and deleted_at is null;

-- name: ListAdmins :many
-- Keyset page of admin users, newest first. A null cursor_at starts at the
-- top; otherwise rows strictly after (cursor_at, cursor_id) in the order.
select id, public_id, email, first_name, last_name, status, locale, created_at
from users
where role = 'admin' and deleted_at is null
  and (sqlc.narg('cursor_at')::timestamptz is null
       or (created_at, id) < (sqlc.narg('cursor_at')::timestamptz, sqlc.narg('cursor_id')::bigint))
order by created_at desc, id desc
limit @page_size;

-- name: ListAdminUsers :many
-- One page of the admin driver directory, newest first (M4-31, C18). status
-- null lists every status except deleted. q is a lower-case prefix of the
-- first name, last name or email; id_prefix (lower case, only when q looks
-- like a uuid prefix) matches the public id. starts_with keeps a typed "%" or
-- "_" literal. A deleted account never matches by email, which is a
-- placeholder after erasing.
select public_id, email, first_name, last_name, role, status, created_at
from users
where role = @role
  and ((sqlc.narg('status')::text is null and status <> 'deleted') or status = sqlc.narg('status')::text)
  and (sqlc.narg('q')::text is null
       or starts_with(lower(first_name), sqlc.narg('q')::text)
       or starts_with(lower(last_name), sqlc.narg('q')::text)
       or (status <> 'deleted' and starts_with(lower(email::text), sqlc.narg('q')::text))
       or (sqlc.narg('id_prefix')::text is not null and starts_with(public_id::text, sqlc.narg('id_prefix')::text)))
  and (sqlc.narg('after_at')::timestamptz is null
       or (created_at, public_id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::uuid))
order by created_at desc, public_id desc
limit @page_size;

-- name: GetAdminUser :one
-- One driver or admin by public id, in any status. No password data. An
-- attendant is managed only through its overflow place, so it is not found
-- here (the admin user screens read only driver and admin).
select id, public_id, email, first_name, last_name, phone, role, status, locale,
       email_verified_at, reservation_blocked_until, created_at
from users
where public_id = @public_id and role in ('driver', 'admin');

-- name: ListLiveVehiclesOfUser :many
select public_id, plate_display, make, model, color
from vehicles
where user_id = @user_id and deleted_at is null
order by created_at, id;

-- name: LockUserForAdmin :one
-- The suspend and reactivate lock (plan C13): the user row FOR UPDATE, last
-- in the global lock order, after the reservation side.
select id, role, status from users where id = @id for update;

-- name: SetUserStatus :execrows
-- Fenced on the status the caller read under LockUserForAdmin.
update users
set status = @status, updated_at = @now
where id = @id and status = @from_status;

-- name: LockUserForDelete :one
-- The account deletion lock (plan C15, C16): the live user row FOR UPDATE,
-- first in the delete's lock order and before the vehicles. A create holds
-- the row FOR SHARE (LockUserForBooking), so the two serialize on it: the
-- delete then reads the committed booking, or the create reads "deleted".
select id from users where id = @id and status <> 'deleted' for update;

-- name: GetDeletionBlockers :one
-- The three reasons that block an account deletion (M4-39), read after
-- LockUserForDelete. A failed refund does not block (U6).
select
    exists (
        select 1 from reservations r
        where r.user_id = @user_id and r.status in ('pending_payment', 'confirmed', 'checked_in')
    ) as active_reservation,
    exists (
        select 1 from payments p
        join reservations r on r.id = p.reservation_id
        where r.user_id = @user_id and p.kind = 'reservation_fee' and p.status = 'pending'
    ) as pending_payment,
    exists (
        select 1 from refunds f
        join payments p on p.id = f.payment_id
        join reservations r on r.id = p.reservation_id
        where r.user_id = @user_id and f.status = 'pending'
    ) as pending_refund;

-- name: ListAttendantsOfPlace :many
-- Every attendant bound to the overflow place, in any non-deleted status,
-- newest first.
select public_id, email, first_name, last_name, status, created_at
from users
where role = 'attendant' and attendant_place_id = @place_id and deleted_at is null
order by created_at desc, id desc;

-- name: LockAttendantByPublicID :one
-- The revoke lock: a live attendant row FOR UPDATE. Any other role, a deleted
-- account and an unknown id return no row.
select id, public_id, email, first_name, last_name, status, created_at,
       coalesce(attendant_place_id, 0)::bigint as attendant_place_id
from users
where public_id = @public_id and role = 'attendant' and deleted_at is null
for update;

-- name: SuspendAttendant :execrows
-- Fenced on the pending or active status the caller read under the lock.
update users
set status = 'suspended', updated_at = @now
where id = @id and role = 'attendant' and status in ('pending_verification', 'active');

-- name: AttendantPlace :one
-- The attendant's own name and the overflow place it is bound to, read on every
-- attendant request (D14). Retired or inactive is the caller's check, so one
-- read answers both.
select u.public_id as user_public_id, u.first_name, u.last_name, sqlc.embed(pl)
from users u
join overflow_places pl on pl.id = u.attendant_place_id
where u.id = @user_id and u.role = 'attendant' and u.deleted_at is null;
