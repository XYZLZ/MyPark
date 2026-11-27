-- name: ListOpenAlerts :many
-- Open alerts of a lot, newest first on (opened_at, public_id) so the open
-- partial index serves the read (M4-31). The cursor is the last row of the page.
select a.public_id, a.kind, a.details, a.opened_at, a.resolved_at,
       u.public_id as resolved_by_public_id, coalesce(u.email, '')::text as resolved_by_email
from reconciliation_alerts a
left join users u on u.id = a.resolved_by
where a.lot_id = @lot_id
  and a.resolved_at is null
  and (sqlc.narg('kind')::text is null or a.kind = sqlc.narg('kind')::text)
  and (sqlc.narg('after_at')::timestamptz is null
       or (a.opened_at, a.public_id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::uuid))
order by a.opened_at desc, a.public_id desc
limit @page_size;

-- name: ListResolvedAlerts :many
-- Resolved alerts of a lot, most recently resolved first on (resolved_at,
-- public_id). A separate statement from ListOpenAlerts: a CASE in order by
-- could not use an index (preflight F26).
select a.public_id, a.kind, a.details, a.opened_at, a.resolved_at,
       u.public_id as resolved_by_public_id, coalesce(u.email, '')::text as resolved_by_email
from reconciliation_alerts a
left join users u on u.id = a.resolved_by
where a.lot_id = @lot_id
  and a.resolved_at is not null
  and (sqlc.narg('kind')::text is null or a.kind = sqlc.narg('kind')::text)
  and (sqlc.narg('after_at')::timestamptz is null
       or (a.resolved_at, a.public_id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::uuid))
order by a.resolved_at desc, a.public_id desc
limit @page_size;

-- name: GetAlert :one
-- One alert of a lot with its resolver and note. A public id of another lot
-- finds nothing.
select a.public_id, a.kind, a.details, a.opened_at, a.resolved_at, a.resolution_note,
       u.public_id as resolved_by_public_id, coalesce(u.email, '')::text as resolved_by_email
from reconciliation_alerts a
left join users u on u.id = a.resolved_by
where a.lot_id = @lot_id and a.public_id = @public_id;

-- name: GetPaymentForRefund :one
-- The payment of a lot by public id. A reservation fee belongs to the lot
-- through its reservation and a parking fee through its stay, so both are
-- joined (preflight F5); reservation_id is null for a parking fee.
select p.id, p.public_id, p.kind, p.status, p.amount_cents, p.idempotency_key,
       coalesce(p.provider_ref, '')::text as provider_ref, p.reservation_id
from payments p
left join reservations r on r.id = p.reservation_id
left join stays s on s.id = p.stay_id
where p.public_id = @public_id
  and coalesce(r.lot_id, s.lot_id) = @lot_id;

-- name: GetPaymentForRefundByID :one
-- The same row by internal id, for a caller that already scoped the payment.
select p.id, p.public_id, p.kind, p.status, p.amount_cents, p.idempotency_key,
       coalesce(p.provider_ref, '')::text as provider_ref, p.reservation_id
from payments p
where p.id = @id;

-- name: GetLiveRefundStatus :one
-- The status of the pending or succeeded refund of a payment. No row means
-- none: refunds_payment_live_key allows at most one.
select status
from refunds
where payment_id = @payment_id and status in ('pending', 'succeeded');

-- name: ListOpenRefundAlertsForPayment :many
-- The open refund_failed alerts naming a payment, through
-- reconciliation_alerts_open_payment_idx. reason is '' when the alert has none.
select a.public_id, coalesce(a.details->>'reason', '')::text as reason
from reconciliation_alerts a
where a.lot_id = @lot_id
  and a.kind = 'refund_failed'
  and a.resolved_at is null
  and a.details->>'payment_id' = @payment_public_id::text
order by a.id;

-- name: GetAlertKind :one
-- The kind of an alert of a lot, read without a lock. A resolve needs it to
-- pick its lock order before it locks anything (N4); lot_id and kind never
-- change.
select id, kind
from reconciliation_alerts
where lot_id = @lot_id and public_id = @public_id;

-- name: ResolveAlert :one
-- Resolves an open alert of a lot and returns the resolved row; no row when
-- the alert is already resolved. The update locks only the alert row (N4,
-- preflight F6). The business time is passed in, never now().
with r as (
    update reconciliation_alerts
    set resolved_at = @now, resolved_by = @resolved_by, resolution_note = @note
    where reconciliation_alerts.lot_id = @lot_id and reconciliation_alerts.public_id = @public_id
      and reconciliation_alerts.resolved_at is null
    returning public_id, kind, details, opened_at, resolved_at, resolved_by, resolution_note
)
select r.public_id, r.kind, r.details, r.opened_at, r.resolved_at, r.resolution_note,
       u.public_id as resolved_by_public_id, coalesce(u.email, '')::text as resolved_by_email
from r
left join users u on u.id = r.resolved_by;

-- name: GetAlertResolvedAt :one
-- When an alert was resolved, for the already_resolved details.
select resolved_at
from reconciliation_alerts
where lot_id = @lot_id and public_id = @public_id;
