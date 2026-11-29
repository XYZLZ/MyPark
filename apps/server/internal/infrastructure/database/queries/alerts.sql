-- name: InsertReconciliationAlert :exec
-- An open incident for an admin (M3B-30). details carries public ids only. The
-- opened_at comes from the injected clock.
insert into reconciliation_alerts (lot_id, kind, details, opened_at)
values (@lot_id, @kind, @details, @opened_at);

-- name: OpenApplyFailedAlert :execrows
-- A gateway success the reconcile job could not apply (money taken, nothing
-- recorded). Opened once per payment: a later failure of the same payment
-- inserts nothing. Two runners racing could both insert; the job runs on one
-- worker, and a duplicate alert is harmless.
insert into reconciliation_alerts (lot_id, kind, details, opened_at)
select r.lot_id, 'refund_failed',
       jsonb_build_object('reservation_id', r.public_id::text, 'payment_id', p.public_id::text, 'reason', 'apply_failed'),
       @now
from payments p
join reservations r on r.id = p.reservation_id
where p.id = @payment_id
  and not exists (select 1 from reconciliation_alerts a
                  where a.kind = 'refund_failed' and a.details->>'reason' = 'apply_failed'
                    and a.details->>'payment_id' = p.public_id::text);

-- name: OpenSensorDriftAlert :execrows
-- One open sensor_drift per lot (M4-19, M4-20): while one is open the insert
-- does nothing. The values are text, like every other alert's details.
insert into reconciliation_alerts (lot_id, kind, details, opened_at)
values (@lot_id, 'sensor_drift',
        jsonb_build_object('occupied', @occupied::text,
                           'sensor_occupied', @sensor_occupied::text,
                           'since', @since::text),
        @now)
on conflict (lot_id, kind) where resolved_at is null and kind = 'sensor_drift' do nothing;

-- name: OpenStayOverrunAlerts :execrows
-- One open stay_overrun per stay (M4-21): an active stay that entered before
-- active_cutoff (24 h ago), or a paid stay whose exit deadline is before
-- deadline_cutoff (60 min ago). since is the time the threshold counts from:
-- entered_at for an active stay, exit_deadline_at for a paid one. stay_id is
-- the public id (preflight F21).
insert into reconciliation_alerts (lot_id, kind, details, opened_at)
select s.lot_id, 'stay_overrun',
       jsonb_build_object('stay_id', s.public_id::text, 'status', s.status,
                          'since', to_char(case s.status when 'active' then s.entered_at else s.exit_deadline_at end
                                           at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
       @now
from stays s
where (s.status = 'active' and s.entered_at < @active_cutoff::timestamptz)
   or (s.status = 'paid' and s.exit_deadline_at < @deadline_cutoff::timestamptz)
order by s.id
on conflict (lot_id, (details->>'stay_id')) where resolved_at is null and kind = 'stay_overrun' do nothing;

-- name: OpenSpaceUnassignedAlert :exec
-- A confirmed reservation that waits for a space (U-15): one open alert per
-- reservation. details.reservation_id is the public id as text. The conflict
-- target repeats the expression and predicate of reconciliation_alerts_open_space_key.
insert into reconciliation_alerts (lot_id, kind, details, opened_at)
values (@lot_id, 'space_unassigned',
        jsonb_build_object('reservation_id', @reservation_public_id::text, 'reason', @reason::text),
        @now)
on conflict ((details->>'reservation_id')) where resolved_at is null and kind = 'space_unassigned' do nothing;

-- name: ResolveSpaceUnassignedAlert :execrows
-- The assignment that ends a wait resolves its alert (D10): resolved_by stays
-- null, which the admin UI reads as automatic. The business time is passed in.
update reconciliation_alerts
set resolved_at = @now, resolution_note = @note
where kind = 'space_unassigned' and resolved_at is null
  and details->>'reservation_id' = @reservation_public_id::text;

-- name: ResolveStaleSpaceAlerts :execrows
-- Every guard tick: an open alert whose reservation is no longer confirmed
-- (checked in, cancelled, no-show, closure) needs no hook of its own (D10).
update reconciliation_alerts a
set resolved_at = @now, resolution_note = 'reservation_closed'
where a.kind = 'space_unassigned' and a.resolved_at is null
  and not exists (select 1 from reservations r
                  where r.public_id = (a.details->>'reservation_id')::uuid and r.status = 'confirmed');
