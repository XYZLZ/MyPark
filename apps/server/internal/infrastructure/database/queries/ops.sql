-- name: UpsertServiceHeartbeat :exec
-- A service's liveness (M4-22). last_seen_at is the injected clock.
insert into service_heartbeats (name, last_seen_at)
values (@name, @now)
on conflict (name) do update set last_seen_at = excluded.last_seen_at;

-- name: InsertOccupancySnapshot :execrows
-- One row per wall-aligned bucket: a second replica's insert does nothing.
insert into occupancy_snapshots (lot_id, captured_at, occupied, available, effective_holds,
                                 sensor_occupied, capacity, effective_capacity)
values (@lot_id, @captured_at, @occupied, @available, @effective_holds,
        @sensor_occupied, @capacity, @effective_capacity)
on conflict (lot_id, captured_at) do nothing;

-- name: CountSensorOccupied :one
-- What the sensors report occupied, apart from the stay counter (M4-11). An
-- out-of-service space is excluded whatever its sensor says.
select count(*)::int from spaces
where lot_id = @lot_id
  and sensor_state = 'occupied'
  and status <> 'out_of_service'
  and retired_at is null;

-- name: GetLotOccupied :one
-- The stay counter of a lot, read without a lock: the reconciliation job only
-- compares it with the sensors.
select occupied from lot_occupancy where lot_id = @lot_id;

-- name: LockReconciliationState :one
-- Creates the lot's drift row on first use and locks it, so replicas running
-- the reconciliation job at once update drift_since one after the other. The
-- no-op update returns the committed drift_since.
insert into reconciliation_state (lot_id) values (@lot_id)
on conflict (lot_id) do update set lot_id = excluded.lot_id
returning drift_since;

-- name: UpsertReconciliationState :exec
-- Since when the lot's counter and sensors disagree; NULL once they agree.
insert into reconciliation_state (lot_id, drift_since) values (@lot_id, @drift_since)
on conflict (lot_id) do update set drift_since = excluded.drift_since;

-- name: GetServiceHeartbeat :one
-- When a service last reported; no row before its first beat.
select last_seen_at from service_heartbeats where name = @name;

-- name: LatestSimulatorDeviceSeen :one
-- The newest sign of life from the simulated fleet: the sensor gateway and the
-- podium. NULL when none was ever seen (M4-12).
select max(last_seen_at)::timestamptz as last_seen_at from devices
where lot_id = @lot_id
  and status = 'active'
  and kind in ('sensor_gateway', 'podium');

-- name: EventLatencyP50 :one
-- Median of received_at - occurred_at, in ms, over the lot's last 50 device
-- events; events is 0 when there are none (p50_ms is then meaningless). A
-- device clock ahead of ours counts as 0.
select count(*)::int as events,
       coalesce(percentile_cont(0.5) within group (order by latency_ms), 0)::float8 as p50_ms
from (
    select greatest(0, extract(epoch from (received_at - occurred_at)) * 1000)::float8 as latency_ms
    from device_events
    where lot_id = @lot_id
    order by received_at desc, id desc
    limit 50
) recent;

-- name: ListSnapshotsBetween :many
-- The occupancy points of a lot in [from, to], oldest first.
select captured_at, occupied, available, effective_capacity
from occupancy_snapshots
where lot_id = @lot_id and captured_at >= @from_at and captured_at <= @to_at
order by captured_at;

-- name: CountOpenAlerts :one
select count(*)::int from reconciliation_alerts where lot_id = @lot_id and resolved_at is null;

-- name: CountActiveReservations :one
-- Reservations that still need a space or a payment.
select count(*)::int from reservations
where lot_id = @lot_id and status in ('pending_payment', 'confirmed', 'checked_in');

-- name: OpenAlertsSummary :one
-- The newest open alert of a lot and the open count, read together (the
-- window runs before the limit). No row when none is open.
select public_id, kind, opened_at, (count(*) over ())::int as open_count
from reconciliation_alerts
where lot_id = @lot_id and resolved_at is null
order by opened_at desc, id desc
limit 1;
