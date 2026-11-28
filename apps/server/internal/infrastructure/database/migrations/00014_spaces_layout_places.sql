-- Spaces layout and overflow places (client changes, slice 1): levels and
-- blocks that group the spaces, a retirement marker on spaces (they are never
-- deleted), and the nearby places drivers are pointed to when the lot is full.
-- Forward-only: no Down section.
--
-- Runs as mypark_migrator. Safe while the previous API and worker still run
-- (worker-first deploy): they never insert spaces (only the seed does) and
-- ignore the new columns, and the backfill happens in this same migration.
-- The previous seed aborts after this migration (block_id is not null);
-- run the migrate and seed job from the new image.
--
-- The backfill covers every lot that has spaces; there is only one lot today
-- (the pilot lot, per the design).
--
-- Backfill (U-14 placeholder layout, design section 2): 4 levels N1..N4 of 70
-- spaces, each with blocks A (first 35) and B (last 35), numbering continuous:
-- E001..E070 = N1, E071..E140 = N2, E141..E210 = N3, E211..E280 = N4.

-- +goose Up
create table lot_levels (
    id         bigint generated always as identity primary key,
    public_id  uuid not null default uuidv7() unique,
    lot_id     bigint not null references lots (id),
    code       text not null check (code ~ '^[A-Z0-9-]{1,10}$'),
    name       text not null check (char_length(name) between 1 and 40),
    sort       int not null check (sort between 0 and 999),
    retired_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    -- Also serves as the index for the lot_id foreign key (leading column).
    unique (lot_id, code)
);

create table lot_blocks (
    id         bigint generated always as identity primary key,
    public_id  uuid not null default uuidv7() unique,
    level_id   bigint not null references lot_levels (id),
    code       text not null check (code ~ '^[A-Z0-9-]{1,10}$'),
    name       text not null check (char_length(name) between 1 and 40),
    sort       int not null check (sort between 0 and 999),
    retired_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    -- Also serves as the index for the level_id foreign key (leading column).
    unique (level_id, code)
);

alter table spaces add column block_id bigint references lot_blocks (id);
alter table spaces add column retired_at timestamptz;

-- Refuse a code the placeholder layout cannot place, naming it. The regex
-- bounds the number, so the cast below never sees a non-numeric code.
-- +goose StatementBegin
do $$
declare
    bad text;
begin
    select code into bad from spaces
    where code !~ '^E(0[0-9][1-9]|0[1-9][0-9]|1[0-9]{2}|2[0-7][0-9]|280)$'
    order by code
    limit 1;
    if bad is not null then
        raise exception '00014: space % does not fit the U-14 layout', bad;
    end if;
end
$$;
-- +goose StatementEnd

-- Levels and blocks for every lot that has spaces.
insert into lot_levels (lot_id, code, name, sort)
select l.id, 'N' || n, 'Nivel ' || n, n
from lots l
cross join generate_series(1, 4) as n
where exists (select 1 from spaces s where s.lot_id = l.id);

insert into lot_blocks (level_id, code, name, sort)
select lv.id, b.code, 'Bloque ' || b.code, b.sort
from lot_levels lv
cross join (values ('A', 1), ('B', 2)) as b (code, sort);

update spaces s
set block_id = bl.id
from lot_levels lv
join lot_blocks bl on bl.level_id = lv.id
where lv.lot_id = s.lot_id
  and lv.code = 'N' || ((substr(s.code, 2)::int - 1) / 70 + 1)
  and bl.code = case when (substr(s.code, 2)::int - 1) % 70 < 35 then 'A' else 'B' end;

alter table spaces alter column block_id set not null;
alter table spaces add constraint spaces_code_check check (code ~ '^[A-Z0-9-]{1,10}$');

create index spaces_block_id_idx on spaces (block_id);
create index spaces_lot_live_idx on spaces (lot_id, code) where retired_at is null;

create table overflow_places (
    id         bigint generated always as identity primary key,
    public_id  uuid not null default uuidv7() unique,
    lot_id     bigint not null references lots (id),
    name       text not null check (char_length(name) between 1 and 80),
    address    text not null check (char_length(address) between 1 and 200),
    maps_url   text check (maps_url is null or char_length(maps_url) <= 500),
    latitude   numeric(9, 6),
    longitude  numeric(9, 6),
    capacity   int not null check (capacity between 1 and 10000),
    active     boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    retired_at timestamptz,
    check ((latitude is null) = (longitude is null))
);

create unique index overflow_places_live_name_key
    on overflow_places (lot_id, lower(name)) where retired_at is null;
create index overflow_places_lot_created_idx
    on overflow_places (lot_id, created_at, public_id);

-- Layout rows and spaces are retired, never deleted. The DML grants to
-- mypark_app come from the default privileges of 00001.
revoke delete, truncate on lot_levels, lot_blocks, overflow_places from mypark_app;
revoke delete, truncate on spaces from mypark_app;
