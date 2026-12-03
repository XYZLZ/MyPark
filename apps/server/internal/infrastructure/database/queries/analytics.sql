-- Admin analytics reads (M4-23, A3-A6). Snapshots are bucketed in the lot time
-- zone. Ratios skip snapshots with effective_capacity = 0 (A4): the division is
-- null for them, so ratio_n counts the usable snapshots and 0 means no ratio.
-- Each ratio is clamped to 1 (least() ignores nulls, so the case guards zero): occupied can exceed the effective capacity when
-- spaces are out of service with cars in them.

-- name: OccupancyBuckets :many
-- One row per non-empty bucket, ascending. @unit is minute, hour, day or week.
select (date_trunc(@unit::text, captured_at at time zone @tz::text) at time zone @tz::text)::timestamptz as bucket_start,
       avg(occupied)::float8 as occupied_avg,
       avg(available)::float8 as available_avg,
       avg(effective_capacity)::float8 as effective_capacity_avg,
       coalesce(sum(case when effective_capacity > 0 then least(occupied::float8 / effective_capacity, 1) end), 0)::float8 as ratio_sum,
       count(nullif(effective_capacity, 0))::bigint as ratio_n,
       count(*)::bigint as samples
from occupancy_snapshots
where lot_id = @lot_id
  and captured_at >= @start_at
  and captured_at < @end_at
  and (coalesce(cardinality(@weekdays::int[]), 0) = 0
       or extract(isodow from captured_at at time zone @tz::text)::int = any(@weekdays::int[]))
  and extract(hour from captured_at at time zone @tz::text)::int >= @hour_from::int
  and extract(hour from captured_at at time zone @tz::text)::int < @hour_to::int
group by 1
order by 1;

-- name: HeatmapCells :many
-- One row per local (ISO weekday, hour) cell that has snapshots.
select extract(isodow from captured_at at time zone @tz::text)::int as weekday,
       extract(hour from captured_at at time zone @tz::text)::int as hour,
       coalesce(sum(case when effective_capacity > 0 then least(occupied::float8 / effective_capacity, 1) end), 0)::float8 as ratio_sum,
       count(nullif(effective_capacity, 0))::bigint as ratio_n,
       count(*)::bigint as samples
from occupancy_snapshots
where lot_id = @lot_id
  and captured_at >= @start_at
  and captured_at < @end_at
  and (coalesce(cardinality(@weekdays::int[]), 0) = 0
       or extract(isodow from captured_at at time zone @tz::text)::int = any(@weekdays::int[]))
  and extract(hour from captured_at at time zone @tz::text)::int >= @hour_from::int
  and extract(hour from captured_at at time zone @tz::text)::int < @hour_to::int
group by 1, 2
order by 1, 2;

-- name: ZeroAvailableAt :many
-- The instants with no free space, ascending, for the full-run count (A6). A
-- snapshot with every space out of service is not "full" (effective_capacity 0).
select captured_at
from occupancy_snapshots
where lot_id = @lot_id
  and available = 0
  and effective_capacity > 0
  and captured_at >= @start_at
  and captured_at < @end_at
  and (coalesce(cardinality(@weekdays::int[]), 0) = 0
       or extract(isodow from captured_at at time zone @tz::text)::int = any(@weekdays::int[]))
  and extract(hour from captured_at at time zone @tz::text)::int >= @hour_from::int
  and extract(hour from captured_at at time zone @tz::text)::int < @hour_to::int
order by captured_at;

-- name: ReservationCohort :many
-- The reservations created in the range, one row per local creation period
-- (@unit is day, week or month; status and refund_reason are optional lists,
-- empty means no filter, D5; confirmed stays "ever confirmed", D7) (A7,
-- M4-24). cancelled_with_refund is decided by whether a refund row exists on
-- the fee payment, whatever the refund status (M4-37), but a refund on a failed
-- attempt (a late charge) does not count (F11, F24). fee_revenue_cents is the
-- cohort's fee payments that were charged (succeeded or since refunded) minus
-- their succeeded refunds, so it can differ from the cash taken in the range.
select date_trunc(@unit::text, r.created_at at time zone @tz::text)::date as period,
       count(*)::bigint as created,
       count(*) filter (where r.confirmed_at is not null)::bigint as confirmed,
       count(*) filter (where r.status = 'cancelled' and exists (
           select 1 from refunds rf join payments p on p.id = rf.payment_id
           where p.reservation_id = r.id and p.status <> 'failed'))::bigint as cancelled_with_refund,
       count(*) filter (where r.status = 'cancelled' and not exists (
           select 1 from refunds rf join payments p on p.id = rf.payment_id
           where p.reservation_id = r.id and p.status <> 'failed'))::bigint as cancelled_without_refund,
       count(*) filter (where r.status = 'completed')::bigint as completed,
       count(*) filter (where r.status = 'expired_no_show')::bigint as expired_no_show,
       count(*) filter (where r.status = 'pending_payment')::bigint as pending_payment,
       count(*) filter (where r.status = 'confirmed')::bigint as awaiting_arrival,
       count(*) filter (where r.status = 'checked_in')::bigint as checked_in,
       count(*) filter (where r.status = 'expired_unpaid')::bigint as expired_unpaid,
       coalesce(sum(f.charged - f.refunded), 0)::bigint as fee_revenue_cents
from reservations r
cross join lateral (
    select coalesce(sum(p.amount_cents), 0) as charged,
           coalesce(sum((select sum(rf.amount_cents) from refunds rf
                         where rf.payment_id = p.id and rf.status = 'succeeded')), 0) as refunded
    from payments p
    where p.reservation_id = r.id
      and p.status in ('succeeded', 'refunded')
) f
where r.lot_id = @lot_id
  and r.created_at >= @start_at
  and r.created_at < @end_at
  and (coalesce(cardinality(@statuses::text[]), 0) = 0 or r.status = any(@statuses::text[]))
  and (coalesce(cardinality(@refund_reasons::text[]), 0) = 0 or r.refund_reason = any(@refund_reasons::text[]))
group by 1
order by 1;

-- name: RevenueGross :many
-- Cash taken in the range by payment time (U2, A8): succeeded payments and
-- those that were refunded since. Free exits are 0-cent method none payments
-- and are not a sale (F13). credential_kind is '' for reservation fees. The
-- lot is the stay's or the reservation's (A9). period is the local date that
-- starts the @unit (day, week or month) of the payment (D9). @sources and
-- @methods are optional lists, empty means no filter (D5): source is the D9
-- case, so an employee-card stay has none and never matches a source filter.
select date_trunc(@unit::text, p.succeeded_at at time zone @tz::text)::date as period,
       p.kind::text as kind,
       coalesce(s.credential_kind, '')::text as credential_kind,
       count(*)::bigint as payments,
       coalesce(sum(p.amount_cents), 0)::bigint as gross_cents
from payments p
left join stays s on s.id = p.stay_id
left join reservations r on r.id = p.reservation_id
where coalesce(s.lot_id, r.lot_id) = @lot_id
  and p.status in ('succeeded', 'refunded')
  and p.amount_cents > 0
  and p.succeeded_at >= @start_at
  and p.succeeded_at < @end_at
  and (coalesce(cardinality(@methods::text[]), 0) = 0 or p.method::text = any(@methods::text[]))
  and (coalesce(cardinality(@sources::text[]), 0) = 0 or (
        case when p.kind = 'reservation_fee' or s.credential_kind = 'reservation' then 'reservation'
             when s.credential_kind = 'ticket' and s.issued_channel = 'desk' then 'desk_ticket'
             when s.credential_kind = 'ticket' then 'ticket' end) = any(@sources::text[]))
group by 1, 2, 3;

-- name: RevenueRefunds :many
-- Money returned in the range by refund time (U2, A8), grouped like RevenueGross
-- (period is the local date that starts the @unit of the refund). A refund
-- follows the method and the source of the payment it returns (D9).
-- A refunded late charge (payment still failed) never counted as gross, so it is not subtracted.
select date_trunc(@unit::text, rf.succeeded_at at time zone @tz::text)::date as period,
       p.kind::text as kind,
       coalesce(s.credential_kind, '')::text as credential_kind,
       coalesce(sum(rf.amount_cents), 0)::bigint as refunds_cents
from refunds rf
join payments p on p.id = rf.payment_id
left join stays s on s.id = p.stay_id
left join reservations r on r.id = p.reservation_id
where coalesce(s.lot_id, r.lot_id) = @lot_id
  and rf.status = 'succeeded'
  and p.status <> 'failed'
  and rf.succeeded_at >= @start_at
  and rf.succeeded_at < @end_at
  and (coalesce(cardinality(@methods::text[]), 0) = 0 or p.method::text = any(@methods::text[]))
  and (coalesce(cardinality(@sources::text[]), 0) = 0 or (
        case when p.kind = 'reservation_fee' or s.credential_kind = 'reservation' then 'reservation'
             when s.credential_kind = 'ticket' and s.issued_channel = 'desk' then 'desk_ticket'
             when s.credential_kind = 'ticket' then 'ticket' end) = any(@sources::text[]))
group by 1, 2, 3;
