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
  and status <> 'out_of_service';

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
