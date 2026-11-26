-- Admin analytics reads (M4-23, A3-A6). Snapshots are bucketed in the lot time
-- zone. Ratios skip snapshots with effective_capacity = 0 (A4): the division is
-- null for them, so ratio_n counts the usable snapshots and 0 means no ratio.
-- Each ratio is clamped to 1 (least() ignores nulls, so the case guards zero): occupied can exceed the effective capacity when
-- spaces are out of service with cars in them.

-- name: OccupancyBuckets :many
-- One row per non-empty bucket, ascending. @unit is minute, hour or day.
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
order by captured_at;
