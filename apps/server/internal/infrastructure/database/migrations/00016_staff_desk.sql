-- Staff desk (client changes, slice 3): the attendant role bound to one
-- overflow place, arrival exceptions (an admin excuses a late arrival and the
-- reservation reopens with its window rewritten), desk stays (a walk-in
-- admitted by staff with an emailed or printed ticket) and overflow passes
-- (a QR pass for an overflow place, scanned in and out by an attendant).
-- Forward-only: no Down section.
--
-- Runs as mypark_migrator. Safe while the previous API and worker still run
-- (worker-first deploy): every new column is nullable or defaulted, the old
-- queries select explicit columns or never touch the new tables, and every
-- swapped check is looser than the one it replaces (it accepts every value the
-- old one did). Existing rows satisfy the new checks: no user has an
-- attendant place, no reservation is reopened, and every stay defaults to the
-- 'device' channel with no issuer.
--
-- The generated names of the inline column checks are users_role_check and
-- outbox_messages_template_check; reservations_window_check is named in 00010.

-- +goose Up

-- Attendants: one place per attendant, and only attendants have one.
alter table users add column attendant_place_id bigint references overflow_places (id);
alter table users drop constraint users_role_check;
alter table users add constraint users_role_check check (role in ('driver', 'admin', 'attendant'));
alter table users add constraint users_attendant_place_check
    check ((role = 'attendant') = (attendant_place_id is not null));
-- Serves the foreign key and "who works at this place".
create index users_attendant_place_idx on users (attendant_place_id) where attendant_place_id is not null;

-- A reopened reservation has its window rewritten to start on the current
-- 5-minute slot, after the original arrival time, so the window check accepts
-- that shape when reopened_at is set. The half-open bounds always apply.
alter table reservations add column reopened_at timestamptz;
alter table reservations drop constraint reservations_window_check;
alter table reservations add constraint reservations_window_check check (
    lower_inc(hold_window) and not upper_inc(hold_window)
    and (reopened_at is not null
         or (lower(hold_window) < arrival_at and arrival_at < upper(hold_window))));

-- One exception per reservation. Rows are the audit trail of the window
-- history, so they are never updated or deleted by the app.
create table arrival_exceptions (
    id                     bigint generated always as identity primary key,
    public_id              uuid not null default uuidv7() unique,
    lot_id                 bigint not null references lots (id),
    reservation_id         bigint not null unique references reservations (id),
    reason                 text not null check (char_length(reason) between 3 and 500),
    reopen_minutes         int not null check (reopen_minutes between 5 and 30 and reopen_minutes % 5 = 0),
    previous_status        text not null check (previous_status in ('confirmed', 'expired_no_show')),
    previous_window        tstzrange not null,
    previous_expired_at    timestamptz,
    previous_blocked_until timestamptz,
    reopened_window        tstzrange not null,
    created_by             bigint not null references users (id),
    -- Business time, set by the application.
    created_at             timestamptz not null
);

create index arrival_exceptions_lot_created_idx on arrival_exceptions (lot_id, created_at desc, id desc);
create index arrival_exceptions_created_by_idx on arrival_exceptions (created_by);

revoke update, delete, truncate on arrival_exceptions from mypark_app;

-- Desk stays: issued_channel says who admitted the stay. Card and reservation
-- stays enter at the gate too, so the default is 'device', not 'dispenser'.
alter table stays add column issued_channel text not null default 'device'
    check (issued_channel in ('device', 'desk'));
alter table stays add column issued_by bigint references users (id);
alter table stays add column plate_display text check (char_length(plate_display) between 2 and 15);
alter table stays add constraint stays_desk_check
    check ((issued_channel = 'desk') = (issued_by is not null)
           and (issued_channel = 'desk') = (plate_display is not null));
alter table stays add constraint stays_desk_ticket_check
    check (issued_channel <> 'desk' or credential_kind = 'ticket');
create index stays_desk_idx on stays (lot_id, accepted_at desc, id desc) where issued_channel = 'desk';
create index stays_issued_by_idx on stays (issued_by) where issued_by is not null;

-- Overflow passes. There is no email column: a desk email lives only in the
-- outbox row (kept 90 days), per the privacy decision.
create table overflow_passes (
    id             bigint generated always as identity primary key,
    public_id      uuid not null default uuidv7() unique,
    place_id       bigint not null references overflow_places (id),
    lot_id         bigint not null references lots (id),
    plate_display  text not null check (char_length(plate_display) between 2 and 15),
    code_hash      bytea not null unique check (octet_length(code_hash) = 32),
    delivery       text not null check (delivery in ('email', 'print')),
    status         text not null default 'issued' check (status in ('issued', 'inside', 'exited', 'void')),
    issued_by      bigint not null references users (id),
    issued_at      timestamptz not null,
    expires_at     timestamptz not null,
    checked_in_at  timestamptz,
    checked_in_by  bigint references users (id),
    checked_out_at timestamptz,
    checked_out_by bigint references users (id),
    voided_at      timestamptz,
    voided_by      bigint references users (id),
    updated_at     timestamptz not null,
    constraint overflow_passes_inside_check check (
        status not in ('inside', 'exited') or (checked_in_at is not null and checked_in_by is not null)),
    constraint overflow_passes_exited_check check (
        status <> 'exited' or (checked_out_at is not null and checked_out_by is not null)),
    constraint overflow_passes_void_check check (
        status <> 'void' or (voided_at is not null and voided_by is not null))
);

create index overflow_passes_open_idx on overflow_passes (place_id, status) where status in ('issued', 'inside');
create index overflow_passes_place_issued_idx on overflow_passes (place_id, issued_at desc, id desc);
create index overflow_passes_lot_issued_idx on overflow_passes (lot_id, issued_at desc, id desc);
create index overflow_passes_issued_by_idx on overflow_passes (issued_by);

-- Passes are voided, never deleted.
revoke delete, truncate on overflow_passes from mypark_app;

alter table outbox_messages drop constraint outbox_messages_template_check;
alter table outbox_messages add constraint outbox_messages_template_check check (template in
    ('verify_email', 'password_reset', 'password_changed', 'account_exists', 'admin_invite',
     'reservation_confirmed', 'reservation_reminder', 'reservation_cancelled', 'reservation_no_show',
     'refund_succeeded', 'reservation_space_changed', 'reservation_space_pending',
     'reservation_reopened', 'desk_ticket', 'overflow_pass', 'attendant_invite'));
