-- Admin operations (M4 slice 1, design section 5.1, M4-10, M4-19, M4-22,
-- M4-35, M4-38, plan P3): the sensor's own view of a space, admin-closed
-- stays, audit reasons, occupancy snapshots, service heartbeats, two new
-- reconciliation alert kinds, lot closures and the change notifications the
-- admin stream listens to. Forward-only: no Down section.
--
-- Runs as mypark_migrator. The DML grants to mypark_app come from the default
-- privileges set in 00001_baseline.sql.

-- +goose Up
-- What the sensor last reported, apart from the operator's out_of_service
-- (NULL while the space is out of service and nothing was reported).
alter table spaces add column sensor_state text check (sensor_state in ('free', 'occupied'));
update spaces set sensor_state = status where status <> 'out_of_service';

alter table stays add column closed_by_admin boolean not null default false;

alter table audit_log add column reason text check (char_length(reason) <= 500);

-- Append-only history for the dashboard chart (M4-19). One row per wall-aligned
-- bucket; the job inserts with on conflict do nothing.
create table occupancy_snapshots (
    lot_id             bigint not null references lots (id),
    captured_at        timestamptz not null,
    occupied           int not null,
    available          int not null,
    effective_holds    int not null,
    sensor_occupied    int not null,
    capacity           int not null,
    effective_capacity int not null,
    primary key (lot_id, captured_at)
);
create index occupancy_snapshots_captured_at_idx on occupancy_snapshots using brin (captured_at);
revoke update, delete, truncate on occupancy_snapshots from mypark_app;

-- Liveness of the worker and the simulator (M4-22).
create table service_heartbeats (
    name         text primary key,
    last_seen_at timestamptz not null
);
revoke delete, truncate on service_heartbeats from mypark_app;

-- The generated name of the inline column check is reconciliation_alerts_kind_check.
alter table reconciliation_alerts drop constraint reconciliation_alerts_kind_check;
alter table reconciliation_alerts add constraint reconciliation_alerts_kind_check check (kind in
    ('reservation_unadmitted', 'refund_failed', 'sensor_drift', 'stay_overrun'));

-- One open alert per incident (M4-38).
create unique index reconciliation_alerts_open_drift_key on reconciliation_alerts (lot_id, kind)
    where resolved_at is null and kind = 'sensor_drift';
create unique index reconciliation_alerts_open_overrun_key on reconciliation_alerts (lot_id, (details->>'stay_id'))
    where resolved_at is null and kind = 'stay_overrun';
-- Admin refund settles the open late-charge alerts of a payment.
create index reconciliation_alerts_open_payment_idx on reconciliation_alerts ((details->>'payment_id'))
    where resolved_at is null and kind = 'refund_failed';

-- Since when the lot's sensors and counter disagree (drift job).
create table reconciliation_state (
    lot_id      bigint primary key references lots (id),
    drift_since timestamptz
);
revoke delete, truncate on reconciliation_state from mypark_app;

create table lot_closures (
    id           bigint generated always as identity primary key,
    public_id    uuid not null unique default uuidv7(),
    lot_id       bigint not null references lots (id),
    period       tstzrange not null check (lower_inc(period) and not upper_inc(period) and not lower_inf(period)),
    reason       text not null check (char_length(reason) between 3 and 500),
    created_by   bigint not null references users (id),
    created_at   timestamptz not null default now(),
    cancelled_at timestamptz,
    cancelled_by bigint references users (id),
    check ((cancelled_at is null) = (cancelled_by is null)),
    -- Live closures of a lot never overlap; [a,b) and [b,c) do not.
    constraint lot_closures_no_overlap exclude using gist (lot_id with =, period with &&)
        where (cancelled_at is null)
);
create index lot_closures_lot_start_idx on lot_closures (lot_id, lower(period));
create index lot_closures_created_by_idx on lot_closures (created_by);
create index lot_closures_cancelled_by_idx on lot_closures (cancelled_by) where cancelled_by is not null;
revoke delete, truncate on lot_closures from mypark_app;

-- Change notifications (plan P3): sent inside the writing transaction by a
-- trigger, so every write path (including future ones) is covered.
-- +goose StatementBegin
create function notify_reservation_changed() returns trigger
language plpgsql as $$
begin
    if tg_op = 'INSERT' or old.status is distinct from new.status then
        perform pg_notify('reservation_changed', new.lot_id || ':' || new.public_id || ':' || new.status);
    end if;
    return null;
end $$;
-- +goose StatementEnd

create trigger reservations_notify_changed
    after insert or update of status on reservations
    for each row execute function notify_reservation_changed();

-- +goose StatementBegin
create function notify_alert_changed() returns trigger
language plpgsql as $$
begin
    if tg_op = 'INSERT' or old.resolved_at is distinct from new.resolved_at then
        perform pg_notify('alert_changed', new.lot_id || ':' || new.public_id);
    end if;
    return null;
end $$;
-- +goose StatementEnd

create trigger reconciliation_alerts_notify_changed
    after insert or update of resolved_at on reconciliation_alerts
    for each row execute function notify_alert_changed();
