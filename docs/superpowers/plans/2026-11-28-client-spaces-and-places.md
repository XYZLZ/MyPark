# Client Changes Slice 1: Spaces and Places Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build slice 1 of the client-changes design on `feat/client-spaces-places`:
- levels, blocks and overflow places as data;
- admin create, edit and retire for levels, blocks, spaces and overflow places;
- a driver and admin map (web and mobile) that shows levels, blocks and visible codes;
- a simulator that follows the live spaces.

Exit criterion (design §11):
- An admin creates `S001` in a new block.
- It appears on the driver map under its level.
- Retiring it hides it and keeps its history.

**Architecture:**
- **Contract first.** `openapi.yaml` gains the layout fields, the admin operations and the error codes. New operations carry `x-mypark-pending: client-spaces-places` until the task that serves them. Then come `gen:contracts`, the zod schemas, the U-14 fixtures and the BFF allow-list.
- **Go.**
  - **Migration 00014** adds `lot_levels`, `lot_blocks`, `spaces.block_id` and `spaces.retired_at`, and `overflow_places`. It backfills the U-14 layout.
  - **Spaces and capacity.** Every space count ignores retired spaces. `lots.capacity` is recomputed in the same transaction as each space create or retire.
  - **Live map.** The public and admin spaces snapshot carries the layout (`levels` plus `level`, `block` and `kind` per space). Deltas stay `{code, state}`. A new `space_layout_changed` notification forces a full frame.
  - **Overflow places** are a new feature package, `internal/features/overflow`.
- **Clients.**
  - A shared pure `groupLayout` in `@mypark/contracts` turns the snapshot into levels → blocks → cells for both apps.
  - Web admin gets "Niveles y bloques", "Espacios" (create, edit, retire) and "Lugares alternos".
  - The web and mobile maps get a level switcher, block sections and codes in every cell.

**Tech Stack:**
- Server: Go 1.27, pgx/v5, sqlc, goose, PostgreSQL 18.
- Web: Next.js 16.4, React 19.3, next-intl 4, TanStack Query 5.106, Tailwind 4, vitest 5.
- Mobile: Expo SDK 58, uniwind, react-i18next, jest-expo.
- Contracts: zod 4.6.7.
- No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-28-client-changes-spaces-assignment-desk-design.md`, cited as "design §N".
- Also binding: `CLAUDE.md` (rules, checks, Windows notes), `docs/spec.md` §5.2, §10.2 items 41–49, and `docs/architecture.md` §6, §7 and §11.
- Format model: `docs/superpowers/plans/2026-11-27-admin-nav-and-data-tables.md`.
- **Precondition:** `feat/admin-nav-tables` is merged to `main` before this branch starts. This plan uses its `DataTable` (`components/admin/DataTable`, props `caption, columns, rowKey, list, empty, errorText, loadingLabel, toolbar, actions, actionsName, rowDetail, minWidth`), `usePagedList`, `FilterBar`, `ReasonDialog`, the collapsible sidebar, and the paged `GET /v1/admin/spaces?status&q&limit&cursor`.

## Plan decisions (gaps resolved while planning)

| # | Decision | Why |
|---|---|---|
| D1 | **Snapshot shape.** `GET /v1/lots/{id}/spaces` and full SSE `spaces` frames carry `levels: [{code, name, blocks: [{code, name}]}]` (live levels and blocks with at least one live space, ordered by `sort`, then `code`). Each `spaces[]` item is `{code, state, kind, level, block, reserved}`: `level` and `block` are codes, and `reserved` is always `false` in slice 1 (pending U1). Spaces are ordered by level sort, level code, block sort, block code, then space code. Deltas stay `{full: false, spaces: [{code, state}]}`, and the hub does not enrich them | Names are sent once, not 280 times. Deltas need no layout lookup in the hub. Design §7.1 and §14 leave the shape to the builder |
| D2 | **Layout changes force a full frame.** Space create, edit and retire, and level or block create, edit and retire, call `pg_notify('space_layout_changed', lot_id)` on commit. The listener calls `Hub.LayoutChanged(lotID)`, which drains every spaces subscriber, sets `needFull` and starts the full fetch, as `Resync` does for one lot. The admin stream shares this hub | Clients ignore deltas for unknown codes. A new space would otherwise never appear |
| D3 | **Retired spaces leave every count and every sensor path.** These queries add `retired_at is null`: `GetLotSnapshot`, `CountOutOfService`, `GetLotForReservation`, `LockLotForBooking`, `CountSensorOccupied`, `UpdateSpaceFromSensor`, `SpaceExists`, and the snapshot list. A sensor event for a retired code is `rejected lot.space_unknown`. `GetSpaceForUpdate` returns `retired_at`, so the service toggle answers `409 space.retired` | Without the filter, a retired out-of-service space would be subtracted twice from effective capacity |
| D4 | **Capacity.** Every space create or retire runs `SyncLotCapacity`: `update lots set capacity = (select count(*) from spaces where lot_id = @lot_id and retired_at is null), updated_at = @now`. This happens in the same transaction, followed by `BumpOccupancy(delta 0)` and `NotifyLotChanged`. Retiring the last live space is `409 space.last_space`, because `lots.capacity > 0` stays | Design §6.1 |
| D5 | **Layout lock order:** `lots` (`FOR NO KEY UPDATE`, the existing `LockLotForClosure`) → `lot_occupancy` (`LockLotOccupancy`) → slot loads (read only) → `lot_levels` → `lot_blocks` → `spaces` (`FOR UPDATE`). The lot lock serializes retire with a booking's `FOR SHARE`, so no new hold can slip past the cap check. A void-entry hold restore (`IncSlots` without the lot lock) only restores a hold already counted, which is accepted | Architecture §7 order, with `lots` at its head |
| D6 | **Retire rules for a space**, in order:<br>1. Already retired → `409 space.retired`.<br>2. `status = 'occupied'` or `sensor_state = 'occupied'` → `409 space.occupied`.<br>3. The last live space → `409 space.last_space`.<br>4. **Cap check.** `oldCap = capacity.Cap(pct, capacity − oos)` and `newCap = capacity.Cap(pct, (capacity − 1) − (oos − wasOOS))`. `Cap` moves to a new pure package `internal/domain/capacity`, and `reservations.Cap` delegates to it, because `lots` cannot import `reservations`: `reservations` → `tariffs` → `lots` is a cycle, where `pct` comes from the policy in force at `now` (`GetPolicyVersionAt`). If `newCap < oldCap` and some slot with `slot_start >= floor5(now)` has `held > newCap`, answer `409 space.retire_over_cap` with `details {slot_start, held, cap}` for the first such slot (`FirstSlotOverCap` query).<br>Otherwise set `retired_at = @now`, sync capacity and notify. Retiring an out-of-service space leaves the cap unchanged, so it is always allowed by rule 4 | Design §6.1 and developer call 2. The policy in force now is the one a new booking would use |
| D7 | **Codes.** Space, level and block codes match `^[A-Z0-9-]{1,10}$`. The server upper-cases trimmed input before validating. The codes are immutable once created and unique **including retired rows**: spaces per lot (the existing `unique (lot_id, code)`), levels per lot, blocks per level. A clash is `409 space.code_taken`, `level.code_taken` or `block.code_taken`. A DB check `code ~ '^[A-Z0-9-]{1,10}$'` backs the pattern | Design §6.1, U-9 and developer call 1. Levels and blocks follow the same rule for consistency |
| D8 | **Levels and blocks retire** only when they hold no live space (`409 level.not_empty` / `block.not_empty`). Retiring a level also retires its live (empty) blocks in the same transaction, with one `level.retired` audit row whose metadata lists the block codes. No space, level or block is ever deleted: `revoke delete` on the new tables | Design §6.1 and U-8. Design §8 lists no retire endpoint for levels or blocks, so this plan adds them |
| D9 | **Bounds.** At most 20 live levels per lot, 20 live blocks per level and 1000 live spaces per lot. A create past a bound is `409 layout.limit_reached {limit}`. Because the tree is bounded, `GET /v1/admin/levels` answers the whole tree unpaged (live and retired), and the "Niveles y bloques" page is a tree of small tables, not a paged `DataTable` | Design §14 leaves one page or two to the builder. A bounded tree needs no paging |
| D10 | **The admin spaces list** keeps keyset paging by code. It adds `level` and `block` (public UUIDs) as filters and `retired` as a `status` value. With no `status`, it lists live spaces only. With `status=retired`, it lists retired spaces only. Rows gain `level {id, code, name}`, `block {id, code, name}` and `retired_at` | Design §6.1 ("visible in the admin list with a filter") and §7.1 |
| D11 | **Every mutation takes a reason.** Every create, edit and retire takes `reason` (`admin.ParseReason`, M4-7) and writes one audit row: `level.created\|updated\|retired`, `block.*`, `space.created\|updated\|retired`, `overflow_place.created\|updated\|retired`. `before`/`after` hold codes, names, sort, kind, block code, capacity and active only. An edit that changes nothing answers `200` with no audit row and no notification | M4 audit rule ("every mutation carries a reason"). The repeat rule follows `SetSpaceService` |
| D12 | **Overflow places.** Fields: name (1–80, unique per lot among live places, case-insensitive, `409 overflow_place.name_taken`), address (1–200), `maps_url` (optional), latitude and longitude (optional, both or neither, −90..90 / −180..180), capacity (1–10000) and active. `maps_url` must be `https`, at most 500 chars, with host `google.com`, `www.google.com`, `maps.google.com`, `maps.app.goo.gl` or `goo.gl`. Anything else is `422 {field: maps_url, rule: map_url}`. Answers carry a server-built `map_url`: `maps_url` when set, else `lots.MapURL(lat, lng, address)`. The inside count and passes arrive in slice 3. List: `GET /v1/admin/overflow-places?state=live\|retired&limit&cursor` (default `live`), ordered by `(created_at, public_id)` with the existing time+uuid keyset | Design §6.3 and §7.3. An https-only link with a host allow-list keeps a pasted link from being a script or phishing URL |
| D13 | **Migration 00014 backfill.** For every lot that has spaces, it creates `N1`..`N4` ("Nivel 1".."Nivel 4", sort 1..4), and blocks `A` and `B` ("Bloque A"/"Bloque B", sort 1/2) in each. Space `E{n}` (n = 1..280) goes to level `ceil(n/70)`, block `A` when `(n−1) mod 70 < 35`, else `B`. Any other code raises an exception naming it, and the migration rolls back. Then `block_id` becomes `NOT NULL` | Design §6.1 and U-14. Only E001–E280 exist in every environment. Failing loudly beats inventing a placement |
| D14 | **Seed.** `lots.Seed` creates the U-14 levels and blocks idempotently (`UpsertLevel`/`UpsertBlock`, `on conflict do nothing` + select). It inserts the missing `E001`..`E280` with their block (`on conflict (lot_id, code) do nothing`, so a retired or moved space stays as the admin left it), then `SyncLotCapacity`. `UpsertLotBySlug` no longer writes `capacity` on conflict. The insert still sets 280 for a new lot | The old seed reset capacity to 280 on every run and would wipe admin-added spaces |
| D15 | **The map UI.**<br>- A level switcher: web `role="tablist"`, as on Closures; mobile, a wrapped row of pressables with `accessibilityRole="tab"` and `accessibilityState.selected`, never a horizontal scroll. Each tab reads "Nivel 1 · E001–E070".<br>- One section per block, headed "Bloque A · E001–E035". The range is the first and last code in order.<br>- Every cell shows its code. An accessible space shows a corner access symbol.<br>- The grid stays hidden from assistive tech. A text summary per level ("Nivel 1 · 12 libres de 70") and the web `FreeSpacesList`, grouped by block for the selected level, carry the same facts.<br>- Mobile draws 7 columns. Web draws 7 columns below `md` and `repeat(auto-fill, minmax(3rem, 1fr))` above it.<br>- Codes use `tabular-nums`. Mobile uses `adjustsFontSizeToFit` with `numberOfLines={1}` and `minimumFontScale={0.6}`, so 10-character codes and font scale 1.3 never overflow.<br>- The selected level falls back to the first level when it disappears | Design §7.1. M2B-23 ("no zones") and M2B-49 (40-space preview) are superseded |
| D16 | **The mobile home preview** shows the first level (the driver's level arrives with slice 2) with the caption "Nivel 1 · E001–E070" and "Ver mapa completo". `PREVIEW_COUNT` and `spaces.previewCount` go | Design §7.1 |
| D17 | **Legend (slice 1):** free, occupied, out of service, accessible. The "reservado" entry and its token come with slice 2 | Task scope |
| D18 | **Simulator.**<br>- `defaultSpaces` and the `E%03d` loop go: `NewFleetSim` starts with no spaces.<br>- `Runner.RefreshSpaces(ctx)` re-reads `d.Spaces` and calls `FleetSim.UpdateSpaces(codes)` on the current session. New codes are added as free. Codes that are gone leave the free list and `known`. A car already parked in one finishes normally, and its `rejected lot.space_unknown` sensor reply is logged, not fatal.<br>- `cmd/simulator` calls `RefreshSpaces` every 30 s (`spacesRefreshEvery`) | Design developer call 12. `PublicSpaces` already reads live codes at each start, so only the mid-run refresh was missing |
| D19 | **Code patterns widen.** `devices/envelope.go` `spaceCodePattern`, openapi `SensorChanged.space_code` and contracts `SPACE_CODE_PATTERN` become `^[A-Z0-9-]{1,10}$` | Otherwise a sensor event for `S001` is a 422, which breaks the exit criterion |
| D20 | **Names.** Level name: 1–40 chars. Block name: 1–40. `sort`: 0–999. Validation answers `422 validation.failed` with `pattern`, `min`, `max`, `required`, `oneof` or `map_url`. `map_url` is the only new validation rule | Reuses existing rules |

## Decisions for the user

Each U-item is pending until the user answers. The recommendation comes first.

U1 approved by the user as recommended (2026-11-28); the plan itself approved the same day.

- **U1. Snapshot compatibility and the `reserved` field.** The client schemas are `strictObject`. After the API deploy, an old web bundle and the installed review APK fail to parse the new spaces payload, so their map stays on its loading state.
  - Recommended:
    - Deploy the web right after the API.
    - Rebuild the `preview` APK.
    - Add `reserved: false` to every space now (D1), so slice 2 changes values, not the shape, and does not break the clients a second time.
  - Alternative: leave `reserved` out now and accept a second client break in slice 2.
  - If declined, Tasks 1, 2 and 5 drop the field.

## Global Constraints

- **Skills.**
  - Go: `golang-patterns`, `golang-pro`, `C:\Users\benja\.claude\skills\go-testing\SKILL.md`.
  - SQL: `supabase-postgres-best-practices`.
  - Web: `accessibility`, `react-best-practices`, `next-best-practices`, `tailwind-css-patterns`, `composition-patterns`.
  - Mobile: `building-native-ui`, `uniwind`.
  - Every task: `superpowers:test-driven-development`. The repo docs win over any skill.
- **Contract first.**
  - Edit `apps/server/api/openapi.yaml`, run `npm run gen:contracts` and commit the generated `packages/contracts/src/openapi.d.ts`.
  - Errcodes: edit `errcodes.go` (`Code` constants and `All()`), then `gox go generate ./internal/domain/errcodes/` to refresh `packages/contracts/src/error-codes.ts`.
  - An operation published before Go serves it carries `x-mypark-pending: client-spaces-places`. The task that serves it removes the marker (`TestOpenAPI_NoPendingOperations` must pass at the end).
- **Copy.**
  - UI copy only via i18n: es-DO is the source, en the translation.
  - Every new error code needs `errors.<code>` and every new validation rule `validation.<rule>`, in **both** web and mobile locales (`check:i18n`).
  - Shared `spaces.*` keys stay in web/mobile parity. Admin keys (`admin.levels.*`, `admin.spaces.*`, `admin.places.*`, `nav.*`) are web-only.
  - es-DO copy: "Niveles y bloques", "Espacios", "Lugares alternos", "Nivel", "Bloque", "Retirado", "Retirar", "Accesible", "Abrir en mapas".
- **Styling.**
  - Tokens only (`check:tokens`). No new color token in this slice.
  - No horizontal page scroll at 360 px web or 360 dp mobile (`check:layout`). Mobile screens go through `ScreenScroll`.
- **Business time** comes from `clock.Clock` (`@now`), never SQL `now()`, except the `created_at` defaults.
- **Big integers** from the simulator stay raw text.
- **Go commands** run from `apps/server` with the `gox` helper and the test DB from the format model (`docker run -d --name mypark-pg-test -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:18`).
  - sqlc: `gox go tool sqlc generate -f internal/infrastructure/database/sqlc.yaml`.
- **Test scope (user rule).**
  - Each task runs only its new tests and the tests of the code it changes.
  - Full Go and JS suites run only in Task 16.
  - `expo install --check` drift is known and deferred to M5: report it, don't fix it.
- **Commits.**
  - Conventional Commits, scopes `server|contracts|web|mobile|simulator|docs`.
  - **No Co-Authored-By and no AI attribution of any kind**, even if a tool reminder asks for one.
  - One work-unit commit per task, about 400 hand-written lines at most (generated files don't count).
  - Never push or merge without the user's OK.
- **Deploy order** (Task 15 writes it down):
  1. Migrate job (00014).
  2. Worker (it reads `retired_at`).
  3. API.
  4. Simulator.
  5. Web, at once.
  6. Rebuild the APK.

  The migration is safe for the running old code:
  - It adds tables and columns, and the backfill fills `block_id` before `NOT NULL`.
  - Old reads ignore the new columns.
  - No row is retired until the new API serves retire.

  Before migrating, run `select code from spaces where code !~ '^E[0-9]{3}$' or substr(code, 2)::int > 280` on the target DB. It must return no row, or 00014 aborts (D13).

  Do not run the **old** seed after 00014: its `InsertSpace` has no `block_id` and its upsert resets capacity.
- **Opus review:** Task 3 (migration), Task 7 (retire rules, locks, capacity) and Task 5 (hub full-frame path).

## Review Focus

1. **Retire races a booking or a pay confirm.**
   - Input: an admin retires `E010` while a driver books the same window and the cap is exactly full.
   - Expected: one waits for the other, and the cap is never exceeded. Either the retire answers `409 space.retire_over_cap`, or the booking answers `409 reservation.capacity_reached`.
   - Test: Task 7 `TestRetireSpace_SerializesWithBooking`.
2. **Retiring an out-of-service space.**
   - Expected: effective capacity and the cap are unchanged (no double subtraction), and the retire is allowed even when the slots are at the cap.
   - Tests: Task 4 `TestCounts_IgnoreRetired`, Task 7 `TestRetireSpace_OutOfServiceKeepsCap`.
3. **A stale map after a layout change.**
   - Input: a client is connected when `S001` is created, then retired.
   - Expected: a full frame arrives with `S001` under its level and block, then a full frame without it. A delta for `S001` sent before the full frame is ignored, not a crash.
   - Tests: Task 5 `TestHub_LayoutChangedSendsFull`, `TestAdminStream_LayoutChangeFullFrame`; Task 2 `applyDelta keeps layout fields and ignores unknown codes`.
4. **Odd typed codes.**
   - Input: `s-01 `, `ÑA1`, `E001` again after retiring it, an 11-char code, and a code that differs only in case.
   - Expected: `s-01 ` is stored as `S-01`. `ÑA1` and the 11-char code are `422 pattern`. The reused `E001` is `409 space.code_taken`. The web field shows the server message.
   - Test: Task 7 `TestCreateSpace_Codes`.
5. **Narrow screens and long codes.**
   - Input: a 10-char code `ABCDEFGHIJ` and level names of 40 chars, at 360 dp with font scale 1.3 and at 360 px web.
   - Expected: no horizontal overflow, the code shrinks to fit, and the tabs wrap.
   - Tests: Task 13 `long codes and names fit 360 dp`, Task 12 `level tabs wrap at 360 px`.

---

## File Structure

```
apps/server/
├─ api/openapi.yaml                                                       # T1
├─ internal/domain/errcodes/errcodes.go                                   # T1
├─ internal/infrastructure/database/
│  ├─ migrations/00014_spaces_layout_places.sql                           # T3
│  ├─ layout_schema_test.go, admin_ops_schema_test.go (UpTo 12), grants_m5_test.go   # T3
│  ├─ queries/{lots.sql,availability.sql,gate.sql,ops.sql,reservations.sql,layout.sql,overflow.sql}, dbgen/  # T3–T8
├─ internal/features/lots/{seed.go,seed_test.go}                          # T3
├─ internal/features/lots/{layout.go,layout_http.go,layout_test.go}       # T6
├─ internal/features/lots/{spaces.go,spaces_rules.go,spaces_rules_test.go,admin_http.go}  # T4, T7
├─ internal/features/overflow/{admin.go,http.go,mapurl.go,mapurl_test.go} # T8
├─ internal/features/availability/{service.go,hub.go,hub_test.go,postgres/repo.go}  # T5
├─ internal/infrastructure/pubsub/{listener.go,listener_test.go}          # T5
├─ internal/features/devices/envelope.go                                  # T4
├─ internal/features/gate/sensor.go (no change; queries change)           # T4
├─ internal/features/audit/audit.go                                       # T6–T8
├─ internal/simulator/{car.go,car_test.go,runner.go,runner_test.go}, cmd/simulator/main.go  # T14
└─ cmd/api/{main.go,authz_matrix_test.go,admin_layout_test.go,admin_spaces_test.go,admin_overflow_test.go,
            lots_test.go,stream_test.go,admin_stream_test.go,scenario_spaces_test.go}       # T4–T8
packages/contracts/src/
├─ openapi.d.ts, error-codes.ts (generated)                               # T1
├─ m1/validation.ts (map_url)                                             # T1
├─ m2/{spaces.ts,live.ts,schemas.test.ts,live.test.ts}                    # T2
├─ spaces/{layout.ts,layout.test.ts}                                      # T2 (groupLayout)
├─ m4/admin.ts (adminSpace), spaces/admin.ts (levels, blocks, places), fixtures/{m2.ts,m4.ts,layout.ts}, index.ts  # T2
apps/web/src/
├─ lib/admin-bff/{allowlist.ts,allowlist.test.ts}                         # T1
├─ features/admin/{api.ts,api.test.ts,keys.ts}, live/{manager.ts,store.ts}  # T9
├─ components/shell/{nav-items.ts,Sidebar.test.tsx}                       # T9
├─ features/admin/levels/{LevelsPage.tsx,LevelDialogs.tsx,levels.test.tsx}, app/[locale]/(admin)/admin/settings/levels/page.tsx  # T9
├─ features/admin/spaces/{SpacesAdmin.tsx,SpaceDialogs.tsx,SpacesAdmin.test.tsx}  # T10
├─ features/admin/places/{PlacesPage.tsx,PlaceForm.tsx,places.test.tsx}, app/[locale]/(admin)/admin/settings/places/page.tsx  # T11
├─ features/lot/{LotLive.tsx,api.ts}, lib/api/server.ts, features/lot/components/{SpaceMap.tsx,SpaceCell.tsx,MapLegend.tsx,
│   LevelTabs.tsx,FreeSpacesList.tsx,SpacesSummary.tsx,SpaceMap.test.tsx}, features/admin/dashboard/Dashboard.tsx  # T12
└─ i18n/messages/{en,es-DO}.json                                          # T1, T9–T12
apps/mobile/src/
├─ features/lot/{map-layout.ts,map-layout.test.ts,LotMapScreen.tsx,LotLive.tsx,api.ts}, components/{SpaceMap.tsx,SpaceCell.tsx,
│   MapLegend.tsx,LevelTabs.tsx,MapPreviewCard.tsx,SpacesSummary.tsx}, *.test.tsx  # T13
└─ lib/i18n/locales/{en,es-DO}.json                                           # T1, T13
docs/{spec.md,architecture.md,client-changes-demo-script.md}, CLAUDE.md, docs/superpowers/specs/2026-11-15-m2-clients-availability-console-design.md  # T15
```

---

## Task 1: Contract: openapi, error codes, BFF allow-list and error copy

Design §6.1, §7.2, §7.3 and §8; D1, D6–D12, D19 and D20. About 400 lines of yaml, generated files excluded.

**Files:**
- Modify: `apps/server/api/openapi.yaml`, `apps/server/internal/domain/errcodes/errcodes.go`, `packages/contracts/src/m1/validation.ts`, `packages/contracts/src/{openapi.d.ts,error-codes.ts}` (generated), `packages/contracts/src/m4.types.test.ts`, `apps/web/src/lib/admin-bff/{allowlist.ts,allowlist.test.ts}`, web `i18n/messages/{en,es-DO}.json`, mobile `lib/i18n/locales/{en,es-DO}.json`

**Interfaces:**
- **Schemas** (all `additionalProperties: false`):
  - `SpaceState {code, state, kind, level, block, reserved}`. `kind` is `standard|accessible`, and `level`/`block` are codes.
  - `SpaceDelta {code, state}`.
  - `SpaceBlockRef {code, name}` and `SpaceLevelRef {code, name, blocks: SpaceBlockRef[]}`.
  - `LotSpaces {levels, spaces}`.
  - `SpacesEvent` is `oneOf`: `{full: true, levels, spaces: SpaceState[]}` and `{full: false, spaces: SpaceDelta[]}`.
  - `AdminSpace` gains `level: AdminLayoutRef`, `block: AdminLayoutRef` and `retired_at` (date-time, nullable). `AdminLayoutRef {id uuid, code, name}`.
  - `AdminBlock {id, code, name, sort, retired_at, live_spaces, first_code, last_code}`. The two codes are nullable when there are no live spaces.
  - `AdminLevel {id, code, name, sort, retired_at, live_spaces, blocks: AdminBlock[]}`.
  - `OverflowPlace {id, name, address, maps_url, latitude, longitude, map_url, capacity, active, created_at, updated_at, retired_at}`.
  - Requests:
    - `CreateLevelRequest {code, name, sort, reason}` and `UpdateLevelRequest {name, sort, reason}`;
    - `CreateBlockRequest {level_id, code, name, sort, reason}` and `UpdateBlockRequest {name, sort, reason}`;
    - `CreateSpaceRequest {code, block_id, kind, reason}` and `UpdateSpaceRequest {block_id, kind, reason}`;
    - `OverflowPlaceRequest {name, address, maps_url?, latitude?, longitude?, capacity, active, reason}`, used by both create and full-replacement PATCH.
  - `SensorChanged.space_code` pattern becomes `^[A-Z0-9-]{1,10}$`.
- **Operations** (all `x-mypark-pending: client-spaces-places` except the two existing reads; admin writes use `ratelimit.AdminWriteUser`):
  - `listAdminLevels GET /v1/admin/levels`;
  - `createAdminLevel POST /v1/admin/levels` (201), `updateAdminLevel PATCH /v1/admin/levels/{id}`, `retireAdminLevel POST /v1/admin/levels/{id}/retire`;
  - `createAdminBlock POST /v1/admin/blocks` (201), `updateAdminBlock PATCH /v1/admin/blocks/{id}`, `retireAdminBlock POST /v1/admin/blocks/{id}/retire`;
  - `createAdminSpace POST /v1/admin/spaces` (201), `updateAdminSpace PATCH /v1/admin/spaces/{code}`, `retireAdminSpace POST /v1/admin/spaces/{code}/retire`;
  - `listOverflowPlaces GET /v1/admin/overflow-places?state&limit&cursor`, `createOverflowPlace POST`, `updateOverflowPlace PATCH /{id}`, `retireOverflowPlace POST /{id}/retire`;
  - `listAdminSpaces` gains `level` (uuid), `block` (uuid) and `status` enum `+ retired`. Its description states D10.
- **Errcodes:**
  - `level.not_found`, `level.code_taken`, `level.not_empty`, `level.retired`;
  - `block.not_found`, `block.code_taken`, `block.not_empty`, `block.retired`;
  - `space.code_taken`, `space.occupied`, `space.retired`, `space.retire_over_cap`, `space.last_space`;
  - `layout.limit_reached`;
  - `overflow_place.not_found`, `overflow_place.name_taken`, `overflow_place.retired`.
  - Validation rule `map_url` goes into `VALIDATION_RULES`.
- **BFF** (`ADMIN_BFF_ENTRIES`):
  - `GET levels`, `POST levels`, `PATCH levels/:id`, `POST levels/:id/retire`;
  - `POST blocks`, `PATCH blocks/:id`, `POST blocks/:id/retire`;
  - `POST spaces`, `PATCH spaces/:code`, `POST spaces/:code/retire`;
  - `GET overflow-places {state: /^(live|retired)$/, ...PAGE}`, `POST overflow-places`, `PATCH overflow-places/:id`, `POST overflow-places/:id/retire`;
  - the `spaces` GET query adds `level: UUID`, `block: UUID` and `status: /^(free|occupied|out_of_service|retired)$/`.
  - `AdminEntry.method` already allows `PATCH`.

- [ ] **Step 1: Write the failing tests**

```ts
// allowlist.test.ts
test('layout and place routes are allow-listed')          // each new method+path matches; PATCH spaces/e001 (lowercase) → null
test('spaces list forwards level, block and status=retired') // level=<uuid> ok; level=N1 dropped; status=retired ok
// m4.types.test.ts
expectTypeOf<Schemas['SpaceState']>().toHaveProperty('block')
expectTypeOf<Schemas['AdminLevel']['blocks'][number]['first_code']>().toEqualTypeOf<string | null>()
expectTypeOf<NonNullable<paths['/v1/admin/spaces']['get']['parameters']['query']>['status']>()
  .toEqualTypeOf<'free' | 'occupied' | 'out_of_service' | 'retired' | undefined>()
```
```go
// errcodes_test.go: the existing All()/uniqueness test covers the new codes once they are listed in All().
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/lib/admin-bff && npm test -w packages/contracts` → FAIL.
- [ ] **Step 3: Implement.** Edit the yaml and run `npm run gen:contracts`. Add the errcodes and run go generate. Add `map_url`, then the allow-list entries. Add `errors.<code>` and `validation.map_url` to the four locale files. Suggested es-DO copy: `space.retire_over_cap` "No se puede retirar: las reservas de {slot_start} superarían el límite"; `space.occupied` "El espacio está ocupado"; `space.code_taken` "Ese código ya existe (también cuenta un espacio retirado)".
- [ ] **Step 4: Run** the step-2 command, plus `npm run check:i18n`, `npm run typecheck -w packages/contracts` and `gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'OpenAPI|Errcodes'` → PASS. The pending operations are not yet served, which is allowed. The changed schemas of served operations (`SpaceState`, `LotSpaces`, `SpacesEvent`, `AdminSpace`) are not checked against payloads, because `openapi_test.go` compares paths only. Go starts matching them in Task 5 (snapshot) and Task 7 (admin space).
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): publish the levels, blocks, spaces and overflow places contract"`. Ask the user for U1 before Task 2.

---

## Task 2: Contracts: zod schemas, U-14 fixtures, `groupLayout` and the live reducer

D1, D15; Review Focus 3. About 350 lines.

**Files:**
- Modify: `packages/contracts/src/m2/{spaces.ts,live.ts,schemas.test.ts,live.test.ts}`, `m4/admin.ts`, `fixtures/{m2.ts,m4.ts}`, `index.ts`
- Create: `packages/contracts/src/spaces/{admin.ts,layout.ts,layout.test.ts}`, `fixtures/layout.ts`
- Modify (compile fixes only): web and mobile tests that build `SpaceState` literals now use `spacesFixture` or the `space(code, state)` fixture helper

**Interfaces:**
- **`m2/spaces.ts`:**

```ts
export const SPACE_CODE_PATTERN = /^[A-Z0-9-]{1,10}$/;
export const spaceStateSchema  // strictObject {code, state, kind: enum(standard, accessible), level: string, block: string, reserved: boolean}
export const spaceDeltaSchema  // strictObject {code, state}
export const levelRefSchema    // strictObject {code, name, blocks: array(strictObject {code, name})}
export const lotSpacesSchema   // strictObject {levels: array(levelRefSchema), spaces: array(spaceStateSchema)}
export const spacesEventSchema // z.discriminatedUnion('full', [{full: literal(true), levels, spaces}, {full: literal(false), spaces: array(spaceDeltaSchema)}])
export type SpaceState, SpaceDelta, LevelRef, LotSpaces, SpacesEvent
```

- **`m2/live.ts`:**
  - `LiveState` gains `levels: LevelRef[] | null`.
  - The `snapshot` frame carries `levels?`.
  - `applyDelta` sets `{ ...space, state }` and ignores unknown codes.
  - A full frame sets `levels` and `spaces` together.
- **`spaces/layout.ts`:**

```ts
export type BlockView = { code: string; name: string; first: string; last: string; spaces: SpaceState[] };
export type LevelView = { code: string; name: string; first: string; last: string; blocks: BlockView[];
                          counts: { free: number; occupied: number; outOfService: number; total: number } };
/** Groups the snapshot in server order. A level or block with no spaces is dropped; a space whose level or block is not in `levels` is dropped. */
export function groupLayout(levels: readonly LevelRef[], spaces: readonly SpaceState[]): LevelView[];
```

- **`spaces/admin.ts`:** `adminLayoutRefSchema`, `adminBlockSchema`, `adminLevelSchema`, `overflowPlaceSchema` (strict, mirroring Task 1), plus `adminSpaceSchema` gains `level`, `block` and `retired_at`.
- **`fixtures/layout.ts`:**
  - `layoutLevelsFixture`: the U-14 levels.
  - `space(code: string, state: SpaceStatus, over?: Partial<SpaceState>): SpaceState`, which places `E{n}` by the U-14 rule.
  - `spacesFixture` keeps its 280 states, now in the U-14 layout.
  - `adminLevelsFixture`, `overflowPlacesFixture` (2 live, 1 retired).

- [ ] **Step 1: Write the failing tests**

```ts
test('SPACE_CODE_PATTERN accepts S001 and A-10, refuses e001 and 11 chars')
test('a full spaces event needs levels; a delta refuses level fields')
test('groupLayout groups U-14 into 4 levels of 2 blocks with ranges')   // level N2: first E071 last E140; block N2-A E071–E105
test('groupLayout counts per level and drops unknown level or block')
test('groupLayout keeps server order for staff-typed codes')             // S001 in a new block N1-C after A and B
test('applyDelta keeps layout fields and ignores unknown codes')         // E005 → occupied keeps level N1; delta for S999 changes nothing (same reference)
test('a full frame replaces levels and spaces')
```

- [ ] **Step 2: Run** `npm test -w packages/contracts` → FAIL.
- [ ] **Step 3: Implement** the schemas, the fixtures, `groupLayout` and the reducer change.
- [ ] **Step 4: Run** `npm test -w packages/contracts && npm run typecheck -w packages/contracts -w apps/web -w apps/mobile` → PASS. The web and mobile *component* behavior changes come in Tasks 12 and 13. This task only keeps them compiling.
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): add the space layout schemas, fixtures and grouping"`

---

## Task 3: Go: migration 00014, the U-14 backfill and the seed

**Opus review.** D7, D8, D13, D14. About 300 lines.

**Files:**
- Create: `internal/infrastructure/database/migrations/00014_spaces_layout_places.sql`, `internal/infrastructure/database/layout_schema_test.go`
- Modify: `admin_ops_schema_test.go` (`TestMigration_SensorStateBackfill` migrates with `UpTo(12)`, because its `A1..A3` codes would now abort 00014), `queries/lots.sql`, `dbgen/*`, `internal/features/lots/{seed.go,seed_test.go}`, `internal/testsupport/lot.go` (no API change), `migrate_test.go` (`TestSpaces_StatusCheckRejectsUnknown` inserts a space without `block_id`: add a level and a block first), grants test (`grants_m5_test.go`, new)

**Interfaces:**
- **Migration** (`-- +goose Up` only, runs as `mypark_migrator`):
  - `lot_levels(id identity pk, public_id uuid unique default uuidv7(), lot_id fk, code text check (code ~ '^[A-Z0-9-]{1,10}$'), name text check (char_length(name) between 1 and 40), sort int check (sort between 0 and 999), retired_at timestamptz, created_at timestamptz default now(), updated_at timestamptz not null default now(), unique (lot_id, code))`.
  - `lot_blocks(...)`: the same columns with `level_id fk` in place of `lot_id`, and `unique (level_id, code)`.
  - `spaces`:
    - add `block_id bigint references lot_blocks (id)` and `retired_at timestamptz`;
    - add the code check;
    - backfill (D13), with a `do $$` block that raises `'00014: space % does not fit the U-14 layout'`;
    - then `alter column block_id set not null`;
    - add the indexes `spaces_block_id_idx (block_id)` and `spaces_lot_live_idx on spaces (lot_id, code) where retired_at is null`.
  - `overflow_places(id, public_id, lot_id, name text check 1..80, address text check 1..200, maps_url text check (maps_url is null or char_length(maps_url) <= 500), latitude numeric(9,6), longitude numeric(9,6), check ((latitude is null) = (longitude is null)), capacity int check (capacity between 1 and 10000), active boolean not null default true, created_at, updated_at, retired_at)`, with `create unique index overflow_places_live_name_key on overflow_places (lot_id, lower(name)) where retired_at is null` and an index on `(lot_id, created_at, public_id)`.
  - `revoke delete, truncate on lot_levels, lot_blocks, overflow_places from mypark_app`. Spaces are never deleted either: `revoke delete, truncate on spaces from mypark_app`, after checking with `grep -rn "delete from spaces"` that nothing uses it.
- **Queries** (`lots.sql`):
  - `UpsertLevel :one (lot_id, code, name, sort) → id` and `UpsertBlock :one (level_id, code, name, sort) → id`: both `insert … on conflict do nothing`, then select by key, as a CTE `with ins as (…) select id from ins union all select id from … where …`.
  - `InsertSpace :exec (lot_id, code, block_id)` with `on conflict (lot_id, code) do nothing`.
  - `SyncLotCapacity :one (lot_id, now) → capacity int`.
  - `UpsertLotBySlug` drops `capacity = excluded.capacity` from the `do update` branch and from the `updated_at` comparison.
- **Seed:** `lots.Seed(ctx, q) (int64, error)` keeps its signature. It adds `seedLayout = []seedLevel{{"N1","Nivel 1",1},…}` and `blockFor(n int) (level, block string)`, the same U-14 rule as the migration.

- [ ] **Step 1: Write the failing tests**

```go
func TestMigration_LayoutBackfill(t *testing.T)      // UpTo(13), insert lot + E001..E280 (E010 out_of_service), Up: 4 levels, 8 blocks; E035→N1/A, E036→N1/B, E071→N2/A, E280→N4/B; block_id not null; E010 status unchanged
func TestMigration_LayoutBackfillRefusesOddCode(t *testing.T) // UpTo(13), insert E001 and X1, Up fails naming X1; version stays 13
func TestLayout_Constraints(t *testing.T)            // lower-case code → check violation; duplicate (lot, code) level → 23505; place lat without lng → 23514; second live place "Norte"/"norte" → 23505; retired one allows the name again
func TestGrants_LayoutNoDelete(t *testing.T)         // as mypark_app: delete from lot_levels / lot_blocks / overflow_places / spaces → 42501
func TestSeed_CreatesLayout(t *testing.T)            // seed_test: 4 levels, 8 blocks, 280 spaces in place, capacity 280
func TestSeed_KeepsAdminChanges(t *testing.T)        // after seed: insert S001 in N1/A and retire E002 by SQL, SyncLotCapacity; seed again → capacity 280 (280−1+1), E002 still retired, S001 still there
```

- [ ] **Step 2: Run** `gox go test ./internal/infrastructure/database/ ./internal/features/lots/ -run 'Migration|Layout|Grants|Seed'` → FAIL.
- [ ] **Step 3: Implement** the migration, the queries, sqlc and the seed.
- [ ] **Step 4: Run** the step-2 command plus `gox go test ./internal/infrastructure/database/... ./internal/testsupport/...` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add levels, blocks, retired spaces and overflow places with the U-14 backfill"`

---

## Task 4: Go: retired spaces leave every count, plus the wider sensor code

D3, D19; Review Focus 2. About 150 lines.

**Files:**
- Modify: `queries/{availability.sql,gate.sql,ops.sql,reservations.sql,lots.sql}`, `dbgen/*`, `internal/features/devices/envelope.go`, `internal/features/lots/spaces.go` (`SetSpaceService` refuses retired), `internal/features/gate/postgres/repo_test.go`, `cmd/api/{device_events_test.go,admin_spaces_test.go}`

**Interfaces:**
- **Queries.** Add `and retired_at is null` (alias `s.` where joined) to `GetLotSnapshot`, `CountOutOfService`, `GetLotForReservation`, `LockLotForBooking`, `CountSensorOccupied`, `UpdateSpaceFromSensor` and `SpaceExists`. `GetSpaceForUpdate` also selects `retired_at`.
- **Sensor code.** `devices.spaceCodePattern = ^[A-Z0-9-]{1,10}$`.
- **Toggle.** `SetSpaceService` answers `apperr.Conflict(errcodes.SpaceRetired)` for a retired row, before any write.

- [ ] **Step 1: Write the failing tests**

```go
func TestCounts_IgnoreRetired(t *testing.T)            // gate/postgres or availability repo: retire E002 (out_of_service) and E003 (free) by SQL + SyncLotCapacity → snapshot capacity 278, out_of_service 0, effective 278
func TestSensor_RetiredSpaceIsUnknown(t *testing.T)    // cmd/api device event for retired E003 → rejected lot.space_unknown, row unchanged
func TestSensor_AcceptsStaffCode(t *testing.T)         // a space S001 inserted by SQL in N1/A; sensor occupied → ack, status occupied
func TestAdminSpaces_ToggleRetired(t *testing.T)       // POST /v1/admin/spaces/E003/out-of-service on a retired space → 409 space.retired
```

- [ ] **Step 2: Run** `gox go test ./internal/features/gate/... ./internal/features/availability/... ./cmd/api/ -run 'Retired|StaffCode|Counts|DeviceEvents'` → FAIL.
- [ ] **Step 3: Implement** the query filters, run sqlc, then the pattern and the toggle guard.
- [ ] **Step 4: Run** the step-2 command plus `gox go test ./internal/features/ops/... ./internal/features/reservations/... ./internal/features/devices/... -run 'Snapshot|Reconcile|Create|Quote|Envelope'` → PASS.
- [ ] **Step 5: Commit** `git commit -m "fix(server): leave retired spaces out of capacity, sensor and booking counts"`

---

## Task 5: Go: the layout in the spaces snapshot and full frames on layout change

**Opus review.** D1, D2; Review Focus 3. About 300 lines.

**Files:**
- Modify: `queries/availability.sql` (`ListSpaceStates` replaced by `ListSpaceLayout` and `ListLiveLevelsBlocks`), `dbgen/*`, `internal/features/availability/{service.go,hub.go,hub_test.go,stream.go,http.go,postgres/repo.go,export_test.go}`, `internal/infrastructure/pubsub/{listener.go,listener_test.go}`, `cmd/api/{lots_test.go,stream_test.go,admin_stream_test.go}`, `openapi.yaml` (public spaces description: "ordered by level, block, code")

**Interfaces:**

```go
type SpaceState struct {           // full-frame item
    Code, State, Kind, Level, Block string `json:"..."` // code,state,kind,level,block
    Reserved bool `json:"reserved"`  // always false in slice 1 (U1)
}
type SpaceDelta struct{ Code, State string }            // json code,state
type BlockRef struct{ Code, Name string }
type LevelRef struct{ Code, Name string; Blocks []BlockRef }
type Layout struct{ Levels []LevelRef; Spaces []SpaceState }
// Repo.Spaces(ctx, lotID) (Layout, error)   replaces ([]SpaceState, error)
// Service.Spaces(ctx, lotID) (Layout, error)
type SpacesMsg struct {
    Layout *Layout      // set on a full frame
    Deltas []SpaceDelta // set on a delta
}
// MarshalJSON writes {"full":true,"levels":[…],"spaces":[SpaceState…]} or {"full":false,"spaces":[SpaceDelta…]} (D1).
func (m SpacesMsg) MarshalJSON() ([]byte, error)
func (h *Hub) LayoutChanged(lotID int64)   // drain every withSpaces subscriber of the lot, needFull = true, startFetch (Resync for one lot)
```
- **Listener.** It listens on `space_layout_changed` (payload `lot_id`) and dispatches to `Handlers.LayoutChanged func(lotID int64)`, which is nil-safe like `AlertChanged`.
- **Notify.** `NotifyLayoutChanged :exec` (`select pg_notify('space_layout_changed', @payload::text)`) lives in `lots.sql`. Tasks 6 and 7 call it.

- [ ] **Step 1: Write the failing tests**

```go
func TestHub_LayoutChangedSendsFull(t *testing.T)        // subscriber with spaces gets a full frame after LayoutChanged; one without spaces gets nothing
func TestHub_DeltaShapeUnchanged(t *testing.T)           // SpaceChanged → JSON {"full":false,"spaces":[{"code":"E010","state":"occupied"}]}
func TestParseLayoutChanged(t *testing.T)                // "7" ok; "", "x", "7:1" dropped
func TestLotSpaces_Layout(t *testing.T)                  // cmd/api GET /v1/lots/{id}/spaces: 4 levels × 2 blocks; spaces[0] = {E001, free, standard, N1, A, false}; a retired space and an empty block are absent
func TestAdminStream_LayoutChangeFullFrame(t *testing.T) // insert S001 by SQL + NotifyLayoutChanged → a full spaces frame containing S001 with level N1
```

- [ ] **Step 2: Run** `gox go test ./internal/features/availability/... ./internal/infrastructure/pubsub/... ./cmd/api/ -run 'Hub|Layout|LotSpaces|Stream'` → FAIL.
- [ ] **Step 3: Implement** the queries, the repo, the hub, the listener and the `cmd/api` wiring of `LayoutChanged`.
- [ ] **Step 4: Run** the step-2 command, plus `gox go test -race ./internal/features/availability/... ./cmd/api/ -run 'Stream|AdminStream|OpenAPI'` → PASS. Update the 280-space assertions in `admin_stream_test.go` to the new frame type.
- [ ] **Step 5: Commit** `git commit -m "feat(server): send the level and block layout with the spaces snapshot"`

---

## Task 6: Go: levels and blocks admin

D7–D9, D11, D20. About 380 lines.

**Files:**
- Create: `internal/features/lots/{layout.go,layout_http.go}`, `queries/layout.sql`, `cmd/api/admin_layout_test.go`
- Modify: `internal/features/audit/audit.go`, `cmd/api/{main.go,authz_matrix_test.go}`, `openapi.yaml` (remove `x-mypark-pending` from the 7 level and block operations), `dbgen/*`

**Interfaces:**

```go
type AdminBlock struct { ID uuid.UUID; Code, Name string; Sort int; RetiredAt *time.Time; LiveSpaces int; FirstCode, LastCode *string } // json per Task 1
type AdminLevel struct { ID uuid.UUID; Code, Name string; Sort int; RetiredAt *time.Time; LiveSpaces int; Blocks []AdminBlock }
type LevelInput struct { Code, Name string; Sort int; Reason string }   // Code ignored on update
type BlockInput struct { LevelID uuid.UUID; Code, Name string; Sort int; Reason string }
func (a *Admin) ListLevels(ctx, p authz.Principal) ([]AdminLevel, error)
func (a *Admin) CreateLevel(ctx, p, in LevelInput) (AdminLevel, error)
func (a *Admin) UpdateLevel(ctx, p, id uuid.UUID, in LevelInput) (AdminLevel, error)
func (a *Admin) RetireLevel(ctx, p, id uuid.UUID, reason string) (AdminLevel, error)
func (a *Admin) CreateBlock(ctx, p, in BlockInput) (AdminBlock, error)
func (a *Admin) UpdateBlock(ctx, p, id uuid.UUID, in BlockInput) (AdminBlock, error)
func (a *Admin) RetireBlock(ctx, p, id uuid.UUID, reason string) (AdminBlock, error)
func normalizeCode(raw string) (string, error)   // trim + ToUpper, then ^[A-Z0-9-]{1,10}$ → keyset-style FieldError("code","pattern",…)
```

- **Rules.**
  - Writes use the D5 lock order: `LockLotForClosure` → `LockLotOccupancy` → the level row → the block rows.
  - A 23505 on the unique key maps to `*.code_taken`.
  - Create or update under a retired level or block is `409 level.retired` / `block.retired`.
  - The bounds are D9.
  - A name or sort change calls `NotifyLayoutChanged`. A retire calls it too.
- **Audit constants:** `LevelCreated…BlockRetired` (`level.created`, …), with `EntityType` `level` / `block` and `EntityID` = the code (`N1`, `N1/A` for blocks).
- **HTTP:** the routes from Task 1, with `router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}` on writes and strict JSON decode as in `admin_http.go`.

- [ ] **Step 1: Write the failing tests**

```go
func TestAdminLevels_List(t *testing.T)            // seeded: N1..N4, each A,B; N1/A live_spaces 35, first E001 last E035; driver → 403
func TestAdminLevels_CreateEditRetire(t *testing.T) // create N5 "Sótano" sort 0 (code "n5 " → N5) → 201 + audit level.created with reason; PATCH name → audit level.updated; same PATCH again → 200, no new audit row; retire → retired_at set, its empty blocks retired, audit metadata lists blocks
func TestAdminLevels_Refusals(t *testing.T)        // create N1 → 409 level.code_taken; retire N1 (live spaces) → 409 level.not_empty; 21st level → 409 layout.limit_reached; bad code "N_1" → 422 code pattern; empty reason → 422
func TestAdminBlocks_CreateEditRetire(t *testing.T) // POST blocks {level_id: N1, code C} → 201; under a retired level → 409 level.retired; duplicate C in N1 → 409 block.code_taken; C in N2 → ok; retire N1/A → 409 block.not_empty
func TestAdminLayout_NotifiesLayout(t *testing.T)  // a subscriber to the admin stream receives a full spaces frame after a block rename
// authz_matrix_test.go: the 7 new routes are admin-only and rate-limited on writes
```

- [ ] **Step 2: Run** `gox go test ./cmd/api/ -run 'AdminLevels|AdminBlocks|AdminLayout|AuthzMatrix|OpenAPI'` → FAIL.
- [ ] **Step 3: Implement** the queries, the service and the handler, and register the handler next to `lots.NewAdminHandler` in `cmd/api/main.go`.
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add admin levels and blocks with audited create, edit and retire"`

---

## Task 7: Go: create, edit and retire spaces, plus the exit-criterion scenario

**Opus review.** D4–D7, D10, D11; Review Focus 1, 2 and 4. About 400 lines.

**Files:**
- Create: `internal/domain/capacity/{capacity.go,capacity_test.go}` (`Cap` moved from `reservations/domain.go`; `reservations.Cap` keeps its signature and calls it), `internal/features/lots/{spaces_rules.go,spaces_rules_test.go}`, `cmd/api/scenario_spaces_test.go`
- Modify: `internal/features/lots/{spaces.go,admin_http.go}`, `queries/{lots.sql,reservations.sql}` (`FirstSlotOverCap`), `dbgen/*`, `audit/audit.go`, `cmd/api/{admin_spaces_test.go,authz_matrix_test.go}`, `openapi.yaml` (remove pending from the 3 space operations)

**Interfaces:**

```go
// spaces_rules.go (pure)
type SlotLoad struct{ Start time.Time; Held int }
// RetireCap returns the first slot whose held exceeds newCap when the retire lowers the cap; ok=false means allowed.
func RetireCap(pct, capacity, outOfService int, wasOutOfService bool, loads []SlotLoad) (first SlotLoad, newCap int, blocked bool)
// spaces.go
type SpaceInput struct{ Code string; BlockID uuid.UUID; Kind, Reason string }    // Code ignored on update
func (a *Admin) CreateSpace(ctx, p authz.Principal, in SpaceInput) (AdminSpace, error)
func (a *Admin) UpdateSpace(ctx, p authz.Principal, code string, in SpaceInput) (AdminSpace, error)
func (a *Admin) RetireSpace(ctx, p authz.Principal, code, reason string) (AdminSpace, error)
// SpaceFilter gains Level, Block uuid.NullUUID; Status accepts "retired" (D10)
```

- **`FirstSlotOverCap`.** `select slot_start, held from reservation_slot_loads where lot_id = @lot_id and slot_start >= @from and held > @cap order by slot_start limit 1`. `RetireSpace` calls it with `newCap`, where `from = now` truncated to 5 minutes UTC. `RetireCap` stays pure and is unit-tested on its own; the service uses the same comparison.
- **`AdminSpace`** gains `Level, Block LayoutRef` (`{ID, Code, Name}`) and `RetiredAt *time.Time`. `ListAdminSpaces` joins blocks and levels.
- **Create.** A new space starts `free`, `kind` defaults to `standard`, and the block must be live. Then come `SyncLotCapacity`, `BumpOccupancy(0)`, `NotifyLotChanged` and `NotifyLayoutChanged`.
- **Edit** (block, kind) on a retired space is `409 space.retired`. A block change notifies the layout. A kind change also notifies it, because the snapshot carries `kind`.
- **Retire** follows D6. The audit row's `after` holds `{retired: true, capacity: new}`.

- [ ] **Step 1: Write the failing tests**

```go
func TestRetireCap(t *testing.T)                      // table: pct 30, capacity 280, oos 0, loads [{t0,84}] → newCap 83 blocked at t0; loads [{t0,83}] → allowed; wasOOS true, oos 3 → cap unchanged → allowed even at 84; pct 0 → allowed
func TestCreateSpace_Codes(t *testing.T)              // "s-01 " → S-01 201; "ÑA1" → 422 code pattern; 11 chars → 422; E001 → 409 space.code_taken; retire S-01 then create S-01 → 409 space.code_taken; block retired → 409 block.retired; unknown block → 404 block.not_found
func TestCreateSpace_Capacity(t *testing.T)           // capacity 281 in GET /v1/admin/lot and in the availability snapshot; occupancy version bumped; audit space.created with reason
func TestUpdateSpace(t *testing.T)                    // move E001 to N1/B, kind accessible → 200, audit before/after block codes; same body → 200 no audit; retired → 409 space.retired
func TestRetireSpace_Refusals(t *testing.T)           // occupied (status) → 409 space.occupied; sensor_state occupied while out_of_service → 409 space.occupied; already retired → 409 space.retired; last live space (fresh lot with one space) → 409 space.last_space
func TestRetireSpace_OverCap(t *testing.T)            // fill a future window to cap 84 via slot loads; retire E100 → 409 space.retire_over_cap with details slot_start and cap 83; nothing changed
func TestRetireSpace_OutOfServiceKeepsCap(t *testing.T) // E278 out of service, slots at 84 → retire allowed; effective capacity unchanged (277)
func TestRetireSpace_SerializesWithBooking(t *testing.T) // slots at cap−1: a retire and a booking for the same window run concurrently (barrier); exactly one of {retire 409 over_cap, booking 409 capacity_reached} or both succeed with held ≤ new cap; never held > cap
func TestAdminSpaces_FiltersLayout(t *testing.T)      // level=<N2 id> → only E071..; block filter; status=retired lists retired only; default excludes retired; rows carry level/block/retired_at
func TestScenario_StaffSpaceLifecycle(t *testing.T)   // exit criterion: POST blocks N1/C, POST spaces S001 in it, GET /v1/lots/{id}/spaces shows S001 with level N1 block C, sensor occupied ack, sensor free, retire S001 → public list without S001 and without block C; admin list status=retired shows S001; audit has space.created and space.retired; GET levels shows N1/C live_spaces 0
```

- [ ] **Step 2: Run** `gox go test ./internal/features/lots/ ./cmd/api/ -run 'RetireCap|CreateSpace|UpdateSpace|RetireSpace|AdminSpaces|Scenario_StaffSpace|AuthzMatrix|OpenAPI'` → FAIL.
- [ ] **Step 3: Implement** the rules, the queries, the service and the handlers (`POST /v1/admin/spaces`, `PATCH /v1/admin/spaces/{code}`, `POST /v1/admin/spaces/{code}/retire`).
- [ ] **Step 4: Run** the step-2 command with `-race` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): create, edit and retire spaces with capacity kept in sync"`

---

## Task 8: Go: overflow places admin

D11, D12. About 350 lines.

**Files:**
- Create: `internal/features/overflow/{admin.go,http.go,mapurl.go,mapurl_test.go}`, `queries/overflow.sql`, `cmd/api/admin_overflow_test.go`
- Modify: `audit/audit.go`, `cmd/api/{main.go,authz_matrix_test.go}`, `openapi.yaml` (remove the last pending markers), `dbgen/*`

**Interfaces:**

```go
type Place struct { ID uuid.UUID; Name, Address string; MapsURL *string; Latitude, Longitude *float64; MapURL string;
                    Capacity int; Active bool; CreatedAt, UpdatedAt time.Time; RetiredAt *time.Time }
type PlaceInput struct { Name, Address string; MapsURL *string; Latitude, Longitude *float64; Capacity int; Active bool; Reason string }
type Filter struct { State, Cursor string; Limit int }    // State "" | "live" | "retired"
func NewAdmin(tx database.TxRunnerPort, pool *pgxpool.Pool, rec audit.Recorder, clk clock.Clock) *Admin
func (a *Admin) List(ctx, p authz.Principal, f Filter) ([]Place, string, error)
func (a *Admin) Create(ctx, p, in PlaceInput) (Place, error)
func (a *Admin) Update(ctx, p, id uuid.UUID, in PlaceInput) (Place, error)   // full replacement; no change → no audit
func (a *Admin) Retire(ctx, p, id uuid.UUID, reason string) (Place, error)
func ValidMapsURL(raw string) bool    // D12 host allow-list, https only, ≤ 500
```

- **Map link.** `MapURL` is built with `lots.MapURL`.
- **Errors.**
  - 23505 on `overflow_places_live_name_key` → `409 overflow_place.name_taken`.
  - Update or retire of a retired place → `409 overflow_place.retired`.
  - Unknown id → `404 overflow_place.not_found`.
- **Audit:** `overflow_place.created|updated|retired`, `EntityType` `overflow_place`, `EntityID` = the public id. Name, address and coordinates are not personal data and may go in before/after.

- [ ] **Step 1: Write the failing tests**

```go
func TestValidMapsURL(t *testing.T)            // https://maps.app.goo.gl/abc ok; https://www.google.com/maps/place/x ok; http://… no; javascript:… no; https://evil.com/maps no; https://google.com.evil.com no; 501 chars no
func TestAdminOverflow_CRUD(t *testing.T)      // create "Parqueo Norte" with coords only → map_url from coordinates; with maps_url → map_url = maps_url; PATCH active false → audit updated; retire → retired_at; list default excludes it, state=retired shows it; paging limit=1 walks 2 pages
func TestAdminOverflow_Refusals(t *testing.T)  // lat without lng → 422 longitude required; capacity 0 → 422 min; maps_url ftp → 422 map_url; duplicate live name (case-insensitive) → 409 name_taken; PATCH retired → 409 retired; unknown id → 404; driver → 403
```

- [ ] **Step 2: Run** `gox go test ./internal/features/overflow/ ./cmd/api/ -run 'MapsURL|AdminOverflow|AuthzMatrix|OpenAPI'` → FAIL.
- [ ] **Step 3: Implement** and register in `cmd/api/main.go`.
- [ ] **Step 4: Run** the step-2 command plus `gox go test ./cmd/api/ -run 'NoPendingOperations'` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add audited admin overflow places with a safe map link"`

---

## Task 9: Web admin: API, live store, navigation and "Niveles y bloques"

D2, D8, D9. About 380 lines.

**Files:**
- Modify: `features/admin/{api.ts,api.test.ts,keys.ts}`, `features/admin/live/{manager.ts,store.ts,manager.test.ts}`, `components/shell/{nav-items.ts,Sidebar.test.tsx}`, `i18n/messages/{en,es-DO}.json`
- Create: `features/admin/levels/{LevelsPage.tsx,LevelDialogs.tsx,levels.test.tsx}`, `app/[locale]/(admin)/admin/settings/levels/page.tsx`

**Interfaces:**
- **`api.ts`:**
  - `listLevels(signal?) → AdminLevel[]`;
  - `createLevel(body)`, `updateLevel(id, body)`, `retireLevel(id, reason)`;
  - `createBlock(body)`, `updateBlock(id, body)`, `retireBlock(id, reason)`;
  - `createSpace(body)`, `updateSpace(code, body)`, `retireSpace(code, reason)`;
  - `listPlaces({state, cursor, limit, signal})`, `createPlace(body)`, `updatePlace(id, body)`, `retirePlace(id, reason)`;
  - `SpaceFilters` gains `level?: string; block?: string` and `status` includes `'retired'`.
- **`keys.ts`:** `adminKeys.levels`, `placesAll` and `places(filters)`.
- **Live store.**
  - `store.levels: LevelRef[]` is set by full frames.
  - A delta merges `{...current.get(code), state}` and skips unknown codes.
  - `useAdminLive().layout` = `groupLayout(levels, [...spaces.values()])`, memoized.
- **Nav.** Under `settings`, add `settingsLevels` (`/admin/settings/levels`, "Niveles y bloques") after `settingsLot`, and `settingsPlaces` (`/admin/settings/places`, "Lugares alternos") after `settingsSpaces`.
- **`LevelsPage`.**
  - One section per level (heading "Nivel 1 · N1", live spaces, Edit and Retire actions), with a small table of its blocks (code, name, range `first_code–last_code` or "Sin espacios", live spaces, actions).
  - Retired levels and blocks stay listed, muted, with "Retirado" and no actions. A "Mostrar retirados" checkbox hides them by default.
  - Buttons "Nuevo nivel" and "Nuevo bloque" (inside each level).
  - Dialogs: `LevelDialog` and `BlockDialog` (code on create only, name, sort, reason), plus `ReasonDialog` for retire with the consequence "Solo se puede retirar si no tiene espacios activos".
  - Server field errors map onto the fields. A 409 shows `errors.<code>`.

- [ ] **Step 1: Write the failing tests**

```ts
test('levels page shows each level with its blocks and ranges')            // adminLevelsFixture: "Bloque A", "E001–E035"
test('creating a block sends level_id, upper-cases nothing client-side and refreshes')  // POST body {level_id, code:'c', …}; server returns C
test('a 409 level.not_empty shows the error in the retire dialog')
test('retired levels are hidden until "Mostrar retirados"')
test('sidebar lists Niveles y bloques and Lugares alternos under Configuración')
// manager.test.ts
test('a delta keeps level and block and ignores unknown codes')
test('a full frame replaces levels')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/levels src/features/admin/live src/features/admin/api.test.ts src/components/shell` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command and `npm run check:i18n && npm run typecheck -w apps/web` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the levels and blocks admin page and the layout-aware admin stream"`

---

## Task 10: Web admin: Espacios create, edit, retire and layout filters

D6, D7, D10; Review Focus 4. About 350 lines.

**Files:**
- Modify: `features/admin/spaces/{SpacesAdmin.tsx,SpacesAdmin.test.tsx}`, `i18n/messages/{en,es-DO}.json`
- Create: `features/admin/spaces/SpaceDialogs.tsx`

**Interfaces:**
- **Columns:** code (row header), level ("Nivel 1"), block ("Bloque A"), kind ("Accesible" / "Estándar"), status (`AdminStatusPill`, "Retirado" when `retired_at`), sensor.
- **Filters** (`FilterBar`, kept in the URL): `q`, `status` (+ "Retirado"), `level` and `block`. Both are selects from `listLevels()` with live entries only. Choosing a level narrows the block options and clears a block of another level.
- **Toolbar:** a "Nuevo espacio" button.
- **Row actions** (none on retired rows):
  - service toggle (existing);
  - "Editar" (`SpaceDialog`: block select, kind radio, reason);
  - "Retirar" (`ReasonDialog`, `tone: 'danger'`). Its consequence: "Se oculta del mapa y queda en el historial. El código no se puede reutilizar."
- **`SpaceDialog` create:** code (hint "Letras mayúsculas, números y guiones, hasta 10"; typed lowercase is shown upper-cased on blur), block, kind, reason.
- **Errors.** A `409 space.retire_over_cap` renders `errors.space.retire_over_cap` with `slot_start` formatted in the lot time zone.
- **Map.** `SpaceMap` receives `layout` from `useAdminLive().layout` (Task 12 changes `SpaceMap` props). Until Task 12 lands, pass the same props the component takes at that point.

- [ ] **Step 1: Write the failing tests**

```ts
test('the table shows level, block and kind columns')
test('create sends code, block_id, kind and reason, then refreshes the list')
test('edit is not offered for a retired row; Retirado pill shows')
test('retire shows the over-cap error with the slot time')
test('the block filter options follow the chosen level')
test('status=retired filter is sent and kept in the URL')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/spaces` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): create, edit and retire spaces from the Espacios page"`

---

## Task 11: Web admin: "Lugares alternos"

D12. About 300 lines.

**Files:**
- Create: `features/admin/places/{PlacesPage.tsx,PlaceForm.tsx,places.test.tsx}`, `app/[locale]/(admin)/admin/settings/places/page.tsx`
- Modify: `i18n/messages/{en,es-DO}.json`

**Interfaces:**
- **Table.** `DataTable` with `usePagedList({listId: 'places', baseKey: adminKeys.places({state}), fetchPage})`. Columns: name (row header), address, capacity, active ("Activo"/"Inactivo"), an "Abrir en mapas" link (`map_url`, `target="_blank" rel="noopener noreferrer"`).
- **State tabs:** "Activos" / "Retirados". Changing the tab resets paging.
- **`PlaceForm` dialog** (create and edit): name, address, maps link, latitude, longitude, capacity, active, reason. Client checks mirror D12 (zod in the form; https and allowed host). The server answer wins.
- **Actions:** Edit, Retire (`ReasonDialog`).
- The inside count is not shown until slice 3.

- [ ] **Step 1: Write the failing tests**

```ts
test('lists live places with an Abrir en mapas link that opens safely')    // rel noopener noreferrer
test('the form refuses an http or foreign maps link before sending')
test('a 409 name_taken shows on the name field')
test('retired tab lists retired places without actions')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/places` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `npm run check:i18n && npm run lint -w apps/web` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the overflow places admin page"`

---

## Task 12: Web map: levels, blocks and visible codes (driver, dashboard, Espacios)

D15, D17; Review Focus 3 and 5. About 380 lines.

**Files:**
- Modify: `features/lot/components/{SpaceMap.tsx,SpaceCell.tsx,MapLegend.tsx,FreeSpacesList.tsx,SpacesSummary.tsx,SpaceMap.test.tsx,components.test.tsx}`, `features/lot/{LotLive.tsx,LotLive.test.tsx,api.ts}`, `lib/api/server.ts`, `features/admin/dashboard/Dashboard.tsx`, `features/admin/spaces/SpacesAdmin.tsx`, web `i18n/messages/{en,es-DO}.json` and mobile `lib/i18n/locales/{en,es-DO}.json` (the new shared `spaces.levelTab`, `spaces.blockHeading`, `spaces.levelSummary`, `spaces.legend.accessible` go to both apps here, so `check:i18n` parity holds)
- Create: `features/lot/components/LevelTabs.tsx`

**Interfaces:**
- **`SpaceMap`.** `SpaceMap({ layout, ready, zoom, initialLevel }: { layout: LevelView[] | null; ready: boolean; zoom: ZoomLevel; initialLevel?: string })`. It owns the selected level state and falls back to `layout[0]`. The skeleton shows 70 cells in 2 sections when `layout` is null.
- **`LevelTabs`.** `LevelTabs({ levels, selected, onSelect, controls })` is a `role="tablist"` with arrow-key roving focus (as on Closures). Each tab is labelled `spaces.levelTab` "{name} · {first}–{last}". Tabs wrap (`flex-wrap`).
- **`SpaceCell`.** `SpaceCell({ space }: { space: SpaceState })` shows the code (`text-[0.65rem] tabular-nums truncate`, with `title={code}`) and an accessible corner glyph when `kind === 'accessible'`. The state shapes stay as they are.
- **Block section heading:** `spaces.blockHeading` "{name} · {first}–{last}".
- **`MapLegend`** adds "Accesible".
- **`SpacesSummary`** for the selected level: `spaces.levelSummary` "{level}: {free} libres de {total}". **`FreeSpacesList`** groups by block for the selected level.
- **Data flow.** `LotLive` and the server fetch keep `levels` from the snapshot and the live state, and pass `groupLayout(levels, spaces)`. The Dashboard and `SpacesAdmin` use `useAdminLive().layout`.

- [ ] **Step 1: Write the failing tests**

```ts
test('the map shows level tabs with ranges and the first level selected')    // "Nivel 1 · E001–E070"
test('switching level shows that level’s blocks and codes')                 // click Nivel 2 → "Bloque A · E071–E105", cell E071 visible text
test('arrow keys move between level tabs')
test('an accessible space shows the access mark and the legend lists Accesible')
test('a selected level that disappears falls back to the first')
test('a staff code S001 in block C renders under Nivel 1')
test('level tabs wrap at 360 px')                                           // mockViewport(360): no element wider than the viewport (scrollWidth check on the region)
test('the free list groups by block for the selected level')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/lot src/features/admin/dashboard src/features/admin/spaces` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `npm run check:tokens && npm run typecheck -w apps/web` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): show levels, blocks and space codes on the lot map"`

---

## Task 13: Mobile map: levels, blocks, codes and the home preview

D15–D17; Review Focus 5. About 350 lines.

**Files:**
- Modify: `features/lot/{map-layout.ts,map-layout.test.ts,LotMapScreen.tsx,LotMapScreen.test.tsx,LotLive.tsx,LotLive.test.tsx,lot.layout.test.tsx,api.ts,useLotData.ts}`, `components/{SpaceMap.tsx,SpaceCell.tsx,MapLegend.tsx,MapPreviewCard.tsx,SpacesSummary.tsx}`, `lib/i18n/locales/{en,es-DO}.json`
- Create: `features/lot/components/LevelTabs.tsx`

**Interfaces:**
- **`map-layout.ts`:** `MAP_COLUMNS = 7`. `PREVIEW_COUNT` goes. `cellHeight(size) = Math.round(size * 0.8)`.
- **`SpaceMap`.** `SpaceMap({ layout, ready, level, onLevelChange, showTabs = true })`. It renders `LevelTabs` (unless `showTabs` is false), then one block section per block with a header `spaces.blockHeading`, then the cell grid (`accessibilityElementsHidden`).
- **`LevelTabs`.** A wrapped `flex-row flex-wrap` of `Pressable` items with `accessibilityRole="tab"`, `accessibilityState={{ selected }}` and a 44 dp minimum height.
- **`SpaceCell`.** `SpaceCell({ space, size })` shows the code through `AppText` with `numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}`, plus an access glyph for accessible spaces.
- **`MapPreviewCard`** shows the first level without tabs, with the caption `spaces.previewLevel` "{name} · {first}–{last}" and "Ver mapa completo". The `spaces.previewCount` key is removed from both apps if it is shared; check with `grep`.
- **`LotMapScreen`** shows the tabs and the level summary.

- [ ] **Step 1: Write the failing tests**

```ts
test('the full map shows level tabs and switching changes the blocks')
test('the tab exposes selected state to screen readers')
test('the home preview shows Nivel 1 with its range and no tabs')
test('cell size fits 7 columns at 360 dp')                       // map-layout.test: cellSize(360, 7) * 7 + gaps <= 360 − 2·16 − 2·16
test('long codes and names fit 360 dp')                          // lot.layout.test: a 10-char code and a 40-char level name at fontScale 1.3 → no width beyond the frame
test('an accessible space shows the access mark; the legend lists Accesible')
```

- [ ] **Step 2: Run** `npm test -w apps/mobile -- src/features/lot` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `npm run check:layout && npm run check:i18n && npm run typecheck -w apps/mobile && npm run lint -w apps/mobile` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(mobile): show levels, blocks and space codes on the lot map"`

---

## Task 14: Simulator: follow the live spaces

D18, design developer call 12. About 200 lines.

**Files:**
- Modify: `internal/simulator/{car.go,car_test.go,runner.go,runner_test.go}`, `cmd/simulator/{main.go,main_test.go}`

**Interfaces:**

```go
func (f *FleetSim) UpdateSpaces(codes []string)          // add new codes as free; drop missing codes from free and known; keep faults of kept codes; occupied codes stay occupied
func (r *Runner) RefreshSpaces(ctx context.Context) error // no session or no Spaces reader → nil; reader error → returned and logged, fleet unchanged
const spacesRefreshEvery = 30 * time.Second               // cmd/simulator ticker
```

- `NewFleetSim` starts with no spaces. Tests that need the pilot layout use a `_test.go` helper, `pilotCodes() []string` (E001..E280).
- `park` treats a `rejected` reply whose reason is `lot.space_unknown` as a logged outcome (car stays parked until it leaves), not an error.

- [ ] **Step 1: Write the failing tests**

```go
func TestFleetSim_UpdateSpacesAddsAndDrops(t *testing.T)    // start [E001,E002]; update [E002,S001] → E001 not offered, S001 offered, E002 occupied stays occupied
func TestRunner_RefreshSpaces(t *testing.T)                  // reader returns [S001] on the second call → the running session parks a car in S001
func TestRunner_RefreshSpacesReaderError(t *testing.T)       // reader fails → error, fleet unchanged
func TestFleetSim_NoHardcodedSpaces(t *testing.T)            // NewFleetSim(...) offers no space until SetSpaces
func TestFleetSim_RetiredSpaceRejectIsLogged(t *testing.T)   // fake client answers rejected lot.space_unknown → event log entry, no panic, car continues
```

- [ ] **Step 2: Run** `gox go test ./internal/simulator/ ./cmd/simulator/ -run 'UpdateSpaces|RefreshSpaces|NoHardcoded|RetiredSpace'` → FAIL.
- [ ] **Step 3: Implement**, and wire the ticker in `cmd/simulator/main.go`, stopped on shutdown.
- [ ] **Step 4: Run** `gox go test -race ./internal/simulator/ ./cmd/simulator/` → PASS. The simulator package is small enough to run in full here.
- [ ] **Step 5: Commit** `git commit -m "feat(simulator): follow the lot's live spaces during a run"`

---

## Task 15: Docs: spec, architecture, superseded decisions and demo

About 200 lines of prose.

**Files:**
- Modify: `docs/spec.md`, `docs/architecture.md`, `docs/superpowers/specs/2026-11-15-m2-clients-availability-console-design.md`, `CLAUDE.md`
- Create: `docs/client-changes-demo-script.md`

**Content:**
- **`spec.md` §3.4 FR-RES-2.** Append "(superseded by item 50 and the client-changes design: pool-based capacity with an assigned space shown to the driver, from slice 2)". §5.2 keeps the cap unchanged.
- **`spec.md` §10.2 item 50**, "Client changes slice 1 (Spaces and places)". Sub-items:
  1. The design's developer calls 1, 2, 9 and 12, as built.
  2. D1–D20 in one line each.
  3. U1 and the user's answer.
  4. The contract additions (operations, schemas, errcodes, `map_url`), pending the second developer's approval.
  5. Known limits:
     - the void-entry hold restore is not serialized with retire (D5);
     - the overflow inside count arrives in slice 3;
     - the old APK and old web bundles fail on the new snapshot until they are updated.
  6. Carry-overs:
     - the `reserved` legend and token (slice 2);
     - `feat/pooled-hold-visibility` is obsolete.
- **M2 clients design.** M2B-23 gets "Superseded 2026-11-28 by levels and blocks (client-changes design §7.1)". M2B-49 gets "preview replaced by the first level".
- **`architecture.md`:**
  - §6: the snapshot layout, delta versus full frames, `space_layout_changed`.
  - §7: the lock order for layout writes (D5) and the retire cap rule (D6).
  - §11.1: entities `lot_levels`, `lot_blocks`, `overflow_places`, and `spaces.block_id`/`retired_at`.
  - §15: the deploy order from Global Constraints.
- **`client-changes-demo-script.md`,** "Slice 1 — Spaces and places" (marked "written, not yet run"), steps:
  1. Open the driver map: Nivel 1–4 and Bloque A/B with codes.
  2. As admin, Niveles y bloques → create "Bloque C" in N1.
  3. Espacios → create `S001` in N1/C.
  4. The driver map shows it under Nivel 1 · Bloque C.
  5. Start the simulator, wait for S001 to be occupied, then freed.
  6. Retire S001 with a reason.
  7. It disappears from the map. Espacios "Retirado" lists it. Auditoría shows `space.created`/`space.retired`.
  8. Lugares alternos → create a place with a Google Maps link and open it.

  Device checklist: 360 dp, font scale 1.3, TalkBack on the level tabs, 200% web zoom.
- **`CLAUDE.md`:** the status table gets a "Client changes" row (slice 1 on `feat/client-spaces-places`, not merged), and a deploy note (migrate → worker → API → simulator → web; rebuild the APK; never rerun the old seed).

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Check** that every D-number and errcode named in item 50 exists in this plan and in `errcodes.go` (`grep`).
- [ ] **Step 3: Commit** `git commit -m "docs: record the spaces and places slice decisions and demo"`

---

## Task 16: CI-equivalent run (full suites)

- [ ] **Step 1: JS.** Run every command in `CLAUDE.md` "Checks", in order:

```bash
npm run check:react && npm run check:i18n && npm run check:layout && npm run check:tokens && npm run test:scripts
npm run typecheck -w packages/contracts && npm run typecheck -w apps/web && npm run typecheck -w apps/mobile
npm run lint -w apps/web && npm run lint -w apps/mobile
npm test -w packages/contracts && npm test -w apps/web && npm test -w apps/mobile
npm run build -w apps/web
(cd apps/mobile && npx expo install --check)    # known drift, deferred to M5: report the output, do not fix
npm audit --omit=dev --audit-level=high
```

- [ ] **Step 2: Go.**

```bash
gox go vet ./...
gox go test -race -timeout 20m ./...          # TestReconcile_RaceWithPayTx2 is a known M3 flake: rerun once, report
gox go tool sqlc diff -f internal/infrastructure/database/sqlc.yaml
gox go run golang.org/x/vuln/cmd/govulncheck@latest ./...
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W)":/src -w /src golangci/golangci-lint:v2.15.0 golangci-lint run ./...
```

- [ ] **Step 3:** Fix any failure in the task that owns the code, re-running only the affected tests, then the failing suite once.
- [ ] **Step 4:** Run `graphify update .` from the repo root.
- [ ] **Step 5:** Report to the controller: the suites passed, the `expo install --check` drift and any flake. Ask the user before merge or push.

---

## Self-review

- **Spec coverage:**

  | Design section | Tasks |
  |---|---|
  | §6.1 tables | T3 |
  | §6.1 capacity sync | T4, T7 |
  | §6.1 retire rules, including 409s and the history kept | T7 |
  | §6.1 levels and blocks retire | T6 |
  | §6.1 simulator | T14 |
  | §6.3 `overflow_places` | T3, T8 |
  | §7.1 snapshot | T5 |
  | §7.1 web map | T12 |
  | §7.1 mobile map and home preview | T13 |
  | §7.1 admin map and filters | T10, T12 |
  | §7.2 admin pages | T9, T10 |
  | §7.2 audit | T6–T8 |
  | §7.3 places page | T11 (driver pass page: slice 3) |
  | §8 slice-1 endpoints | T1, T6–T8 |
  | §4 superseded decisions | T15 |
  | §12 testing | each task, plus T7's scenario test for the exit criterion |
  | §11 exit criterion | T7 `TestScenario_StaffSpaceLifecycle`, T12/T13 render tests, T15 demo |

  The reserved state is deferred to slice 2 by the design, and the plan carries the field (U1).
- **Type consistency:**
  - `LevelView`/`BlockView` (T2) are used in T9, T12 and T13.
  - `SpaceState` has the same six fields in Go (T5) and zod (T2).
  - `SpaceInput`/`LevelInput`/`BlockInput`/`PlaceInput` (T6–T8) match the Task 1 request schemas.
  - `NotifyLayoutChanged` is defined in T5 and used in T6 and T7.
- **Proportion:** the plan holds signatures, rules and test names. Bodies are left to the implementers.
