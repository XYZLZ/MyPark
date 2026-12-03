-- The analytics history seed (M4-26, A17-A21). Every insert sets its
-- timestamps explicitly: the defaults would stamp the seed run, not the past.
-- Multi-row inserts read parallel arrays through unnest ... with ordinality and
-- return the ids in input order (the ids come from a sequence, assigned in the
-- order of the select).

-- name: HistoryMarkerExists :one
-- The marker of a finished history seed: a history payment key. Account
-- erasure rewrites a driver's email, so the address is no marker, but the app
-- role cannot delete payments. A stale pre-erasure address also counts.
select (exists (select 1 from payments where idempotency_key like 'hist:%')
        or exists (select 1 from users where email = 'history+001@example.invalid'))::bool as present;

-- name: EarliestSnapshotAt :one
-- The first live snapshot of the lot; null when there is none. The history
-- ends before its day (A17).
select min(captured_at)::timestamptz as earliest
from occupancy_snapshots
where lot_id = @lot_id;

-- name: InsertHistoryDriver :one
-- A synthetic driver: active and verified, no password hash, so no login can
-- ever succeed (A19).
insert into users (email, password_hash, first_name, last_name, role, status, email_verified_at, locale,
                   terms_version, terms_accepted_at, privacy_version, privacy_accepted_at, created_at, updated_at)
values (@email, null, @first_name, @last_name, 'driver', 'active', @at, 'es-DO',
        @legal_version, @at, @legal_version, @at, @at, @at)
returning id;

-- name: InsertHistoryVehicle :one
insert into vehicles (user_id, plate_normalized, plate_display, make, model, color, created_at, updated_at)
values (@owner_id, @plate_normalized, @plate_display, 'Toyota', 'Corolla', 'Gris', @at, @at)
returning id;

-- name: InsertHistoryReservations :many
-- Terminal reservations only. An empty string stands for null in the text
-- arrays; a null element stands for null in the timestamp and bytea arrays.
insert into reservations (
    user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents, tariff_version_id,
    policy_version_id, qr_nonce, payment_due_at, created_at, updated_at, confirmed_at, cancelled_at,
    cancelled_by, refund_reason, checked_in_at, completed_at, expired_at
)
select c_user_id.v, c_vehicle_id.v, @lot_id, c_arrival_at.v, tstzrange(c_window_start.v, c_window_end.v, '[)'),
       c_status.v, @fee_cents, @tariff_version_id, @policy_version_id, c_qr_nonce.v, c_payment_due_at.v,
       c_created_at.v, c_updated_at.v, c_confirmed_at.v, c_cancelled_at.v, nullif(c_cancelled_by.v, ''),
       nullif(c_refund_reason.v, ''), c_checked_in_at.v, c_completed_at.v, c_expired_at.v
from unnest(@user_ids::bigint[]) with ordinality as c_user_id(v, ord)
join unnest(@vehicle_ids::bigint[]) with ordinality as c_vehicle_id(v, ord) using (ord)
join unnest(@arrival_ats::timestamptz[]) with ordinality as c_arrival_at(v, ord) using (ord)
join unnest(@window_starts::timestamptz[]) with ordinality as c_window_start(v, ord) using (ord)
join unnest(@window_ends::timestamptz[]) with ordinality as c_window_end(v, ord) using (ord)
join unnest(@statuses::text[]) with ordinality as c_status(v, ord) using (ord)
join unnest(@qr_nonces::bytea[]) with ordinality as c_qr_nonce(v, ord) using (ord)
join unnest(@payment_due_ats::timestamptz[]) with ordinality as c_payment_due_at(v, ord) using (ord)
join unnest(@created_ats::timestamptz[]) with ordinality as c_created_at(v, ord) using (ord)
join unnest(@updated_ats::timestamptz[]) with ordinality as c_updated_at(v, ord) using (ord)
join unnest(@confirmed_ats::timestamptz[]) with ordinality as c_confirmed_at(v, ord) using (ord)
join unnest(@cancelled_ats::timestamptz[]) with ordinality as c_cancelled_at(v, ord) using (ord)
join unnest(@cancelled_bys::text[]) with ordinality as c_cancelled_by(v, ord) using (ord)
join unnest(@refund_reasons::text[]) with ordinality as c_refund_reason(v, ord) using (ord)
join unnest(@checked_in_ats::timestamptz[]) with ordinality as c_checked_in_at(v, ord) using (ord)
join unnest(@completed_ats::timestamptz[]) with ordinality as c_completed_at(v, ord) using (ord)
join unnest(@expired_ats::timestamptz[]) with ordinality as c_expired_at(v, ord) using (ord)
order by ord
returning id;

-- name: InsertHistoryStays :many
-- Exited stays. ticket_code_hash is null for a reservation stay and
-- reservation_id is null for a ticket (a null element or a zero id).
insert into stays (
    lot_id, credential_kind, ticket_code_hash, status, tariff_version_id, accepted_at, entered_at,
    paid_at, exit_deadline_at, exited_at, updated_at, reservation_id
)
select @lot_id, c_credential_kind.v, c_ticket_code_hash.v, 'exited', @tariff_version_id,
       c_accepted_at.v, c_entered_at.v, c_paid_at.v, c_exit_deadline_at.v, c_exited_at.v, c_exited_at.v,
       nullif(c_reservation_id.v, 0)
from unnest(@credential_kinds::text[]) with ordinality as c_credential_kind(v, ord)
join unnest(@ticket_code_hashes::bytea[]) with ordinality as c_ticket_code_hash(v, ord) using (ord)
join unnest(@accepted_ats::timestamptz[]) with ordinality as c_accepted_at(v, ord) using (ord)
join unnest(@entered_ats::timestamptz[]) with ordinality as c_entered_at(v, ord) using (ord)
join unnest(@paid_ats::timestamptz[]) with ordinality as c_paid_at(v, ord) using (ord)
join unnest(@exit_deadline_ats::timestamptz[]) with ordinality as c_exit_deadline_at(v, ord) using (ord)
join unnest(@exited_ats::timestamptz[]) with ordinality as c_exited_at(v, ord) using (ord)
join unnest(@reservation_ids::bigint[]) with ordinality as c_reservation_id(v, ord) using (ord)
order by ord
returning id;

-- name: InsertHistoryPayments :many
-- Succeeded or refunded payments, fee or parking. A zero id, an empty string
-- or a null element is null; the kind checks of the table decide which are
-- required.
insert into payments (
    kind, reservation_id, stay_id, user_id, method, amount_cents, status, idempotency_key, client_key,
    request_fingerprint, provider_ref, card_brand, card_last4, created_at, succeeded_at, refunded_at
)
select c_kind.v, nullif(c_reservation_id.v, 0), nullif(c_stay_id.v, 0), nullif(c_user_id.v, 0), c_method.v,
       c_amount_cents.v, c_status.v, c_idempotency_key.v, nullif(c_client_key.v, ''), c_request_fingerprint.v,
       nullif(c_provider_ref.v, ''), nullif(c_card_brand.v, ''), nullif(c_card_last4.v, ''),
       c_created_at.v, c_succeeded_at.v, c_refunded_at.v
from unnest(@kinds::text[]) with ordinality as c_kind(v, ord)
join unnest(@reservation_ids::bigint[]) with ordinality as c_reservation_id(v, ord) using (ord)
join unnest(@stay_ids::bigint[]) with ordinality as c_stay_id(v, ord) using (ord)
join unnest(@user_ids::bigint[]) with ordinality as c_user_id(v, ord) using (ord)
join unnest(@methods::text[]) with ordinality as c_method(v, ord) using (ord)
join unnest(@amount_cents::bigint[]) with ordinality as c_amount_cents(v, ord) using (ord)
join unnest(@statuses::text[]) with ordinality as c_status(v, ord) using (ord)
join unnest(@idempotency_keys::text[]) with ordinality as c_idempotency_key(v, ord) using (ord)
join unnest(@client_keys::text[]) with ordinality as c_client_key(v, ord) using (ord)
join unnest(@request_fingerprints::bytea[]) with ordinality as c_request_fingerprint(v, ord) using (ord)
join unnest(@provider_refs::text[]) with ordinality as c_provider_ref(v, ord) using (ord)
join unnest(@card_brands::text[]) with ordinality as c_card_brand(v, ord) using (ord)
join unnest(@card_last4s::text[]) with ordinality as c_card_last4(v, ord) using (ord)
join unnest(@created_ats::timestamptz[]) with ordinality as c_created_at(v, ord) using (ord)
join unnest(@succeeded_ats::timestamptz[]) with ordinality as c_succeeded_at(v, ord) using (ord)
join unnest(@refunded_ats::timestamptz[]) with ordinality as c_refunded_at(v, ord) using (ord)
order by ord
returning id, idempotency_key;

-- name: InsertHistoryRefunds :many
-- Succeeded refunds of cancelled reservations: created and due at the cancel
-- time, done at succeeded_at.
insert into refunds (payment_id, amount_cents, reason, status, idempotency_key, attempts, next_attempt_at,
                     provider_ref, created_at, succeeded_at)
select c_payment_id.v, c_amount_cents.v, 'cancelled_before_arrival', 'succeeded', c_idempotency_key.v, 1,
       c_created_at.v, c_provider_ref.v, c_created_at.v, c_succeeded_at.v
from unnest(@payment_ids::bigint[]) with ordinality as c_payment_id(v, ord)
join unnest(@amount_cents::bigint[]) with ordinality as c_amount_cents(v, ord) using (ord)
join unnest(@idempotency_keys::text[]) with ordinality as c_idempotency_key(v, ord) using (ord)
join unnest(@provider_refs::text[]) with ordinality as c_provider_ref(v, ord) using (ord)
join unnest(@created_ats::timestamptz[]) with ordinality as c_created_at(v, ord) using (ord)
join unnest(@succeeded_ats::timestamptz[]) with ordinality as c_succeeded_at(v, ord) using (ord)
order by ord
returning id;

-- name: InsertHistorySnapshots :execrows
-- Snapshots of the history range. The range never holds a live snapshot
-- (A17), so the conflict clause is only a guard.
insert into occupancy_snapshots (lot_id, captured_at, occupied, available, effective_holds, sensor_occupied,
                                 capacity, effective_capacity)
select @lot_id, c_captured_at.v, c_occupied.v, c_available.v, c_effective_holds.v, c_sensor_occupied.v, c_capacity.v,
       c_effective_capacity.v
from unnest(@captured_ats::timestamptz[]) with ordinality as c_captured_at(v, ord)
join unnest(@occupied::int[]) with ordinality as c_occupied(v, ord) using (ord)
join unnest(@available::int[]) with ordinality as c_available(v, ord) using (ord)
join unnest(@effective_holds::int[]) with ordinality as c_effective_holds(v, ord) using (ord)
join unnest(@sensor_occupied::int[]) with ordinality as c_sensor_occupied(v, ord) using (ord)
join unnest(@capacities::int[]) with ordinality as c_capacity(v, ord) using (ord)
join unnest(@effective_capacities::int[]) with ordinality as c_effective_capacity(v, ord) using (ord)
on conflict (lot_id, captured_at) do nothing;

-- name: GetSeedReservationPublicID :one
-- The public id of a reservation inserted by id (the demo states report it).
select public_id from reservations where id = @id;
