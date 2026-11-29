-- Assigned space (client changes, slice 2): a confirmed reservation holds one
-- specific space for its window. Adds the reservation columns, the exclusion
-- constraint that forbids two active reservations on one space over
-- overlapping windows, the open space_unassigned alert uniqueness, and the
-- widened alert-kind and outbox-template checks.
-- Forward-only: no Down section.
--
-- Runs as mypark_migrator. Safe while the previous API and worker still run
-- (worker-first deploy): the columns are nullable or defaulted and the old
-- queries select explicit columns, so they ignore them; the exclusion
-- constraint skips rows with a null space_id, which the old API never sets;
-- the widened checks accept every old value. The exclusion constraint takes a
-- short ACCESS EXCLUSIVE lock on reservations while its index builds (fine at
-- pilot size).
--
-- No separate reservations.space_id index: the partial gist index behind the
-- exclusion constraint (space_id, hold_window) serves the per-space lookups,
-- and spaces are never deleted, so the foreign key needs no cascade scan.

-- +goose Up
alter table reservations add column space_id bigint references spaces (id);
alter table reservations add column accessible_requested boolean not null default false;
-- When the current space was assigned (the reassignment guard waits a minimum
-- gap after it).
alter table reservations add column space_assigned_at timestamptz;
-- Since when the reservation waits for a space (window open, none free).
alter table reservations add column space_waiting_since timestamptz;

-- A reservation is either on a space or waiting for one, never both.
alter table reservations add constraint reservations_space_waiting_check
    check (space_waiting_since is null or space_id is null);

-- One space, one active reservation at a time. Half-open windows, so
-- back-to-back reservations are allowed.
alter table reservations add constraint reservations_space_overlap_excl
    exclude using gist (space_id with =, hold_window with &&)
    where (space_id is not null and status in ('confirmed', 'checked_in'));

-- The generated name of the inline column check is reconciliation_alerts_kind_check.
alter table reconciliation_alerts drop constraint reconciliation_alerts_kind_check;
alter table reconciliation_alerts add constraint reconciliation_alerts_kind_check check (kind in
    ('reservation_unadmitted', 'refund_failed', 'sensor_drift', 'stay_overrun', 'space_unassigned'));

-- One open alert per reservation.
create unique index reconciliation_alerts_open_space_key on reconciliation_alerts ((details->>'reservation_id'))
    where resolved_at is null and kind = 'space_unassigned';

alter table outbox_messages drop constraint outbox_messages_template_check;
alter table outbox_messages add constraint outbox_messages_template_check check (template in
    ('verify_email', 'password_reset', 'password_changed', 'account_exists', 'admin_invite',
     'reservation_confirmed', 'reservation_reminder', 'reservation_cancelled', 'reservation_no_show',
     'refund_succeeded', 'reservation_space_changed', 'reservation_space_pending'));
