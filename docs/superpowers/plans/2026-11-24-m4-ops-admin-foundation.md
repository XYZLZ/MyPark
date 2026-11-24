# M4 Slice 1 — Ops and the Admin Foundation: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build M4 slice 1 (Ops) on `feat/m4-ops`. It covers migration 00012, the admin action pattern (reason + audit), the admin BFF and admin stream, the live dashboard, admin reservations (read and cancel), stays (read, force-close, lost ticket), lot settings with opening hours, closure windows that cancel and refund overlapping reservations, spaces in and out of service, and the heartbeat, snapshot, reconciliation and closure-boundary worker jobs.

**Architecture:**
- Contract first. The slice's operations go into `apps/server/api/openapi.yaml` with `x-mypark-pending: m4-ops`. Each Go task removes the marker of the operations it serves.
- **Go.**
  - Admin behavior lives in the feature that owns the rows:
    - `reservations`: admin read, admin cancel, closure cancel.
    - `gate`: stays.
    - `lots`: lot, spaces, closures.
  - A new `internal/features/admin` package holds the shared reason rule and the pilot-lot resolver.
  - A new `internal/features/ops` package owns the dashboard, system status, the admin stream and the jobs that span features.
  - `lots` reaches `reservations` only through a port (`lots.ReservationCanceller`) that `reservations` implements. This follows the `payments.OutcomeApplier` pattern, so `lots` never imports `reservations`.
- **Notifications.** `reservation_changed` and `alert_changed` come from Postgres triggers created in 00012, not from every write path (plan decision P3). The API's pubsub listener feeds them into a new admin hub in `ops`, next to the availability hub.
- **Web.** Admin routes live under `app/[locale]/(admin)/admin/`. Containers go in `features/admin/<area>`, presentational parts in `components/admin`. A dedicated BFF (`app/api/admin/v1/[...path]`, plus a streaming `stream/route.ts`) has its own allow-list. It re-checks the admin role on every request.

**Tech Stack:**
- Go 1.27, stdlib ServeMux, pgx/v5, sqlc, goose, PostgreSQL 18 (`tstzrange`, GiST exclusion via `btree_gist`, `RETURNING old.*/new.*`). No new Go module.
- Web: Next.js 16.4.5, React 19.3, next-intl 4, TanStack Query 5, zustand 5, rhf + zod 4, Tailwind 4, vitest 5.
- **One new web dependency:** `recharts` (major 3, exact version pinned in Task 18).
- openapi-typescript in `packages/contracts`.

**Spec:** `docs/superpowers/specs/2026-11-24-m4-admin-analytics-tariffs-design.md` (cited as "design §N" or "M4-N"). Slice 1 is the §11 row "1 Ops". Also binding: `docs/spec.md`, `docs/architecture.md`, `docs/policies.md`. Executors keep the design open; this plan does not copy its tables.

## Plan decisions (gaps and contradictions resolved while planning)

| # | Decision | Why |
|---|---|---|
| P1 | The pending marker is `x-mypark-pending: m4-ops`. `pendingSliceID` in `cmd/api/openapi_test.go` widens to `^((S\|C)[0-9.]+\|m4-(ops\|config\|analytics\|monitoring))$` | The current regex `^(S\|C)[0-9.]+$` rejects the design's marker |
| P2 | **Closure vs booking lock.** `Create` locks the lot row `FOR SHARE` (new query `LockLotForBooking`). Scheduling a closure locks it `FOR NO KEY UPDATE` (`LockLotForClosure`). Neither lock blocks FK inserts (`FOR KEY SHARE`). The lock order becomes `lots` → `lot_occupancy` → `reservations` → … (M3B-14 plus one leading entry). Quote stays unlocked | Design §10 rule 3 says create "already takes" a lot row lock. It does not: `GetLotForReservation` is an unlocked read |
| P3 | `reservation_changed` (`lot_id:public_id:status`) is sent by an `after insert or update of status` trigger on `reservations`. `alert_changed` (`lot_id:public_id`) is sent by an `after insert or update of resolved_at` trigger on `reconciliation_alerts` | About 11 write paths change a reservation's status. A trigger covers every path, including future ones, inside the same transaction (design §7 asks for "same transaction") |
| P4 | Force-close uses `gate.CanForceClose(from Status) bool` (active or paid) and a new `ForceCloseStay` query. It never touches `paid_at`, inserts no zero payment, and clears `exit_authorized_at`. `entry_pending`, `exited` and `voided` answer `409 stay.not_closable` | The shared transition map has no `active → exited`, and `SetStayExited` stamps `paid_at`. An uncounted `entry_pending` stay must not decrement occupancy |
| P5 | Admin lost ticket rotates the code exactly as the device does (`MarkStayLost`). It returns the new `ticket_code` **once** in the response. The web shows it in a once-only dialog, and it is never stored in react-query or the URL (design §9.2 "Secrets"). A non-ticket stay answers `409 stay.not_ticket` | The DB allows `lost_ticket` only on ticket stays, and the old code stops working, so the driver needs the new one to exit |
| P6 | A lot status flip (closure, boundary job, reopen) and a space in/out of service call `BumpOccupancy(delta 0)`, then `NotifyLotChanged`. A NOTIFY without a version bump is not enough | `availability.newerVersion` drops a push that is not newer than what the stream sent |
| P7 | `opening_hours` stays `{always_open: bool}` and gains an optional `weekly`, which is present only when `always_open` is false. The public contract (`lotSchema`, strict) is extended additively. Web and mobile `LotInfo` show the weekly table | `lotSchema` is `z.strictObject`. The installed review APK breaks only when an admin saves a weekly schedule; rebuild it after deploying (user decision U1) |
| P8 | New error codes need `errors.<code>` keys in **both** web and mobile locales. The new validation rule `after` goes into `VALIDATION_RULES` and both apps | `check-i18n-parity.mjs` requires the `errors.*`/`validation.*` catalog in both apps, even though `admin.*` is web-only |
| P9 | Codes added to the design §6.4 list: `stay.not_found`, `stay.not_ticket`, `lot.closure_not_found`, `lot.closure_not_upcoming`. Validation rule added: `after` (closing time after opening, `to` on or after `from`) | The endpoints need them; the design's list has no 404 for stays or closures |
| P10 | Admin endpoints act on the **pilot lot**: the lot with the lowest id (`admin.PilotLot`). No `lot_id` parameter in slice 1 | The design's paths (`/lot`, `/spaces`) carry no lot id, and the UI assumes the single lot (§1.3) |
| P11 | **Bell:** in slice 1 the header bell is a non-link badge (`role="status"`, label "N alertas abiertas"). Slice 4 makes it a link to `/admin/alerts`. **Nav:** only groups with finished screens appear: Inicio, Reservas, Monitoreo (Estadías, Simulador), Configuración (Parqueo, Espacios), Cerrar sesión. Usuarios and Reportes arrive with slices 2 and 3 | "Every screen finished" (M4-1) rules out stub routes |
| P12 | Web layout at 360 px and 1280 px is covered by vitest class assertions and a demo-script check, not by `check:layout` | `check:layout` scans `apps/mobile/src` only, so design §9.3's claim is wrong |
| P13 | Refund reasons follow M4-37. A queued refund's `refunds.reason` always equals the reservation's `refund_reason`. New constants: `payments.RefundFacilityClosed = "facility_closed"`, `payments.RefundAdminOverride = "admin_override"` | M4-15 ("reason=admin_override") is superseded by M4-37 |
| P14 | A closure cancels a `pending_payment` reservation even with a fee charge in flight. A later success then lands in `Apply`'s default branch. That branch becomes an expected path: for a reservation `cancelled` with `refund_reason` null or `facility_closed` by `system`, it queues a `facility_closed` refund and logs at Info | Driver cancel refuses with `payment.in_progress`, but a closure cannot refuse |
| P15 | The admin stream ends after `jwt.AccessTTL` (15 min) from connect. The client reconnects silently, and the web proxy refreshes the cookie on that request | `authz.Principal` carries no token expiry, and a demoted admin must lose the stream |
| P16 | The snapshot job ticks every 30 s and inserts `captured_at = now.Truncate(5 min)` with `on conflict do nothing`. That gives one row per wall-aligned 5-minute bucket across replicas | `jobs.Job` tickers start at process start, not on the wall clock |
| P18 | The admin area uses native `<dialog>` confirmations (`ReasonDialog`, `OnceSecretDialog`) as design §9.2 specifies. CC-22 ("no custom modals", M1 clients design) stays binding for driver screens only | Design §9.2 (approved later) requires a reason dialog and a show-once secret dialog; a reviewer applying CC-22 to admin would otherwise reject Tasks 20, 23 and 24 |
| P19 | Admin stream caps are keyed by **user**, not IP: the connect rule is `ratelimit.AdminStreamUser` (KeyUser, 10/min), and a new `ops.UserStreamCaps` (per user 3, total `ADMIN_SSE_MAX_STREAMS`) | Every admin reaches Go through the BFF, so they share one IP (CLAUDE.md: Vercel's IP bucket) |
| P17 | The admin cancel email and the closure email reuse `reservation_cancelled` with a new `cancelled_by` datum. Branches: admin ("El parqueo canceló tu reserva"), system + `facility_closed` ("El parqueo estará cerrado"), driver (unchanged). Web and mobile reservation detail show "Cancelada por el parqueo" when `cancelled_by` is `admin` or `system` | Today the template says "no reembolsable una vez pasada la hora de llegada" for every `refund_status = none`, which is false for an admin cancel before arrival |

## Decisions for the user

- **U1.** After an admin first saves a weekly schedule, the installed review APK fails to parse the lot (strict schema). Rebuild the APK from this branch after deploy (P7).
- **U2.** Slice 1 touches mobile, which the design does not mention: the `errors.*`/`validation.after` keys (P8) and Task 27 (weekly hours, "Cancelada por el parqueo").
- **U3.** Contract additions beyond design §6.4 (P9: `stay.not_found`, `stay.not_ticket`, `lot.closure_not_found`, `lot.closure_not_upcoming`, rule `after`) need both developers' approval.
- **U4.** Change notifications come from DB triggers instead of write paths (P3).
- **U5.** Admin endpoints act on the pilot lot only (P10).
- **U6.** Slice-1 nav shows only finished sections, and the bell is a non-link count until slice 4 (P11).
- **U7.** Admin dialogs override CC-22 in the admin area only (P18).

## Global Constraints

- **Skills.**
  - Go: load `.claude/skills/golang-patterns/SKILL.md`, `.claude/skills/golang-pro/SKILL.md`, `C:\Users\benja\.claude\skills\go-testing\SKILL.md`.
  - SQL and migrations: `.claude/skills/supabase-postgres-best-practices/SKILL.md`.
  - Web: `.claude/skills/next-best-practices/SKILL.md`, `.claude/skills/react-best-practices/SKILL.md`, `.claude/skills/composition-patterns/SKILL.md`, `.claude/skills/tailwind-css-patterns/SKILL.md`, `.claude/skills/accessibility/SKILL.md`, `.claude/skills/zod/SKILL.md`.
  - Charts (Tasks 18, 22): the `dataviz` skill.
  - Every task: `superpowers:test-driven-development`.
  - The repo docs win over any skill.
- **Dialogs (P18).** The admin area uses native `<dialog>` confirmations per design §9.2. CC-22 ("no custom modals") still applies to every driver screen.
- **Go.**
  - Go 1.27, module `github.com/XYZLZ/MyPark/apps/server`, modern idioms (`errors.AsType`, `t.Context()`, `wg.Go`).
  - No new module.
  - Business time is always `@now` from `clock.Clock` (spec §10.2 item 40.3). `now()` appears only in `created_at` defaults.
- **Transactions.**
  - Admin mutations run `SetTxLimits` (`lock_timeout 1s`, `statement_timeout 2s`).
  - Lock order (P2): `lots` (share / no key update) → `lot_occupancy` → `reservations` (ascending id) → `reservation_slot_loads` (ascending `slot_start`) → `stays` → `payments` → `refunds` → `users` → inserts (`reconciliation_alerts`, `outbox_messages`, `audit_log`, `lot_closures`).
  - No network I/O inside a transaction.
- **Admin actions (M4-7, M4-35).**
  - Every mutation takes `reason`, trimmed, 3..500 characters. A failure is `422 admin.reason_required` with `details {min: 3, max: 500}`.
  - It writes exactly one `audit_log` row in the same transaction, with `actor_kind = admin`, `actor_user_id`, `reason`, and non-PII `before`/`after`.
  - Audited reads (M4-34): `reservation.viewed` and `stay.viewed` on detail GETs. `admin.searched` on a list call with `q` or `plate`, where `after.query_hash` = the first 12 hex characters of `sha256(q|plate)`, never the value. Plain lists are not audited.
  - Every service re-checks `p.Is(authz.RoleAdmin)` (design §13) and answers `403 auth.forbidden` otherwise.
- **Routes.**
  - Every new route is `router.Policy{Roles: router.AdminOnly}`. Mutations carry `Limit: &ratelimit.AdminWriteUser` (60/min per admin, design §13).
  - Each endpoint task adds its rows to `cmd/api/authz_matrix_test.go`: the `matrix` request builders and the access/limit table.
  - Lists use keyset pagination, `limit` 1..100 (default 50), with an opaque cursor from `infrastructure/keyset` (M4-31).
- **Contract.**
  - Request schemas have `additionalProperties: false`.
  - Every error is a catalog code with `errors.<code>` in es-DO and en in `apps/web/src/i18n/messages/` **and** `apps/mobile/src/lib/i18n/locales/` (P8).
  - Contract changes need both developers' approval (policies §2.2).
- **Web.**
  - UI copy only via i18n, es-DO (source) and en. `admin.*` keys are web-only (not in `SHARED_NAMESPACES`).
  - Tokens only (`check:tokens`). **No new tokens:** charts use existing CSS variables.
  - Server data in RSC props or TanStack Query. The browser never holds a token. Secrets (`ticket_code`) never go into react-query, a store, the URL or a log.
  - Times are shown in `America/Santo_Domingo` and the active locale.
  - Tests stub at the fetch boundary with `stubFetch`/`jsonResponse` (`apps/web/src/testing/fetch.ts`) and typed fixtures from `@mypark/contracts/fixtures`. No MSW (design §14 says MSW; M3C-38 chose fetch stubs and stays binding). Route-handler tests start with `// @vitest-environment node`.
- **Go commands.** Run them from `apps/server`, with the M3 helper:

  ```bash
  gox() { MSYS_NO_PATHCONV=1 docker run --rm -v "$(cd ../.. && pwd -W)":/repo -w /repo/apps/server \
    -v mypark-gomod:/go/pkg/mod -v mypark-gocache:/root/.cache/go-build \
    -e TEST_DATABASE_URL='postgres://postgres:test@host.docker.internal:55432/postgres?sslmode=disable' \
    golang:1.27 "$@"; }
  ```

  - Tests: `gox go test -race ./...`.
  - sqlc: `gox go tool sqlc generate -f internal/infrastructure/database/sqlc.yaml`.
  - Codes: `gox go generate ./internal/domain/errcodes/...`.
  - The test DB container is `docker run -d --name mypark-pg-test -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:18`.
- **JS commands.** Run from the repo root. Quote paths containing `(` or `[`. Use npm workspaces only: edit `package.json`, then run root `npm install`.
- **Commits.**
  - Conventional Commits, scopes `server|contracts|web|mobile|deps|docs`. **No Co-Authored-By and no AI attribution of any kind.**
  - One work-unit commit per task, ≤ 400 hand-written changed lines. Generated files (`dbgen`, `openapi.d.ts`, `error-codes.ts`, `package-lock.json`) don't count.
- **Sensitive tasks.**
  - Tasks 8, 9, 11, 12, 14 and 16 are marked **Opus review**: the task-scoped review runs on opus.
  - Task 17 is **Sensitive (BFF)**. It needs the PR template's security checklist plus `review-risk` or `/security-review`.

## Review Focus

1. **A closure scheduled "now" arrives a few hundred ms late.** The form sends the current minute, and the request lands after it. Expected: a `starts_at` within 60 s in the past is normalized to `@now`. An older one is `422 lot.closure_invalid`. Test: Task 9 `TestSchedule_StartsAtSlightlyPastIsNow`.
2. **Booking racing a closure.** A driver's create overlaps a closure being scheduled in parallel. Expected: either the create commits first and the closure cancels it with a refund, or the closure commits first and the create gets `409 reservation.facility_closed`. Never a confirmed booking inside a closure, and never a deadlock. Test: Task 8 `TestCreate_RacesClosure`.
3. **Force-close or lost ticket on a stay in the wrong state.** `entry_pending`, `exited`, `voided`; lost ticket on an employee or reservation stay; an unknown or garbage id. Expected: `409 stay.not_closable` with `details.status`, `409 stay.not_ticket`, and the same `404 stay.not_found` body for unknown and garbage ids. Occupancy is untouched, and `AssertOccupancyInvariant` holds. Test: Task 12 `TestForceClose_InvalidStates`, `TestMarkLost_NotTicket`, `TestAdminStays_GarbageIDsAre404`.
4. **Search inputs typed by staff.** `q` as a mixed-case uuid prefix (`019A3F`), an email with spaces or uppercase, a plate with a hyphen or a space (`a-123 456`), an empty `q=`. Expected: the uuid prefix is matched case-insensitively and the email trimmed and case-insensitive. The plate is normalized with `vehicles.NormalizePlate`. An empty `q` means no filter. A `q` over 100 characters is `422 validation.failed max`. Never a 500. Test: Task 10 `TestAdminReservations_SearchInputs`.
5. **The admin stream outlives its admin or the platform.** The admin is demoted, the token expires, or Vercel cuts a long response. Expected: the Go stream ends after `jwt.AccessTTL`, and a reconnect through the BFF re-checks the role (403 → the client stops and shows the session-ended state). A network cut reconnects with backoff, falling back to polling `/dashboard` every 30 s after 45 s without a frame. Test: Task 16 `TestAdminStream_EndsAtTokenTTL`; Task 17 `stream route answers 403 for a demoted admin`; Task 21 `falls back to polling after 45 s without frames`.

---

## File Structure

```
apps/server/
├─ api/openapi.yaml                                   # T2, markers removed per task
├─ cmd/api/{main.go, openapi_test.go, authz_matrix_test.go, logleak_test.go,
│           admin_lot_test.go, admin_spaces_test.go, admin_closures_test.go, admin_reservations_test.go,
│           admin_cancel_test.go, admin_stays_test.go, admin_dashboard_test.go, admin_stream_test.go}
├─ cmd/worker/{main.go, main_test.go}                 # T9, T13, T14
├─ internal/config/{config.go, config_m4_test.go}     # T16 ADMIN_SSE_MAX_STREAMS
├─ internal/domain/errcodes/errcodes.go               # T1
├─ internal/features/
│  ├─ admin/{reason.go, reason_test.go, pilot.go, search.go}                       # T5
│  ├─ audit/{audit.go, postgres/recorder.go}          # T5 Reason + new actions
│  ├─ alerts/{alerts.go, postgres/recorder.go}        # T14 new kinds, OpenOnce
│  ├─ gate/{state.go, sensor.go, paystation.go, admin.go, admin_http.go, ports.go, postgres/repo.go}   # T4, T12
│  ├─ lots/{lots.go, hours.go, hours_test.go, admin.go, admin_http.go, spaces.go, closures.go, closures_http.go, postgres/repo.go}  # T6, T7, T9
│  ├─ reservations/{create.go, service.go, cancel.go, apply.go, closure.go, admin_read.go, admin_cancel.go, admin_http.go, timeline.go, ports.go, postgres/repo.go}  # T8, T10, T11
│  ├─ payments/fees.go                                # T8 constants
│  ├─ notifications/templates/{en,es-DO}/reservation_cancelled.{html,txt}   # T8
│  └─ ops/{heartbeat.go, snapshot.go, reconcile.go, reconcile_test.go, status.go, dashboard.go, http.go, hub.go, stream.go, postgres/repo.go}  # T13–T16
├─ internal/infrastructure/
│  ├─ database/{migrations/00012_admin_ops.sql, queries/{admin.sql, ops.sql, lots.sql, gate.sql, reservations.sql, alerts.sql, audit.sql}, dbgen/, grants_m4_test.go, admin_ops_schema_test.go}
│  ├─ pubsub/listener.go                              # T16
│  └─ ratelimit/rules.go                              # T5
└─ internal/testsupport/{audit.go, closures.go}       # T5, T9
packages/contracts/src/{error-codes.ts, openapi.d.ts, index.ts, m1/validation.ts, m2/lot.ts,
                        m4/{admin.ts, hours.ts, schemas.test.ts}, fixtures/{index.ts, m4.ts}}
apps/web/src/
├─ app/api/admin/v1/{[...path]/route.ts, stream/route.ts}
├─ app/[locale]/(admin)/{layout.tsx, admin/page.tsx, admin/reservations/{page.tsx,[id]/page.tsx},
│                       admin/stays/{page.tsx,[id]/page.tsx}, admin/settings/{lot,spaces}/page.tsx}
├─ lib/admin-bff/{allowlist.ts, handler.ts, require-admin.ts, stream.ts, *.test.ts}
├─ lib/simulator/handler.ts                           # uses require-admin.ts
├─ components/shell/{nav-items.ts, Sidebar.tsx, TopBar.tsx, AlertBell.tsx}
├─ components/admin/{ReasonDialog.tsx, OnceSecretDialog.tsx, FilterBar.tsx, LoadMore.tsx, KpiCard.tsx,
│                    OccupancyChart.tsx, SystemStatusCard.tsx, CameraTiles.tsx, AdminStatusPill.tsx, Timeline.tsx}
├─ features/admin/{api.ts, keys.ts, live/{manager.ts, store.ts, useAdminLive.ts},
│                  dashboard/, reservations/, stays/, lot/, spaces/}
└─ i18n/messages/{en,es-DO}.json
apps/mobile/src/{features/lot/components/LotInfo.tsx, features/reservations/…detail, lib/i18n/locales/{en,es-DO}.json}   # T1, T27
docs/{spec.md, architecture.md, m4-demo-script.md}
```

---

## Task 1: Contract part 1 — error codes, the `after` rule, the m4 pending marker, error copy

Design §6.4, P1, P8, P9. About 250 lines.

**Files:**
- Modify: `apps/server/internal/domain/errcodes/{errcodes.go,errcodes_test.go}`, `packages/contracts/src/error-codes.ts` (generated), `packages/contracts/src/m1/validation.ts`
- Modify: `apps/server/cmd/api/openapi_test.go` (`pendingSliceID`)
- Modify: `apps/web/src/i18n/messages/{en,es-DO}.json`, `apps/mobile/src/lib/i18n/locales/{en,es-DO}.json`

**Interfaces:**
- Produces Go constants (catalog order: after the M3 codes):
  - `AdminReasonRequired "admin.reason_required"`
  - `ReservationNotCancellable "reservation.not_cancellable"`, `ReservationFacilityClosed "reservation.facility_closed"`
  - `StayNotFound "stay.not_found"`, `StayNotClosable "stay.not_closable"`, `StayNotTicket "stay.not_ticket"`
  - `LotClosureOverlaps "lot.closure_overlaps"`, `LotClosureInvalid "lot.closure_invalid"`, `LotClosureNotActive "lot.closure_not_active"`, `LotClosureNotUpcoming "lot.closure_not_upcoming"`, `LotClosureNotFound "lot.closure_not_found"`
  - `SpaceNotFound "space.not_found"`
- `VALIDATION_RULES` gains `'after'`; the Go validator emits rule `after`.

- [ ] **Step 1: Write the failing tests**

```go
// errcodes_test.go
func TestCatalog_M4Ops(t *testing.T) // every code above is in Catalog(), format <domain>.<reason>, no duplicates
// openapi_test.go
func TestPendingSliceID_AcceptsM4Slices(t *testing.T) // "m4-ops","m4-config","m4-analytics","m4-monitoring","S5.1","C2" match; "m4-foo","m4-","ops" don't
```

- [ ] **Step 2: Run to verify they fail** — `gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'Catalog_M4|PendingSliceID'` → FAIL.
- [ ] **Step 3: Implement.** Add the codes and the regex (P1). Run `gox go generate ./internal/domain/errcodes/...`. Add `errors.<domain>.<reason>` es-DO/en in both apps, plus `validation.after`. Write the copy in plain words, "tú", "parqueo". For example `errors.lot.closure_overlaps` = "Ya hay un cierre programado en ese horario.", `errors.stay.not_ticket` = "Solo un ticket puede marcarse como perdido.", `errors.admin.reason_required` = "Escribe un motivo de 3 a 500 caracteres."
- [ ] **Step 4: Run** — `gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'Catalog|PendingSliceID' && npm run check:i18n && npm test -w packages/contracts`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(contracts): add the m4 ops error codes and the after validation rule"`

---

## Task 2: Contract part 2 — slice 1 operations, schemas, zod and fixtures

Design §6.1, §7, M4-12, M4-33, P7. Two work-unit commits, as M3 S1: (a) the `openapi.yaml` operations and schemas plus `gen:contracts` (about 400 lines), then (b) the zod schemas and fixtures (about 300 lines). Ends with both developers approving the contract.

**Files:**
- Modify: `apps/server/api/openapi.yaml`, `packages/contracts/src/{openapi.d.ts (generated), index.ts, m2/lot.ts}`
- Create: `packages/contracts/src/m4/{admin.ts, hours.ts, schemas.test.ts}`, `packages/contracts/src/fixtures/m4.ts`; modify `fixtures/index.ts`

**Interfaces:**
- Operations, all marked `x-mypark-pending: m4-ops`, tag `admin`, security bearer. The operationIds are listed here; the Go tasks name their handlers after them:
  - `getAdminDashboard GET /v1/admin/dashboard`
  - `streamAdmin GET /v1/admin/stream` (text/event-stream)
  - `listAdminReservations GET /v1/admin/reservations` (query `status, from, to, plate, q, limit, cursor`)
  - `getAdminReservation GET /v1/admin/reservations/{id}`
  - `cancelAdminReservation POST /v1/admin/reservations/{id}/cancel`
  - `listAdminStays GET /v1/admin/stays` (query `status, credential, from, to, limit, cursor`)
  - `getAdminStay GET /v1/admin/stays/{id}`
  - `markAdminStayLost POST /v1/admin/stays/{id}/lost-ticket`
  - `forceCloseAdminStay POST /v1/admin/stays/{id}/force-close`
  - `getAdminLot GET /v1/admin/lot`, `updateAdminLot PATCH /v1/admin/lot`
  - `listLotClosures GET /v1/admin/lot/closures` (query `state=upcoming|active|past, limit, cursor`)
  - `scheduleLotClosure POST /v1/admin/lot/closures`
  - `endLotClosure POST /v1/admin/lot/closures/{id}/end`, `cancelLotClosure POST /v1/admin/lot/closures/{id}/cancel`
  - `listAdminSpaces GET /v1/admin/spaces`
  - `setSpaceOutOfService POST /v1/admin/spaces/{code}/out-of-service`, `setSpaceInService POST /v1/admin/spaces/{code}/in-service` (`code` pattern `^[A-Z0-9-]{1,10}$`)
- Schemas (OpenAPI component name = zod export name minus `Schema`):
  - `ReasonRequest {reason: string 3..500}`
  - `AdminCancelRequest {reason, refund: full|none}`
  - `AdminDriver {id, email, first_name, last_name}`
  - `AdminReservation {id, status, arrival_at, window_start, window_end, fee_cents, created_at, plate_display, driver: AdminDriver|null (null for a deleted account), cancelled_by|null, refund_reason|null, checked_in_at|null, stay_id|null}`
  - `AdminReservationDetail = AdminReservation + {payments: AdminPayment[], refunds: AdminRefund[], timeline: TimelineEvent[]}`
  - `TimelineEvent {at, kind: created|payment_attempt|payment_succeeded|payment_failed|confirmed|checked_in|completed|cancelled|expired_unpaid|expired_no_show|refund_queued|refund_succeeded|refund_failed|stay_entered|stay_exited, actor: driver|admin|system|device|null}`
  - `AdminStay {id, status, credential_kind, accepted_at, entered_at|null, paid_at|null, exit_deadline_at|null, exited_at|null, voided_at|null, lost_ticket, closed_by_admin, reservation_id|null, plate_display|null, employee_card_id|null}`
  - `AdminStayDetail = AdminStay + {amount_due_cents: integer|null, payments: AdminPayment[], employee_code|null}`
  - `LostTicketResult {stay: AdminStayDetail, ticket_code}`
  - `OpeningHours {always_open: boolean, weekly?: {mon..sun: DayHours}}`, `DayHours {closed: true} | {open: "HH:MM", close: "HH:MM"}` (`close` may be `24:00`)
  - `AdminLot {id, name, address, latitude|null, longitude|null, timezone, capacity, status: open|closed, opening_hours, active_closure: LotClosure|null, next_closure: LotClosure|null}`
  - `UpdateLotRequest {name 1..120, address 1..200, latitude|null, longitude|null, opening_hours, reason}`
  - `LotClosure {id, starts_at, ends_at|null, reason, state: upcoming|active|past|cancelled, created_at, cancelled_at|null}`
  - `ScheduleClosureRequest {starts_at, ends_at?, reason}`, `ScheduleClosureResult {closure, cancelled_confirmed, cancelled_pending}`
  - `AdminSpace {code, kind, status, sensor_state: free|occupied|null, sensor_updated_at|null}`
  - `SystemHealth {status: ok|down|unknown, last_seen_at|null}`, `SystemStatus {api: ok, worker: SystemHealth, simulator: SystemHealth, event_latency_p50_ms: integer|null, as_of}`
  - `OccupancyPoint {at, occupied, available, effective_capacity}`
  - `AdminDashboard {lot: AdminLot, availability: Availability, active_reservations, recent_reservations: AdminReservation[≤8], history_today: OccupancyPoint[], system: SystemStatus, open_alerts}`
  - Stream payloads `AdminAlertsEvent {open_count, latest: {id, kind, opened_at}|null}`, `AdminReservationEvent {id, status}`. `availability`, `spaces`, `system` and `heartbeat` reuse existing shapes.
- `Lot.opening_hours` becomes `OpeningHours` (P7). `lotSchema` uses `openingHoursSchema`.
- Zod exports in `m4/admin.ts` (each with `z.output` type): `adminReservationSchema`, `adminReservationDetailSchema`, `adminStaySchema`, `adminStayDetailSchema`, `lostTicketResultSchema`, `adminLotSchema`, `lotClosureSchema`, `scheduleClosureResultSchema`, `adminSpaceSchema`, `systemStatusSchema`, `adminDashboardSchema`, `adminAlertsEventSchema`, `adminReservationEventSchema`, plus request schemas `reasonSchema` (trim, 3..500), `adminCancelRequestSchema`, `scheduleClosureRequestSchema`, `updateLotRequestSchema`. `m4/hours.ts` exports `openingHoursSchema`, `WEEKDAYS = ['mon','tue','wed','thu','fri','sat','sun'] as const`, and `isAfter(open, close)` (rule `after`).
- Fixtures in `fixtures/m4.ts`: `adminDashboardFixture`, `adminReservationFixture`, `adminReservationDetailFixture`, `adminStayFixture`, `adminStayDetailFixture`, `adminLotFixture`, `lotClosureFixture`, `adminSpacesFixture` (280 spaces `E001`…`E280`, 3 out of service).

- [ ] **Step 1: Write the failing tests**

```ts
// m4/schemas.test.ts
test('every m4 fixture parses with its schema')
test('openingHoursSchema: always_open alone; weekly with all 7 days; close 24:00 ok')
test('openingHoursSchema rejects close <= open with rule after, 25:00 with pattern, missing day with required')
test('reasonSchema trims and enforces 3..500')
test('lotSchema still parses an M2 lot without weekly')
// openapi.d.ts type test (m4.types.test.ts pattern from m3): AdminDashboard keys match adminDashboardSchema output
```

- [ ] **Step 2: Run** — `npm test -w packages/contracts` → FAIL.
- [ ] **Step 3: Implement** the yaml, run `npm run gen:contracts`, then the zod schemas and fixtures.
- [ ] **Step 4: Run** — `npm test -w packages/contracts && npm run typecheck -w packages/contracts && gox go test ./cmd/api/ -run OpenAPI`. Expected: PASS. Every new operation is pending and unserved.
- [ ] **Step 5: Commit** in two commits: `git commit -m "feat(contracts): publish the m4 ops admin operations as pending"` (yaml + generated types), then `git commit -m "feat(contracts): add the m4 ops admin zod schemas and fixtures"`. Ask both developers to approve the contract before Task 17.

---

## Task 3: Migration 00012, triggers and grants

Design §5.1, M4-10, M4-19, M4-22, M4-35, M4-38, P3. About 300 lines.

**Files:**
- Create: `internal/infrastructure/database/migrations/00012_admin_ops.sql`, `internal/infrastructure/database/{grants_m4_test.go, admin_ops_schema_test.go}`, `queries/ops.sql` (first queries), `dbgen/*`

**Interfaces:**
- Produces, in `00012_admin_ops.sql` (`-- +goose Up` only, forward-only):
  - `spaces.sensor_state`, with the backfill `update spaces set sensor_state = status where status <> 'out_of_service'`.
  - `stays.closed_by_admin boolean not null default false`.
  - `audit_log.reason text check (char_length(reason) <= 500)`.
  - `occupancy_snapshots (lot_id bigint references lots, captured_at timestamptz, occupied int, available int, effective_holds int, sensor_occupied int, capacity int, effective_capacity int, primary key (lot_id, captured_at))` plus `brin (captured_at)`. `revoke update, delete, truncate`.
  - `service_heartbeats (name text primary key, last_seen_at timestamptz not null)`. `revoke delete, truncate`.
  - `alter table reconciliation_alerts drop constraint reconciliation_alerts_kind_check` (the inline check's generated name), then re-add it with `sensor_drift`, `stay_overrun`.
  - `reconciliation_alerts_open_drift_key unique (lot_id, kind) where resolved_at is null and kind = 'sensor_drift'`.
  - `reconciliation_alerts_open_overrun_key unique (lot_id, (details->>'stay_id')) where resolved_at is null and kind = 'stay_overrun'`.
  - `reconciliation_alerts_open_payment_idx ((details->>'payment_id')) where resolved_at is null and kind = 'refund_failed'`.
  - `reconciliation_state (lot_id bigint primary key references lots, drift_since timestamptz)`.
  - `lot_closures (id identity pk, public_id uuid unique default uuidv7(), lot_id bigint not null references lots, period tstzrange not null check (lower_inc(period) and not upper_inc(period) and not lower_inf(period)), reason text not null check (char_length(reason) between 3 and 500), created_by bigint not null references users, created_at timestamptz not null default now(), cancelled_at timestamptz, cancelled_by bigint references users, check ((cancelled_at is null) = (cancelled_by is null)), constraint lot_closures_no_overlap exclude using gist (lot_id with =, period with &&) where (cancelled_at is null))`, with an index on `(lot_id, lower(period))` and FK indexes on `created_by` and `cancelled_by`. `revoke delete, truncate`.
  - Trigger functions `notify_reservation_changed()` (`pg_notify('reservation_changed', new.lot_id || ':' || new.public_id || ':' || new.status)`, on insert or when `old.status is distinct from new.status`) and `notify_alert_changed()` (`lot_id:public_id`, on insert or when `resolved_at` changes).
- Queries in `ops.sql`: `UpsertServiceHeartbeat`, `InsertOccupancySnapshot :execrows` (on conflict do nothing).

- [ ] **Step 1: Write the failing tests**

```go
func TestGrants_M4Tables(t *testing.T)          // occupancy_snapshots: select/insert only; service_heartbeats: no delete; lot_closures, reconciliation_state: no delete/truncate; audit_log still no update
func TestMigration_SensorStateBackfill(t *testing.T) // migrate to 11, set spaces free/occupied/out_of_service, migrate up: sensor_state = free/occupied/null
func TestLotClosures_NoOverlap(t *testing.T)    // two live overlapping ranges → 23P01 lot_closures_no_overlap; a cancelled one doesn't block; [a,b) and [b,c) don't overlap
func TestAlerts_KindsAndOpenUniques(t *testing.T) // sensor_drift and stay_overrun insert; 2nd open sensor_drift same lot → 23505; resolved one doesn't block; overrun unique per stay_id
func TestTrigger_ReservationChanged(t *testing.T) // LISTEN on a dedicated conn; insert pending → "lot:id:pending_payment"; update status → 1 notify; update updated_at only → none
func TestTrigger_AlertChanged(t *testing.T)     // insert → 1 notify; update resolved_at → 1 notify
```

- [ ] **Step 2: Run** — `gox go test -race ./internal/infrastructure/database/ -run 'M4|SensorState|LotClosures|KindsAndOpen|Trigger_'` → FAIL.
- [ ] **Step 3: Implement** the migration and queries. Run sqlc generate.
- [ ] **Step 4: Run** — `gox go test -race ./internal/infrastructure/database/... && gox go tool sqlc diff -f internal/infrastructure/database/sqlc.yaml`. Expected: PASS, no diff.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add migration 00012 for admin ops tables, alert kinds and change triggers"`

---

## Task 4: The sensor's own column

M4-10, design §14 "return-to-service path". About 150 lines.

**Files:**
- Modify: `queries/gate.sql` (`UpdateSpaceFromSensor`), `features/gate/{ports.go,sensor.go,postgres/repo.go}`, `dbgen/*`
- Test: `features/gate/postgres/repo_test.go`, `cmd/api/device_events_test.go`

**Interfaces:**
- `UpdateSpaceFromSensor` sets `sensor_state = @state, sensor_updated_at = @now` and `status = case when status = 'out_of_service' then status else @state end`. Its `where` clause requires `sensor_state is distinct from @state or (status <> 'out_of_service' and status <> @state)`. It returns `old.status <> new.status as status_changed` (PG 18 `RETURNING old/new`).
- `gate.Repo.UpdateSpaceFromSensor(ctx, lotID int64, code, state string, now time.Time) (statusChanged bool, err error)`. The signature is unchanged; the meaning is now "the public status changed". `sensor` NOTIFYs only on `statusChanged`.

- [ ] **Step 0: Prove sqlc parses the PG 18 syntax.** sqlc is v1.31.1 (`go.mod`). Write the query and run sqlc generate once. If `RETURNING old.status` does not parse, use the fallback: a CTE that reads the prior status `FOR UPDATE`, then updates, and returns `prior.status <> new status`.
- [ ] **Step 1: Write the failing tests**

```go
func TestSensor_OutOfServiceStillRecordsSensorState(t *testing.T) // OOS space, sensor occupied → status out_of_service, sensor_state occupied, no space_changed notify, ack
func TestSensor_ChangeWritesBoth(t *testing.T)                    // free → occupied: status and sensor_state occupied, one notify
func TestSensor_RepeatWritesNothing(t *testing.T)                 // same state twice → second returns false, sensor_updated_at unchanged
```

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `gox go test -race ./internal/features/gate/... ./cmd/api/ -run 'Sensor'` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): record the sensor state even on out-of-service spaces"`

---

## Task 5: The admin action foundation

M4-6, M4-7, M4-34, M4-35, P10, design §13 rate limits. About 250 lines.

**Files:**
- Create: `features/admin/{reason.go,reason_test.go,pilot.go,search.go}`, `internal/testsupport/audit.go`
- Modify: `features/audit/{audit.go,postgres/recorder.go,postgres/recorder_test.go}`, `queries/audit.sql`, `queries/lots.sql` (`GetPilotLot`), `infrastructure/ratelimit/rules.go`

**Interfaces:**
- `func admin.ParseReason(raw string) (string, error)`: trims (Unicode space), counts runes, returns `apperr.Invalid(errcodes.AdminReasonRequired).WithDetails(map[string]any{"min": 3, "max": 500})` on failure.
- `func admin.Require(p authz.Principal) error`: `apperr.Forbidden(errcodes.AuthForbidden)` unless the principal is an admin.
- `func admin.QueryHash(s string) string`: the first 12 hex characters of sha256 of the normalized input.
- `type admin.Lot struct{ ID int64; PublicID uuid.UUID; Timezone *time.Location }`; `func admin.PilotLot(ctx context.Context, q *dbgen.Queries) (admin.Lot, error)` (`GetPilotLot`: lowest id; `apperr` internal when no lot).
- `audit.Entry` gains `Reason string`. `InsertAuditLog` gains `sqlc.narg('reason')`.
- New actions in `audit.go`: `ReservationViewed "reservation.viewed"`, `ReservationCancelledByAdmin "reservation.cancelled_by_admin"`, `StayViewed "stay.viewed"`, `StayForceClosed "stay.force_closed"`, `StayLostTicketMarked "stay.lost_ticket_marked"`, `LotUpdated "lot.updated"`, `LotClosureScheduled "lot.closure_scheduled"`, `LotClosureEnded "lot.closure_ended"`, `LotClosureCancelled "lot.closure_cancelled"`, `SpaceOutOfService "space.out_of_service"`, `SpaceInService "space.in_service"`, `AdminSearched "admin.searched"`.
- `ratelimit.AdminWriteUser = Rule{Name: "admin_write_user", Limit: 60, Window: time.Minute, Key: KeyUser, Prefix: "adm_w:", FailOpen: true}`.
- `testsupport.AssertAudited(t, db *pgxpool.Pool, action, entityID string) AuditRow`: exactly one row; it returns `{ActorKind, ActorUserID, Reason, Before, After map[string]any}`.

- [ ] **Step 1: Write the failing tests**

```go
func TestParseReason(t *testing.T)        // "  ok " → 422 (2 runes); "abc" ok; 500×"ñ" ok; 501 → 422 details min 3 max 500; "\n\t" → 422
func TestRequire(t *testing.T)            // driver → 403 auth.forbidden; admin → nil
func TestQueryHash(t *testing.T)          // 12 lowercase hex, stable, differs per input, never contains the input
func TestRecorder_StoresReason(t *testing.T) // Entry{Reason:"x y z"} → audit_log.reason; empty → null
```

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `gox go test -race ./internal/features/admin/... ./internal/features/audit/...` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add the admin reason rule, pilot lot and audit reason column"`

---

## Task 6: Admin lot — read, update and opening hours

§6.1 `GET/PATCH /lot`, M4-33, P7. About 350 lines.

**Files:**
- Create: `features/lots/{hours.go,hours_test.go,admin.go,admin_http.go}`, `cmd/api/admin_lot_test.go`
- Modify: `features/lots/{lots.go,postgres/repo.go}`, `queries/lots.sql`, `dbgen/*`, `cmd/api/{main.go,authz_matrix_test.go,lots_test.go}`, `openapi.yaml` (remove the markers of `getAdminLot`, `updateAdminLot`)

**Interfaces:**
- `lots.OpeningHours{AlwaysOpen bool \`json:"always_open"\`; Weekly *Weekly \`json:"weekly,omitempty"\`}`, `type Weekly map[string]DayHours`, `DayHours{Closed bool \`json:"closed,omitempty"\`; Open, Close string \`json:",omitempty"\`}`.
- `func lots.ValidateOpeningHours(h OpeningHours) error`: `validation.failed` with fields `opening_hours.weekly.<day>.<open|close>` and rules `required` (all 7 days when `always_open` is false; none when true), `pattern` (`^([01][0-9]|2[0-3]):[0-5][0-9]$`, `close` also `24:00`), `after` (close ≤ open).
- `type lots.Admin struct` from `lots.NewAdmin(tx database.TxRunnerPort, pool *pgxpool.Pool, audit audit.Recorder, clk clock.Clock)`:
  - `Get(ctx, p authz.Principal) (AdminLot, error)`
  - `Update(ctx, p authz.Principal, in LotUpdate) (AdminLot, error)`: `LotUpdate{Name, Address string; Latitude, Longitude *float64; OpeningHours OpeningHours; Reason string}`. Audits `lot.updated` with `before/after {changed: [field names]}` and no values. An unchanged form still writes the audit row (it is an explicit staff action).
  - `AdminLot.ActiveClosure` and `NextClosure` are filled once Task 9 lands. Until then they are always nil.
- The public `GET /v1/lots/{id}` returns `weekly` only when `always_open` is false.
- Queries: `GetAdminLot`, `UpdateLotDetails` (writes `updated_at = @now`).

- [ ] **Step 1: Write the failing tests**

```go
func TestValidateOpeningHours(t *testing.T)   // table: always_open only ok; always_open+weekly → required error on weekly; 6 days → required; "7:00" → pattern; close "07:00" open "08:00" → after; close "24:00" ok
func TestAdminLot_Get(t *testing.T)           // admin → 200 name, timezone America/Santo_Domingo, status open, opening_hours {always_open:true}
func TestAdminLot_Update(t *testing.T)        // weekly schedule + reason → 200; public GET /v1/lots/{id} shows weekly; audit lot.updated reason stored, after.changed = ["opening_hours"]
func TestAdminLot_UpdateErrors(t *testing.T)  // missing reason → 422 admin.reason_required; latitude 91 → 422 max; unknown field → 422 unknown_field; driver token → 403
```

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** Wire it in `newHandlerWithRoutes` and add the matrix rows (PATCH with `AdminWriteUser`). Remove the markers.
- [ ] **Step 4: Run** — `gox go test -race ./internal/features/lots/... ./cmd/api/ -run 'AdminLot|OpeningHours|Lots|Authz|OpenAPI'` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add the admin lot endpoints and weekly opening hours"`

---

## Task 7: Admin spaces — list, out of service, back in service

§6.1 spaces rows, §10 rule 4, M4-10, P6. About 300 lines.

**Files:**
- Create: `features/lots/spaces.go`, `cmd/api/admin_spaces_test.go`
- Modify: `features/lots/{admin_http.go,postgres/repo.go}`, `queries/lots.sql`, `dbgen/*`, `cmd/api/{main.go,authz_matrix_test.go}`, `openapi.yaml` (three markers)

**Interfaces:**
- `func (a *Admin) ListSpaces(ctx, p authz.Principal) ([]AdminSpace, error)`: ordered by code.
- `func (a *Admin) SetSpaceService(ctx, p authz.Principal, code string, inService bool, reason string) (AdminSpace, error)`. In one transaction:
  - lock `lot_occupancy` (`dbgen.LockLotOccupancy`), then lock the space (`GetSpaceForUpdate`);
  - unknown code → `404 space.not_found`;
  - out: `status = 'out_of_service'`; in: `status = coalesce(sensor_state, 'free')`;
  - already in the requested state → 200 with the current row, no audit, no bump;
  - otherwise `BumpOccupancy(delta 0)`, `NotifyLotChanged`, `NotifySpaceChanged(code, newStatus)`, and audit `space.out_of_service`/`space.in_service` with `before/after {status}`.
- No confirmed reservation is cancelled (§10 rule 4).

- [ ] **Step 1: Write the failing tests**

```go
func TestAdminSpaces_List(t *testing.T)                 // 280 rows, E001 first, sensor_state present
func TestAdminSpaces_OutOfServiceRecomputes(t *testing.T) // E010 out → availability effective_capacity 279, version +1, one lot_changed + space_changed, audit row with reason
func TestAdminSpaces_InServiceUsesSensor(t *testing.T)    // OOS with sensor_state occupied → in-service → status occupied; sensor_state null → free
func TestAdminSpaces_OccupiedCanGoOut(t *testing.T)       // occupied space → 200 out_of_service; a confirmed reservation stays confirmed
func TestAdminSpaces_Errors(t *testing.T)                 // unknown "Z999" → 404 space.not_found; "e010" lowercase → 404; no reason → 422 admin.reason_required; repeat → 200, one audit row total
```

- [ ] **Step 2–4:** Run → FAIL, implement, then run `gox go test -race ./cmd/api/ -run 'AdminSpaces|Authz|OpenAPI'` → PASS with `AssertOccupancyInvariant`.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add admin out-of-service and in-service for spaces"`

---

## Task 8: Closures, reservations side — closure cancel, booking refusal, the closure refund path

**Opus review.** §10 rule 3 (cancel and bookings), M4-38, P2, P13, P14, P17. About 400 lines.

**Files:**
- Create: `features/reservations/closure.go`, `features/reservations/closure_test.go`, `cmd/api/closure_reservations_test.go`
- Modify: `features/reservations/{create.go,service.go,cancel.go,apply.go,ports.go,postgres/repo.go}`, `features/payments/fees.go`, `queries/reservations.sql`, `dbgen/*`, `features/notifications/templates/{en,es-DO}/reservation_cancelled.{html,txt}`, `features/notifications/templates_test.go`

**Interfaces:**
- `payments.RefundFacilityClosed = "facility_closed"`, `payments.RefundAdminOverride = "admin_override"`.
- `reservations.Repo` gains:
  - `LockLotForBooking(ctx, lotPublicID uuid.UUID) (Lot, error)`: the `GetLotForReservation` columns `FOR SHARE OF l`.
  - `ClosureOverlaps(ctx, lotID int64, w Window) (bool, error)`: a live `lot_closures` row with `period && tstzrange(start, end, '[)')`.
  - `OverlappingLive(ctx, lotID int64, start time.Time, end *time.Time) ([]int64, error)`: ids of `pending_payment`/`confirmed` whose `hold_window` overlaps, ascending.
- `Create` swaps `LotForReservation` for `LockLotForBooking`. `check` refuses with `409 reservation.facility_closed` after the lot-closed check, in both quote (unlocked) and create.
- **Port implemented here, declared in `lots` (Task 9):** `func (s *Service) CancelForClosure(ctx context.Context, lotID int64, start time.Time, end *time.Time, now time.Time) (confirmed, pending int, err error)`. It runs in the caller's transaction, which already holds `lots` and `lot_occupancy`:
  1. Lock every overlapping reservation (`LockForApply`, ascending id).
  2. Lock the union of their slot rows with one `EnsureAndLockSlots(lot, Window{minStart, maxEnd})`.
  3. Per reservation, `cancelled_by = system`:
     - `confirmed`: `refund_reason facility_closed`, `QueueRefund(fee, facility_closed)`, cancel email with `refund_status pending`, `cancelled_by system`.
     - `pending_payment`: `refund_reason` null, no email, even with a pending fee (P14).
     - Then `DecSlots(window)`.
  4. One `BumpLot` if any cancelled window contains `now`.
- `cancelLive` is refactored to take `cancelSpec{By string; RefundReason string; Refund bool}`. The driver path still computes the spec as before.
- `Apply` default branch (P14): if `rsv.Status == cancelled` and `cancelled_by = system`, finalize and `QueueRefund(..., RefundFacilityClosed)`, log Info. Any other unexpected status keeps the error log and `facility_unavailable`. `ApplyRow` gains `CancelledBy`.
- Template data adds `cancelled_by`. Copy branches per P17; `refund_status none` with `cancelled_by driver` keeps today's sentence.

- [ ] **Step 1: Write the failing tests**

```go
func TestCancelForClosure_ConfirmedAndPending(t *testing.T) // 2 confirmed + 1 pending overlapping, 1 confirmed outside → (2,1); refunds facility_closed amount=fee; 2 emails cancelled_by system; outside one untouched; AssertSlotInvariant
func TestCancelForClosure_OpenEndedPeriod(t *testing.T)    // end nil → every future overlapping reservation cancelled
func TestCancelForClosure_PendingWithFeeInFlight(t *testing.T) // pending fee payment → reservation cancelled; later Apply(success) → payment succeeded + refund facility_closed, no error log
func TestCreate_RefusesOverlappingClosure(t *testing.T)   // closure [t+2h, t+4h) → create arrival t+3h → 409 reservation.facility_closed; quote same; arrival t+5h ok
func TestCreate_RacesClosure(t *testing.T)                 // 20 rounds: create and a closure tx (LockLotForClosure → insert → CancelForClosure) in parallel; never a live reservation overlapping a live closure; no deadlock (40P01) or 500
func TestTemplate_ReservationCancelledBranches(t *testing.T) // es-DO/en: admin+none mentions "canceló"; system+facility_closed mentions "cerrado"; driver+none keeps the after-arrival sentence
```

- [ ] **Step 2: Run** — `gox go test -race ./internal/features/reservations/... ./internal/features/notifications/... ./cmd/api/ -run 'Closure|Template_ReservationCancelled'` → FAIL.
- [ ] **Step 3: Implement.** Use the test-only closure helper `testsupport.InsertClosure(t, db, lotID, start, end, adminID)` (create it in `testsupport/closures.go`).
- [ ] **Step 4: Run** — `gox go test -race ./...` → PASS. The M3 cancel, pay and create suites stay green.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): cancel reservations for a lot closure and refuse bookings inside one"`

---

## Task 9: Closures, lots side — schedule, list, end, cancel and the boundary job

**Opus review.** §6.1 closure rows, §10 rule 3, M4-38, P2, P6. About 400 lines.

**Files:**
- Create: `features/lots/{closures.go,closures_http.go}`, `features/lots/closures_test.go`, `cmd/api/admin_closures_test.go`
- Modify: `features/lots/{admin.go,postgres/repo.go}`, `queries/lots.sql`, `dbgen/*`, `cmd/api/{main.go,authz_matrix_test.go}`, `cmd/worker/{main.go,main_test.go}`, `openapi.yaml` (four markers)

**Interfaces:**
- `type lots.ReservationCanceller interface { CancelForClosure(ctx context.Context, lotID int64, start time.Time, end *time.Time, now time.Time) (confirmed, pending int, err error) }`. `cmd/api` passes the `*reservations.Service`.
- `type lots.Closures struct` from `lots.NewClosures(tx, pool, audit audit.Recorder, cancel ReservationCanceller, clk clock.Clock)`:
  - `List(ctx, p, state ClosureState, after *keyset cursor, limit int) ([]Closure, string, error)`:
    - upcoming: `lower > now`, ascending.
    - active: contains `now`.
    - past: `upper ≤ now` or cancelled, by `lower` descending.
  - `Schedule(ctx, p, in ScheduleInput{StartsAt time.Time; EndsAt *time.Time; Reason string}) (ScheduleResult, error)`:
    - normalize `StartsAt` within `[now−60s, now]` to `now`;
    - older → `422 lot.closure_invalid` `details {field: starts_at}`;
    - `EndsAt ≤ StartsAt` → `422 lot.closure_invalid` `details {field: ends_at}`.
    - Transaction: `LockLotForClosure` (`FOR NO KEY UPDATE`) → `LockLotOccupancy` → insert the closure (`23P01` → `409 lot.closure_overlaps`) → `CancelForClosure` → if `StartsAt ≤ now`, set `lots.status = closed`, bump and notify (P6) → audit `lot.closure_scheduled` with `after {closure_id, starts_at, ends_at, cancelled_confirmed, cancelled_pending}`.
  - `End(ctx, p, id uuid.UUID, reason string) (Closure, error)`:
    - active only, else `409 lot.closure_not_active {state}`; unknown → `404 lot.closure_not_found`. A closure whose `lower = now` would become the empty range `[now, now)`: treat it as a cancel (set `cancelled_at`) and still reopen the lot.
    - Sets `period = tstzrange(lower, now, '[)')`, `lots.status = open`, bumps and notifies, audits `lot.closure_ended`.
  - `Cancel(ctx, p, id, reason) (Closure, error)`: upcoming only, else `409 lot.closure_not_upcoming {state}`. Sets `cancelled_at = now, cancelled_by`. Audits `lot.closure_cancelled`. Restores nothing.
  - `SyncLotStatus(ctx context.Context) error` (the job body, `now` from the clock):
    - per lot (`ListLotIDs`): `want = closed` iff a live closure contains `now`. An unlocked read compares it with `lots.status`; only a mismatch takes a lock.
    - On a mismatch, in a transaction: `LockLotForClosure` → `SetLotStatus` `where status <> @want` → if a row changed: `LockLotOccupancy`, bump and notify.
- `AdminLot.ActiveClosure`/`NextClosure` are filled from `ActiveClosure`/`NextClosure` queries.
- Worker job `{Name: "lot_closure_boundary", Every: 30 * time.Second}`.

- [ ] **Step 1: Write the failing tests**

```go
func TestSchedule_FutureCancelsOverlapping(t *testing.T)  // starts +1h ends +3h → 201 {cancelled_confirmed:2, cancelled_pending:1}; lots.status open; refunds queued; audit counts
func TestSchedule_NowClosesLot(t *testing.T)              // starts now, no end → lots.status closed, availability status closed, version +1; gate entry denied gate.lot_closed; an active stay can still exit
func TestSchedule_StartsAtSlightlyPastIsNow(t *testing.T) // now−30s → accepted, starts_at == now; now−2m → 422 lot.closure_invalid field starts_at
func TestSchedule_Errors(t *testing.T)                    // end <= start → 422 field ends_at; overlap → 409 lot.closure_overlaps; no reason → 422; driver → 403
func TestEndAndCancel(t *testing.T)                       // end active → 200, lot open, period upper == now; end upcoming → 409 not_active; cancel upcoming → 200 state cancelled; cancel active → 409 not_upcoming; unknown id → 404 lot.closure_not_found; cancelled reservations stay cancelled
func TestList_States(t *testing.T)                        // one upcoming, one active, two past (ended, cancelled) → each state returns its rows; bad state → 422 oneof
func TestSyncLotStatus_Boundaries(t *testing.T)           // fake clock: before start open; at start closed (one bump); at end open; second run at the same time changes nothing
func TestWorkerJobs_IncludeClosureBoundary(t *testing.T)  // cmd/worker: job list contains lot_closure_boundary every 30s
```

- [ ] **Step 2–4:** Run → FAIL, implement, then `gox go test -race ./...` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add lot closure windows with the boundary job"`

---

## Task 10: Admin reservations — list, detail, timeline, audited reads

§6.1 reservation reads, M4-31, M4-34. About 380 lines.

**Files:**
- Create: `features/reservations/{admin_read.go,timeline.go,timeline_test.go,admin_http.go}`, `cmd/api/admin_reservations_test.go`
- Modify: `features/reservations/{ports.go,postgres/repo.go}`, `queries/admin.sql` (new), `dbgen/*`, `cmd/api/{main.go,authz_matrix_test.go}`, `openapi.yaml` (two markers)

**Interfaces:**
- `type AdminFilter struct{ Status Status; From, To *time.Time /* lot-local day bounds, UTC */; Plate string /* normalized */; Q string; After *Cursor /* (CreatedAt, PublicID) */; Limit int }`.
- `func (s *Service) AdminList(ctx, p authz.Principal, lotID int64, f AdminFilter) ([]AdminReservation, string, error)`:
  - order `created_at desc, public_id desc`;
  - `from/to` filter `arrival_at` on lot-local dates, inclusive;
  - `Q`: if it matches `^[0-9a-fA-F-]{4,36}$`, a case-insensitive `public_id::text` prefix; otherwise a trimmed, case-insensitive prefix of the driver email (`starts_with(lower(email), lower(@q))`);
  - with `Q` or `Plate` set, it runs in a transaction and audits `admin.searched` with `after {query_hash, filter: q|plate}`.
- `func (s *Service) AdminRecent(ctx, lotID int64, n int) ([]AdminReservation, error)` (dashboard, no audit).
- `func (s *Service) AdminGet(ctx, p, lotID int64, id uuid.UUID) (AdminReservationDetail, error)`: unknown/garbage/other lot → `404 reservation.not_found`; audits `reservation.viewed`.
- `func BuildTimeline(r AdminReservationDetailRow) []TimelineEvent` (pure): one event per non-null timestamp of the reservation, its fee payments, refunds and stay (`entered_at`, `exited_at`), plus admin cancels from `audit_log`. Sorted by `at`, ties in the schema's kind order.
- Handler parse errors: `status` not in the enum → `422 oneof`; dates not `YYYY-MM-DD` → `422 pattern`; `from > to` → `422 after`; `q` > 100 → `422 max`; bad cursor → `422 cursor`; `limit` outside 1..100 → `422 numeric`.

- [ ] **Step 1: Write the failing tests**

```go
func TestBuildTimeline(t *testing.T)                     // confirmed+checked_in+completed with payment and stay → kinds in order; cancelled by admin → actor admin
func TestAdminReservations_ListAndPage(t *testing.T)     // 3 reservations, limit 2 → 2 + cursor, next page 1; newest first; status filter; from/to by lot date (an 23:30 local arrival is on that date)
func TestAdminReservations_SearchInputs(t *testing.T)    // Review Focus 4: uuid prefix upper-case; " Driver@Example.COM " prefix; plate "a-123 456" normalized; q="" no filter; 101 chars → 422 max; one admin.searched row per search, no raw query in audit
func TestAdminReservations_Detail(t *testing.T)          // 200 with driver email, payments, refunds, timeline; audit reservation.viewed; garbage id, unknown id → identical 404 bodies minus request_id
func TestAdminReservations_DeletedDriver(t *testing.T)   // anonymized user → driver null, still listed
```

- [ ] **Step 2–4:** Run → FAIL, implement, then `gox go test -race ./internal/features/reservations/... ./cmd/api/ -run 'AdminReservations|BuildTimeline|Authz|OpenAPI'` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add admin reservation list, detail and timeline"`

---

## Task 11: Admin cancel with refund choice

**Opus review.** §10 rule 1, M4-15, M4-37, P13, P17. About 300 lines.

**Files:**
- Create: `features/reservations/admin_cancel.go`, `cmd/api/admin_cancel_test.go`
- Modify: `features/reservations/{cancel.go,admin_http.go,ports.go,postgres/repo.go}`, `queries/reservations.sql` (`LockReservationInLot`), `dbgen/*`, `cmd/api/authz_matrix_test.go`, `openapi.yaml` (one marker)

**Interfaces:**
- `type RefundChoice string` with `RefundFull = "full"` and `RefundNone = "none"`; `type AdminCancelInput struct{ Reason string; Refund RefundChoice }`.
- `func (s *Service) AdminCancel(ctx, p authz.Principal, lotID int64, id uuid.UUID, in AdminCancelInput) (AdminReservationDetail, error)`:
  - same lock path as `Cancel`: unlocked pre-read, lot lock when the window contains `now`, then lock by `(lot, public_id)`;
  - `pending_payment` with a pending fee → `409 payment.in_progress`;
  - any status other than `pending_payment`/`confirmed` → `409 reservation.not_cancellable {status}`;
  - `pending_payment`: `refund` is ignored and `refund_reason` stays null.
- Refund spec for `confirmed` (`rule := now.Before(arrival_at)`):

  | choice | rule | refund_reason | refund row |
  |---|---|---|---|
  | full | true | `cancelled_before_arrival` | queued, same reason |
  | none | false | `none_after_arrival` | none |
  | full | false | `admin_override` | queued, `admin_override` |
  | none | true | `admin_override` | none |

- Writes `cancelled_by = admin`, sends the cancel email with `cancelled_by admin`, and audits `reservation.cancelled_by_admin` with `before {status}`, `after {status: cancelled, refund: full|none, refund_reason, refund_id?}` and the reason.

- [ ] **Step 1: Write the failing tests**

```go
func TestAdminCancel_RuleMatrix(t *testing.T)        // the 4 rows above → refund_reason, refunds rows count/reason, email refund_status; AssertSlotInvariant
func TestAdminCancel_Pending(t *testing.T)           // pending without attempt → cancelled, cancelled_by admin, no email refund; with pending fee → 409 payment.in_progress
func TestAdminCancel_NotCancellable(t *testing.T)    // checked_in, completed, cancelled, expired_* → 409 reservation.not_cancellable details.status
func TestAdminCancel_InWindowBumps(t *testing.T)     // window contains now → version +1, one lot_changed; reservation_changed trigger fired once
func TestAdminCancel_Errors(t *testing.T)            // refund "partial" → 422 oneof; no reason → 422 admin.reason_required; unknown id → 404; driver token → 403
func TestDriverView_ShowsAdminCancel(t *testing.T)   // driver GET /v1/reservations/{id} → cancelled_by "admin"
```

- [ ] **Step 2–4:** Run → FAIL, implement, then `gox go test -race ./...` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add admin reservation cancel with refund override"`

---

## Task 12: Admin stays — list, detail, force-close, lost ticket

**Opus review.** §6.1 stay rows, §10 rule 2, M4-13, M4-14, P4, P5. About 400 lines.

**Files:**
- Create: `features/gate/{admin.go,admin_http.go,admin_test.go}`, `cmd/api/admin_stays_test.go`
- Modify: `features/gate/{state.go,state_test.go,paystation.go,ports.go,postgres/repo.go}`, `queries/{gate.sql,admin.sql}`, `dbgen/*`, `cmd/api/{main.go,authz_matrix_test.go,logleak_test.go}`, `openapi.yaml` (four markers)

**Interfaces:**
- `func CanForceClose(from Status) bool`: true for `active` and `paid` only. `transitions` is unchanged.
- Query `ForceCloseStay :execrows`: sets `status 'exited', exited_at @now, closed_by_admin true, exit_authorized_at null, updated_at @now`, under `where lot_id, id, status in ('active','paid')`.
- `gate.Repo` gains `ForceCloseStay(ctx, lotID, stayID int64, now time.Time) error`.
- Refactor: `func (s *Service) markLost(ctx context.Context, lotID int64, stay Stay, now time.Time) (code string, due int64, bd Breakdown, err error)`, shared by device `lostTicket` and the admin path.
- `type gate.Admin struct` from `gate.NewAdmin(svc *Service, tx database.TxRunnerPort, read AdminReadRepo)`:
  - `List(ctx, p, lotID int64, f StayFilter{Status Status; Credential string; From, To *time.Time; After *Cursor /* (AcceptedAt, PublicID) */; Limit int}) ([]AdminStay, string, error)`.
  - `Get(ctx, p, lotID, id uuid.UUID) (AdminStayDetail, error)`: audits `stay.viewed`. `amount_due_cents` comes from `amountDue` at `now` for `active`/`paid`, otherwise null.
  - `ForceClose(ctx, p, lotID, id, reason) (AdminStayDetail, error)`:
    - transaction with `SetTxLimits`: `LockLotOccupancy` → `StayForUpdate`;
    - `!CanForceClose` → `409 stay.not_closable {status}`;
    - `due` = `amountDue(now)` (paid within its window → 0);
    - `ForceCloseStay`; a reservation stay calls `reservations.Complete`;
    - `BumpOccupancy(-1)`, `NotifyLotChanged`;
    - audit `stay.force_closed` with `before {status}`, `after {status: exited, uncollected_cents: due}`.
  - `MarkLost(ctx, p, lotID, id, reason) (LostTicketResult, error)`:
    - `credential_kind != ticket` → `409 stay.not_ticket`;
    - not inside → `409 stay.not_closable`;
    - `reactivateIfLapsed`, then `markLost`;
    - audit `stay.lost_ticket_marked` with `after {amount_due_cents}`, never the code.
- Unknown or garbage stay id → `404 stay.not_found`, same body.

- [ ] **Step 1: Write the failing tests**

```go
func TestCanForceClose(t *testing.T)                     // active,paid true; entry_pending,exited,voided false; CanTransition(active, exited) still false
func TestForceClose_ActiveUnpaid(t *testing.T)           // active ticket stay 3h → exited, closed_by_admin, paid_at null, no payment row, occupancy −1, lot_changed, audit uncollected_cents == fee for 3h; AssertOccupancyInvariant
func TestForceClose_FreesEmployeeCard(t *testing.T)      // card stay force-closed → the same card's next entry is accepted
func TestForceClose_ReservationStayCompletes(t *testing.T) // checked_in reservation → completed
func TestForceClose_InvalidStates(t *testing.T)          // entry_pending, exited, voided → 409 stay.not_closable details.status; occupancy unchanged
func TestMarkLost_ReturnsNewCodeOnce(t *testing.T)       // ticket stay paid → 200 ticket_code (new), old code exit → denied; new code pay-scan works; status active; audit has no ticket_code
func TestMarkLost_NotTicket(t *testing.T)                // card and reservation stays → 409 stay.not_ticket
func TestAdminStays_ListDetail(t *testing.T)             // filters status/credential/date; detail amount_due_cents; audit stay.viewed
func TestAdminStays_GarbageIDsAre404(t *testing.T)       // garbage, unknown, other lot → identical 404 stay.not_found
// logleak_test.go: the lost-ticket response's ticket_code never appears in logs
```

- [ ] **Step 2–4:** Run → FAIL, implement, then `gox go test -race ./...` → PASS. The M2 paystation and lost-ticket tests stay green.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add admin stay views, force-close and lost ticket"`

---

## Task 13: The `ops` package — heartbeat and occupancy snapshots

§8 rows `service_heartbeat`, `occupancy_snapshot`, M4-12, M4-22, P16. About 250 lines.

**Files:**
- Create: `features/ops/{heartbeat.go,snapshot.go,snapshot_test.go,postgres/repo.go}`
- Modify: `queries/ops.sql` (`CountSensorOccupied`), `dbgen/*`, `cmd/worker/{main.go,main_test.go}`

**Interfaces:**
- `ops.HeartbeatName = "worker"`; `func ops.Beat(ctx context.Context, pool *pgxpool.Pool, now time.Time) error`.
- `func ops.SnapshotBucket(now time.Time) time.Time { return now.UTC().Truncate(5 * time.Minute) }`.
- `type ops.Snapshotter struct` from `ops.NewSnapshotter(pool, avail *availability.Service, clk clock.Clock)`:
  - `Run(ctx) error`: per lot, `availability.Snapshot` + `CountSensorOccupied` (M4-11: `sensor_state = 'occupied' and status <> 'out_of_service'`) → `InsertOccupancySnapshot` at `SnapshotBucket(now)`.
- Worker jobs: `{Name: "service_heartbeat", Every: 15 * time.Second}`, `{Name: "occupancy_snapshot", Every: 30 * time.Second}`.

- [ ] **Step 1: Write the failing tests**

```go
func TestSnapshotBucket(t *testing.T)           // 10:04:59.9 → 10:00; 10:05:00 → 10:05; non-UTC input → same instant bucket
func TestSnapshotter_OnePerBucket(t *testing.T) // run at 10:00:10, 10:00:40, 10:04:50 → one row 10:00; at 10:05:05 → second row; values match availability (occupied, available, effective_holds, effective_capacity) and sensor_occupied excludes OOS
func TestBeat_Upserts(t *testing.T)             // two beats → one row, last_seen_at = second now
func TestWorkerJobs_IncludeOps(t *testing.T)    // service_heartbeat 15s, occupancy_snapshot 30s
```

- [ ] **Step 2–4:** Run → FAIL, implement, then `gox go test -race ./internal/features/ops/... ./cmd/worker/` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add the worker heartbeat and occupancy snapshot jobs"`

---

## Task 14: The reconciliation job — sensor drift and stay overrun

**Opus review.** §8 `reconciliation` row, M4-19, M4-20, M4-21. About 300 lines.

**Files:**
- Create: `features/ops/{reconcile.go,reconcile_test.go}`
- Modify: `features/alerts/alerts.go`, `queries/{ops.sql,alerts.sql}`, `dbgen/*`, `cmd/worker/{main.go,main_test.go}`

**Interfaces:**
- `alerts.KindSensorDrift Kind = "sensor_drift"`, `alerts.KindStayOverrun Kind = "stay_overrun"`.
- Constants in `ops`: `DriftThreshold = 3`, `DriftHold = 10 * time.Minute`, `OverrunActive = 24 * time.Hour`, `OverrunPastDeadline = 60 * time.Minute`.
- `func ops.NextDriftSince(gap int, since *time.Time, now time.Time) *time.Time` (pure): gap ≥ 3 keeps an existing `since`, or sets `now`; gap < 3 → nil.
- `func ops.DriftDue(since *time.Time, now time.Time) bool`: `since != nil && now.Sub(*since) >= DriftHold`.
- `type ops.Reconciler struct` from `ops.NewReconciler(pool, clk, log)`. `Run(ctx) error`, per lot, in one transaction:
  1. read `lot_occupancy.occupied` and `CountSensorOccupied`;
  2. `UpsertReconciliationState(lot, drift_since)`;
  3. when due, `OpenSensorDriftAlert :execrows` (`insert … details {occupied, sensor_occupied, since} … on conflict (lot_id, kind) where resolved_at is null and kind = 'sensor_drift' do nothing`).
  Then one statement `OpenStayOverrunAlerts :execrows`: `insert … select` over `active` with `entered_at < @now − 24h` or `paid` with `exit_deadline_at < @now − 60 min`, `details {stay_id, status, since}`, `on conflict (lot_id, (details->>'stay_id')) where … do nothing`. The trigger sends `alert_changed` on each insert.
- Worker job `{Name: "reconciliation", Every: time.Minute}`. The existing `payment_reconcile` job is unrelated and unchanged.

- [ ] **Step 1: Write the failing tests**

```go
func TestNextDriftSince(t *testing.T)        // table: gap 2 → nil; gap 3 nil since → now; gap 5 since s → s; gap −3 (sensor above) counts by abs
func TestReconciler_DriftTimer(t *testing.T) // fake clock: gap 3 at 10:00; run 10:00, 10:09:59 → 0 alerts; 10:10 → 1 sensor_drift; 10:11 → still 1; one alert_changed notify
func TestReconciler_DriftHealsBeforeHold(t *testing.T) // gap 3 at 10:00, gap 1 at 10:05 → drift_since null; gap 3 at 10:06 → alert only at 10:16
func TestReconciler_StayOverrun(t *testing.T) // active entered 24h01m ago → 1 alert details.stay_id; active 23h59m → none; paid deadline 61m ago → 1; re-run → no duplicates; second lot independent
func TestReconciler_ParallelRunsNoDuplicates(t *testing.T) // two Run calls concurrently at 10:10 → exactly 1 sensor_drift
func TestWorkerJobs_IncludeReconciliation(t *testing.T)
```

- [ ] **Step 2–4:** Run → FAIL, implement, then `gox go test -race ./internal/features/ops/... ./cmd/worker/` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add the reconciliation job for sensor drift and stay overrun alerts"`

---

## Task 15: Dashboard and system status

§6.1 `GET /dashboard`, §9.3, M4-12. About 300 lines.

**Files:**
- Create: `features/ops/{status.go,status_test.go,dashboard.go,http.go}`, `cmd/api/admin_dashboard_test.go`
- Modify: `queries/ops.sql` (`GetServiceHeartbeat`, `LatestSimulatorDeviceSeen`, `EventLatencyP50`, `ListSnapshotsBetween`, `CountOpenAlerts`, `CountActiveReservations`), `dbgen/*`, `cmd/api/{main.go,authz_matrix_test.go}`, `openapi.yaml` (one marker)

**Interfaces:**
- Constants `WorkerFreshFor = 45 * time.Second`, `SimulatorFreshFor = 60 * time.Second`.
- `func ops.Health(lastSeen *time.Time, now time.Time, fresh time.Duration) SystemHealth` (pure): nil → `unknown`; within `fresh` → `ok`; else `down`.
- `func (o *Ops) Status(ctx, lotID int64) (SystemStatus, error)`:
  - the simulator check reads the max `last_seen_at` of active `sensor_gateway`/`podium` devices;
  - p50 = `percentile_cont(0.5)` of `received_at − occurred_at` in ms over the lot's last 50 `device_events`, null when there are none.
- `func (o *Ops) Dashboard(ctx, p authz.Principal) (Dashboard, error)`, from `admin.PilotLot`:
  - the AdminLot (via `lots.Admin`), the availability snapshot;
  - `active_reservations` = `pending_payment`, `confirmed` and `checked_in` count;
  - `AdminRecent(8)`;
  - `history_today` = snapshots from local midnight (`America/Santo_Domingo`) to `now`;
  - `Status`, `open_alerts` = unresolved count.
- `type ops.Ops struct` from `ops.New(Deps{Pool, Clock, Avail *availability.Service, Lots *lots.Admin, Reservations *reservations.Service})`.

- [ ] **Step 1: Write the failing tests**

```go
func TestHealth(t *testing.T)                    // nil unknown; 44s ok; 46s down (worker); 59s ok / 61s down (simulator)
func TestDashboard_Shape(t *testing.T)           // seeded: 2 snapshots today + 1 yesterday → history_today 2; 9 reservations → recent 8 newest first; open_alerts 1; active_reservations counts 3 statuses
func TestDashboard_SystemStatus(t *testing.T)    // heartbeat 10s ago ok; no devices seen → simulator unknown; 3 events with 100/200/300 ms latency → p50 200
func TestDashboard_Forbidden(t *testing.T)       // driver → 403; anonymous → 401
```

- [ ] **Step 2–4:** Run → FAIL, implement, then `gox go test -race ./internal/features/ops/... ./cmd/api/ -run 'Dashboard|Health|Authz|OpenAPI'` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add the admin dashboard and system status"`

---

## Task 16: The admin stream

**Opus review.** §7, M4-9, P3, P15. About 400 lines.

**Files:**
- Create: `features/ops/{hub.go,hub_test.go,stream.go}`, `cmd/api/admin_stream_test.go`
- Modify: `infrastructure/pubsub/{listener.go,listener_test.go}`, `internal/config/{config.go,config_m4_test.go}`, `cmd/api/{main.go,authz_matrix_test.go}`, `deploy/compose/docker-compose.yml` (`ADMIN_SSE_MAX_STREAMS:-20`), `openapi.yaml` (one marker)

**Interfaces:**
- `pubsub.Handlers` gains:
  - `AlertChanged func(lotID int64, alertPublicID uuid.UUID)` (payload `lot:uuid`);
  - `ReservationChanged func(lotID int64, publicID uuid.UUID, status string)` (payload `lot:uuid:status`).
  The listener `LISTEN`s on both new channels; a nil handler drops silently.
- `Config.AdminSSEMaxStreams() int` (env `ADMIN_SSE_MAX_STREAMS`, default 20, 1..200).
- `type ops.AdminHub struct` from `ops.NewAdminHub()`:
  - `Subscribe(lotID int64) (*AdminSub, func())`, where `AdminSub` exposes `Alerts() <-chan struct{}` (coalesced, capacity 1) and `Reservations() <-chan ReservationEvent` (capacity 64; on overflow, drop the oldest);
  - `AlertChanged` and `ReservationChanged` match the handler signatures;
  - `Close()`.
- `ratelimit.AdminStreamUser = Rule{Name: "admin_stream_user", Limit: 10, Window: time.Minute, Key: KeyUser, Prefix: "adm_sse:", Scope: ScopeLocal}` (P19).
- `type ops.UserStreamCaps struct` from `ops.NewUserStreamCaps(perUser, total int)`: `Acquire(userID int64) (release func(), ok bool)`, with perUser = 3 and total = `AdminSSEMaxStreams()`.
- `ops.NewStreamHandler(StreamDeps{Hub *availability.Hub; Admin *AdminHub; Ops *Ops; Caps *UserStreamCaps; Timers clock.Timers; Clock clock.Clock; MaxAge time.Duration /* jwt.AccessTTL */; Log *slog.Logger})`, route `GET /v1/admin/stream`, `Policy{Roles: AdminOnly, Limit: &ratelimit.AdminStreamUser}`.
  - Frames: `retry`, `availability` (initial snapshot, id = version), `spaces` (full), `alerts` (`{open_count, latest}`), `system`.
  - Then hub pushes: availability via `newerVersion` semantics (export `availability.NewerVersion`), `spaces`, `alerts` on signal (re-read the count), `reservations` per event, `system` every 15 s, `heartbeat` every 15 s.
  - It ends at `MaxAge` or when the hub closes.

- [ ] **Step 1: Write the failing tests**

```go
func TestListener_DispatchesNewChannels(t *testing.T) // alert_changed "3:<uuid>" → handler; reservation_changed "3:<uuid>:confirmed" → handler; malformed → dropped with warn
func TestAdminHub_CoalescesAlerts(t *testing.T)       // 5 AlertChanged before read → one signal
func TestAdminStream_InitialFrames(t *testing.T)      // admin → retry, availability, spaces(full), alerts{open_count}, system in that order
func TestAdminStream_PushesChanges(t *testing.T)      // admin cancel → reservations {id,status:cancelled}; space out of service → availability (newer version) + spaces; reconciliation alert insert → alerts open_count+1
func TestAdminStream_EndsAtTokenTTL(t *testing.T)     // fake timers: advance MaxAge → stream closes cleanly
func TestAdminStream_Caps(t *testing.T)               // ADMIN_SSE_MAX_STREAMS=1 → second connect 429 rate_limit.exceeded; driver → 403 before any frame
func TestAdminStream_TwoAdminsSameIP(t *testing.T)    // two admins from one client IP each get a stream; a 4th tab of one admin → 429
```

- [ ] **Step 2–4:** Run → FAIL, implement, then `gox go test -race ./...` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(server): add the admin event stream"`

---

## Task 17: Web — the admin BFF and stream route

**Sensitive (BFF).** M4-8, §7 BFF route, §9.2 "Admin BFF". About 380 lines.

**Files:**
- Create: `apps/web/src/lib/admin-bff/{allowlist.ts,allowlist.test.ts,handler.ts,handler.test.ts,require-admin.ts,stream.ts,stream.test.ts}`, `apps/web/src/app/api/admin/v1/[...path]/route.ts`, `apps/web/src/app/api/admin/v1/stream/route.ts`
- Modify: `apps/web/src/lib/simulator/handler.ts` (import `requireAdminSession` from `require-admin.ts`, behavior unchanged)

**Interfaces:**
- `export async function requireAdminSession(request: NextRequest, timeoutMs: number): Promise<{ ok: true; access: string } | { ok: false; response: NextResponse }>`: the extracted simulator check (`GET /v1/me`, role admin).
- `export const ADMIN_BFF_ENTRIES: readonly AdminEntry[]`, `matchAdminRoute(method: string, segments: string[]): AdminRoute | null`, where `AdminRoute = { upstreamPath: string; query?: Record<string, RegExp> }`.
  - Entries: the 17 non-stream slice-1 operations, paths relative to `/api/admin/v1`.
  - `:id` is a UUID; `:code` matches `^[A-Z0-9-]{1,10}$`.
- Query patterns:
  - `status` = the 7 reservation statuses (reservations) or the 5 stay statuses (stays);
  - `credential` `^(ticket|reservation|employee_card)$`; `state` `^(upcoming|active|past)$`;
  - `from`/`to` `^\d{4}-\d{2}-\d{2}$`;
  - `plate` `^[A-Za-z0-9 -]{1,15}$`; `q` `^[^\u0000-\u001f]{1,100}$`;
  - `limit` `^([1-9]|[1-9][0-9]|100)$`; `cursor` `^[A-Za-z0-9_-]{1,172}$`.
- `handleAdminBff(request, segments)`:
  - allow-list → 404 `http.not_found`;
  - `requireAdminSession` (401/403/503 as the simulator);
  - CSRF (`verifyMutation`) on POST/PATCH;
  - the body ≤ 16 KiB, a JSON object;
  - `buildUpstreamQuery` reused from `lib/bff/allowlist.ts`;
  - bearer + `forwardedHeaders`; timeout `DEFAULT_TIMEOUT_MS`; `passthrough`;
  - adds `Cache-Control: no-store` on every answer.
- `handleAdminStream(request)`:
  - `requireAdminSession`, then `fetch(apiUrl('/v1/admin/stream'), { signal: request.signal })`, with a 5 s connect timeout cleared once headers arrive;
  - on 200: `new Response(upstream.body, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' } })`. Never `await upstream.text()`;
  - non-200 → `passthrough`;
  - route segment config `export const dynamic = 'force-dynamic'`, `export const runtime = 'nodejs'`.

- [ ] **Step 1: Write the failing tests**

```ts
test('each allow-listed admin route reaches Go with the bearer')                 // table of 17 entries
test('unknown paths, crafted ids and wrong methods are 404 without upstream')   // reservations/not-a-uuid, spaces/e001 (lowercase), DELETE lot
test('a driver session is 403 and nothing is forwarded')                         // /v1/me role driver
test('mutations need the CSRF header')                                           // POST cancel without X-CSRF-Token → 403
test('query allow-list: unknown dropped, bad value 422 with field and rule')    // limit=101 → numeric; from=2026-1-1 → pattern
test('answers carry Cache-Control no-store')                                     // lost-ticket response
test('stream route pipes the upstream body without buffering')                  // upstream ReadableStream chunks arrive in order before close
test('stream route answers 403 for a demoted admin')                             // Review Focus 5
test('simulator BFF still rejects drivers')                                       // regression after extraction
```

- [ ] **Step 2: Run** — `npm test -w apps/web -- src/lib/admin-bff src/lib/simulator` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — `npm test -w apps/web -- src/lib && npm run typecheck -w apps/web && npm run lint -w apps/web` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(web): add the admin bff and the admin stream route"`

---

## Task 18: Web — Recharts, pinned and proven (R3)

M4-27, R3. About 200 lines plus the lockfile.

**Files:**
- Modify: `apps/web/package.json`, `package-lock.json`
- Create: `apps/web/src/components/admin/{OccupancyChart.tsx,OccupancyChart.test.tsx}`

**Interfaces:**
- `OccupancyChart({ points, capacityLabel, view }: { points: OccupancyPoint[]; capacityLabel: string; view: 'chart' | 'table' })`:
  - an area chart of `occupied` against `effective_capacity` (x = local time HH:mm);
  - `view="table"` renders a `<table>` with caption and the same rows;
  - colors only from existing CSS variables (`var(--color-brand-navy)`, `var(--color-status-…)`);
  - `aria-hidden` on the SVG, with the table as the accessible fallback (dataviz skill).

- [ ] **Step 1: Resolve the version.** `npm view recharts versions --json` and `npm view recharts@<candidate> peerDependencies time --json`. Pick the newest `3.x.y` published at least 14 days ago whose `peerDependencies.react` includes `^19`. Write it **exact** (no caret) in `apps/web/package.json`, then run root `npm install`.
- [ ] **Step 2: Prove compatibility.** Run `npm run check:react && npm audit --omit=dev --audit-level=high && npm run build -w apps/web`. Expected: one React copy, no high advisories, build OK.
  - If any of these fails, or the smoke test in Step 4 fails, **stop using Recharts.** Revert the dependency and implement `OccupancyChart` as a hand-built SVG path with the same props (R3 fallback). Note the choice in the commit body.
- [ ] **Step 3: Write the failing tests**

```tsx
test('renders the chart and a toggle-able table with the same rows') // 3 points → 3 table rows with es-DO times
test('empty points → empty state text, no chart')
test('uses no hex colors')                                           // rendered markup has no /#[0-9a-f]{3,6}/i
```

- [ ] **Step 4: Run** → FAIL. Implement, then `npm test -w apps/web -- OccupancyChart` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "build(web): add recharts for the admin occupancy chart"`

---

## Task 19: Web — admin shell, navigation and bell

M4-4, §9.1, P11. About 320 lines.

**Files:**
- Modify: `apps/web/src/components/shell/{nav-items.ts,nav-items.test.ts,Sidebar.tsx,TopBar.tsx,AppShell.tsx,AppShell.test.tsx}`, `apps/web/src/app/[locale]/(admin)/layout.tsx`, `apps/web/src/app/[locale]/(admin)/layout.test.tsx`, `apps/web/src/i18n/messages/{en,es-DO}.json`
- Create: `apps/web/src/components/shell/{AlertBell.tsx,AlertBell.test.tsx,LiveAlertBell.tsx}`
- Delete: `apps/web/src/features/admin/AdminLanding.tsx` (its page becomes the dashboard in Task 22)

**Interfaces:**
- `NavKey` gains `'adminHome' | 'adminReservations' | 'monitoring' | 'stays' | 'settings' | 'settingsLot' | 'settingsSpaces'`. `NavItem` gains `children?: readonly NavItem[]`.
- `navItems('admin')`:
  - Inicio `/admin`
  - Reservas `/admin/reservations`
  - Monitoreo, with children Estadías `/admin/stays` and Simulador `/admin/simulator`
  - Configuración, with children Parqueo `/admin/settings/lot` and Espacios `/admin/settings/spaces`
  
  The old `ADMIN`/`SIMULATOR` items are gone. `currentHref` checks children too; the longest prefix wins.
- `AlertBell({ count }: { count: number | null })`: a non-link badge, `role="status"`, label `admin.bell.label` ("{count, plural, one {# alerta abierta} other {# alertas abiertas}}"). Hidden count at 0; "99+" above 99.
- `TopBar` gains an optional `endSlot`, and `AppShell` gains an optional `headerEnd` prop passed through to it. `AppShell` is a Server Component and never calls a hook. The admin layout passes `<LiveAlertBell />`, a client component (`components/shell/LiveAlertBell.tsx`) that renders `AlertBell` with `count={null}` in this task. Task 22 makes it read `useAdminLive().openAlerts`.
- The `(admin)` layout drops `max-w-5xl` for a `w-full max-w-[90rem] px-4 lg:px-6` content area, keeping `min-w-0`.
- Copy: `common.nav.*` for the new keys, `admin.bell.*`.

- [ ] **Step 1: Write the failing tests**

```ts
test('admin nav lists the slice-1 sections in mockup order, with no Usuarios or Reportes')
test('currentHref marks Monitoreo for /admin/stays/123 and Estadías as the active child')
test('driver nav unchanged')
test('bell shows 3 with an accessible label, hides 0, caps at 99+')
test('admin layout content has no max-w-5xl and keeps min-w-0')             // P12 layout assertion
```

- [ ] **Step 2–4:** Run `npm test -w apps/web -- src/components/shell "src/app/[locale]/(admin)"` → FAIL. Implement. Run again with `npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(web): add the admin navigation sections and the alert bell"`

---

## Task 20: Web — admin API client and shared admin parts

§9.2 patterns. About 380 lines.

**Files:**
- Create: `apps/web/src/features/admin/{api.ts,api.test.ts,keys.ts}`, `apps/web/src/components/admin/{ReasonDialog.tsx,ReasonDialog.test.tsx,OnceSecretDialog.tsx,OnceSecretDialog.test.tsx,FilterBar.tsx,FilterBar.test.tsx,LoadMore.tsx,AdminStatusPill.tsx}`
- Modify: `apps/web/src/i18n/messages/{en,es-DO}.json` (`admin.common.*`)

**Interfaces:**
- `features/admin/api.ts`. Every call goes through `apiFetch('/api/admin/v1/…', parseEnvelope|parseListEnvelope(schema))`:
  - `getDashboard()`, `listReservations(params: ReservationFilters & { cursor?: string })`, `getReservation(id)`, `cancelReservation(id, body: AdminCancelRequest)`;
  - `listStays(params)`, `getStay(id)`, `forceCloseStay(id, reason)`, `markStayLost(id, reason): Promise<LostTicketResult>`;
  - `getLot()`, `updateLot(body)`, `listClosures(state, cursor?)`, `scheduleClosure(body)`, `endClosure(id, reason)`, `cancelClosure(id, reason)`;
  - `listSpaces()`, `setSpaceService(code, inService: boolean, reason)`.
- `keys.ts`: `adminKeys = { dashboard: ['admin','dashboard'], reservations: (f) => […], reservation: (id) => […], stays: …, stay: …, lot: …, closures: (state) => …, spaces: … }`. No key ever holds a ticket code.
- `ReasonDialog({ title, consequence, confirmLabel, onConfirm, onClose, pending, error })`:
  - a native `<dialog>` with focus trap, rhf + `reasonSchema`, a required textarea;
  - the hint `admin.common.reasonHint` = "No incluyas datos personales";
  - the consequence line is shown;
  - a destructive-styled confirm button; `onConfirm(reason: string)`;
  - a server `ApiError` with code `admin.reason_required` is shown on the field.
- `OnceSecretDialog({ title, secret, onClose })`: shows the value with a copy button and "No volverá a mostrarse". It holds the value only in props; closing clears it.
- `FilterBar<F>({ fields, value, onChange })`: syncs with `useSearchParams` and `router.replace`, resets the cursor on change. `LoadMore({ hasMore, loading, onClick })`.
- `AdminStatusPill({ kind: 'reservation' | 'stay' | 'closure' | 'space', status })`: icon + text, existing status tokens.

- [ ] **Step 1: Write the failing tests**

```ts
test('api: listReservations builds /api/admin/v1/reservations?status=confirmed&q=abc and parses the page')
test('api: cancelReservation sends X-CSRF-Token and the body')
test('ReasonDialog: blocks submit under 3 chars, trims, shows the consequence, focuses the textarea, Escape closes')
test('ReasonDialog: maps a 422 admin.reason_required to the field')
test('OnceSecretDialog: shows the secret once; after close it is not in the DOM')
test('FilterBar: changing status replaces the URL and drops cursor')
```

- [ ] **Step 2–4:** Run `npm test -w apps/web -- src/features/admin src/components/admin` → FAIL. Implement. Run → PASS, then `npm run check:i18n && npm run check:tokens`.
- [ ] **Step 5: Commit** — `git commit -m "feat(web): add the admin api client, reason dialog and list parts"`

---

## Task 21: Web — admin live manager

§7 client, M4-9. About 300 lines.

**Files:**
- Create: `apps/web/src/features/admin/live/{manager.ts,manager.test.ts,store.ts,useAdminLive.ts,useAdminLive.test.tsx}`

**Interfaces:**
- `createAdminLive(deps: { EventSourceImpl; fetchDashboard: () => Promise<AdminDashboard>; now: () => number; random: () => number; setTimer; clearTimer }) => { start(): void; stop(): void; store: AdminLiveStore }`.
  - Opens `EventSource('/api/admin/v1/stream')`, with events `availability, spaces, alerts, reservations, system, heartbeat`.
  - Every `error` closes the source and reconnects with full-jitter backoff between 1 and 30 s.
  - **Freshness:** `FRESH_MS = 45_000`. With no frame for 45 s, the status becomes `stale` and polling `fetchDashboard` starts every `POLL_MS = 30_000` until a frame arrives.
  - **Close on HTTP:** a `CLOSED` error after a 403/401 (probed with one `fetchDashboard` that throws `auth.forbidden`/`auth.unauthenticated`) gives `status: 'ended'` and no more retries.
- `store` (zustand): `{ status: 'connecting'|'live'|'stale'|'ended'; availability; spaces: Map<string, SpaceState>; openAlerts: number | null; system: SystemStatus | null; lastFrameAt: number | null }`. The `reservations` event invalidates `adminKeys.reservations` and `adminKeys.dashboard` through the passed `QueryClient`.
- `useAdminLive()`: starts one manager per tab (module singleton, ref-counted) and returns the store slice.

- [ ] **Step 1: Write the failing tests** (`FakeEventSource`, fake timers):

```ts
test('applies availability, spaces (full then delta), alerts, system frames')
test('reservations frame invalidates reservation and dashboard queries')
test('reconnects with backoff after a network error')
test('falls back to polling after 45 s without frames and stops polling on the next frame') // Review Focus 5
test('stops for good after a 403')
test('two hooks share one EventSource')
```

- [ ] **Step 2–4:** Run → FAIL. Implement. Run `npm test -w apps/web -- src/features/admin/live` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(web): add the admin live stream manager"`

---

## Task 22: Web — dashboard (Inicio)

§9.3, M4-3, mockup `docs/assets/m4-admin-dashboard-mockup.jpeg`. About 400 lines.

**Files:**
- Modify: `apps/web/src/app/[locale]/(admin)/admin/page.tsx`
- Create: `apps/web/src/features/admin/dashboard/{Dashboard.tsx,Dashboard.test.tsx,RecentReservations.tsx}`, `apps/web/src/components/admin/{KpiCard.tsx,SystemStatusCard.tsx,CameraTiles.tsx}`
- Modify: `apps/web/src/components/shell/LiveAlertBell.tsx` (reads `useAdminLive().openAlerts`), `i18n/messages/{en,es-DO}.json` (`admin.dashboard.*`)

**Interfaces:**
- The page (RSC) fetches nothing itself. It renders `<Dashboard />` (client), which `useQuery(adminKeys.dashboard, getDashboard)` and overlays live data from `useAdminLive`.
- Layout: `grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-4`, with `min-w-0` on every cell:
  - row 1: four `KpiCard`s (`xl:col-span-3`): Total (capacity), Disponibles (`available/effective_capacity` %), Ocupados (`occupied/effective_capacity` %), Reservas activas with an arrow link to `/admin/reservations`;
  - map: `SpaceMap` + `MapLegend` + "N reservados" badge (`effective_holds`), `xl:col-span-8`;
  - Reservas recientes `xl:col-span-4`;
  - Cámaras (`CameraTiles`, 4 tiles "Cámara n · Fase 2") `xl:col-span-4`;
  - Historial (`OccupancyChart` with a chart/table toggle) `xl:col-span-8`;
  - Sistema (`SystemStatusCard`: API, worker, simulator, p50 ms, last update).
- The map never colors a space as reserved (anti-goal §1.4). The opening hours line shows under the lot name.

- [ ] **Step 1: Write the failing tests**

```tsx
test('loading skeleton, then KPIs from the fixture: 280 total, % from effective_capacity')
test('live availability frame updates Disponibles without refetch')
test('map has no reserved color; badge reads "3 reservados"')
test('recent reservations list 8 rows with plate, time, pill and "Ver todas" link')
test('camera tiles are 4 placeholders, no images')
test('system card: worker down shows text + icon; p50 null shows "sin datos"')
test('error state with retry when the dashboard fails')
test('grid classes: 1 column base, 12 at xl, min-w-0 on cells')                 // P12
```

- [ ] **Step 2–4:** Run `npm test -w apps/web -- src/features/admin/dashboard src/components/admin` → FAIL. Implement. Run → PASS, then `npm run build -w apps/web`.
- [ ] **Step 5: Commit** — `git commit -m "feat(web): add the live admin dashboard"`

---

## Task 23: Web — Reservas (list, detail, cancel)

§6.1, §9.2, M4-37. About 400 lines.

**Files:**
- Create: `apps/web/src/app/[locale]/(admin)/admin/reservations/{page.tsx,[id]/page.tsx}`, `apps/web/src/features/admin/reservations/{ReservationsList.tsx,ReservationDetail.tsx,AdminCancel.tsx,*.test.tsx}`, `apps/web/src/components/admin/Timeline.tsx`
- Modify: `i18n/messages/{en,es-DO}.json` (`admin.reservations.*`)

**Interfaces:**
- List:
  - `FilterBar` with status, from/to dates, plate and `q` ("Código o correo");
  - a table: code (first 8), plate, driver email, arrival (local), status pill, fee;
  - rows link to the detail; `LoadMore`; empty, loading and error states.
- Detail:
  - header (status, arrival, window, driver, plate), payments, refunds, `Timeline`;
  - a "Cancelar reserva" button only for `pending_payment`/`confirmed`.
- `AdminCancel`:
  - `ReasonDialog` with a radio "Con reembolso / Sin reembolso", **preselected** by `arrival_at > now` (M4-37). Only for `confirmed`; `pending_payment` shows no radio;
  - consequence: "Se reembolsarán RD$150" or "No se reembolsará";
  - when the choice deviates from the preselection: "Esto se registra como excepción del administrador";
  - on success it invalidates `reservation`, `reservations` and `dashboard`;
  - on 409 it shows `errors.<code>`.

- [ ] **Step 1: Write the failing tests**

```tsx
test('list: filters go to the URL and the request; Cargar más appends the next page')
test('list: empty state and error state')
test('detail: timeline in order, refunds with status')
test('cancel before arrival preselects full; after arrival preselects none; deviation note appears when switched')
test('cancel pending_payment shows no refund choice')
test('409 payment.in_progress is shown in the dialog')
```

- [ ] **Step 2–4:** Run → FAIL. Implement. Run `npm test -w apps/web -- src/features/admin/reservations` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(web): add admin reservations list, detail and cancel"`

---

## Task 24: Web — Estadías (list, detail, force-close, lost ticket)

§6.1, P4, P5. About 360 lines.

**Files:**
- Create: `apps/web/src/app/[locale]/(admin)/admin/stays/{page.tsx,[id]/page.tsx}`, `apps/web/src/features/admin/stays/{StaysList.tsx,StayDetail.tsx,StayActions.tsx,*.test.tsx}`
- Modify: `i18n/messages/{en,es-DO}.json` (`admin.stays.*`)

**Interfaces:**
- List filters: status, credential, from/to. Columns: code (first 8), credential, plate or "—", entered, status pill, amount.
- Detail:
  - the times, payments, amount due now, and the employee code for card stays;
  - the flags "Ticket perdido" and "Cerrada por administración".
- `StayActions`:
  - "Cerrar estadía" (active/paid only), via `ReasonDialog` with the consequence "No se cobrarán RD$X" when `amount_due_cents > 0`;
  - "Marcar ticket perdido" (ticket and active/paid only), via `ReasonDialog`. On success it opens `OnceSecretDialog` with `ticket_code`. The value goes from the mutation result straight into component state, and the mutation runs with `gcTime: 0` and no cache write (P5).

- [ ] **Step 1: Write the failing tests**

```tsx
test('actions appear only for allowed states and credentials')
test('force-close shows the uncollected amount and refreshes the detail')
test('lost ticket shows the new code once; it is not in the query cache after close')
test('409 stay.not_closable shows the translated error')
test('list filters and Cargar más')
```

- [ ] **Step 2–4:** Run → FAIL. Implement. Run `npm test -w apps/web -- src/features/admin/stays` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(web): add admin stays with force-close and lost ticket"`

---

## Task 25: Web — Configuración › Parqueo (lot form, opening hours, closures)

§6.1 lot and closure rows, M4-33, M4-38. About 400 lines.

**Files:**
- Create: `apps/web/src/app/[locale]/(admin)/admin/settings/lot/page.tsx`, `apps/web/src/features/admin/lot/{LotForm.tsx,HoursEditor.tsx,Closures.tsx,ScheduleClosureForm.tsx,*.test.tsx}`
- Modify: `i18n/messages/{en,es-DO}.json` (`admin.lot.*`)

**Interfaces:**
- `LotForm`: rhf + `updateLotRequestSchema` with name, address, latitude, longitude and `HoursEditor`. Save opens the `ReasonDialog`.
- `HoursEditor`: a "24 horas" switch. Otherwise 7 rows (Lun…Dom), each with a "Cerrado" checkbox or open/close `<input type="time">`. Errors `validation.after` and `validation.pattern` show inline.
- `Closures`:
  - a status banner: "Abierto", "Cerrado hasta …" or "Cerrado sin fecha de reapertura";
  - "Reabrir ahora" (the `End` action) when a closure is active;
  - tabs Próximos / Activo / Pasados with "Cancelar" on upcoming rows.
- `ScheduleClosureForm`:
  - starts (default now, rounded down to the minute), with an optional end, both `datetime-local` read in the lot time zone;
  - the `ReasonDialog` consequence says "Se cancelarán y reembolsarán las reservas confirmadas que se crucen con este cierre";
  - the result toast says "N reservas canceladas".

- [ ] **Step 1: Write the failing tests**

```tsx
test('hours editor: 24 horas hides rows; close before open shows validation.after')
test('saving the lot sends opening_hours.weekly with 7 days and a reason')
test('schedule now → banner Cerrado, toast with cancelled count')
test('409 lot.closure_overlaps is shown on the form')
test('Reabrir ahora calls end and refreshes; Cancelar on an upcoming row calls cancel')
test('datetime-local values are converted from America/Santo_Domingo to UTC ISO')
```

- [ ] **Step 2–4:** Run → FAIL. Implement. Run `npm test -w apps/web -- src/features/admin/lot` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(web): add lot settings with opening hours and closures"`

---

## Task 26: Web — Configuración › Espacios

§6.1 spaces rows, §10 rule 4. About 250 lines.

**Files:**
- Create: `apps/web/src/app/[locale]/(admin)/admin/settings/spaces/page.tsx`, `apps/web/src/features/admin/spaces/{SpacesAdmin.tsx,SpacesAdmin.test.tsx}`
- Modify: `i18n/messages/{en,es-DO}.json` (`admin.spaces.*`)

**Interfaces:**
- The `SpaceMap` reused with selection, plus a filterable table: code, status, sensor ("Sensor: ocupado" when it differs). "Fuera de servicio" / "Volver a servicio" go through the `ReasonDialog`. For an occupied space the consequence reads "El vehículo podrá salir normalmente". Live updates come from `useAdminLive().spaces`.

- [ ] **Step 1: Write the failing tests**

```tsx
test('lists 280 spaces; filter by status')
test('taking E010 out of service posts the reason and the row shows Fuera de servicio after the spaces frame')
test('sensor differing from status is shown as text')
```

- [ ] **Step 2–4:** Run → FAIL. Implement. Run `npm test -w apps/web -- src/features/admin/spaces` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(web): add admin space service controls"`

---

## Task 27: Driver side — opening hours and "Cancelada por el parqueo" (web and mobile)

M4-33 "show on the lot page", §10 rule 1, P7, P17. About 250 lines.

**Files:**
- Modify: `apps/web/src/features/lot/components/{LotInfo.tsx,components.test.tsx}`, `apps/mobile/src/features/lot/components/LotInfo.tsx` (+ its test), the web and mobile reservation detail components (`apps/web/src/features/reservations/ReservationDetail.tsx`, the mobile reservation detail under `apps/mobile/src/features/reservations/`), `apps/web/src/i18n/messages/{en,es-DO}.json`, `apps/mobile/src/lib/i18n/locales/{en,es-DO}.json`

**Interfaces:**
- Shared keys (in `lot` and `reservations`, so they stay in parity): `lot.hours.weekly.{mon..sun}`, `lot.hours.closedDay`, `lot.hours.range` ("{open} – {close}"), `reservations.cancelledByLot` ("Cancelada por el parqueo"), `reservations.cancelledLotClosed` ("Cancelada por cierre del parqueo").
- `LotInfo` (both apps): `always_open` → today's text. Otherwise a 7-row list, with today highlighted.
- Reservation detail: `cancelled_by = admin` → `cancelledByLot`; `system` + `facility_closed` → `cancelledLotClosed`.

- [ ] **Step 1: Write the failing tests** (web vitest, mobile jest):

```tsx
test('LotInfo shows the weekly schedule with a closed Sunday')       // both apps
test('LotInfo keeps "Abierto 24 horas" for always_open')             // both apps
test('reservation detail shows Cancelada por el parqueo for admin')  // both apps
```

- [ ] **Step 2–4:** Run → FAIL. Implement. Run `npm test -w apps/web -- src/features/lot src/features/reservations && npm test -w apps/mobile -- lot reservations && npm run check:i18n && npm run check:layout` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(web,mobile): show weekly opening hours and lot cancellations to drivers"`

---

## Task 28: Docs

Design §11 docs row. About 250 lines.

**Files:**
- Modify: `docs/spec.md` (§8 M4: leave every box unticked, since the dashboard box is ticked only after the demo runs; add a "Slice 1 (Ops) built on `feat/m4-ops`" line under the M4 exit criteria; add §10.2 item 45), `docs/architecture.md`, `docs/policies.md` (only if the privacy notes need M4-35), `CLAUDE.md` ("Where we are" M4 row: slice 1 built on `feat/m4-ops`, not merged)
- Create: `docs/m4-demo-script.md` (the "Ops" section)

**Content:**
- **spec §10.2 item 45:**
  - "M4 decisions M4-6…M4-39 accepted as listed in the design §2.2";
  - plan decisions P1–P17 in one sentence each;
  - "Account deletion does not scrub audit reasons (M4-35)".
- **architecture.md:**
  - §4.4: replace `POST /v1/admin/lot/close` and `/open` with the closures endpoints, and list the slice-1 admin endpoints and the admin stream;
  - §7: add `lots` to the head of the lock order (P2);
  - §10: rows for `service_heartbeat` (15 s), `occupancy_snapshot` (30 s tick, 5-min buckets), `reconciliation` (1 min, drift + overrun), `lot_closure_boundary` (30 s); change the "Reconciliation" row and the "Since M3" sentence;
  - §11: the new tables and columns, plus the two triggers;
  - §12: the admin BFF and the stream route;
  - §13: Recharts (pinned version) or the SVG fallback, whichever Task 18 chose.
- **m4-demo-script.md "Ops":**
  1. Start compose and the simulator `weekday` scenario.
  2. Watch the dashboard update.
  3. Take a space out of service.
  4. Schedule a closure over a confirmed reservation, then check the refund and the email in Mailpit.
  5. Force-close a stay.
  6. Mark a ticket lost.
  7. Admin-cancel a reservation with an override.
  8. Check the bell count after the drift scenario (the alert view comes in slice 4).
  
  Then a device and browser checklist: 360 px and 1280 px admin layouts (P12), keyboard and NVDA on the `ReasonDialog`, 200% zoom. Mark it "written, not yet run".

- [ ] **Step 1:** Write the docs, using the `cognitive-doc-design` skill.
- [ ] **Step 2: Commit** — `git commit -m "docs: record the m4 ops slice decisions, jobs and demo script"`

---

## Task 29: Pending markers gone, hardening, and the CI-equivalent run

§14 contract row, NFR-TEST-1. About 100 lines.

**Files:**
- Modify (if needed): `cmd/api/logleak_test.go`, `scripts/covergate.sh` (include `internal/features/ops`, `internal/features/admin`)

- [ ] **Step 1: Verify no slice-1 marker remains.** `grep -n "x-mypark-pending: m4-ops" apps/server/api/openapi.yaml` → no output. Then `gox go test ./cmd/api/ -run 'OpenAPI'` → PASS, including `TestOpenAPI_NoPendingOperations`.
- [ ] **Step 2: Go checks.** Run `gox go vet ./...`, `gox go test -race ./...`, `gox go tool sqlc diff -f internal/infrastructure/database/sqlc.yaml`, `gox go run golang.org/x/vuln/cmd/govulncheck@latest ./...`, golangci-lint v2.15.0 (CLAUDE.md command), and the coverage gate. Expected: all pass, with service statement coverage ≥ 90%.
- [ ] **Step 3: JS checks.** Run every command in CLAUDE.md "Checks (CI-equivalent)". Expected: all pass.
- [ ] **Step 4: Commit any fixes** — `git commit -m "test(server): extend coverage and log-leak checks to the m4 ops slice"` (only if files changed).
- [ ] **Step 5: Stop.** Report to the user. Merge and push need their explicit OK, and the worker deploys before the API (design §3).

---

## Task dependencies

```
1 → 2 → 3 → 4
3 → 5 → 6 → 7
5 → 8 → 9 (9 also needs 6)
5 → 10 → 11 (11 also needs 8)
5 → 12
3 → 13 → 14
6,10,13 → 15 → 16
2 → 17 → 18 → 19 → 20 → 21 → 22 (22 needs 15, 16)
20 → 23 (needs 10, 11); 20 → 24 (needs 12); 20 → 25 (needs 6, 9); 20 → 26 (needs 7)
2 → 27 (needs 6, 11)
all → 28 → 29
```

## Self-review notes

- **Spec coverage.** Every §11 slice-1 element has a task:
  - migration (3), shell and nav (19), admin BFF (17) and stream (16, 17, 21), dashboard (15, 22);
  - reservations (10, 11, 23), stays (12, 24), lot (6, 25), spaces (7, 26), closures (8, 9, 25);
  - snapshot and heartbeat (13), reconciliation (14), closure boundary (9).
  
  M4-6…16, 19…22 and 33…38 map to these tasks. M4-16 (admin refund) and alert resolution (M4-36) are slice 4. The drift resolution hook needs no slice-1 code. The design §14 "lot close refunds overlapping reservations" test is `TestSchedule_FutureCancelsOverlapping`; "force-close frees the card" is `TestForceClose_FreesEmployeeCard`; the `sensor_state` backfill is `TestMigration_SensorStateBackfill`.
- **Exit criterion "dashboard live with the `weekday` scenario"** is proven by the demo script (Task 28), not by an automated test. The closure-refund criterion is automated.
- **Types.**
  - `CancelForClosure`'s signature is identical in Tasks 8 and 9.
  - `AdminRecent` (Task 10) is used by Task 15.
  - `Ops` is built in Task 15 and used by the stream in Task 16.
  - `useAdminLive` (Task 21) feeds the bell (19 → 22) and spaces (26).
- **Proportion.** This plan stops at signatures, tests and values. SQL bodies, copy wording beyond the pinned strings, and component markup are left to the builder (design §16).
