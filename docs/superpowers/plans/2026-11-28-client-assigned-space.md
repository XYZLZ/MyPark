# Client Changes Slice 2: Assigned Space Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build slice 2 of the client-changes design on `feat/client-assigned-space`:
- every confirmed reservation has one assigned space, chosen inside the pay transaction;
- the space shows as "reservado" on every map, only while the hold window is open;
- the space is replaced when it is occupied, out of service or retired;
- a no-free-space waiting state comes with a staff alert;
- drivers can request an accessible space;
- the space appears on the card, the QR panel, the emails and the admin detail.

Exit criterion (design §11):
- A booked driver sees their space.
- When a car parks in it during the window, the driver gets another space and an email.
- A scenario test drives the real sensor path and the real guard job.

**Architecture:**
- **Contract first.** `openapi.yaml` gains:
  - `ReservationSpace` (`space` on every reservation read, plus `accessible`);
  - `accessible` on the create body;
  - `space` and `space_history` on the admin detail;
  - the alert kind `space_unassigned`;
  - the error `reservation.no_accessible_space`;
  - an optional `space` on the simulator's inject-car body.
- **Go.**
  - **Migration 00015** adds `reservations.space_id`, `accessible_requested`, `space_assigned_at` and `space_waiting_since`. An exclusion constraint makes double assignment impossible.
  - **One chooser**, `PickSpace`, is serialized per lot by a transaction advisory lock taken after the reservation lock. Confirm (`Apply`), the guard and the post-commit hooks all use it.
  - **The guard** (`reservations.Guard`) runs as the 30 s worker job `assigned_space_guard`. It also runs after the device transaction of a sensor event and after an admin out-of-service or retire commits.
  - **Full frames.** `reserved` changes ride on full spaces frames (`space_layout_changed`), never on deltas.
- **Clients.**
  - A shared `assignedSpace()` rule and new `groupLayout` counts in `@mypark/contracts`.
  - Web and mobile get the reserved cell state and legend, the driver's own space highlighted, "Tu espacio" on the card and the QR, and the accessible checkbox.
  - Web admin gets the space and its history on the reservation detail, and the new alert kind.

**Tech Stack:**
- Server: Go 1.27, pgx/v5, sqlc, goose, PostgreSQL 18 (`btree_gist` is already enabled in 00001).
- Web: Next.js 16.4, React 19.3, next-intl 4, TanStack Query 5.106, Tailwind 4, vitest 5.
- Mobile: Expo SDK 58, uniwind, react-i18next, jest-expo.
- Contracts: zod 4.6.7.
- No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-28-client-changes-spaces-assignment-desk-design.md`, cited as "design §N". Slice 2 is the second row of design §11.
- Also binding: `CLAUDE.md` (rules, checks, Windows notes), `docs/spec.md` §5.3 and §10.2 items 41–50, and `docs/architecture.md` §6, §7 and §10.
- The M3 designs `2026-11-16-m3-backend-reservations-payments-design.md` (8.1 lock order, 9.4 Apply, 12 jobs) and `2026-11-20-m3-clients-reservations-payments-design.md` (6.4 refresh rules) also apply.
- Format model: `docs/superpowers/plans/2026-11-28-client-spaces-and-places.md` (slice 1, cited as "slice 1 Dn").
- **Precondition:** slice 1 is merged to `main` (`e738de2`). This plan uses:
  - `groupLayout`, `LevelView` and the `space()` fixture helper;
  - the `reserved` field already in `SpaceState` (slice 1 U1);
  - `NotifyLayoutChanged` and `Hub.LayoutChanged`;
  - the leveled web and mobile maps, whose `Bay` switch takes the fourth state;
  - `capacity.Cap` and the D5 layout lock order;
  - the simulator following live spaces.

## Plan decisions (gaps resolved while planning)

| # | Decision | Why |
|---|---|---|
| D1 | **Columns** (migration 00015):<br>- `reservations.space_id bigint null references spaces (id)`;<br>- `accessible_requested boolean not null default false`;<br>- `space_assigned_at timestamptz null`: the last time a space was set;<br>- `space_waiting_since timestamptz null`: the U-15 state.<br>Check `space_waiting_since is null or space_id is null`.<br>Exclusion `reservations_space_overlap_excl exclude using gist (space_id with =, hold_window with &&) where (status in ('confirmed','checked_in') and space_id is not null)` | The exclusion is a backstop that should never fire. `checked_in` is included because the void job's `UndoCheckIn` turns a `checked_in` reservation back into `confirmed` with the same space. If the space could be handed out meanwhile, the undo would violate the constraint on every tick |
| D2 | **The chooser.** `PickSpace(lot, reservation, kind, window, freeNow, exclude)` returns the first space in map order (level sort and code, block sort and code, space code) that meets all of these:<br>- live (`retired_at is null`);<br>- `status <> 'out_of_service'`;<br>- `kind = 'accessible'` when `accessible_requested` (U-5), else `'standard'`;<br>- `id <> exclude`;<br>- `status = 'free'` when `freeNow`;<br>- no other reservation with `status in ('confirmed','checked_in')` holds it in an overlapping `hold_window` (the same predicate as D1).<br>`freeNow` is true when the window contains `now`. A standard booking never gets an accessible space, and an accessible one never gets a standard space (developer call 9) | Design §6.2 and §14 (the tie-break is the builder's). Clustering by map order is the design's own rule |
| D3 | **Serialization.** Every assignment takes `pg_advisory_xact_lock(spaceAssignKey(lotID))` after the reservation row lock and before reading spaces. `spaceAssignKey = 0x4D50_5341<<32 \| lotID`, checked against the key in `auth.sql`. Lock order for an assignment:<br>`lot_occupancy` (only when the window is open now, the existing `LockLot`) → `reservations` → advisory lock → `spaces` (read) → `reservations` (overlap read) → `payments` → `reconciliation_alerts` → `audit_log` → `outbox_messages`.<br>No path takes the advisory lock and then waits on another reservation's lock | Two confirms for different reservations lock different rows and would not contend: the race for the last accessible space needs one per-lot point. Taking it after the reservation lock keeps the 8.1 order. A READ COMMITTED statement that runs after the lock sees the other transaction's commit |
| D4 | **Choice at confirmation** (`Apply.confirm`, design §6.2): take the advisory lock, call `PickSpace`, then `ConfirmReservation` sets `status`, `qr_nonce`, `space_id` and `space_assigned_at` in one update, before the payment is finalized.<br>- No space and the window is open: `space_waiting_since = now`, the `space_unassigned` alert opens, and the confirmation email carries the waiting copy. There is no second email.<br>- No space and the window is in the future: `space_id` stays null with no waiting state; the guard keeps trying (D7).<br>A standard booking is never refused at confirm | The money is already taken at this point. The capacity guarantee makes a missing standard space a physical-full case (U-15) |
| D5 | **The accessible check at create** (U-5, developer call 4) runs after `EnsureAndLockSlots`. It compares two counts:<br>- live, in-service accessible spaces;<br>- overlapping `accessible_requested` reservations that are `confirmed`, `checked_in`, or `pending_payment` with `payment_due_at > now`, excluding the new reservation.<br>If the second count is greater than or equal to the first, the answer is `409 reservation.no_accessible_space`, which rolls the insert and the slots back. Quote does not check | Overlapping creates share a locked slot row, so this count is serialized like the cap. Counting pending demand makes a lost race at confirm rare (U1). Counting every overlap is a conservative upper bound |
| D6 | **Window times** are the stored `hold_window`, computed at booking from the policy version then in force (`HoldWindow(arrival, policy)`, FR-RES-18). Nothing in this slice reads `early_arrival_min` or `arrival_grace_min` again | Design §6.2 ("from the policy in force, not fixed numbers"). The stored window is what the gate and the slot loads already use |
| D7 | **Guard candidates** (`ListGuardCandidates`): `status = 'confirmed'` and `upper(hold_window) > now`, and one of:<br>(a) `space_id is null` and `space_waiting_since is null`: unassigned, from a legacy row or from a confirm in the future;<br>(b) `space_waiting_since is not null` and the window is open: waiting;<br>(c) the space is retired, for any window;<br>(d) the window is open and the space is `out_of_service`;<br>(e) the window is open, the space is `occupied`, `coalesce(sensor_updated_at, '-infinity') <= now − 30 s`, and `space_assigned_at is null or <= now − 60 s`.<br>The order is `lower(hold_window), id`, keyset by id, 200 per page. `LockGuardCandidate(id, …)` re-checks the same predicate `FOR UPDATE` and returns the reason | Design §6.2, §9, R2 and §14. The query writes `sensor_updated_at` only on a real change, so it reads as "occupied since". The debounce is 30 s, and the per-reservation minimum gap is 60 s (occupied reason only) |
| D8 | **What the guard does per candidate.** It runs in one transaction, in the D3 order: an unlocked `ForApply` read, then `LockLot` if the window is open, then the lock, the advisory lock and `PickSpace` with the current space excluded. Then, by case:<br>- **(a), space found:** set it silently, with an audit row reason `initial` and no email. This covers rows confirmed by an old API during the worker-first deploy.<br>- **(a), none found:** if the window is open, enter waiting (as the "none found" branch below); otherwise do nothing.<br>- **(b) to (e), space found:** set `space_id`, `space_assigned_at = now` and `space_waiting_since = null`. Write an audit row, send `reservation_space_changed`, and auto-resolve the open alert.<br>- **(b) to (e), none found:** clear `space_id` and, if the window is open, set `space_waiting_since = now`, send `reservation_space_pending` and open the alert. A future-window retire with no replacement clears the space silently; the waiting state starts at window open.<br>Whenever the window is open, call `BumpLot`, which also sends the full frame (D11) | U-3, U-15, developer call 9. A worker deployed before the API must not email or alert for rows the old API confirmed |
| D9 | **Audit:** action `reservation.space_reassigned`, actor `system`, entity `reservation` with the public id. `before {space: code\|null}`, `after {space: code\|null, reason}`, where `reason` is one of `initial`, `occupied`, `out_of_service`, `retired` or `space_freed` (leaving the waiting state). There is no audit row at confirm: the history is the changes, and the detail shows the current space | Design §6.2 and §7.4 ("reassignment history from the audit rows") |
| D10 | **Alerts:**<br>- New kind `space_unassigned`, with details `{reservation_id, reason: no_space\|no_accessible_space}`, one open per reservation (partial unique index on `details->>'reservation_id'`; insert `on conflict do nothing`).<br>- It auto-resolves (`resolved_by` null, note `space_assigned`) in the transaction that assigns a space.<br>- Every guard tick also resolves open ones whose reservation is no longer `confirmed` (note `reservation_closed`): a check-in, cancel, no-show or closure needs no hook of its own.<br>- The existing `notify_alert_changed` trigger fires on the `resolved_at` update | Design §6.2 (U-15). The admin alerts UI shows `automatic: true` for these |
| D11 | **Reserved state:**<br>- `ListSpaceLayout` takes `@now` and returns `reserved = exists (confirmed reservation on this space whose hold_window @> now)`, whatever the space state is.<br>- Clients draw "reservado" only when `state === 'free' && reserved`. Deltas stay `{code, state}`, so a car parking in a reserved space flips the cell through the delta.<br>- Changes to `reserved` force full frames (`space_layout_changed`):<br>  - `reservations.Repo.BumpLot` (in-window confirm, cancel, admin cancel and closure cancel all call it) now also notifies;<br>  - `GateAccess.CheckIn` and `UndoCheckIn` notify when the reservation has a space;<br>  - the guard notifies through `BumpLot` (D8);<br>  - `HoldBoundary` keeps a per-lot digest, `md5(string_agg(code order by code))` of the reserved codes (`ReservedSpacesDigest`), and notifies when it changes, which catches a window that opens and closes with no transaction | Slice 1 U1 promised that slice 2 changes values, not the shape. A hold-count comparison misses a window that closes as another opens |
| D12 | **Post-commit hooks.** `SpaceHook` is an interface with one method, `SpaceChanged(ctx, lotID int64, code string) error`. It is declared in `devices` and in `lots` (each package declares its own) and implemented by `*reservations.Guard`.<br>- `devices.Handler` calls it after the device transaction commits, for an acked, non-replayed `sensor.space_changed` event.<br>- `lots.AdminHandler` calls it after `setService(false)` and `retireSpace` commit.<br>- The calls use a detached context with a 3 s timeout, and a failure is logged, not returned.<br>`Guard.SpaceChanged` runs the D8 step for the candidates on that space plus the lot's waiting and unassigned candidates.<br>An "occupied" event therefore never reassigns at once (the debounce has not passed). The tick does it: the worst case is the 30 s debounce plus the 30 s tick | Design §9 ("also triggered from the sensor event path"). `reservations` imports `gate` and `lots` cannot import `reservations` (cycle), so the hook is a port. Running after commit keeps the sensor's space row lock out of the reservation lock order |
| D13 | **Emails.**<br>- New templates `reservation_space_changed` (data `from_code`, which is empty when leaving the waiting state, `to_code`, `level_name`, `block_name`, `arrival_at`, `window`, `map_url`) and `reservation_space_pending` (`arrival_at`, `window`).<br>- They are sent through `send` with the dedupe keys `<tpl>:<public_id>:<unix ms of space_assigned_at or space_waiting_since>`. `enqueue` would drop the second reassignment.<br>- `reservation_confirmed` and `reservation_reminder` gain `space_code`, `level_name`, `block_name`, `space_pending` (`"1"` when there is no space) and `map_url`. The reminder reads the space at send time.<br>- Migration 00015 widens `outbox_messages_template_check`, and `allNames` gains both templates | Design §6.2 and §7.4 |
| D14 | **"Ver en el mapa" in emails.**<br>- An optional worker setting, `WEB_PUBLIC_URL` (an https origin, validated in `config.LoadWorker`).<br>- The dispatcher fills `map_url = <origin>/<locale>?level=<level_code>&space=<code>#lot-map` at render time, when the data has `space_code` and `level_code`.<br>- Unset (the default), the emails omit the link.<br>The apps link to the same place: web `/<locale>?level=…&space=…#lot-map`, mobile `/home/map?level=…&space=…` | Design §7.4 asks for the link in the emails, and config has no web URL today. Only the worker renders, so only the worker needs the setting |
| D15 | **Reads:**<br>- `Reservation` gains `space: ReservationSpace \| null` and `accessible: boolean`. `ReservationSpace` is `{code, kind, level: {code, name}, block: {code, name}}`, and the names are read live from the level and block.<br>- `AdminReservationDetail` gains `space`, `accessible` and `space_history: [{at, from, to, reason}]`, oldest first, from the D9 audit rows.<br>- `space` is null while `pending_payment`, in the waiting state, and on pre-slice rows that were never assigned. Terminal rows keep the space they had | Design §7.4 and §8 |
| D16 | **Client rule** (`assignedSpace(r)` in `m3/rules.ts`). Statuses other than `confirmed` → `null`. `confirmed` with a space → `{state: 'assigned', space}`. `confirmed` with none → `{state: 'assigning'}`.<br>The card, the QR panel and the detail show:<br>- assigned: "Tu espacio: E087 · Nivel 2 · Bloque A", a "Ver en el mapa" link and the note "Si alguien lo ocupa, te asignamos otro y te avisamos";<br>- assigning: "Asignando espacio…" and "Tu espacio se asignará al liberarse uno".<br>After admission (`checked_in`) nothing is shown | Design §7.4 and §6.2 |
| D17 | **Driver card refresh.** While the driver has a `confirmed` reservation whose window is open, `useActiveReservations` (web and mobile) adds the availability `version` to its change key. The existing 10 s throttle still applies. The guard's `BumpLot` therefore refreshes the card within about 10 s of a reassignment | M3C-21 refetches on `available:effective_holds`, which a reassignment does not change. `reservation_changed` fires on status updates only |
| D18 | **Map:**<br>- New tokens `space-reserved` `#6d3fb2` and `space-reserved-tint` `#f1eafb` (about 7:1 on white).<br>- The reserved bay is a tint fill with a 2 px `space-reserved` outline and a bookmark glyph, so it is not color alone. The legend gains "Reservado".<br>- The driver's own space gets a `brand-navy` 3 px ring, a pin glyph and "Tu espacio" in the legend (shown only when highlighted).<br>- `groupLayout` counts gain `reserved` (free and reserved), and `free` excludes them. The level summary reads "12 libres · 3 reservados de 70", and the web `FreeSpacesList` leaves reserved spaces out.<br>- The `level` and `space` URL or route params choose the initial level and the highlight. The highlight defaults to the driver's own assigned space when signed in | Design §7.1 (U-4) and §14 (tokens are the builder's call, with contrast and not color alone) |
| D19 | **Mobile home preview:** the driver's level, when they have an assigned space, else the first level (carried over from slice 1 D16), with their space highlighted | Design §7.1 |
| D20 | **Simulator:**<br>- `InjectCarRequest` gains an optional `space` (`^[A-Z0-9-]{1,10}$`). The car parks in that space when it is free in the simulator's free list, else in a random one.<br>- The web console's inject form gets an optional "Espacio" field.<br>- No other simulator change | The demo needs a car to park in the driver's space on cue. Random parking also triggers reassignments during long runs, which is realistic |
| D21 | **No accessible spaces exist in the seed or the U-14 backfill.** The plan does not change the seed: existing tests assume every seeded space is standard. Tests add accessible spaces with a fixture helper (`testsupport.SetSpaceKind`). The demo marks two spaces accessible through the slice-1 "Editar espacio" dialog | Design-versus-code gap. The real layout is still due from the client (U-14), and kinds are data |
| D22 | **No new BFF entry.** The driver BFF already forwards `POST reservations`. The admin BFF alert `kind` regex reads `ALERT_KINDS` from contracts, which gains `space_unassigned`. The simulator BFF forwards the inject body | Contract-first rule. The allow-list tests still prove `kind=space_unassigned` passes |

## Decisions for the user

Each U-item is pending until the user answers. The recommendation comes first.

U1 approved by the user as recommended (2026-11-28); the plan itself approved the same day.

- **U1. An accessible booking that loses its space between booking and payment.** D5 makes this rare: an accessible space has to go out of service or be retired, or two payments have to race on a lot whose accessible spaces just shrank. The card has already been charged.
  - Recommended: the U-15 waiting state.
    - The reservation stays confirmed with no space, and the driver gets the waiting copy.
    - Staff get a `space_unassigned` alert with `reason: no_accessible_space`.
    - It is assigned the first accessible space that frees up, and is never given a standard one.
    - This matches developer call 9 and needs no new money path.
  - Alternative: refund at once.
    - Expire through the late-success branch with a new refund reason `no_accessible_space`, and map the pay answer to `409 reservation.no_accessible_space`.
    - This adds a value to `refund_reason` on reservations and refunds (migration, contract and both clients).
  - If the alternative is chosen, Task 5 gains that branch, and Tasks 1 and 2 gain the enum value.

## Global Constraints

- **Skills.**
  - Go: `golang-patterns`, `golang-pro`, `C:\Users\benja\.claude\skills\go-testing\SKILL.md`.
  - SQL: `supabase-postgres-best-practices`.
  - Web: `accessibility`, `react-best-practices`, `next-best-practices`, `tailwind-css-patterns`.
  - Mobile: `building-native-ui`, `uniwind`.
  - Every task: `superpowers:test-driven-development`. The repo docs win over any skill.
- **Contract first.**
  - Edit `apps/server/api/openapi.yaml`, run `npm run gen:contracts` and commit `packages/contracts/src/openapi.d.ts`.
  - Errcodes: edit `errcodes.go` (`Code` and `All()`), then `gox go generate ./internal/domain/errcodes/`.
  - No new operation is added, so no `x-mypark-pending` marker is needed.
- **Copy.**
  - UI copy goes through i18n only, with es-DO as the source.
  - `errors.reservation.no_accessible_space` goes into all four locale files.
  - The shared `reservations.space.*` and `spaces.legend.reserved|yours` keys stay in web and mobile parity. `admin.*` and `simulator.*` keys are web-only.
  - es-DO copy (exact):
    - "Tu espacio: {code} · {level} · {block}"
    - "Ver en el mapa"
    - "Si alguien lo ocupa, te asignamos otro y te avisamos"
    - "Asignando espacio…"
    - "Tu espacio se asignará al liberarse uno"
    - "Necesito un espacio accesible"
    - "Reservado"
    - "Tu espacio"
    - error: "No queda un espacio accesible libre para esa hora. Prueba otra hora."
    - alert kind: "Reserva sin espacio"
- **Styling.** Tokens only (`check:tokens`): the two new tokens go into web `tokens.css`, mobile `global.css` and `tokens.ts`, `REQUIRED_TOKENS`, and a contrast pair `space-reserved` on `surface` ≥ 3:1 in `scripts/check-design-tokens.mjs`. No horizontal scroll at 360 px or 360 dp (`check:layout`). Mobile screens use `ScreenScroll`.
- **Business time** comes from `clock.Clock` (`@now`), never SQL `now()`.
- **Go commands** run from `apps/server` with `gox` and the test DB from the format model. sqlc: `gox go tool sqlc generate -f internal/infrastructure/database/sqlc.yaml`.
- **Test scope (user rule).** Each task runs only its new tests and the tests of the code it changes. Full suites run only in Task 18. `expo install --check` drift is deferred to M5: report it, don't fix it.
- **Commits.**
  - Conventional commits with the scopes `server|contracts|web|mobile|simulator|docs`.
  - **No Co-Authored-By and no AI attribution**, even if a tool reminder asks for one.
  - One work-unit commit per task, about 400 hand-written lines at most.
  - Never push or merge without the user's OK.
- **Deploy order** (Task 17 writes it down):
  1. Migrate job (00015).
  2. Worker: the guard backfills the rows the old API confirms, silently (D8 a).
  3. API.
  4. Simulator.
  5. Web, right after the API.
  6. Rebuild the review APK.

  The migration is safe for the old code:
  - It only adds nullable or defaulted columns.
  - The exclusion constraint ignores null `space_id`.
  - The widened checks accept every old value.

  `Reservation` and `AdminReservationDetail` are strict zod objects. Old web bundles and the installed APK fail to parse reservation reads (the card shows its load error) until they are updated: this is the slice-1 U1 situation again. `WEB_PUBLIC_URL` is optional on the worker.
- **Opus review:** Task 3 (migration, constraint), Task 5 (confirm assignment and race), Task 8 (guard) and Task 9 (hooks and scenario).

## Review Focus

1. **Two payments race for the last accessible space.**
   - Expected: one gets it. The other is waiting (U1) with an open alert, never the same space, and the exclusion never fires.
   - Test: Task 5 `TestConfirm_RaceForLastAccessibleSpace`. Task 4 `TestCreate_AccessibleRace` covers the booking side.
2. **A flapping sensor.**
   - Input: a car parks in a reserved space for 20 s and leaves, then parks again 40 s after the first reassignment.
   - Expected: no reassignment for the 20 s stay. Never more than one reassignment per reservation per minute.
   - Test: Task 8 `TestGuard_DebounceAndGap`.
3. **The void job returns a checked-in reservation to confirmed.**
   - Expected: its space was not handed out meanwhile, the undo succeeds, and the space shows "reservado" again while the window is open.
   - Tests: Task 5 `TestPickSpace_CountsCheckedIn`, Task 6 `TestUndoCheckIn_KeepsSpaceAndNotifies`.
4. **Deploy gap.**
   - Input: the new worker runs while the old API confirms with no space.
   - Expected: the guard assigns silently, with no email, no alert and audit reason `initial`.
   - Test: Task 8 `TestGuard_BackfillsSilently`.
5. **A stale "reservado" after the window closes as another opens** (the hold count is unchanged).
   - Expected: a full frame within 30 s that moves the flag.
   - Test: Task 6 `TestHoldBoundary_ReservedDigest`.

---

## File Structure

```
apps/server/
├─ api/openapi.yaml                                                     # T1
├─ internal/domain/errcodes/errcodes.go                                 # T1
├─ internal/infrastructure/database/
│  ├─ migrations/00015_assigned_space.sql, assigned_space_schema_test.go # T3
│  ├─ queries/{reservations.sql,availability.sql,alerts.sql,audit.sql}, dbgen/  # T3–T10
├─ internal/features/reservations/
│  ├─ assign.go, assign_test.go (PickInput, spaceAssignKey, assign)     # T5
│  ├─ create.go, service.go (View.Space, CreateInput.Accessible), http.go, read.go   # T4
│  ├─ apply.go (confirm), gateaccess.go (CheckIn/UndoCheckIn notify)   # T5, T6
│  ├─ jobs.go (HoldBoundary digest, reminder data)                      # T6, T7
│  ├─ guard.go, guard_test.go (Guard.Tick, Guard.SpaceChanged)          # T8
│  ├─ admin_read.go (space, history)                                    # T10
│  └─ postgres/repo.go                                                  # T4–T10
├─ internal/features/availability/{service.go,postgres/repo.go}         # T6
├─ internal/features/alerts/alerts.go, monitoring/filters.go            # T8, T10
├─ internal/features/notifications/{notifications.go,templates.go,dispatcher.go,templates/**}  # T7
├─ internal/config/worker.go (WEB_PUBLIC_URL)                           # T7
├─ internal/features/devices/http.go, lots/admin_http.go (SpaceHook)    # T9
├─ internal/features/audit/audit.go (ReservationSpaceReassigned)        # T8
├─ internal/testsupport/spaces.go (SetSpaceKind, SetSpaceStatus)        # T4
├─ internal/simulator/{control.go,car.go,runner.go,*_test.go}           # T16
└─ cmd/worker/main.go, cmd/api/{main.go,assigned_space_test.go,assigned_space_race_test.go,scenario_assigned_space_test.go}  # T4–T9
packages/contracts/src/
├─ openapi.d.ts, error-codes.ts (generated)                             # T1
├─ m3/{reservation.ts,rules.ts,rules.test.ts,schemas.test.ts}, m4/{admin.ts,monitoring.ts}, m2/simulator.ts  # T2
├─ spaces/{layout.ts,layout.test.ts}, fixtures/{m3.ts,m4.ts}            # T2
apps/web/src/
├─ features/reservations/{components/AssignedSpace.tsx,ActiveReservationCard.tsx,components/ActiveReservationBlock.tsx,
│   qr/QrPanel.tsx,reserve/{ReserveForm.tsx,reserve-errors.ts},useActiveReservations.ts,*.test.tsx}  # T11
├─ features/lot/{LotLive.tsx,LotSection.tsx}, components/{SpaceCell.tsx,MapLegend.tsx,SpaceMap.tsx,SpacesSummary.tsx,FreeSpacesList.tsx,SpaceMap.test.tsx}, app/[locale]/(public)/page.tsx, design/tokens.css  # T12
├─ features/admin/{reservations/ReservationDetail.tsx,alerts/*} # T13; features/simulator/InjectForm.tsx # T16
└─ i18n/messages/{en,es-DO}.json                                        # T1, T11–T13, T16
apps/mobile/src/
├─ features/reservations/{components/AssignedSpace.tsx,ActiveReservationCard.tsx,ReservationDetailScreen.tsx,qr/QrBlock.tsx,
│   reserve/{ReserveScreen.tsx,reserve-errors.ts},useActiveReservations.ts,*.test.tsx}  # T14
├─ features/lot/{LotMapScreen.tsx,components/{SpaceCell.tsx,MapLegend.tsx,SpaceMap.tsx,MapPreviewCard.tsx,SpacesSummary.tsx}}, app/(tabs)/home/map.tsx, global.css, design/tokens.ts  # T12 (tokens), T15
└─ lib/i18n/locales/{en,es-DO}.json                                     # T1, T14, T15
scripts/check-design-tokens.mjs                                         # T12
docs/{spec.md,architecture.md,client-changes-demo-script.md}, CLAUDE.md  # T17
```

---

## Task 1: Contract: openapi, error code and error copy

Design §8 (slice 2); D9, D10, D15, D20, D22. About 200 lines of yaml.

**Files:**
- Modify: `apps/server/api/openapi.yaml`, `internal/domain/errcodes/errcodes.go`, `packages/contracts/src/{openapi.d.ts,error-codes.ts}` (generated), `packages/contracts/src/m3.types.test.ts`, `m4.types.test.ts`, `apps/web/src/lib/admin-bff/allowlist.test.ts`, the four locale files

**Interfaces:**
- **Schemas** (all `additionalProperties: false`):
  - `ReservationSpace {code, kind: standard|accessible, level: {code, name}, block: {code, name}}`.
  - `Reservation` gains `space` (`oneOf [ReservationSpace, null]`) and `accessible: boolean`, both required.
  - `CreateReservationRequest` gains `accessible: boolean` (optional, `default: false`).
  - `SpaceHistoryEntry {at: date-time, from: string|null, to: string|null, reason: enum [initial, occupied, out_of_service, retired, space_freed]}`.
  - `AdminReservationDetail` gains `space`, `accessible` and `space_history: SpaceHistoryEntry[]` (oldest first), all required.
  - `AlertKind` enum gains `space_unassigned`. The `AlertSummary.reason` description lists `no_space` and `no_accessible_space`.
  - `InjectCarRequest` gains `space` (string, pattern `^[A-Z0-9-]{1,10}$`, optional).
  - `SpaceState.reserved` description: "True while a confirmed reservation assigned to this space has its hold window open. Clients show the reserved state only when `state` is `free`."
- `createReservation` documents `409 reservation.no_accessible_space`.
- **Errcode:** `ReservationNoAccessibleSpace Code = "reservation.no_accessible_space"`.

- [ ] **Step 1: Write the failing tests**

```ts
// m3.types.test.ts
expectTypeOf<Schemas['Reservation']['space']>().toEqualTypeOf<Schemas['ReservationSpace'] | null>()
expectTypeOf<Schemas['CreateReservationRequest']['accessible']>().toEqualTypeOf<boolean | undefined>()
// m4.types.test.ts
expectTypeOf<Schemas['AdminReservationDetail']['space_history'][number]['reason']>()
  .toEqualTypeOf<'initial' | 'occupied' | 'out_of_service' | 'retired' | 'space_freed'>()
expectTypeOf<Schemas['AlertKind']>().toEqualTypeOf<'reservation_unadmitted' | 'refund_failed' | 'sensor_drift' | 'stay_overrun' | 'space_unassigned'>()
```
```ts
// allowlist.test.ts
test('reconciliation list forwards kind=space_unassigned')   // passes once T2 adds the kind to ALERT_KINDS
```

- [ ] **Step 2: Run** `npm run typecheck -w packages/contracts` → FAIL.
- [ ] **Step 3: Implement.**
  - Edit the yaml and run `npm run gen:contracts`.
  - Add the errcode and run go generate.
  - Add `errors.reservation.no_accessible_space` (Global Constraints copy; en: "No accessible space is free at that time. Try another time.") to the four locale files.
- [ ] **Step 4: Run** `npm run typecheck -w packages/contracts && npm run check:i18n && gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'OpenAPI|Errcodes'` → PASS. The allow-list test passes after Task 2.
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): publish the assigned space contract"`

---

## Task 2: Contracts: zod schemas, `assignedSpace`, layout counts and fixtures

D15, D16, D18. About 250 lines.

**Files:**
- Modify: `packages/contracts/src/m3/{reservation.ts,rules.ts,rules.test.ts,schemas.test.ts}`, `m4/{admin.ts,monitoring.ts}`, `m2/simulator.ts`, `spaces/{layout.ts,layout.test.ts}`, `fixtures/{m3.ts,m4.ts}`, `index.ts`
- Modify (compile fixes only): web and mobile tests that build `Reservation` literals now use the fixtures

**Interfaces:**

```ts
// m3/reservation.ts
export const reservationSpaceSchema // strictObject {code, kind: enum(standard, accessible), level: strictObject{code,name}, block: strictObject{code,name}}
reservationSchema += { space: reservationSpaceSchema.nullable(), accessible: z.boolean() }
createReservationRequest type += { accessible?: boolean }
export type ReservationSpace = z.output<typeof reservationSpaceSchema>;
// m3/rules.ts
export type AssignedSpace = { state: 'assigned'; space: ReservationSpace } | { state: 'assigning' };
export function assignedSpace(r: Pick<Reservation, 'status' | 'space'>): AssignedSpace | null;
/** `?level=N2&space=E087` for both apps; the web appends `#lot-map`. */
export function spaceMapQuery(space: ReservationSpace): { level: string; space: string };
// m4/admin.ts: adminReservationDetailSchema += { space, accessible, space_history: array(strictObject{at, from: string|null, to: string|null, reason: enum}) }
// m4/monitoring.ts: ALERT_KINDS += 'space_unassigned'
// m2/simulator.ts: injectCarSchema += { space: z.string().trim().toUpperCase().regex(SPACE_CODE_PATTERN, {error: 'pattern'}).optional() }
// spaces/layout.ts: LevelView.counts = { free; reserved; occupied; outOfService; total }
//   free = state 'free' && !reserved; reserved = state 'free' && reserved
```
- **Fixtures:**
  - `reservationFixture` gains `space` (E087 in N2/A) and `accessible: false`.
  - New fixtures `assigningReservationFixture` (confirmed, `space: null`) and `adminReservationDetailFixture.space_history` (one `occupied` entry E117 → E121).

- [ ] **Step 1: Write the failing tests**

```ts
test('assignedSpace: confirmed with a space is assigned; confirmed without is assigning; pending, checked_in and terminal are null')
test('reservationSchema refuses a missing space key and accepts space null')
test('groupLayout counts a free reserved space as reserved, not free; an occupied reserved space as occupied')
test('injectCarSchema upper-cases space e087 → E087 and refuses 11 chars')
test('spaceMapQuery gives level and space codes')
```

- [ ] **Step 2: Run** `npm test -w packages/contracts` → FAIL.
- [ ] **Step 3: Implement** the schemas, the rule, the counts and the fixtures.
- [ ] **Step 4: Run** `npm test -w packages/contracts && npm run typecheck -w packages/contracts -w apps/web -w apps/mobile && npm test -w apps/web -- src/lib/admin-bff` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): add the assigned space schemas, rule and reserved counts"`

---

## Task 3: Go: migration 00015

**Opus review.** D1, D10, D13. About 150 lines.

**Files:**
- Create: `internal/infrastructure/database/migrations/00015_assigned_space.sql`, `internal/infrastructure/database/assigned_space_schema_test.go`

**Interfaces:**
- **Migration (Up):**
  - the four D1 columns, the waiting check and the exclusion constraint;
  - `reconciliation_alerts_kind_check` swapped to add `space_unassigned` (the 00012 pattern);
  - `create unique index reconciliation_alerts_open_space_key on reconciliation_alerts ((details->>'reservation_id')) where resolved_at is null and kind = 'space_unassigned'`;
  - `outbox_messages_template_check` swapped to add `reservation_space_changed` and `reservation_space_pending` (the 00011 pattern; copy the current list from 00011).
- **Down** drops all of them and restores both checks.

- [ ] **Step 1: Write the failing tests**

```go
func TestMigration_AssignedSpaceColumns(t *testing.T)   // after Up: an old-style insert (no new columns) gets accessible_requested=false, space_id null
func TestAssignedSpace_ExclusionConstraint(t *testing.T) // two confirmed rows, same space, overlapping windows → 23P01; checked_in + confirmed overlapping → 23P01; touching windows [a,b) and [b,c) → ok; cancelled + confirmed → ok; both space_id null → ok
func TestAssignedSpace_WaitingCheck(t *testing.T)       // space_id set and space_waiting_since set → 23514
func TestAlerts_OneOpenSpaceUnassigned(t *testing.T)    // second open space_unassigned for the same reservation_id → 23505; after resolving the first → ok
func TestOutbox_NewTemplatesAllowed(t *testing.T)       // insert with reservation_space_changed and reservation_space_pending → ok; 'nope' → 23514
func TestMigration_AssignedSpaceDownUp(t *testing.T)    // Down then Up round-trips
```

- [ ] **Step 2: Run** `gox go test ./internal/infrastructure/database/ -run 'AssignedSpace|OneOpenSpaceUnassigned|NewTemplatesAllowed'` → FAIL.
- [ ] **Step 3: Implement** the migration.
- [ ] **Step 4: Run** the step-2 command plus `gox go test ./internal/infrastructure/database/...` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the assigned space columns, exclusion constraint and alert kind"`

---

## Task 4: Go: the accessible request at create, and the space on every reservation read

D5, D15, D21. About 300 lines.

**Files:**
- Modify: `internal/features/reservations/{service.go,create.go,http.go,read.go,ports.go,postgres/repo.go}`, `queries/reservations.sql`, `dbgen/*`, `internal/testsupport/spaces.go` (new helpers)
- Test: `internal/features/reservations/postgres/repo_test.go` (or the package's existing repo test file), `cmd/api/assigned_space_test.go`

**Interfaces:**
- `CreateInput.Accessible bool`. `NewReservation.Accessible bool` is stored as `accessible_requested`.
- `View.Space *SpaceRef` and `View.Accessible bool`, where `SpaceRef{Code, Kind string; Level, Block NameRef}` and `NameRef{Code, Name string}` marshal to D15.
- `Repo.AccessibleShortfall(ctx, lotID, reservationID int64, w Window, now time.Time) (free int, err error)` returns the live, in-service accessible spaces minus the overlapping D5 demand. `Create` refuses when `free <= 0`.
- The read queries (`GetReservationForUser`, `ListReservationsForUser`, `LockReservationForUser`, `ListReservationsOfUser`) left-join `spaces`, `lot_blocks` and `lot_levels` and return `space_code`, `space_kind`, `level_code`, `level_name`, `block_code`, `block_name` (nullable) and `accessible_requested`.
- `testsupport.SetSpaceKind(t, db, lotID int64, code, kind string)` and `testsupport.SetSpaceStatus(t, db, lotID int64, code, status string, sensorAt time.Time)`.

- [ ] **Step 1: Write the failing tests**

```go
func TestCreate_AccessibleStored(t *testing.T)          // POST {accessible:true} with 2 accessible spaces → 201, body accessible=true, space null (pending_payment)
func TestCreate_NoAccessibleSpace(t *testing.T)         // lot with no accessible space → 409 reservation.no_accessible_space; no slot load left behind (AssertSlotInvariant)
func TestCreate_AccessibleCountsPendingDemand(t *testing.T) // 1 accessible space, driver A pending accessible for 10:00 → driver B accessible 10:10 → 409; B standard 10:10 → 201
func TestCreate_AccessibleRace(t *testing.T)            // 1 accessible space, 2 drivers create accessible for the same arrival in parallel → exactly one 201, one 409
func TestReservationRead_SpaceShape(t *testing.T)       // a confirmed row with space E087 (set by SQL) → GET returns space {code, kind, level {code: N2, name: Nivel 2}, block {code: A, name: Bloque A}}; list and pay answers carry it
```

- [ ] **Step 2: Run** `gox go test ./cmd/api/ -run 'Create_Accessible|NoAccessibleSpace|ReservationRead_SpaceShape'` → FAIL.
- [ ] **Step 3: Implement** the body field (`accessible` decodes as optional bool), the stored column, the D5 check after `IncSlots`, and the read joins.
- [ ] **Step 4: Run** the step-2 command plus `gox go test ./internal/features/reservations/... ./cmd/api/ -run 'Reservation|Create|Pay'` → PASS. `TestOpenAPI_*` response checks pass.
- [ ] **Step 5: Commit** `git commit -m "feat(server): take the accessible request at booking and return the space on reads"`

---

## Task 5: Go: the chooser and the choice at confirmation

**Opus review.** D2, D3, D4, U1; Review Focus 1 and 3. About 350 lines.

**Files:**
- Create: `internal/features/reservations/{assign.go,assign_test.go}`, `cmd/api/assigned_space_race_test.go`
- Modify: `apply.go`, `ports.go`, `postgres/repo.go`, `queries/{reservations.sql,alerts.sql}`, `dbgen/*`

**Interfaces:**

```go
// assign.go
type PickInput struct {
	LotID, ReservationID int64
	Accessible           bool   // picks kind 'accessible', else 'standard'
	Window               Window
	FreeNow              bool   // window contains now: only status 'free'
	ExcludeSpaceID       int64  // 0 for none
}
type Assignment struct {
	SpaceID                                     int64
	Code, LevelCode, LevelName, BlockCode, BlockName string
}
func spaceAssignKey(lotID int64) int64                  // 0x4D505341<<32 | lotID
// (s *Service) pick takes the advisory lock, then PickSpace.
func (s *Service) pick(ctx context.Context, in PickInput) (Assignment, bool, error)
// Repo additions
LockSpaceAssignment(ctx context.Context, lotID int64) error
PickSpace(ctx context.Context, in PickInput) (Assignment, bool, error)
OpenSpaceUnassignedAlert(ctx context.Context, lotID int64, reservationPublicID uuid.UUID, reason string, now time.Time) error // on conflict do nothing
```
- `Repo.Confirm(ctx, id int64, nonce [16]byte, now time.Time, space *int64, waitingSince *time.Time) error`.
- `ApplyRow` gains `Accessible bool`, `SpaceID *int64`, `SpaceAssignedAt` and `SpaceWaitingSince *time.Time`, read by `LockReservationForApply` and `GetReservationForApply`.
- `confirm` passes the assignment to the email data (D13 keys; `space_pending: "1"` when there is no space).
- The alert reason is `no_accessible_space` for an accessible reservation, else `no_space`.

- [ ] **Step 1: Write the failing tests**

```go
func TestPickSpace_MapOrderAndKind(t *testing.T)       // standard → first standard in N1/A by code; accessible requested → first accessible; never crosses kinds
func TestPickSpace_SkipsOverlapsRetiredAndOOS(t *testing.T) // overlapping confirmed on E001 → E002; touching window → E001; retired E002 and OOS E003 skipped
func TestPickSpace_CountsCheckedIn(t *testing.T)       // checked_in on E001 with an overlapping window → E002
func TestPickSpace_FreeNow(t *testing.T)               // E001 occupied: FreeNow → E002; future window → E001
func TestConfirm_AssignsSpace(t *testing.T)            // pay → 200, space E001, space_assigned_at = now; confirmation outbox data has space_code E001, level_name Nivel 1
func TestConfirm_InWindowFullLotWaits(t *testing.T)    // create in window, then every standard space set occupied before paying (create would refuse no_space_now) → confirmed, space null, waiting_since set, one open space_unassigned {reason: no_space}, email space_pending "1"
func TestConfirm_FutureNoSpaceStaysUnassigned(t *testing.T) // accessible request, its only accessible space retired after create, future window → confirmed, space null, waiting_since null, no alert
func TestConfirm_RaceForLastAccessibleSpace(t *testing.T) // 2 accessible spaces, 2 pending accessible overlapping, then 1 set OOS; both pay in parallel → one has the remaining accessible space, the other space null + waiting (window open) + alert reason no_accessible_space; no 23P01; neither has a standard space
```

- [ ] **Step 2: Run** `gox go test ./internal/features/reservations/... ./cmd/api/ -run 'PickSpace|Confirm_'` → FAIL.
- [ ] **Step 3: Implement.**
  - `PickSpace` is one SQL statement (D2) with `limit 1`.
  - `confirm` order: `pick`, then `Confirm`, then `finalize`, then the waiting alert if needed, then `enqueue`, then `BumpLot` when `holdsNow`.
- [ ] **Step 4: Run** the step-2 command plus `gox go test -race ./cmd/api/ -run 'Pay|Apply|Reconcile'` → PASS. `TestReconcile_RaceWithPayTx2` is a known flake: rerun once and report it.
- [ ] **Step 5: Commit** `git commit -m "feat(server): assign a space at confirmation under a per-lot lock"`

---

## Task 6: Go: the reserved flag and full frames

D11; Review Focus 3 and 5. About 250 lines.

**Files:**
- Modify: `queries/availability.sql` (`ListSpaceLayout` takes `@now`), `queries/reservations.sql` (`ReservedSpacesDigest`), `internal/features/availability/{service.go,postgres/repo.go}` (`Repo.Spaces(ctx, lotID, now)`), `internal/features/reservations/{jobs.go,gateaccess.go,postgres/repo.go}`, `dbgen/*`
- Test: `internal/features/availability/postgres/repo_test.go`, `internal/features/reservations/jobs_test.go`, `cmd/api/holds_sse_test.go`

**Interfaces:**
- `availability.Repo.Spaces(ctx, lotID int64, now time.Time) (Layout, error)`. `Service.Spaces` passes `s.clk.Now()`.
- `reservations.Repo.BumpLot` also runs `NotifyLayoutChanged(lot_id)`.
- `NotifyReserved(ctx, lotID int64) error` (the same notify) is called by `GateAccess.CheckIn` and `UndoCheckIn` when the row has a space. `EntryRow` gains `SpaceID *int64`.
- `HoldBoundary`: `boundaryState` gains `reserved string`. `ReservedSpacesDigest(lot_id, now) text`. When the digest changes, `publish` notifies the layout.

- [ ] **Step 1: Write the failing tests**

```go
func TestSpaces_ReservedOnlyInWindow(t *testing.T)     // E001 assigned, window [10:00,10:35): 09:59 false, 10:00 true, 10:34 true, 10:35 false; occupied E001 in window → reserved true, state occupied
func TestSpaces_CheckedInNotReserved(t *testing.T)     // after check-in, E001 reserved false
func TestConfirmInWindow_SendsFullFrame(t *testing.T)  // SSE spaces subscriber: pay inside the window → a full frame with E001 reserved true
func TestUndoCheckIn_KeepsSpaceAndNotifies(t *testing.T) // void job returns checked_in → confirmed in window: space kept, no 23P01, full frame with reserved true
func TestHoldBoundary_ReservedDigest(t *testing.T)     // A on E001 closes at 10:35 while B on E002 opens at 10:35 (same hold count): Tick at 10:35 sends a layout notify; next Tick with no change sends none
```

- [ ] **Step 2: Run** `gox go test ./internal/features/availability/... ./internal/features/reservations/... ./cmd/api/ -run 'Reserved|FullFrame|UndoCheckIn|HoldBoundary'` → FAIL.
- [ ] **Step 3: Implement** the `@now` parameter, the notifications and the digest.
- [ ] **Step 4: Run** the step-2 command plus `gox go test ./internal/features/availability/... ./cmd/api/ -run 'Stream|Spaces|Lots|Gate'` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): show assigned spaces as reserved during the hold window"`

---

## Task 7: Go: email templates and the space in confirmation and reminder emails

D13, D14. About 250 lines, most of it template copy.

**Files:**
- Create: `internal/features/notifications/templates/{es-DO,en}/reservation_space_{changed,pending}.{subject.txt,txt,html}`
- Modify: `notifications.go` (`TplReservationSpaceChanged`, `TplReservationSpacePending`), `templates.go` (`allNames`), `dispatcher.go` (`map_url`), `templates/{es-DO,en}/reservation_{confirmed,reminder}.*`, `templates_test.go`, `dispatcher_test.go`, `internal/config/worker.go` (+ test), `cmd/worker/main.go` (pass the origin), `internal/features/reservations/jobs.go` (reminder data), `queries/reservations.sql` (`ListDueReminders` joins the space)

**Interfaces:**
- `notifications.NewDispatcher(..., webPublicURL string)` (empty means no link). `mapURL(origin, locale string, data map[string]string) string` builds D14 with `url.Values`.
- `config.WorkerConfig.WebPublicURL() string`: `WEB_PUBLIC_URL`, optional. When set, it must be an `https` origin with no path (`http://localhost…` is allowed when `APP_ENV=development`).
- es-DO copy:
  - changed, subject with `from_code`: "Tu espacio cambió: {{.to_code}}". Without it: "Ya tienes espacio: {{.to_code}}".
  - changed, body: "Tu espacio {{.from_code}} quedó ocupado o fuera de servicio. Tu nuevo espacio es {{.to_code}} · {{.level_name}} · {{.block_name}}. Tu código QR sigue siendo el mismo." Without a `from_code`, the first sentence becomes "Se liberó un espacio para ti."
  - pending, subject: "Tu espacio se asignará al liberarse uno".
  - pending, body: "Tu reserva sigue confirmada y tu código QR sigue siendo válido. Todos los espacios están ocupados en este momento; te avisaremos en cuanto te asignemos uno."
  - The confirmed and reminder emails add "Tu espacio: {{.space_code}} · {{.level_name}} · {{.block_name}}" and "Si alguien lo ocupa, te asignamos otro y te avisamos", or, when `space_pending`, "Tu espacio se asignará al liberarse uno".
  - Every email adds "Ver en el mapa: {{.map_url}}" when `map_url` is set.

- [ ] **Step 1: Write the failing tests**

```go
func TestTemplates_SpaceChanged(t *testing.T)          // es-DO and en: subject "Tu espacio cambió: E121" with from_code, "Ya tienes espacio: E121" without; body names both codes; html escapes a crafted level_name
func TestTemplates_SpacePending(t *testing.T)
func TestTemplates_ConfirmedShowsSpaceOrPending(t *testing.T)
func TestDispatcher_MapURL(t *testing.T)               // origin set + space_code E087 + level_code N2 → https://web.example/es-DO?level=N2&space=E087#lot-map; origin empty → no "Ver en el mapa" line
func TestWorkerConfig_WebPublicURL(t *testing.T)       // https://x.example ok; https://x.example/path, ftp://x → error; unset ok
func TestReminders_CarrySpace(t *testing.T)            // jobs_test: reminder data has space_code and level_name
```
`TestTemplates_ParityAndRender` covers the new names once they are in `allNames`.

- [ ] **Step 2: Run** `gox go test ./internal/features/notifications/... ./internal/config/... ./internal/features/reservations/ -run 'Templates|Dispatcher|WebPublicURL|Reminders'` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `gox go test ./cmd/worker/` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the space change and waiting emails and the space in booking emails"`

---

## Task 8: Go: the assigned space guard

**Opus review.** D7, D8, D9, D10; Review Focus 2 and 4. About 400 lines.

**Files:**
- Create: `internal/features/reservations/{guard.go,guard_test.go}`
- Modify: `ports.go`, `postgres/repo.go`, `queries/{reservations.sql,alerts.sql}`, `dbgen/*`, `internal/features/alerts/alerts.go` (`KindSpaceUnassigned`), `internal/features/audit/audit.go` (`ReservationSpaceReassigned = "reservation.space_reassigned"`), `cmd/worker/{main.go,main_test.go}`

**Interfaces:**

```go
const (
	assignedSpaceDebounce = 30 * time.Second
	reassignMinGap        = time.Minute
)
type GuardResult struct{ Assigned, Reassigned, Waiting, Resolved int }
type Guard struct{ /* s *Service */ }
func NewGuard(d Deps) *Guard                      // needs Tx, Repo, Clock, Log, Notify, Alerts, Audit
func (g *Guard) Tick(ctx context.Context, now time.Time) (GuardResult, error)
func (g *Guard) SpaceChanged(ctx context.Context, lotID int64, code string) error // D12; uses g's clock
// Repo additions
ListGuardCandidates(ctx context.Context, now time.Time, afterID int64, limit int) ([]int64, error)
ListGuardCandidatesForSpace(ctx context.Context, lotID int64, code string, now time.Time) ([]int64, error) // that space's (c)–(e) rows plus the lot's (a) and (b) rows
LockGuardCandidate(ctx context.Context, id int64, now time.Time) (GuardRow, bool, error) // GuardRow = ApplyRow + Reason string + SpaceCode string
SetSpace(ctx context.Context, id int64, space *int64, waitingSince *time.Time, assignedAt *time.Time, now time.Time) error
ResolveSpaceUnassignedAlert(ctx context.Context, reservationPublicID uuid.UUID, note string, now time.Time) (bool, error)
ResolveStaleSpaceAlerts(ctx context.Context, now time.Time) (int, error)
```
- The debounce and gap cutoffs are computed in Go and passed as `@debounce_cutoff` and `@gap_cutoff`.
- The worker job: `{Name: "assigned_space_guard", Every: 30 * time.Second}`, which logs a non-zero `GuardResult`.

- [ ] **Step 1: Write the failing tests**

```go
func TestGuard_ReassignsOccupied(t *testing.T)         // window open, E001 occupied since now−31s → E002; audit {before E001, after E002, reason occupied}, actor system; outbox reservation_space_changed from E001 to E002; lot version bumped
func TestGuard_DebounceAndGap(t *testing.T)            // occupied since now−20s → no change; reassigned at t, new space occupied since t+10s, Tick at t+45s → no change (gap); Tick at t+61s → reassigned
func TestGuard_OutOfServiceAndRetired(t *testing.T)    // OOS in window → immediate (no debounce), reason out_of_service; retired with a future window → reassigned now, reason retired
func TestGuard_WaitingThenFreed(t *testing.T)          // no eligible space → space null, waiting_since, email pending, alert open; a space frees → assigned, email "Ya tienes espacio" (from_code empty), audit reason space_freed, alert resolved with resolved_by null
func TestGuard_AccessibleWaitsForAccessible(t *testing.T) // accessible reservation, accessible spaces all occupied, standard free → waiting, never standard
func TestGuard_BackfillsSilently(t *testing.T)         // confirmed row with space null and never assigned → space set, audit reason initial, no outbox row, no alert
func TestGuard_ResolvesStaleAlerts(t *testing.T)       // waiting reservation cancelled by admin → next Tick resolves its alert with note reservation_closed
func TestGuard_IgnoresAdmittedAndClosed(t *testing.T)  // checked_in on an occupied space, a window already closed → untouched
func TestGuard_ConcurrentTicks(t *testing.T)           // two Ticks in parallel on the same candidates → one reassignment, one email (dedupe), no 23P01
```
```go
// cmd/worker/main_test.go: the job list contains assigned_space_guard every 30s.
```

- [ ] **Step 2: Run** `gox go test ./internal/features/reservations/ ./cmd/worker/ -run 'Guard|Jobs'` → FAIL.
- [ ] **Step 3: Implement** D8 per candidate in its own transaction, then `ResolveStaleSpaceAlerts`. Errors are joined, and a failing row does not stop the others (the `sweep` pattern).
- [ ] **Step 4: Run** the step-2 command with `-race` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the assigned space guard job"`

---

## Task 9: Go: post-commit hooks and the exit-criterion scenario

**Opus review.** D12; the design §11 exit criterion. About 250 lines.

**Files:**
- Modify: `internal/features/devices/http.go` (`HandlerDeps.Spaces SpaceHook`), `internal/features/lots/admin_http.go` (`AdminHandler` deps gain `Spaces SpaceHook`), `cmd/api/main.go` (wire `reservations.NewGuard`)
- Create: `cmd/api/scenario_assigned_space_test.go`
- Test: `internal/features/devices/http_test.go` (or the package's handler test), `cmd/api/admin_spaces_test.go`

**Interfaces:**
- `devices.SpaceHook` and `lots.SpaceHook`: `interface{ SpaceChanged(ctx context.Context, lotID int64, code string) error }`. A nil hook is skipped.
- `devices.Handler.postEvent` calls the hook after `process` commits, when `ev.Type == gate.EventSensorChanged`, the result is `ack` and it is not a replay.
- `lots.AdminHandler` calls it after `setService(false)` and `retireSpace` answer success.

- [ ] **Step 1: Write the failing tests**

```go
func TestDeviceEvents_SensorCallsSpaceHookAfterCommit(t *testing.T) // fake hook records (lot, E005) once; a replayed event and a rejected code do not call it; a hook error still answers 200
func TestAdminSpaces_OutOfServiceReassignsAtOnce(t *testing.T)      // reservation on E001 in window; PATCH out of service → GET reservation shows E002 without a Tick
// Exit criterion (design §11):
func TestScenario_AssignedSpaceReassigned(t *testing.T)
// 1. driver books arrival now+10 min (window open), pays → card read: space E001 · Nivel 1 · Bloque A
// 2. public snapshot: E001 reserved true, state free
// 3. sensor device: sensor.space_changed {E001, occupied:true} → 200; snapshot E001 state occupied
// 4. clock.Advance(31s); worker-built guard (reservations.NewGuard with the worker's deps) Tick
// 5. GET reservation → space E002; outbox has reservation_space_changed to the driver, data from_code E001 to_code E002;
//    audit row reservation.space_reassigned actor system; snapshot E002 reserved true, E001 reserved false
// 6. U-15: set every other standard space occupied (testsupport), sensor occupies E002, Advance(31s), Tick → space null,
//    reservation_space_pending queued, open alert space_unassigned (GET /v1/admin/reconciliation lists it)
// 7. sensor frees E010 → the hook assigns E010 at once (no Tick); alert resolved, automatic true; email "Ya tienes espacio: E010"
// 8. QR still admits at the gate (QR entry returns check-in)
```

- [ ] **Step 2: Run** `gox go test ./internal/features/devices/ ./cmd/api/ -run 'SpaceHook|OutOfServiceReassigns|Scenario_AssignedSpace'` → FAIL.
- [ ] **Step 3: Implement** the hooks and the wiring.
- [ ] **Step 4: Run** the step-2 command plus `gox go test ./cmd/api/ -run 'Device|Sensor|AdminSpaces|Scenario'` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): reassign on sensor and admin space changes and add the assigned space scenario"`

---

## Task 10: Go: admin reservation detail and the alert kind in monitoring

D9, D10, D15. About 150 lines.

**Files:**
- Modify: `internal/features/reservations/{admin_read.go,admin_http.go,postgres/repo.go}`, `queries/{reservations.sql,audit.sql}`, `dbgen/*`, `internal/features/monitoring/filters.go` (`alertKinds`)
- Test: `cmd/api/admin_reservations_test.go`, `cmd/api/admin_alerts_test.go`

**Interfaces:**
- `AdminReservationDetailRow` gains `Space *SpaceRef`, `Accessible bool` and `SpaceHistory []SpaceHistoryEntry`. `SpaceHistoryEntry{At time.Time; From, To *string; Reason string}` reads `audit_log` (`entity_type 'reservation'`, `entity_id` the public id, action `reservation.space_reassigned`) ordered by `occurred_at, id`, at most 50.

- [ ] **Step 1: Write the failing tests**

```go
func TestAdminReservationDetail_SpaceAndHistory(t *testing.T) // after one guard reassignment: space E002, space_history [{from E001, to E002, reason occupied}]
func TestAdminAlerts_ListsSpaceUnassigned(t *testing.T)       // ?kind=space_unassigned → the open alert, reason no_space, reservation_id lifted
```

- [ ] **Step 2: Run** `gox go test ./cmd/api/ -run 'AdminReservationDetail_Space|ListsSpaceUnassigned'` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `gox go test ./cmd/api/ -run 'Admin(Reservation|Alert)|OpenAPI'` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): show the assigned space and its history on the admin reservation detail"`

---

## Task 11: Web: the assigned space on the card, QR panel and detail, and the accessible checkbox

D16, D17. About 300 lines.

**Files:**
- Create: `apps/web/src/features/reservations/components/AssignedSpace.tsx`
- Modify: `ActiveReservationCard.tsx`, `components/ActiveReservationBlock.tsx`, `qr/QrPanel.tsx`, `reserve/{ReserveForm.tsx,reserve-errors.ts}`, `useActiveReservations.ts`, web locale files
- Test: `components/components.test.tsx`, `home.test.tsx`, `qr/qr.test.tsx`, `reserve/ReserveForm.test.tsx`, `useActiveReservations.test.tsx`

**Interfaces:**
- `AssignedSpace({ reservation }: { reservation: Reservation })`. It renders `assignedSpace()` per D16 and nothing when `null`. The link is `next-intl` `Link` to `{pathname: '/', query: spaceMapQuery(space), hash: 'lot-map'}`.
- `ReserveForm` gets a `Checkbox` (`components/ui/Checkbox`) labelled "Necesito un espacio accesible" and sends `accessible`. `reservation.no_accessible_space` maps to a form-level error next to the checkbox and keeps the chosen time.
- `useActiveReservations` reads `${available}:${effective_holds}` plus `:${version}` while `list.some(r => r.status === 'confirmed' && windowOpen(r, now))`.

- [ ] **Step 1: Write the failing tests**

```ts
test('card shows "Tu espacio: E087 · Nivel 2 · Bloque A", the note and a link to /?level=N2&space=E087#lot-map')
test('card shows "Asignando espacio…" and the waiting note for a confirmed reservation without a space')
test('checked-in and pending reservations show no space line')
test('QR panel shows the space under the code')
test('reserve form sends accessible true when checked, false by default')
test('reserve form shows the no-accessible-space message next to the checkbox and keeps the time')
test('active reservations refetch on a version change only while a window is open')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/reservations` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `npm run typecheck -w apps/web && npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): show the assigned space and take the accessible request"`

---

## Task 12: Web map: the reserved state, the driver's own space, and the tokens

D18. About 300 lines.

**Files:**
- Modify: `apps/web/src/features/lot/components/{SpaceCell.tsx,MapLegend.tsx,SpaceMap.tsx,SpacesSummary.tsx,FreeSpacesList.tsx,SpaceMap.test.tsx,components.test.tsx}`, `features/lot/{LotLive.tsx,LotSection.tsx}`, `app/[locale]/(public)/page.tsx`, `design/tokens.css`, mobile `global.css` and `design/tokens.ts` (tokens only), `scripts/{check-design-tokens.mjs,check-design-tokens.test.mjs}`, web locale files

**Interfaces:**
- `SpaceCell({ space, highlighted }: { space: SpaceState; highlighted?: boolean })`. `data-state` becomes `reserved` when `state === 'free' && space.reserved`. `data-yours` is set when highlighted.
- `MapLegend({ showYours }: { showYours?: boolean })` gains "Reservado" and, when `showYours`, "Tu espacio".
- `SpaceMap` gains `highlight?: string`. The section that holds it has `id="lot-map"` on the map region.
- `LotLive` gains `highlight?: string`. `LotSection` reads the `level` and `space` search params (`page.tsx` passes them), validated with `SPACE_CODE_PATTERN` and the level-code pattern. Without the params, it falls back to the signed-in driver's `assignedSpace()` from `useActiveReservations` (client side, inside `LotLive`).
- The text summary: "Nivel 1 · 12 libres · 3 reservados de 70" (the reserved part only when > 0). Below the summary, "Tu espacio: E087" when highlighted on that level.

- [ ] **Step 1: Write the failing tests**

```ts
test('a free reserved space draws the reserved bay with the bookmark glyph; an occupied reserved space draws a car')
test('legend lists Reservado; Tu espacio only with showYours')
test('?level=N2&space=E087 opens Nivel 2 and highlights E087')
test('signed-in driver with an assigned space sees it highlighted without params')
test('an invalid space param is ignored')
test('summary counts reserved apart from free; FreeSpacesList omits reserved')
```
```js
// check-design-tokens.test.mjs
test('space-reserved is required and passes 3:1 on surface')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/lot && npm run test:scripts` → FAIL.
- [ ] **Step 3: Implement** the cell, the legend, the params and the tokens in all three files.
- [ ] **Step 4: Run** the step-2 command plus `npm run check:tokens && npm run check:layout && npm run typecheck -w apps/web` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): show reserved spaces and the driver's own space on the map"`

---

## Task 13: Web admin: the reservation detail and the alert kind

D9, D10, D15. About 150 lines.

**Files:**
- Modify: `apps/web/src/features/admin/reservations/{ReservationDetail.tsx,reservations.test.tsx}`, the alerts list and detail components under `features/admin/` that label kinds (and their tests), web locale files (`admin.reservations.space*`, `admin.alerts.kinds.space_unassigned`, `admin.alerts.reasons.no_space|no_accessible_space`)

**Interfaces:**
- The detail adds rows "Espacio asignado" (code · level · block, "Sin espacio" when null, and "Accesible solicitado" when `accessible`).
- It adds a "Cambios de espacio" list from `space_history`: time, "E117 → E121" (null reads "—"), and the reason label (`initial` "Asignación inicial", `occupied` "Ocupado por otro vehículo", `out_of_service` "Fuera de servicio", `retired` "Espacio retirado", `space_freed` "Se liberó un espacio").

- [ ] **Step 1: Write the failing tests**

```ts
test('detail shows the assigned space and the history oldest first')
test('detail shows Sin espacio for a waiting reservation')
test('alerts list labels space_unassigned and its reason')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): show the space history and the space alert in the admin"`

---

## Task 14: Mobile: reservation screens and the accessible switch

D16, D17. About 300 lines.

**Files:**
- Create: `apps/mobile/src/features/reservations/components/AssignedSpace.tsx`
- Modify: `ActiveReservationCard.tsx`, `ReservationDetailScreen.tsx`, `qr/QrBlock.tsx`, `reserve/{ReserveScreen.tsx,reserve-errors.ts}`, `useActiveReservations.ts`, mobile locale files
- Test: `home.test.tsx`, `ReservationDetail.test.tsx`, `qr/qr.test.tsx`, `reserve/ReserveScreen.test.tsx`, `useActiveReservations.test.tsx`, `reservations.layout.test.tsx`

**Interfaces:**
- Same rule as Task 11. "Ver en el mapa" is `router.push({pathname: '/home/map', params: spaceMapQuery(space)})`.
- The checkbox reuses `components/ui/Checkbox`.
- The saved offline QR (`savedQr`) is unchanged: the space can change, so it is not stored.

- [ ] **Step 1: Write the failing tests**

```ts
test('card shows Tu espacio with level and block and a map link to /home/map?level=N2&space=E087')
test('card shows Asignando espacio… for a confirmed reservation without a space')
test('QR block shows the space')
test('reserve screen sends accessible and shows the no-accessible-space error')
test('space line fits 360 dp with a 10-char code and 40-char level and block names at font scale 1.3')
test('active reservations refetch on a version change only while a window is open')
```

- [ ] **Step 2: Run** `npm test -w apps/mobile -- src/features/reservations` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `npm run typecheck -w apps/mobile && npm run check:i18n && npm run check:layout` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(mobile): show the assigned space and take the accessible request"`

---

## Task 15: Mobile map: the reserved state, the driver's own space and the home preview

D18, D19. About 250 lines.

**Files:**
- Modify: `apps/mobile/src/features/lot/{LotMapScreen.tsx,components/{SpaceCell.tsx,MapLegend.tsx,SpaceMap.tsx,MapPreviewCard.tsx,SpacesSummary.tsx}}`, `app/(tabs)/home/map.tsx`, mobile locale files (`spaces.legend.reserved|yours`, the reserved summary)
- Test: `LotMapScreen.test.tsx`, `lot.layout.test.tsx`, `map-layout.test.ts`, the components tests

**Interfaces:**
- The mobile `SpaceCell({ space, highlighted })` and `MapLegend({ showYours })` mirror Task 12 (the tokens already exist from Task 12). The grid stays hidden from assistive tech. The summary text carries the reserved count and "Tu espacio: E087".
- `LotMapScreen` reads `useLocalSearchParams<{ level?: string; space?: string }>()`, validated with the code patterns, and otherwise defaults to the driver's `assignedSpace()` from `useActiveReservations`.
- `MapPreviewCard` shows the driver's level with their space highlighted, else the first level (D19).

- [ ] **Step 1: Write the failing tests**

```ts
test('a reserved free cell draws the reserved bay; the legend lists Reservado; Tu espacio only when highlighted')
test('route params level=N2 and space=E087 open Nivel 2 and highlight E087; a bad param is ignored')
test('home preview shows the driver level with their space highlighted, else Nivel 1')
test('the map and preview fit 360 dp with the highlight ring and a 10-char code')
```

- [ ] **Step 2: Run** `npm test -w apps/mobile -- src/features/lot` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `npm run typecheck -w apps/mobile && npm run check:i18n && npm run check:layout` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(mobile): show reserved spaces and the driver's own space on the map"`

---

## Task 16: Simulator: inject a car into a chosen space

D20. About 120 lines.

**Files:**
- Modify: `internal/simulator/{control.go,runner.go,car.go,control_test.go,car_test.go}`, `apps/web/src/features/simulator/{InjectForm.tsx,api.test.ts}`, web locale files (`simulator.inject.space`, "Espacio (opcional)")

**Interfaces:**
- `injectRequest.Space *string` (`validate:"omitnil,spacecode"`, upper-cased) → `InjectParams.Space string` → `Car.WantSpace`.
- `FleetSim.park` takes `WantSpace` from `f.free` when it is present there, else picks a random space as today.

- [ ] **Step 1: Write the failing tests**

```go
func TestPark_WantedSpaceWhenFree(t *testing.T)   // free list has E087 → parks in E087, sensor event names E087
func TestPark_WantedSpaceTakenFallsBack(t *testing.T)
func TestControl_InjectSpacePattern(t *testing.T) // space "e087" → E087 accepted; "E-0123456789" → 422 pattern
```
```ts
test('inject form sends space when filled and omits it when empty')
```

- [ ] **Step 2: Run** `gox go test ./internal/simulator/ -run 'Park_Wanted|InjectSpace' && npm test -w apps/web -- src/features/simulator` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(simulator): let the console park a car in a chosen space"`

---

## Task 17: Docs: spec, architecture, superseded decision and demo

About 200 lines of prose.

**Files:**
- Modify: `docs/spec.md`, `docs/architecture.md`, `docs/client-changes-demo-script.md`, `CLAUDE.md`

**Content:**
- **`spec.md`:**
  - FR-RES-2 now reads "pool-based capacity with an assigned space shown to the driver (item 51)".
  - §9.1 gains the two tokens.
  - New §10.2 **item 51**, "Client changes slice 2 (Assigned space)", with sub-items:
    1. Developer calls 4 and 9, as built.
    2. D1–D22, one line each.
    3. U1 and the user's answer.
    4. The contract additions, pending the second developer's approval:
       - `ReservationSpace`, plus `space` and `accessible` on reads;
       - `accessible` on create;
       - `space` and `space_history` on the admin detail;
       - `AlertKind` `space_unassigned` and the error `reservation.no_accessible_space`;
       - inject-car `space`;
       - the two email templates and `WEB_PUBLIC_URL`.
    5. Known limits:
       - the worst-case reassignment latency is 60 s (debounce plus tick);
       - the card refreshes within about 10 s, and only during the window;
       - the saved offline QR does not show the space;
       - the seed has no accessible space (D21);
       - old web bundles and the installed APK fail on reservation reads until updated.
    6. Deploy notes (Global Constraints).
- **`architecture.md`:**
  - §6: `reserved` and the full-frame rule (D11).
  - §7:
    - a lock-order addendum row, "Space assignment: `lot_occupancy` (window open) → `reservations` → advisory lock → `spaces` (read) → `payments` → `reconciliation_alerts` → `audit_log` → `outbox`";
    - the exclusion constraint in the invariants table.
  - §10: the `assigned_space_guard` job and `WEB_PUBLIC_URL`.
  - §11.1: the new columns.
  - §15: the deploy order.
- **`client-changes-demo-script.md`,** section "Slice 2 - Assigned space" (written, not yet run), steps:
  1. As admin, mark E001 and E002 accessible ("Editar espacio").
  2. The driver books 10 minutes ahead and pays. The card and QR show "Tu espacio: E003 · Nivel 1 · Bloque A".
  3. "Ver en el mapa" opens Nivel 1 with E003 highlighted and "Reservado".
  4. In the simulator console, inject a ticket car with space E003.
  5. Within a minute, the card shows E004 and the email "Tu espacio cambió: E004" arrives. The admin detail lists the change.
  6. A second driver checks "Necesito un espacio accesible" and gets E001.

  Device checklist: TalkBack, NVDA, 360 dp, font scale 1.3, 200% web zoom, and the reserved legend.
- **`CLAUDE.md`:** the client-changes row gains slice 2 on `feat/client-assigned-space`, not merged, with the deploy order.

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Check** that every D-number, errcode and template named in item 51 exists in this plan and in the code (`grep`).
- [ ] **Step 3: Commit** `git commit -m "docs: record the assigned space slice decisions and demo"`

---

## Task 18: CI-equivalent run (full suites)

- [ ] **Step 1: JS.** Run every command in `CLAUDE.md` "Checks", in order:

```bash
npm run check:react && npm run check:i18n && npm run check:layout && npm run check:tokens && npm run test:scripts
npm run typecheck -w packages/contracts && npm run typecheck -w apps/web && npm run typecheck -w apps/mobile
npm run lint -w apps/web && npm run lint -w apps/mobile
npm test -w packages/contracts && npm test -w apps/web && npm test -w apps/mobile
npm run build -w apps/web
(cd apps/mobile && npx expo install --check)    # known drift, deferred to M5: report, do not fix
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
- [ ] **Step 5:** Report the results, the `expo install --check` drift and any flake. Ask the user before merge or push.

---

## Self-review

- **Spec coverage:**

  | Design item | Tasks |
  |---|---|
  | §6.2 `space_id`, `accessible_requested` | T3, T4 |
  | §6.2 choice at confirmation, tie-break | T5 (D2–D4) |
  | §6.2 accessible refused at booking | T4 (D5); the loser at confirm is U1 |
  | §6.2 hold shown only in the window (U-2), window from the policy | T6 (D6, D11) |
  | §6.2 reassignment (U-3), job and sensor path, R2 debounce | T8, T9 |
  | §6.2 waiting state (U-15), alert, auto-resolve | T5, T8, T10 |
  | §6.2 accessible only to accessible (call 9) | T5, T8 |
  | §6.2 audit `reservation.space_reassigned`, emails | T7, T8 |
  | §7.1 reserved on every map (U-4), own space highlighted | T6, T12, T15 |
  | §7.4 card, QR, confirmation and reminder emails, map link | T7, T11, T14 |
  | §7.4 accessible checkbox | T11, T14 |
  | §7.4 admin detail and history | T10, T13 |
  | §4 FR-RES-2 superseded | T17 |
  | §11 exit criterion | T9 `TestScenario_AssignedSpaceReassigned`, T17 demo |
  | §11 demo (a car parks in the driver's space on cue) | T16 (D20) |
  | §12 race tests | T4 `TestCreate_AccessibleRace`, T5 `TestConfirm_RaceForLastAccessibleSpace`, T8 `TestGuard_ConcurrentTicks` (reassignment versus gate admission: `TestGuard_IgnoresAdmittedAndClosed` plus the row lock) |

- **Type consistency:**
  - `PickInput` and `Assignment` (T5) are used by T8.
  - `SpaceRef` (T4) is used by T10.
  - `assignedSpace` and `spaceMapQuery` (T2) are used by T11, T12, T14 and T15.
  - `SpaceHook.SpaceChanged(ctx, lotID, code)` (T9) matches `Guard.SpaceChanged` (T8).
  - `Repo.Spaces(ctx, lotID, now)` (T6) has every caller updated in T6.
- **Proportion:** the plan holds signatures, rules and test names. Bodies are left to the implementers.
