-- name: GetTariffVersionAt :one
-- The version in force at @at (plan C2, U1): the most recently saved version
-- (highest id) already effective. A version scheduled for later is
-- superseded by any later save effective at or before it. The past never
-- changes, because a saved version is never effective before its save
-- (tariffs.NormalizeEffectiveFrom). The unique (lot_id, effective_from)
-- index narrows the scan to the lot's versions, a handful of rows.
select *
from tariff_versions
where lot_id = @lot_id and effective_from <= @at
order by id desc
limit 1;

-- name: GetTariffVersionByID :one
select * from tariff_versions
where id = @id;

-- name: InsertTariffVersion :exec
insert into tariff_versions (
    lot_id, effective_from, first_hour_cents, additional_hour_cents, exit_grace_min,
    post_payment_exit_min, daily_cap_cents, lost_ticket_cents, reservation_fee_cents
)
values (
    @lot_id, @effective_from, @first_hour_cents, @additional_hour_cents, @exit_grace_min,
    @post_payment_exit_min, @daily_cap_cents, @lost_ticket_cents, @reservation_fee_cents
)
on conflict (lot_id, effective_from) do nothing;

-- name: InsertPolicyVersion :exec
insert into policy_versions (
    lot_id, effective_from, max_reservable_pct, booking_horizon_days, arrival_grace_min,
    early_arrival_min, payment_timeout_min, max_active_per_user, slot_min,
    noshow_block_threshold, noshow_window_days, noshow_block_days
)
values (
    @lot_id, @effective_from, @max_reservable_pct, @booking_horizon_days, @arrival_grace_min,
    @early_arrival_min, @payment_timeout_min, @max_active_per_user, @slot_min,
    @noshow_block_threshold, @noshow_window_days, @noshow_block_days
)
on conflict (lot_id, effective_from) do nothing;

-- name: InsertTariffVersionBy :one
-- An admin save (M4-17). No on conflict: a clash on (lot_id, effective_from)
-- is a 23505 the service answers as effective_from taken. created_at is the
-- business clock's now.
insert into tariff_versions (
    lot_id, effective_from, first_hour_cents, additional_hour_cents, exit_grace_min,
    post_payment_exit_min, daily_cap_cents, lost_ticket_cents, reservation_fee_cents,
    created_by, created_at
)
values (
    @lot_id, @effective_from, @first_hour_cents, @additional_hour_cents, @exit_grace_min,
    @post_payment_exit_min, @daily_cap_cents, @lost_ticket_cents, @reservation_fee_cents,
    @created_by, @now
)
returning id;

-- name: ListTariffVersions :many
-- One page of the lot's tariff versions, newest saved first, with the admin
-- who saved each one. author_present is false for a seeded version or a
-- deleted account.
select sqlc.embed(tv), u.public_id as author_id, coalesce(u.email::text, '')::text as author_email,
       coalesce(u.first_name, '')::text as author_first_name, coalesce(u.last_name, '')::text as author_last_name,
       (u.id is not null and u.status <> 'deleted')::bool as author_present
from tariff_versions tv
left join users u on u.id = tv.created_by
where tv.lot_id = @lot_id
  and (sqlc.narg('only_id')::bigint is null or tv.id = sqlc.narg('only_id')::bigint)
  and (sqlc.narg('after_at')::timestamptz is null
       or (tv.created_at, tv.id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::bigint))
order by tv.created_at desc, tv.id desc
limit @page_size;

-- name: ListTariffVersionRefs :many
-- Every version id and start of the lot: the input of the computed state.
select id, effective_from from tariff_versions where lot_id = @lot_id order by id;

-- name: InsertPolicyVersionBy :one
-- An admin save (M4-17), as InsertTariffVersionBy.
insert into policy_versions (
    lot_id, effective_from, max_reservable_pct, booking_horizon_days, arrival_grace_min,
    early_arrival_min, payment_timeout_min, max_active_per_user, slot_min,
    noshow_block_threshold, noshow_window_days, noshow_block_days, created_by, created_at
)
values (
    @lot_id, @effective_from, @max_reservable_pct, @booking_horizon_days, @arrival_grace_min,
    @early_arrival_min, @payment_timeout_min, @max_active_per_user, @slot_min,
    @noshow_block_threshold, @noshow_window_days, @noshow_block_days, @created_by, @now
)
returning id;

-- name: ListPolicyVersions :many
-- One page of the lot's policy versions, as ListTariffVersions.
select sqlc.embed(pv), u.public_id as author_id, coalesce(u.email::text, '')::text as author_email,
       coalesce(u.first_name, '')::text as author_first_name, coalesce(u.last_name, '')::text as author_last_name,
       (u.id is not null and u.status <> 'deleted')::bool as author_present
from policy_versions pv
left join users u on u.id = pv.created_by
where pv.lot_id = @lot_id
  and (sqlc.narg('only_id')::bigint is null or pv.id = sqlc.narg('only_id')::bigint)
  and (sqlc.narg('after_at')::timestamptz is null
       or (pv.created_at, pv.id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::bigint))
order by pv.created_at desc, pv.id desc
limit @page_size;

-- name: ListPolicyVersionRefs :many
select id, effective_from from policy_versions where lot_id = @lot_id order by id;
