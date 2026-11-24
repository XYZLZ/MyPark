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
