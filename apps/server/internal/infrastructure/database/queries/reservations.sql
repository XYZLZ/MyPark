-- name: GetLotForReservation :one
-- Unlocked read for the create and quote checks: the lot and its effective
-- capacity inputs (design s8.3).
select l.id, l.public_id, l.status, l.capacity,
       (select count(*) from spaces s where s.lot_id = l.id and s.status = 'out_of_service' and s.retired_at is null)::int as out_of_service
from lots l
where l.public_id = @public_id;

-- name: LockLotForBooking :one
-- The create's lot lock (plan P2): GetLotForReservation's columns with the lot
-- row FOR SHARE, first in the lock order. A closure schedule takes the same row
-- FOR NO KEY UPDATE, so the two serialize; FK inserts (FOR KEY SHARE) are not
-- blocked by either.
select l.id, l.public_id, l.status, l.capacity,
       (select count(*) from spaces s where s.lot_id = l.id and s.status = 'out_of_service' and s.retired_at is null)::int as out_of_service
from lots l
where l.public_id = @public_id
for share of l;

-- name: ClosureOverlaps :one
-- A live closure of the lot overlapping the hold window (M4-38). The create
-- runs it after LockLotForBooking, as its own statement, so it sees a closure
-- committed while the lock waited.
select exists (
    select 1 from lot_closures
    where lot_id = @lot_id and cancelled_at is null
      and period && tstzrange(@window_start::timestamptz, @window_end::timestamptz, '[)')
)::bool;

-- name: ListOverlappingLive :many
-- The pending_payment and confirmed reservations of the lot whose hold window
-- overlaps [start, end), ascending (the lock order). A null end is unbounded.
select id from reservations
where lot_id = @lot_id and status in ('pending_payment', 'confirmed')
  and hold_window && tstzrange(@period_start::timestamptz, sqlc.narg('period_end')::timestamptz, '[)')
order by id;

-- name: SetClosureRefundReason :execrows
-- A closure cancelled the reservation while its fee charge was in flight, and
-- the charge succeeded after all (plan P14): the refund is facility_closed and
-- the reservation records the same reason (P13).
update reservations
set refund_reason = 'facility_closed', updated_at = @now
where id = @id and status = 'cancelled' and cancelled_by = 'system' and refund_reason is null;

-- name: GetPolicyVersionAt :one
-- The policy in force at @at (plan C2, U1): the most recently saved version
-- (highest id) already effective, the rule of GetTariffVersionAt.
select *
from policy_versions
where lot_id = @lot_id and effective_from <= @at
order by id desc
limit 1;

-- name: GetVehicleForShare :one
-- A live vehicle of the owner, share-locked so it cannot be deleted or
-- re-owned before the reservation commits (M3B-31).
select id, public_id, plate_display, make, model, color
from vehicles
where public_id = @public_id and user_id = @user_id and deleted_at is null
for share;

-- name: GetReservationBlockedUntil :one
select reservation_blocked_until from users where id = @user_id;

-- name: HasActiveReservation :one
select exists (
    select 1 from reservations
    where user_id = @user_id and status in ('pending_payment', 'confirmed')
) as active;

-- name: InsertReservation :one
insert into reservations (
    user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents,
    tariff_version_id, policy_version_id, payment_due_at, created_at, updated_at, accessible_requested
)
values (
    @user_id, @vehicle_id, @lot_id, @arrival_at, tstzrange(@window_start::timestamptz, @window_end::timestamptz, '[)'),
    'pending_payment', @fee_cents, @tariff_version_id, @policy_version_id, @payment_due_at, @now, @now, @accessible_requested::boolean
)
returning id, public_id, arrival_at, status, fee_cents, payment_due_at, created_at;

-- name: EnsureSlotLoads :exec
-- Creates the missing slot rows of the window (design s8.3). Rows are inserted
-- in ascending order, so two overlapping windows cannot deadlock here.
insert into reservation_slot_loads (lot_id, slot_start, held)
select @lot_id::bigint, s, 0
from generate_series(@window_start::timestamptz, @window_last::timestamptz, '5 minutes'::interval) s
on conflict do nothing;

-- name: LockSlotLoads :many
-- Locks the window's slot rows in ascending slot_start order (M3B-14).
select held from reservation_slot_loads
where lot_id = @lot_id and slot_start >= @window_start and slot_start < @window_end
order by slot_start
for update;

-- name: ReadSlotLoads :many
-- Unlocked, for the quote (M3B-57). Missing rows are not returned.
select held from reservation_slot_loads
where lot_id = @lot_id and slot_start >= @window_start and slot_start < @window_end
order by slot_start;

-- name: IncSlotLoads :exec
update reservation_slot_loads set held = held + 1
where lot_id = @lot_id and slot_start >= @window_start and slot_start < @window_end;

-- name: DecSlotLoads :exec
-- The check (held >= 0) catches a double release.
update reservation_slot_loads set held = held - 1
where lot_id = @lot_id and slot_start >= @window_start and slot_start < @window_end;

-- name: CountEffectiveHolds :one
-- Confirmed reservations whose hold window contains @now (design s8.4).
select count(*)::int from reservations
where lot_id = @lot_id and status = 'confirmed' and hold_window @> @now::timestamptz;


-- name: ReservedSpacesDigest :one
-- A digest of the codes of the live spaces reserved at @now (the same rule as
-- ListSpaceLayout.reserved), empty when none is. The hold-boundary job compares
-- it between ticks to see a reserved change that leaves the hold count as it was.
select coalesce(md5(string_agg(s.code, ',' order by s.code)), '')::text as digest
from reservations r
join spaces s on s.id = r.space_id
where r.lot_id = @lot_id and r.status = 'confirmed' and r.hold_window @> @now::timestamptz
  and s.retired_at is null;


-- name: CountUpcomingArrivals :one
-- Confirmed arrivals in (@now, @until] (design s8.4).
select count(*)::int from reservations
where lot_id = @lot_id and status = 'confirmed' and arrival_at > @now and arrival_at <= @until;


-- name: VehicleHasActiveReservation :one
select exists (
    select 1 from reservations
    where vehicle_id = @vehicle_id and status in ('pending_payment', 'confirmed', 'checked_in')
) as active;

-- name: GetReservationForUser :one
-- One reservation of the user with its vehicle (live or deleted) and lot.
-- Another user's id is simply not found (M3B-33).
select r.id, r.public_id, r.vehicle_id, r.arrival_at,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       r.status, r.fee_cents, r.payment_due_at, r.created_at, r.confirmed_at, r.cancelled_at,
       r.cancelled_by, r.refund_reason, r.checked_in_at, r.completed_at, r.expired_at,
       l.public_id as lot_public_id,
       v.public_id as vehicle_public_id, v.plate_display, v.make, v.model, v.color,
       s.code as space_code, s.kind as space_kind, lv.code as level_code, lv.name as level_name,
       b.code as block_code, b.name as block_name, r.accessible_requested
from reservations r
join lots l on l.id = r.lot_id
join vehicles v on v.id = r.vehicle_id
left join spaces s on s.id = r.space_id
left join lot_blocks b on b.id = s.block_id
left join lot_levels lv on lv.id = b.level_id
where r.public_id = @public_id and r.user_id = @user_id;


-- name: ListReservationsForUser :many
-- Keyset page, newest arrival first (M3B-36). @scope is '' (all), 'active' or
-- 'past'. The cursor row is resolved by public id inside the user's own rows.
select r.id, r.public_id, r.vehicle_id, r.arrival_at,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       r.status, r.fee_cents, r.payment_due_at, r.created_at, r.confirmed_at, r.cancelled_at,
       r.cancelled_by, r.refund_reason, r.checked_in_at, r.completed_at, r.expired_at,
       l.public_id as lot_public_id,
       v.public_id as vehicle_public_id, v.plate_display, v.make, v.model, v.color,
       s.code as space_code, s.kind as space_kind, lv.code as level_code, lv.name as level_name,
       b.code as block_code, b.name as block_name, r.accessible_requested
from reservations r
join lots l on l.id = r.lot_id
join vehicles v on v.id = r.vehicle_id
left join spaces s on s.id = r.space_id
left join lot_blocks b on b.id = s.block_id
left join lot_levels lv on lv.id = b.level_id
where r.user_id = @user_id
  and (@scope::text = ''
       or (r.status in ('pending_payment', 'confirmed', 'checked_in')) = (@scope::text = 'active'))
  and (not @has_cursor::boolean
       or (r.arrival_at, r.id) < (
           @cursor_arrival::timestamptz,
           coalesce((select c.id from reservations c where c.public_id = @cursor_public_id::uuid and c.user_id = @user_id), 0)))
order by r.arrival_at desc, r.id desc
limit @row_limit::int;


-- name: LockReservationForUser :one
-- The same row as GetReservationForUser, with the reservation locked for
-- update (design s8.1: reservations before payments).
select r.id, r.public_id, r.vehicle_id, r.arrival_at,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       r.status, r.fee_cents, r.payment_due_at, r.created_at, r.confirmed_at, r.cancelled_at,
       r.cancelled_by, r.refund_reason, r.checked_in_at, r.completed_at, r.expired_at,
       l.public_id as lot_public_id,
       v.public_id as vehicle_public_id, v.plate_display, v.make, v.model, v.color,
       s.code as space_code, s.kind as space_kind, lv.code as level_code, lv.name as level_name,
       b.code as block_code, b.name as block_name, r.accessible_requested
from reservations r
join lots l on l.id = r.lot_id
join vehicles v on v.id = r.vehicle_id
left join spaces s on s.id = r.space_id
left join lot_blocks b on b.id = s.block_id
left join lot_levels lv on lv.id = b.level_id
where r.public_id = @public_id and r.user_id = @user_id
for update of r;


-- name: SetReservationVehicle :exec
update reservations set vehicle_id = @vehicle_id, updated_at = @now where id = @id;


-- name: GetReservationForApply :one
-- Unlocked, by internal id: Apply decides from the window whether it takes the
-- lot lock before it locks the reservation (design 8.1). The window never changes.
select r.id, r.public_id, r.user_id, r.lot_id, r.status,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       r.accessible_requested, r.space_id, r.space_assigned_at, r.space_waiting_since
from reservations r
where r.id = @id;

-- name: LockReservationForApply :one
-- Joins the vehicle for the confirmation email; only the reservation row is locked.
select r.id, r.public_id, r.user_id, r.lot_id, r.status,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       r.arrival_at, r.fee_cents, v.plate_display, r.cancelled_by, r.refund_reason,
       r.accessible_requested, r.space_id, r.space_assigned_at, r.space_waiting_since
from reservations r
join vehicles v on v.id = r.vehicle_id
where r.id = @id
for update of r;

-- name: GetReservationInLot :one
-- Unlocked, by lot and public id: the admin cancel decides from the window
-- whether it takes the lot lock before it locks the reservation (design 8.1).
select r.id, r.public_id, r.user_id, r.lot_id, r.status,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end
from reservations r
where r.lot_id = @lot_id and r.public_id = @public_id;

-- name: LockReservationInLot :one
-- LockReservationForApply by lot and public id (the admin cancel): another
-- lot's reservation is not found.
select r.id, r.public_id, r.user_id, r.lot_id, r.status,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       r.arrival_at, r.fee_cents, v.plate_display, r.cancelled_by, r.refund_reason
from reservations r
join vehicles v on v.id = r.vehicle_id
where r.lot_id = @lot_id and r.public_id = @public_id
for update of r;

-- name: ConfirmReservation :execrows
-- The pay confirm (design 9.4 step 3): a fresh qr_nonce invalidates any older token.
-- It also sets the chosen space (null when none was free) and, with no space and
-- the window open, the waiting state (D4). The caller passes at most one of the
-- two, which the check space_waiting_since is null or space_id is null enforces.
update reservations
set status = 'confirmed', confirmed_at = @now, qr_nonce = @qr_nonce, updated_at = @now,
    space_id = sqlc.narg('space_id')::bigint,
    space_assigned_at = case when sqlc.narg('space_id')::bigint is null then null else @now::timestamptz end,
    space_waiting_since = sqlc.narg('waiting_since')::timestamptz
where id = @id and status = 'pending_payment';

-- name: ExpireReservationLate :execrows
-- Late success (design 9.4 step 4) and the unpaid expiry job: the reservation
-- never became confirmed. A null refund reason means no fee was taken.
update reservations
set status = 'expired_unpaid', expired_at = @now, refund_reason = sqlc.narg('refund_reason'), updated_at = @now
where id = @id and status = 'pending_payment';

-- name: GetReservationQR :one
-- What the QR token is built from; another driver's id is simply not found (M3B-33).
select r.public_id, r.status, r.qr_nonce,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end
from reservations r
where r.public_id = @public_id and r.user_id = @user_id;

-- name: CancelReservation :execrows
-- The driver cancel (design 7.8). A pending_payment reservation has no refund
-- reason; a confirmed one records why the fee is or is not returned.
update reservations
set status = 'cancelled', cancelled_at = @now, cancelled_by = @cancelled_by,
    refund_reason = sqlc.narg('refund_reason'), updated_at = @now
where id = @id and status in ('pending_payment', 'confirmed');

-- name: GetReservationForQR :one
-- The QR entry's lookup before any lock (design 11.1 step 1): lot-scoped, so
-- another lot's reservation is simply not found.
select r.id, r.public_id, r.qr_nonce
from reservations r
where r.lot_id = @lot_id and r.public_id = @public_id;

-- name: LockReservationForEntry :one
-- Taken after the lot lock (design 8.1, QR entry); the caller re-checks the nonce.
select r.id, r.public_id, r.user_id, r.tariff_version_id, r.status, r.qr_nonce, r.space_id,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end
from reservations r
where r.lot_id = @lot_id and r.id = @id
for update;

-- name: CheckInReservation :execrows
-- A valid QR inside the window with room (design 11.1).
update reservations
set status = 'checked_in', checked_in_at = @now, updated_at = @now
where id = @id and status = 'confirmed';

-- name: CompleteReservation :execrows
-- The exit pass of its stay (design 11.4): checked_in only.
update reservations
set status = 'completed', completed_at = @now, updated_at = @now
where id = @id and status = 'checked_in';

-- name: UndoCheckIn :execrows
-- The void of its stay returns a checked-in reservation to confirmed (M3B-60).
update reservations
set status = 'confirmed', checked_in_at = null, updated_at = @now
where id = @id and status = 'checked_in';


-- name: ListDueUnpaid :many
-- The unpaid expiry job's candidates (design 12), unlocked, keyset by id so
-- rows the job skips cannot hold the next page back.
select id from reservations
where status = 'pending_payment' and payment_due_at <= @now and id > @after_id
order by id
limit @row_limit::int;

-- name: LockDueUnpaid :one
-- Locks one candidate, skipping a row another runner or a request holds. The
-- predicates are re-checked: the list above was read before the lock.
select r.id, r.public_id, r.user_id, r.lot_id, r.status, r.policy_version_id,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       r.arrival_at, r.fee_cents
from reservations r
where r.id = @id and r.status = 'pending_payment' and r.payment_due_at <= @now
for update skip locked;

-- name: ListDueNoShows :many
-- The no-show job's candidates: confirmed reservations whose window has closed.
select id from reservations
where status = 'confirmed' and upper(hold_window) <= @now::timestamptz and id > @after_id
order by id
limit @row_limit::int;

-- name: LockDueNoShow :one
select r.id, r.public_id, r.user_id, r.lot_id, r.status, r.policy_version_id,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       r.arrival_at, r.fee_cents, r.reopened_at
from reservations r
where r.id = @id and r.status = 'confirmed' and upper(r.hold_window) <= @now::timestamptz
for update skip locked;

-- name: ExpireReservationNoShow :execrows
update reservations
set status = 'expired_no_show', expired_at = @now, updated_at = @now
where id = @id and status = 'confirmed';

-- name: CountNoShows :one
-- Design 12.2: the count includes the row just expired (same transaction).
select count(*)::int from reservations
where user_id = @user_id and status = 'expired_no_show'
  and expired_at > sqlc.arg(now)::timestamptz - sqlc.arg(window_days)::int * interval '1 day';

-- name: BlockUserReservations :one
-- Design 12.2: an existing later block is kept (greatest).
update users
set reservation_blocked_until = greatest(coalesce(reservation_blocked_until, sqlc.arg(now)::timestamptz),
                                         sqlc.arg(now)::timestamptz + sqlc.arg(block_days)::int * interval '1 day')
where id = @user_id
returning reservation_blocked_until;

-- name: GetPolicyVersionByID :one
select * from policy_versions where id = @id;

-- name: ListDueReminders :many
-- The reminder job's candidates (M3B-41): confirmed arrivals within 30 minutes
-- that were booked at least 30 minutes ahead and have no reminder queued yet.
-- The space is read at send time (left joins: a reservation may have none).
select r.id, r.public_id, r.user_id, r.arrival_at,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       s.code as space_code, lv.code as level_code, lv.name as level_name, b.name as block_name
from reservations r
left join spaces s on s.id = r.space_id
left join lot_blocks b on b.id = s.block_id
left join lot_levels lv on lv.id = b.level_id
where r.status = 'confirmed'
  and r.arrival_at > sqlc.arg(now)::timestamptz
  and r.arrival_at <= (sqlc.arg(now)::timestamptz + interval '30 minutes')
  and r.confirmed_at <= r.arrival_at - interval '30 minutes'
  and r.id > @after_id
  and not exists (select 1 from outbox_messages o where o.dedupe_key = 'reservation_reminder:' || r.public_id::text)
order by r.id
limit @row_limit::int;

-- name: GetReservationContact :one
-- The recipient of a reservation email. Unlike GetUserProfileByID it also
-- reads a deleted (anonymized) user, so the caller can skip the email instead
-- of failing the money or state change it belongs to.
select email, locale, (deleted_at is not null)::boolean as deleted
from users
where id = @id;

-- name: ListReservationsOfUser :many
-- The newest reservations of one user in the lot, for the admin user detail
-- (C19). Same columns as ListAdminReservations.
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
where r.lot_id = @lot_id and r.user_id = @user_id
order by r.created_at desc, r.public_id desc
limit @page_size;

-- name: LockUserForBooking :one
-- The create's own user row FOR SHARE (plan C14, C15): after the lot lock and
-- before the vehicle, the order every vehicle flow uses. A suspension or an
-- account deletion holds the row FOR UPDATE, so the booking either commits
-- first or reads the new status here.
select status, deleted_at from users where id = @id for share;

-- name: GetLiveReservationOfUser :one
-- Unlocked: the user's pending_payment or confirmed reservation, at most one
-- (reservations_user_active_key). The suspension decides the lot lock from
-- its window before it locks the reservation (design 8.1).
select r.id, r.public_id, r.user_id, r.lot_id, r.status,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end
from reservations r
where r.user_id = @user_id and r.status in ('pending_payment', 'confirmed');

-- name: FirstSlotOverCap :one
-- The first slot from @from_slot on that holds more than @cap reservations: the
-- space retire's cap check (plan D6). Read under the lot lock, which keeps a
-- booking (lot FOR SHARE) from adding a hold meanwhile.
select slot_start, held
from reservation_slot_loads
where lot_id = @lot_id and slot_start >= sqlc.arg(from_slot)::timestamptz and held > sqlc.arg(cap)::int
order by slot_start
limit 1;

-- name: CountAccessibleFree :one
-- Live, in-service accessible spaces of the lot minus the accessible demand
-- overlapping the window (design D5): confirmed, checked-in and unexpired
-- pending_payment reservations, excluding @reservation_id (the one being booked).
select (
    (select count(*) from spaces sp
      where sp.lot_id = @lot_id::bigint and sp.kind = 'accessible' and sp.status <> 'out_of_service' and sp.retired_at is null)
    - (select count(*) from reservations rv
        where rv.lot_id = @lot_id::bigint and rv.accessible_requested and rv.id <> @reservation_id::bigint
          and rv.hold_window && tstzrange(@window_start::timestamptz, @window_end::timestamptz, '[)')
          and (rv.status in ('confirmed', 'checked_in')
               or (rv.status = 'pending_payment' and rv.payment_due_at > @now::timestamptz)))
)::int as free;


-- name: LockSpaceAssignment :exec
-- The per-lot assignment point (D3): every choice of a space takes it after the
-- reservation row lock and before it reads spaces. Transaction-scoped, so it is
-- released at commit or rollback. The key is reservations.SpaceAssignKey.
select pg_advisory_xact_lock(@key::bigint);

-- name: PickSpace :one
-- The first space in map order (level sort and code, block sort and code, space
-- code) that a reservation of @window can take (D2): live, not out of service,
-- of the requested kind, not @exclude_id, free right now when @free_now, and
-- held by no other confirmed or checked_in reservation over an overlapping
-- window (the predicate of reservations_space_overlap_excl). Unlocked reads:
-- the caller holds the advisory lock of the lot.
select s.id, s.code, lv.code as level_code, lv.name as level_name, b.code as block_code, b.name as block_name
from spaces s
join lot_blocks b on b.id = s.block_id
join lot_levels lv on lv.id = b.level_id
where s.lot_id = @lot_id
  and s.retired_at is null
  and s.status <> 'out_of_service'
  and s.kind = @kind::text
  and s.id <> @exclude_id::bigint
  and (not @free_now::boolean or s.status = 'free')
  and not exists (
      select 1 from reservations o
      where o.space_id = s.id
        and o.status in ('confirmed', 'checked_in')
        and o.id <> @reservation_id::bigint
        and o.hold_window && tstzrange(@window_start::timestamptz, @window_end::timestamptz, '[)'))
order by lv.sort, lv.code, b.sort, b.code, s.code
limit 1;

-- name: ListGuardCandidates :many
-- The assigned-space guard's candidates (D7, preflight F13): confirmed
-- reservations whose window has not ended and that
--   (a) have no space and are not waiting, or
--   (b) wait for a space while the window is open, or
--   (c) hold a retired space, or
--   (f) hold a space of the wrong kind, or
--   (d) hold an out-of-service space while the window is open, or
--   (e) hold a space occupied since @debounce_cutoff while the window is open and
--       were last assigned before @gap_cutoff.
-- LockGuardCandidate and ListGuardCandidatesForSpace repeat this predicate.
-- Keyset by id, unlocked.
select r.id
from reservations r
left join spaces s on s.id = r.space_id
where r.status = 'confirmed' and upper(r.hold_window) > @now::timestamptz and r.id > @after_id
  and (
       (r.space_id is null and r.space_waiting_since is null)
    or (r.space_waiting_since is not null and r.hold_window @> @now::timestamptz)
    or s.retired_at is not null
    or s.kind <> case when r.accessible_requested then 'accessible' else 'standard' end
    or (r.hold_window @> @now::timestamptz and s.status = 'out_of_service')
    or (r.hold_window @> @now::timestamptz and s.status = 'occupied'
        and coalesce(s.sensor_updated_at, '-infinity'::timestamptz) <= @debounce_cutoff::timestamptz
        and (r.space_assigned_at is null or r.space_assigned_at <= @gap_cutoff::timestamptz))
  )
order by r.id
limit @row_limit::int;

-- name: ListGuardCandidatesForSpace :many
-- The sensor and admin hooks' candidates (D12): the rows of ListGuardCandidates
-- that concern one space (c to f) plus the lot's waiting rows (b) and the unassigned
-- rows whose window is open (a). A future-window unassigned row cannot use a space
-- freed now (PickSpace ignores the sensor state for it), so the 30 s tick keeps it.
select r.id
from reservations r
left join spaces s on s.id = r.space_id
where r.lot_id = @lot_id and r.status = 'confirmed' and upper(r.hold_window) > @now::timestamptz
  and (
       (r.space_id is null and r.space_waiting_since is null and r.hold_window @> @now::timestamptz)
    or (r.space_waiting_since is not null and r.hold_window @> @now::timestamptz)
    or (s.code = @code::text and (
           s.retired_at is not null
        or s.kind <> case when r.accessible_requested then 'accessible' else 'standard' end
        or (r.hold_window @> @now::timestamptz and s.status = 'out_of_service')
        or (r.hold_window @> @now::timestamptz and s.status = 'occupied'
            and coalesce(s.sensor_updated_at, '-infinity'::timestamptz) <= @debounce_cutoff::timestamptz
            and (r.space_assigned_at is null or r.space_assigned_at <= @gap_cutoff::timestamptz))))
  )
order by r.id;

-- name: LockGuardCandidate :one
-- Locks one candidate and re-checks the ListGuardCandidates predicate, with the
-- reason the guard acts (preflight F12): only the reservation row is locked
-- (for update of r), and a row another transaction holds is skipped, to be
-- retried on the next tick. The left join keeps (a) and (b) rows, which have no space.
select r.id, r.public_id, r.user_id, r.lot_id, r.status,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       r.arrival_at, r.accessible_requested, r.space_id, r.space_assigned_at, r.space_waiting_since,
       (case
            when r.space_id is null and r.space_waiting_since is null then 'initial'
            when r.space_id is null then 'space_freed'
            when s.retired_at is not null then 'retired'
            when s.kind <> case when r.accessible_requested then 'accessible' else 'standard' end then 'kind_changed'
            when s.status = 'out_of_service' then 'out_of_service'
            else 'occupied'
        end)::text as reason,
       coalesce(s.code, '')::text as space_code
from reservations r
left join spaces s on s.id = r.space_id
where r.id = @id and r.status = 'confirmed' and upper(r.hold_window) > @now::timestamptz
  and (
       (r.space_id is null and r.space_waiting_since is null)
    or (r.space_waiting_since is not null and r.hold_window @> @now::timestamptz)
    or s.retired_at is not null
    or s.kind <> case when r.accessible_requested then 'accessible' else 'standard' end
    or (r.hold_window @> @now::timestamptz and s.status = 'out_of_service')
    or (r.hold_window @> @now::timestamptz and s.status = 'occupied'
        and coalesce(s.sensor_updated_at, '-infinity'::timestamptz) <= @debounce_cutoff::timestamptz
        and (r.space_assigned_at is null or r.space_assigned_at <= @gap_cutoff::timestamptz))
  )
for update of r skip locked;

-- name: SetReservationSpace :execrows
-- The guard's write: the three space columns exactly as given (the check
-- space_waiting_since is null or space_id is null stays the caller's duty).
update reservations
set space_id = sqlc.narg('space_id')::bigint,
    space_waiting_since = sqlc.narg('waiting_since')::timestamptz,
    space_assigned_at = sqlc.narg('assigned_at')::timestamptz,
    updated_at = @now
where id = @id and status = 'confirmed';

-- name: LockLotForBookingByID :one
-- LockLotForBooking by internal id, for the admin reopen, which already knows
-- the lot: the same columns, the lot row FOR SHARE, first in the lock order.
select l.id, l.public_id, l.status, l.capacity,
       (select count(*) from spaces s where s.lot_id = l.id and s.status = 'out_of_service' and s.retired_at is null)::int as out_of_service
from lots l
where l.id = @id
for share of l;

-- name: LockReservationForReopen :one
-- The reopen's reservation lock, by lot and public id (another lot's is not
-- found): the columns its eligibility, the block undo and the email read.
select r.id, r.public_id, r.user_id, r.lot_id, r.status, r.policy_version_id,
       lower(r.hold_window)::timestamptz as window_start, upper(r.hold_window)::timestamptz as window_end,
       r.arrival_at, r.expired_at, r.accessible_requested, r.fee_cents, v.plate_display,
       coalesce((select sp.code from spaces sp where sp.id = r.space_id), '')::text as space_code
from reservations r
join vehicles v on v.id = r.vehicle_id
where r.lot_id = @lot_id and r.public_id = @public_id
for update of r;

-- name: GetUserForReopen :one
-- The driver's own row FOR NO KEY UPDATE, taken after the reservation row so
-- users stay last in the lock order. Taking it exclusive up front means the block
-- undo is no share-to-exclusive upgrade, and a create of the same driver (FOR
-- SHARE) simply queues behind the reopen.
select status, deleted_at, reservation_blocked_until from users where id = @id for no key update;

-- name: HasOtherActiveReservation :one
select exists (
    select 1 from reservations
    where user_id = @user_id and id <> @reservation_id and status in ('pending_payment', 'confirmed')
) as active;

-- name: ReopenReservation :execrows
-- Returns an expired or closed-window reservation to confirmed with the new
-- window, and clears the space columns: the caller chooses a space afterwards
-- under the assignment lock, so the space exclusion constraint cannot fire here.
-- A 23505 on reservations_user_active_key means the driver booked meanwhile.
update reservations
set status = 'confirmed', expired_at = null, reopened_at = @now,
    hold_window = tstzrange(@window_start::timestamptz, @window_end::timestamptz, '[)'),
    space_id = null, space_assigned_at = null, space_waiting_since = null, updated_at = @now
where id = @id and status in ('confirmed', 'expired_no_show');

-- name: ArrivalExceptionExists :one
select exists (select 1 from arrival_exceptions where reservation_id = @reservation_id) as found;

-- name: InsertArrivalException :one
insert into arrival_exceptions (
    lot_id, reservation_id, reason, reopen_minutes, previous_status, previous_window,
    previous_expired_at, previous_blocked_until, reopened_window, created_by, created_at)
values (
    @lot_id, @reservation_id, @reason, @reopen_minutes, @previous_status,
    tstzrange(@previous_start::timestamptz, @previous_end::timestamptz, '[)'),
    sqlc.narg('previous_expired_at')::timestamptz, sqlc.narg('previous_blocked_until')::timestamptz,
    tstzrange(@reopened_start::timestamptz, @reopened_end::timestamptz, '[)'), @created_by, @now)
returning public_id;

-- name: LiftNoShowBlock :execrows
-- Clears the block only when it equals the one the expiry at @expired_at set
-- (BlockUserReservations computes now + days in SQL, so the same expression
-- gives the same microsecond): a later block of another no-show stays.
update users
set reservation_blocked_until = null
where id = @user_id
  and reservation_blocked_until = sqlc.arg(expired_at)::timestamptz + sqlc.arg(block_days)::int * interval '1 day';
