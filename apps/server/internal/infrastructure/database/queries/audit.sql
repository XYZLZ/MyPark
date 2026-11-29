-- name: InsertAuditLog :exec
insert into audit_log (actor_kind, actor_user_id, action, entity_type, entity_id, before, after, ip, request_id, reason)
values (@actor_kind, sqlc.narg('actor_user_id'), @action, sqlc.narg('entity_type'), sqlc.narg('entity_id'),
        sqlc.narg('before'), sqlc.narg('after'), sqlc.narg('ip'), sqlc.narg('request_id'), sqlc.narg('reason'));

-- name: ListReservationSpaceHistory :many
-- The space changes of one reservation, the newest 50, newest first (D9, D15; the repo reverses them): the guard's
-- reservation.space_reassigned rows. before.space and after.space are space
-- codes or JSON null (read back as ''); after.reason is one of the contract's history reasons.
select occurred_at, coalesce(before->>'space', '')::text as from_space, coalesce(after->>'space', '')::text as to_space,
       coalesce(after->>'reason', '')::text as reason
from audit_log
where entity_type = 'reservation' and entity_id = @public_id::text
  and action = 'reservation.space_reassigned'
order by occurred_at desc, id desc
limit 50;
