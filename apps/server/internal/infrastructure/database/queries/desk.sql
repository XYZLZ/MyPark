-- name: ListDeskHistory :many
-- Desk tickets (stays admitted at the desk) and overflow passes of the lot in
-- one list, newest first by (at, public id). A ticket's delivery is the
-- after.delivery of its stay.desk_admitted audit row. kind narrows to one
-- source; the cursor is the (at, public id) of the last row of the previous
-- page. Never selects a code hash or an email.
select e.kind, e.public_id, e.at, e.plate_display, e.delivery, e.status,
       e.place_public_id, e.place_name, e.issued_by_public_id, e.issued_by_name
from (
    select 'ticket'::text as kind, s.public_id, s.accepted_at as at, coalesce(s.plate_display, '')::text as plate_display,
           coalesce(a.after ->> 'delivery', 'print')::text as delivery, s.status::text as status,
           null::uuid as place_public_id, null::text as place_name,
           u.public_id as issued_by_public_id, btrim(u.first_name || ' ' || u.last_name)::text as issued_by_name
    from stays s
    join users u on u.id = s.issued_by
    left join lateral (
        select l.after
        from audit_log l
        where l.entity_type = 'stay' and l.entity_id = s.public_id::text and l.action = 'stay.desk_admitted'
        order by l.id
        limit 1
    ) a on true
    where s.lot_id = @lot_id and s.issued_channel = 'desk'
      and (sqlc.narg('kind')::text is null or sqlc.narg('kind')::text = 'ticket')
    union all
    select 'pass'::text, p.public_id, p.issued_at, p.plate_display::text, p.delivery::text, p.status::text,
           pl.public_id, pl.name::text,
           u.public_id, btrim(u.first_name || ' ' || u.last_name)::text
    from overflow_passes p
    join overflow_places pl on pl.id = p.place_id
    join users u on u.id = p.issued_by
    where p.lot_id = @lot_id
      and (sqlc.narg('kind')::text is null or sqlc.narg('kind')::text = 'pass')
) e
where (sqlc.narg('after_at')::timestamptz is null
       or (e.at, e.public_id) < (sqlc.narg('after_at')::timestamptz, sqlc.narg('after_id')::uuid))
order by e.at desc, e.public_id desc
limit @lim;
