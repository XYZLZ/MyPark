-- name: ListAdminReservations :many
-- One page of the pilot lot's reservations for staff, newest first (M4-31).
-- id_prefix (lower case, only when q looks like a uuid prefix) and q (lower
-- case email prefix) are OR-ed, so an email that starts with hex letters stays
-- findable. A deleted account never matches by email. starts_with keeps a typed
-- "%" or "_" literal.
select r.public_id, r.status, r.arrival_at,
       lower(r.hold_window)::timestamptz as window_start,
       upper(r.hold_window)::timestamptz as window_end,
       r.fee_cents, r.created_at, v.plate_display, r.cancelled_by, r.refund_reason, r.checked_in_at,
       u.public_id as driver_id, u.email as driver_email, u.first_name as driver_first_name,
       u.last_name as driver_last_name, (u.status = 'deleted')::bool as driver_deleted,
       s.public_id as stay_id
from reservations r
join vehicles v on v.id = r.vehicle_id
join users u on u.id = r.user_id
left join stays s on s.reservation_id = r.id
where r.lot_id = @lot_id
  and (sqlc.narg('status')::text is null or r.status = sqlc.narg('status')::text)
  and (sqlc.narg('from_at')::timestamptz is null or r.arrival_at >= sqlc.narg('from_at')::timestamptz)
  and (sqlc.narg('to_at')::timestamptz is null or r.arrival_at < sqlc.narg('to_at')::timestamptz)
  and (sqlc.narg('plate')::text is null or starts_with(v.plate_normalized, sqlc.narg('plate')::text))
  and (sqlc.narg('email_prefix')::text is null
       or (sqlc.narg('id_prefix')::text is not null and starts_with(r.public_id::text, sqlc.narg('id_prefix')::text))
       or (u.status <> 'deleted' and starts_with(lower(u.email::text), sqlc.narg('email_prefix')::text)))
  and (sqlc.narg('after_at')::timestamptz is null
       or (r.created_at, r.public_id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::uuid))
order by r.created_at desc, r.public_id desc
limit @page_size;

-- name: GetAdminReservation :one
-- One reservation of the lot by public id, with what the timeline needs.
select r.id, r.public_id, r.status, r.arrival_at,
       lower(r.hold_window)::timestamptz as window_start,
       upper(r.hold_window)::timestamptz as window_end,
       r.fee_cents, r.created_at, v.plate_display, r.cancelled_by, r.refund_reason, r.checked_in_at,
       r.confirmed_at, r.cancelled_at, r.completed_at, r.expired_at,
       u.public_id as driver_id, u.email as driver_email, u.first_name as driver_first_name,
       u.last_name as driver_last_name, (u.status = 'deleted')::bool as driver_deleted,
       s.public_id as stay_id, s.entered_at as stay_entered_at, s.exited_at as stay_exited_at,
       r.accessible_requested,
       sp.code as space_code, sp.kind as space_kind, lv.code as level_code, lv.name as level_name,
       b.code as block_code, b.name as block_name
from reservations r
join vehicles v on v.id = r.vehicle_id
join users u on u.id = r.user_id
left join stays s on s.reservation_id = r.id
left join spaces sp on sp.id = r.space_id
left join lot_blocks b on b.id = sp.block_id
left join lot_levels lv on lv.id = b.level_id
where r.lot_id = @lot_id and r.public_id = @public_id;

-- name: ListAdminReservationPayments :many
select id, public_id, kind, method, amount_cents, status, card_brand, card_last4, failure_code,
       created_at, succeeded_at, failed_at
from payments
where reservation_id = @reservation_id
order by created_at, id;

-- name: ListAdminReservationRefunds :many
select f.public_id, f.status, f.amount_cents, f.reason, f.created_at, f.succeeded_at, f.failed_at
from refunds f
join payments p on p.id = f.payment_id
where p.reservation_id = @reservation_id
order by f.created_at, f.id;

-- name: ListAdminStays :many
-- One page of the lot's stays for staff, newest accepted first (M4-31). from
-- and to bound accepted_at, both inclusive.
-- plate_display is the vehicle's, else the desk stay's, else empty (never null).
select sqlc.embed(s), r.public_id as reservation_public_id, coalesce(v.plate_display, s.plate_display, '')::text as plate_display, c.public_id as card_public_id
from stays s
left join reservations r on r.id = s.reservation_id
left join vehicles v on v.id = r.vehicle_id
left join employee_cards c on c.id = s.employee_card_id
where s.lot_id = @lot_id
  and (sqlc.narg('status')::text is null or s.status = sqlc.narg('status')::text)
  and (sqlc.narg('credential')::text is null or s.credential_kind = sqlc.narg('credential')::text)
  and (sqlc.narg('from_at')::timestamptz is null or s.accepted_at >= sqlc.narg('from_at')::timestamptz)
  and (sqlc.narg('to_at')::timestamptz is null or s.accepted_at <= sqlc.narg('to_at')::timestamptz)
  and (sqlc.narg('card_id')::bigint is null or s.employee_card_id = sqlc.narg('card_id')::bigint)
  and (sqlc.narg('after_at')::timestamptz is null
       or (s.accepted_at, s.public_id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::uuid))
order by s.accepted_at desc, s.public_id desc
limit @page_size;

-- name: GetAdminStay :one
-- One stay of the lot by public id, with its card's employee code.
select sqlc.embed(s), r.public_id as reservation_public_id, coalesce(v.plate_display, s.plate_display, '')::text as plate_display, c.public_id as card_public_id,
       c.employee_code
from stays s
left join reservations r on r.id = s.reservation_id
left join vehicles v on v.id = r.vehicle_id
left join employee_cards c on c.id = s.employee_card_id
where s.lot_id = @lot_id and s.public_id = @public_id;

-- name: ListAdminStayPayments :many
select id, public_id, kind, method, amount_cents, status, card_brand, card_last4, failure_code,
       created_at, succeeded_at
from payments
where stay_id = @stay_id
order by created_at, id;

-- name: ListEmployeeCards :many
-- One page of the lot's employee cards, newest first (M4-29). q is a
-- case-insensitive prefix of the holder name or the employee code; starts_with
-- takes it literally, so % and _ match nothing special. The UID hash is not
-- selected.
select c.public_id, c.holder_name, c.employee_code, c.status, c.created_at, c.revoked_at,
       (select s.public_id from stays s
        where s.employee_card_id = c.id and s.status in ('entry_pending', 'active', 'paid')
        order by s.accepted_at desc limit 1) as open_stay_id
from employee_cards c
where c.lot_id = @lot_id
  and (sqlc.narg('status')::text is null or c.status = sqlc.narg('status')::text)
  and (sqlc.narg('q')::text is null
       or starts_with(lower(c.holder_name), lower(sqlc.narg('q')::text))
       or starts_with(lower(c.employee_code), lower(sqlc.narg('q')::text)))
  and (sqlc.narg('after_at')::timestamptz is null
       or (c.created_at, c.public_id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::uuid))
order by c.created_at desc, c.public_id desc
limit @page_size;

-- name: GetAdminCardID :one
-- The card's internal id in the lot, for the stays filter. Not locked.
select id from employee_cards where lot_id = @lot_id and public_id = @public_id;

-- name: ListArrivalExceptions :many
-- One page of the pilot lot's arrival exceptions, newest first, keyset on
-- (created_at, id) like the index. from_at is the inclusive and to_at the
-- exclusive bound of created_at. A deleted driver has an empty name.
select x.id as row_id, x.public_id, x.created_at, r.public_id as reservation_public_id, r.arrival_at,
       v.plate_display,
       (case when u.status = 'deleted' then '' else btrim(u.first_name || ' ' || u.last_name) end)::text as driver_name,
       x.reason, x.reopen_minutes,
       lower(x.reopened_window)::timestamptz as reopened_start, upper(x.reopened_window)::timestamptz as reopened_end,
       x.previous_status, a.public_id as created_by_id, btrim(a.first_name || ' ' || a.last_name)::text as created_by_name,
       r.status as reservation_status
from arrival_exceptions x
join reservations r on r.id = x.reservation_id
join vehicles v on v.id = r.vehicle_id
join users u on u.id = r.user_id
join users a on a.id = x.created_by
where x.lot_id = @lot_id
  and (sqlc.narg('from_at')::timestamptz is null or x.created_at >= sqlc.narg('from_at')::timestamptz)
  and (sqlc.narg('to_at')::timestamptz is null or x.created_at < sqlc.narg('to_at')::timestamptz)
  and (sqlc.narg('after_at')::timestamptz is null
       or (x.created_at, x.id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::bigint))
order by x.created_at desc, x.id desc
limit @page_size;

-- name: GetArrivalExceptionOfReservation :one
-- The arrival exception of one reservation, in the list's shape.
select x.id as row_id, x.public_id, x.created_at, r.public_id as reservation_public_id, r.arrival_at,
       v.plate_display,
       (case when u.status = 'deleted' then '' else btrim(u.first_name || ' ' || u.last_name) end)::text as driver_name,
       x.reason, x.reopen_minutes,
       lower(x.reopened_window)::timestamptz as reopened_start, upper(x.reopened_window)::timestamptz as reopened_end,
       x.previous_status, a.public_id as created_by_id, btrim(a.first_name || ' ' || a.last_name)::text as created_by_name,
       r.status as reservation_status
from arrival_exceptions x
join reservations r on r.id = x.reservation_id
join vehicles v on v.id = r.vehicle_id
join users u on u.id = r.user_id
join users a on a.id = x.created_by
where x.reservation_id = @reservation_id;
