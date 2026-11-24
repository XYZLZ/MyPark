# M4 — Admin, analytics and tariff configuration: design

Status: draft for approval (2026-11-24). Mockup: `docs/assets/m4-admin-dashboard-mockup.jpeg` (the student dashboard).
Scope source: `docs/spec.md` §8 M4, FR-ADMIN-1…11, FR-ANALYTICS-1…8, and the hooks M3 left for M4 (spec §10.2 items 40.9, 42.11, 43.3; M3 backend design §1.3).

## 1. Intent

### 1.1 Why

M4 gives the lot's staff two views. **Today** is live operations: what is free, who is inside, what is reserved, and what needs attention. **Tomorrow** is analytics and the pricing levers: when the lot fills, what reservations earn, and which tariff to try next. The M4 demo is a staff walkthrough of both. M1–M3 built the driver side. Apart from the simulator console and admin invites, staff have no tools yet.

### 1.2 Goals

- Every FR-ADMIN and FR-ANALYTICS screen ships **finished** (user, 2026-11-24: "they want all"). None is a bare placeholder list, except the cameras panel, which the spec marks Phase 2.
- The dashboard follows the mockup layout with live data over SSE.
- The M3 hooks close:
  - lot closure with `facility_closed` refunds (FR-RES-15)
  - admin cancel with a refund override
  - admin refund for late-charge alerts
  - stay force-close
  - the policy form enforcing M3B-48/49
- The M4 exit criteria in spec §8 pass. §14 lists the tests.

### 1.3 Non-goals

- A mobile admin app. Admin is web-only (spec §7).
- Real cameras, a real gateway, or real brand assets. The brand stays `TODO(brand)` per FR-BRAND-3.
- Multi-lot admin. Phase 1 has one lot. The API is lot-scoped, but the UI assumes the single lot.
- Editing history. Tariff and policy versions are append-only, so a correction is a new version.

### 1.4 Anti-goals (a failure even if it works)

- **A map that shows something false.** Reservations are pooled (FR-RES-2), so the map never colors a specific space "Reservado".
- **An admin action that changes money or a stay without a reason and an audit row.**
- **A tariff save that changes the price of a running stay or a confirmed reservation.**
- **Analytics that disagree with the gate count.** The gate count stays authoritative and sensors are context only (§5.2).

## 2. Decisions

### 2.1 Made by the user (binding)

| # | Decision |
|---|---|
| M4-1 | All FR-ADMIN-1…11 and FR-ANALYTICS-1…8 screens are in scope and finished |
| M4-2 | Approach B: one design, built as four vertical slices (Go + web each, own plan and branch), in the order Ops → Configuration → Analytics → Monitoring |
| M4-3 | The dashboard follows the student mockup. The map shows Disponible / Ocupado / Fuera de servicio plus a "N reservados" badge, with no per-space reserved color. The cameras are four "Fase 2" placeholder tiles |
| M4-4 | The sidebar uses the mockup's labels: **Inicio** (dashboard), **Reservas**, **Monitoreo** (stays, reconciliation alerts, simulator console), **Usuarios** (drivers, admins, employee cards), **Reportes** (analytics + CSV), **Configuración** (tariffs and policies, lot, spaces, devices, audit log), and **Cerrar sesión**. The header bell shows the open-alert count |
| M4-5 | Brand: keep the `TODO(brand)` tokens and the text wordmark |

### 2.2 Our calls

| # | Decision | Reason | Cost if wrong | Section |
|---|---|---|---|---|
| M4-6 | Slice 1 (Ops) also carries the shared foundation: admin shell, admin BFF, admin stream, the reason + audit action pattern, the `occupancy_snapshots` table and its job | The dashboard needs all of them, and later slices reuse them | Slice 1 is the largest | §11 |
| M4-7 | Every state-changing admin call takes `reason` (3..500 chars, trimmed) and writes one `audit_log` row in the **same transaction**, with `before`/`after` jsonb | FR-ADMIN-2/3 need reasons. One pattern means one test helper | A little extra friction for harmless edits | §6.2 |
| M4-8 | Admin endpoints live under `/v1/admin/*` with `router.AdminOnly`, reached only through a new web BFF `app/api/admin/v1/[...path]` with its own allow-list. The general driver BFF gains no admin entries | Admin and driver surfaces stay separable. Matches the simulator BFF | — | §6.1, §9.2 |
| M4-9 | Admin live updates use one stream, `GET /v1/admin/stream` (SSE through a BFF streaming route, architecture §4.4). Events: `availability`, `spaces`, `alerts` (open count + latest), `reservations` (a changed reservation's public id + status), `system`, `heartbeat` | FR-ADMIN-11. One connection per admin tab | — | §7 |
| M4-10 | The sensor's view gets its own column. `spaces.sensor_state` (`free`/`occupied`/null) is written by **every** sensor event, including on out-of-service spaces. `spaces.status` keeps its meaning (free / occupied / out_of_service). Returning a space to service sets `status` from `sensor_state` | Today an out-of-service space drops sensor events (`gate.sql:2-9`), so a returning space has an unknown state and `sensor_occupied` would be wrong | One more column written per sensor event | §5.1 |
| M4-11 | `sensor_occupied = count(spaces where sensor_state = 'occupied' and status <> 'out_of_service')` | §5.2 defines the term but nothing computes it | — | §5.1 |
| M4-12 | Worker presence: a new `service_heartbeats(name pk, last_seen_at)` row that the worker upserts every 15 s. Status rules: the worker is "ok" if seen within 45 s; the simulator is "ok" if any `sensor_gateway`/`podium` device was seen within 60 s; "last event latency" is the p50 of `received_at − occurred_at` over the last 50 device events | FR-ADMIN-1 system status. Reuses data that exists | Latency includes clock skew between device and server (simulator: same host) | §5.1, §8 |
| M4-13 | Force-close moves a stay `active` or `paid` to `exited` (`exited_at = @now`, `closed_by_admin = true`). It decrements `lot_occupancy`, NOTIFYs `lot_changed`, and writes `stay.force_closed`. An unpaid amount is **not** collected and is recorded in the audit `after` as `uncollected_cents` | Spec §5.4 and item 40.9 (it frees a lost card's employee). Collecting money is out of band | Staff may expect a charge to be recorded | §10 |
| M4-14 | Admin "mark ticket lost" is the same transition as the device event (`MarkStayLost`), audited `stay.lost_ticket_marked` | One rule for the fee | — | §10 |
| M4-15 | Admin cancel takes `refund: full | none`. Full queues `QueueRefund(fee, reason=admin_override)`. There is **no partial amount**, because `refunds_payment_live_key` allows one live refund per payment | Matches the schema. A partial amount needs a schema change | Staff can't give a goodwill partial refund | §10 |
| M4-16 | `POST /v1/admin/payments/{id}/refund` (full, `admin_override`, reason required, optional `alert_id` resolved in the same transaction) settles the `refund_failed` late-charge alerts (`duplicate_charge`, `orphan_charge`, `gateway_inconsistent`) | Spec item 43.3 | — | §6.2 |
| M4-17 | The tariff and policy forms save a whole new version with `effective_from` (default now, at most 30 days ahead, never in the past; minute precision, lot time zone). A version whose `effective_from` is still in the future can be **superseded** by saving another, but not deleted (append-only grants) | FR-ADMIN-4 plus the existing grants | A mistaken future version needs a newer one | §10 |
| M4-18 | The policy form validates the M3B-48/49 rules on the client (zod) **and** server (`tariffs` service shares the reservation service's validator): `max_active_per_user = 1`, `slot_min = 5`, window minutes multiples of 5, reservation fee > 0, `daily_cap ≥ first_hour` | Spec item 42.11 | — | §10 |
| M4-19 | The new alert kinds are `sensor_drift` and `stay_overrun`, added with a constraint swap. A partial unique index allows one open alert per `(lot_id, kind)` for these two kinds, so a 1-minute job can't stack duplicates | FR-ADMIN-9 | — | §5.1, §8 |
| M4-20 | `sensor_drift`: when `abs(occupied − sensor_occupied) ≥ 3` holds continuously for 10 min (spec §5.2 rule 6), open an alert. The "diverged since" time lives in `reconciliation_state(lot_id pk, drift_since)`, not memory, so replicas agree. The job **never auto-resolves**: staff resolve with a note (FR-ADMIN-9) | Spec rule 6 | An alert stays open after drift heals until someone looks | §8 |
| M4-21 | `stay_overrun` opens per stay (`details.stay_id`) when an `active` stay exceeds 24 h, or a `paid` stay is 60 min past `exit_deadline_at`. Dedup is by `(kind, details->>'stay_id')` while open | "Stays that overran thresholds" (FR-ADMIN-9) has no number in the spec | Wrong thresholds mean noise or silence; they are constants, easy to change | §8 |
| M4-22 | The occupancy snapshot job runs every 5 min aligned to the wall clock, `insert … on conflict do nothing` (architecture §10). Columns: occupied, available, effective_holds, sensor_occupied, capacity, effective_capacity | FR-ANALYTICS-1 | — | §8 |
| M4-23 | Analytics buckets come from snapshots in the lot time zone (`America/Santo_Domingo`). History: 5-min points for a range ≤ 2 days, hourly averages ≤ 31 days, daily averages beyond, max 366 days. Heatmap: average `occupied / effective_capacity` by local hour × ISO weekday over the range (default the last 8 weeks). Peaks: the top N (default 5, max 20) hour×weekday cells, plus "times full" = the number of separate runs of consecutive snapshots with `available = 0` | FR-ANALYTICS-2…4 | — | §6.3 |
| M4-24 | Reservation metrics count by `created_at` in range: created, confirmed, cancelled with refund, cancelled without refund, no-show rate (`expired_no_show / (completed + expired_no_show)`), fee revenue. Revenue = succeeded payments minus succeeded refunds, split by kind (reservation fee vs parking fee) and parking fees by `stays.credential_kind` (ticket / reservation) | FR-ANALYTICS-5/6 | — | §6.3 |
| M4-25 | CSV: each analytics endpoint has a `.csv` twin with the same parameters. UTF-8 with BOM (Excel), comma-separated, RFC 4180 quoting, English snake_case headers, money as integer centavos plus a formatted DOP column, times as ISO-8601 with the lot offset. Formula-injection guard: cells starting with `= + - @` get a leading `'`. Downloaded through the admin BFF, filename `mypark-<table>-<from>-<to>.csv` | FR-ANALYTICS-7 | — | §6.3 |
| M4-26 | History seed: `cmd/seed` gains `SEED_HISTORY_WEEKS` (0 = off, max 12; demo 8). It writes deterministic (fixed RNG seed) snapshots, drive-up stays + parking payments, and reservations + fee payments/refunds for synthetic `history+NNN@example.invalid` drivers. Shape: weekday peaks 10:00–14:00 near 90%, weekends about 40%, a few full runs. It is idempotent (skips when the range already has snapshots) and refused when `APP_ENV=production` | FR-ANALYTICS-8, and metrics need rows, not only snapshots | Synthetic accounts appear in the Users list (filterable as `history`) | §12 |
| M4-27 | Charts: **Recharts 3** for line/area/bar, and a hand-built SVG grid for the heatmap. Colors from tokens, following the dataviz skill (validated palette, both themes, table fallback for every chart) | Architecture §13 asked for one library chosen in M4 | One more web dependency (~100 kB gz, admin route only) | §9.3 |
| M4-28 | Device create and rotate return a random 32-byte secret **once** (ADR-15). Disable sets `status = revoked`, so the device's events then get 401 | Architecture §8 | — | §6.2 |
| M4-29 | Register employee card: the admin types the card UID (hex) once. Only `card_uid_hash` is stored (CARD_UID_PEPPER). Revoking a card with an open stay is allowed, and the stay may still exit (spec item 40.10) | Matches M2 | — | §6.2 |
| M4-30 | Suspend a driver: `users.status = suspended`, revoke every session, audit `user.suspended`. Reactivate restores `active`. Admins can't be suspended from this screen. **User, Q2:** in the same transaction, a `confirmed` reservation is cancelled (`cancelled_by = admin`, `refund_reason = admin_override`, full refund queued, the cancellation email sent), and a `pending_payment` reservation is cancelled with no charge | FR-ADMIN-8. Auth already enforces `suspended` | — | §6.2 |
| M4-31 | Keyset pagination everywhere (`limit` 1..100, opaque cursor), like `listAdmins` | Architecture §4.4 | — | §6 |
| M4-32 | The audit list filters by actor (public id or email), action (prefix), entity type and id, and date range. It is read-only, with no delete or export grants | FR-ADMIN-10 | — | §6.2 |
| M4-38 | **Closure windows (user, Q3).** A closure has `starts_at` (now or later) and an optional `ends_at`; without an end, it runs until someone reopens the lot. Closures cannot overlap (a GiST exclusion on `tstzrange`). `lots.status` stays the one switch the gate, availability and reservations already read. A worker job flips it at each closure boundary. On scheduling, every `confirmed` reservation whose hold window overlaps the closure is cancelled at once (`facility_closed`, full refund, email), and `pending_payment` ones are cancelled with no charge. New bookings whose hold window overlaps a scheduled closure are refused (`reservation.facility_closed`). "Reabrir ahora" ends the active closure early. A future closure can be cancelled, but cancelled reservations are not restored | Scheduled maintenance must not cancel unrelated bookings | One table, one job, and one extra check in quote/create | §5.1, §8, §10 |
| M4-39 | **Account deletion is blocked while something is pending (user, Q4; closes the M3 leftover).** `DELETE /v1/me` answers `409 account.deletion_blocked` with `details.reasons` drawn from `active_reservation` (`pending_payment`, `confirmed` or `checked_in`), `pending_payment` (a fee payment still `pending`) and `pending_refund` (a refund `pending`). Checked in the same transaction as the delete, under the user row lock. Web and mobile show the reasons in plain words on the delete-account screen (shared `errors.account.*` keys, so mobile changes too). Built in slice 2 | Keeps every money change visible to its owner | Drivers wait for a refund to settle (≤ ~2 h with backoff) before deleting | §6.2 |
| M4-34 | Reads are audited too (`policies.md` §1.8: "access to personal data in the admin area is … audited"): `user.viewed`, `reservation.viewed`, `stay.viewed`, an email search (`admin.searched`, the query hashed, not stored) and every CSV download (`analytics.exported`). Plain list pages without a search are not audited | The policy is binding | More audit rows; they are cheap and append-only | §6, §13 |
| M4-35 | `audit_log` gains a `reason text null` column (00012), because `before`/`after` are non-PII metadata only. The `ReasonDialog` says "No incluyas datos personales". Account deletion does not scrub audit reasons (audit retention wins), which goes in the privacy notes | Keeps the jsonb rule intact | A reason can still contain PII if staff ignore the hint | §5.1, §9.2 |
| M4-36 | Resolving a `sensor_drift` alert also clears `reconciliation_state.drift_since`. If the drift continues, a new alert opens 10 minutes later, so staff get a quiet period. There's no snooze column | It avoids instant reopen without new schema | A broken sensor re-alerts every ~10 min until fixed or out of service | §8 |
| M4-37 | The admin cancel dialog **preselects** what the driver rules would give: full before the booked arrival, none at or after. The admin may override. `refund_reason` records the rule's reason when the choice matches the rules (`cancelled_before_arrival` / `none_after_arrival`), and `admin_override` when it deviates (in either direction). "With/without refund" in analytics is decided by whether a refund row exists | `policies.md` line 33: "refund per the rules, unless the admin overrides with a written reason" | — | §10 |
| M4-33 | Opening hours: the editor saves the weekly schedule (per weekday: closed, or open/close times in the lot time zone; or "24 horas"), validated by a JSON schema in Go. **Display only (user, Q1):** the hours show on the lot page and the dashboard. Entries and bookings are governed only by the manual open/close switch | FR-ADMIN-5 | — | §10 |

## 3. Constraints

- Go 1.27, Postgres 18, sqlc, goose. Business time is always `@now` from `clock.Clock` (spec item 40.3).
- `tariff_versions`, `policy_versions`, `audit_log`, `device_events` and `occupancy_snapshots` are append-only for the app role.
- Money is integer centavos (DOP).
- Web: Next.js 16, next-intl (es-DO default, en), react-query, zustand, rhf + zod, tokens only (`check:tokens`). The browser never holds a token. i18n parity is checked for shared namespaces only: admin is web-only, so `admin.*` lives in web messages.
- Contract-first, per slice: publish the slice's operations in `openapi.yaml` (with `x-mypark-pending: m4-<slice>` until served), run `npm run gen:contracts`, then build. `TestOpenAPI_NoPendingOperations` passes at the end of each slice.
- **Deploy order** stays worker before API, because slice 1 adds a column the worker's jobs read.
- **Open branches:** `feat/pooled-hold-visibility` and `fix/mobile-tabs-and-contrast` touch web availability copy and mobile only. M4 branches from `main`, and the user decides about those branches. Slice 1 rebases if they merge first.

## 4. Approaches considered

| Approach | Trade | Outcome |
|---|---|---|
| A. M3-style tracks: all Go first (one design/plan), then all web | Known process, contract frozen early. But nothing is demoable until both land, there is one very large review, and backend gaps surface late | Rejected |
| **B. One design, four vertical slices** | Each slice is mergeable, demoable and reviewable. The contract grows four times (both developers approve each) | **Chosen by the user (M4-2)** |

## 5. Data model

One migration per slice. Each one has a grants test, like `00011`.

### 5.1 Slice 1 — `00012_admin_ops.sql`

- `spaces.sensor_state text null check (sensor_state in ('free','occupied'))`. Backfill: `sensor_state = status` where status <> 'out_of_service'. `UpdateSpaceFromSensor` writes `sensor_state` always, and `status` only when not out of service (M4-10).
- `stays.closed_by_admin boolean not null default false`.
- `audit_log.reason text null check (char_length(reason) <= 500)` (M4-35).
- `lots`: no new columns. `opening_hours` keeps jsonb with the new schema (M4-33). `status` open/closed exists.
- `occupancy_snapshots` (architecture §11.1, plus `effective_capacity`): PK `(lot_id, captured_at)`, BRIN `(captured_at)`, insert-only grants.
- `service_heartbeats (name text pk, last_seen_at timestamptz not null)`: upsert grant for the worker role.
- `reconciliation_alerts`: swap the kind constraint to add `sensor_drift` and `stay_overrun`. Add a partial unique index `(lot_id, kind) where resolved_at is null and kind = 'sensor_drift'`, and a partial unique index `(lot_id, (details->>'stay_id')) where resolved_at is null and kind = 'stay_overrun'`. Also add the missing index on `details->>'payment_id'` for open `refund_failed` (an M3 follow-up).
- `reconciliation_state (lot_id pk, drift_since timestamptz null)`.
- `lot_closures (id, public_id, lot_id, period tstzrange not null, reason, created_by, created_at, cancelled_at, cancelled_by)`. A closure with no end is stored as an upper-unbounded range. `exclude using gist (lot_id with =, period with &&) where (cancelled_at is null)`, and an index on `(lot_id, lower(period))` (M4-38).

### 5.2 Slices 2–4

- **Slice 2:** no tables. Queries are added for tariff/policy inserts with `created_by`, devices, cards and users.
- **Slice 3:** none. Indexes only if `EXPLAIN` on the 8-week seed needs them: `payments(succeeded_at) where status = 'succeeded'`, `reservations(lot_id, created_at)`.
- **Slice 4:** `audit_log` read indexes exist. Add `(action text_pattern_ops, occurred_at desc)` only if `EXPLAIN` needs it.

## 6. Endpoints

All of them sit under `/v1/admin`, are `AdminOnly`, use the `{data, meta}` envelope and keyset lists. Every mutation needs `reason` (M4-7) unless marked.

### 6.1 Slice 1 — Ops

| Operation | Notes |
|---|---|
| `GET /dashboard` | KPI counts, `reserved_now` (effective holds), the 8 most recent reservations, today's history (5-min points), system status (M4-12), open alert count |
| `GET /stream` | SSE (M4-9) |
| `GET /reservations?status&from&to&plate&q` | `q` matches the public id prefix or the driver email |
| `GET /reservations/{id}` | Detail plus a timeline: status changes, payments, refunds and stay events, reconstructed from timestamps and audit rows |
| `POST /reservations/{id}/cancel` `{reason, refund}` | `confirmed` or `pending_payment` only. Sets `cancelled_by = admin` (M4-15) |
| `GET /stays?status&credential&from&to`, `GET /stays/{id}` | — |
| `POST /stays/{id}/lost-ticket` `{reason}` | M4-14 |
| `POST /stays/{id}/force-close` `{reason}` | M4-13 |
| `GET /lot`, `PATCH /lot` `{name,address,latitude,longitude,opening_hours,reason}` | M4-33 |
| `GET /lot/closures?state=upcoming|active|past`, `POST /lot/closures` `{starts_at, ends_at?, reason}` | §10.3 (M4-38). Returns the count of reservations cancelled |
| `POST /lot/closures/{id}/end` `{reason}` and `POST /lot/closures/{id}/cancel` `{reason}` | End an active closure now ("Reabrir ahora"), or cancel an upcoming one |
| `GET /spaces`, `POST /spaces/{code}/out-of-service` and `/in-service` `{reason}` | Recomputes `effective_capacity`; NOTIFY |

### 6.2 Slices 2 and 4

| Slice | Operations |
|---|---|
| 2 Config | `GET/POST /tariffs` (list versions + create), `GET/POST /policies`; `GET/POST /devices`, `POST /devices/{id}/rotate-key`, `POST /devices/{id}/disable`; `GET/POST /employee-cards`, `POST /employee-cards/{id}/revoke`, `GET /employee-cards/{id}/stays`; `GET /users?q&status&role`, `GET /users/{id}` (with reservations), `POST /users/{id}/suspend`, `/reactivate`; the existing `GET/POST /admins` |
| 4 Monitoring | `GET /reconciliation?state=open|resolved&kind`, `GET /reconciliation/{id}`, `POST /reconciliation/{id}/resolve` `{note}`; `POST /payments/{id}/refund` `{reason, alert_id?}` (M4-16); `GET /audit?actor&action&entity_type&entity_id&from&to` |

### 6.3 Slice 3 — Analytics (each with a `.csv` twin, M4-25)

`GET /analytics/occupancy?from&to`, `/analytics/heatmap?from&to`, `/analytics/peaks?from&to&n`, `/analytics/reservations?from&to`, `/analytics/revenue?from&to`. Ranges are dates in the lot time zone and inclusive. Validation: `from ≤ to`, at most 366 days.

### 6.4 Error codes (new)

`admin.reason_required`, `reservation.not_cancellable`, `stay.not_closable`, `lot.closure_overlaps`, `lot.closure_invalid` (end ≤ start, or start in the past), `lot.closure_not_active`, `reservation.facility_closed`, `space.not_found`, `tariff.effective_from_invalid`, `policy.invalid` (with field details), `device.not_found`, `card.uid_taken`, `user.not_suspendable`, `alert.already_resolved`, `payment.not_refundable`, `analytics.range_invalid`. Each code gets an `errors.<code>` key in es-DO and en.

## 7. Admin stream

- **Hub:** it reuses the availability hub (`LotChanged`/`SpaceChanged`) and adds an admin channel fed by new NOTIFY topics:
  - `alert_changed` (`lot:alert_public_id`), sent on open and on resolve
  - `reservation_changed` (`lot:public_id:status`), sent from the reservation write paths in the same transaction
- **`system` event:** every 15 s, computed from M4-12 data.
- **Caps:** the same SSE caps and write deadlines as the public stream, plus `ADMIN_SSE_MAX_STREAMS` (default 20).
- **BFF route:** `app/api/admin/v1/stream/route.ts` streams the Go response through with the session bearer, `X-Accel-Buffering: no`, and no caching. It re-checks the admin role at connect.
- **Client:** `features/admin/live` mirrors `features/lot/live/manager.ts`, with backoff, 45 s freshness and a fallback to polling `/dashboard` every 30 s.

## 8. Worker jobs (new)

| Job | Interval | Behavior |
|---|---|---|
| `service_heartbeat` | 15 s | upsert `service_heartbeats('worker', @now)` |
| `occupancy_snapshot` | 5 min, wall-aligned | M4-22 |
| `reconciliation` | 1 min | Per lot: compute `occupied` (from `lot_occupancy`) and `sensor_occupied`. Update `reconciliation_state.drift_since` (set when the gap first reaches ≥ 3, cleared when it drops below 3). Open `sensor_drift` when `@now − drift_since ≥ 10 min` (unique index = no duplicates). Scan the `stay_overrun` candidates (M4-21). Each open NOTIFYs `alert_changed` |

| `lot_closure_boundary` | 30 s | M4-38: aligns `lots.status` with the active closure, and NOTIFYs `lot_changed` on a flip |

All of them use `@now` and are safe with several replicas (an upsert, `on conflict do nothing`, and unique indexes).

## 9. Web

### 9.1 Shell

- **Admin layout:** `(admin)/admin/layout.tsx`, the existing `requireAdmin` guard. The left sidebar is in the brand navy and follows the mockup. Items per M4-4 with icons. The active item is highlighted. Below 1024 px the sidebar collapses into a drawer.
- **Header:** the page title, the bell (open alert count, links to Monitoreo › Alertas), and the admin menu (name, sign out).
- **Driver nav:** it drops its ADMIN/SIMULATOR entries for admins, who land on `/admin`.
- **Routes:** `/admin` (Inicio), `/admin/reservations[/id]`, `/admin/stays[/id]`, `/admin/alerts[/id]`, `/admin/simulator` (moved under Monitoreo), `/admin/users[/id]`, `/admin/admins`, `/admin/cards`, `/admin/reports`, `/admin/settings/{tariffs,policies,lot,spaces,devices,audit}`.

### 9.2 Patterns

- Containers live in `features/admin/<area>` and presentational parts in `components/admin`.
- **Lists:** a filter bar synced to the URL search params, a keyset "Cargar más" button, and empty, loading and error states.
- **Reason dialog:** a shared `ReasonDialog`. The reason is required, it states the consequence (for example "Se reembolsarán RD$150"), and confirmation is a destructive-styled button.
- **Secrets:** shown once in a dialog with copy and a "no volverá a mostrarse" warning. They are never stored in react-query or the URL.
- **Admin BFF:** `app/api/admin/v1/[...path]` with an allow-list per slice, CSRF on mutations, role re-check, and CSV passthrough (`Content-Disposition` kept).

### 9.3 Dashboard (mockup mapping)

| Mockup element | Built as |
|---|---|
| 4 KPI cards (Total, Disponibles %, Ocupados %, Reservas activas →) | `StatTiles` variant. The percentages use `effective_capacity`, and the arrow goes to Reservas |
| Mapa del Parqueo | The M2 `SpaceMap` + `MapLegend` (Disponible / Ocupado / Fuera de servicio) + a "N reservados" badge. Sensor-vs-gate differences are not drawn on the map |
| Reservas recientes | The last 8: plate, time, `StatusPill`, "Ver todas" |
| Cámaras en tiempo real | 4 neutral tiles labelled "Cámara n · Fase 2". No photos |
| Historial de ocupación | Today's 5-min area chart (Recharts), with a table toggle |
| Sistema operativo / Tiempo de respuesta | API / worker / simulator status and the p50 event latency, plus the last-update time |

Layout: a 12-column grid at ≥ 1280 px, as in the mockup. At smaller widths it stacks to two columns, then one. There's no horizontal scroll at 360 px (`check:layout` covers the admin routes).

### 9.4 Other screens

- **Tariffs and policies:** a form with current values and a version history table (effective from, created by, a diff vs the previous version). The save preview reads "Aplicará desde … · estadías en curso conservan su tarifa".
- **Reports:** a range picker (Hoy / 7 días / 8 semanas / custom), the history chart, the heatmap (7 × 24 with a legend and a table fallback), the peaks table, reservation and revenue cards, and a CSV button per table.
- **Alerts:** grouped by kind with plain-language copy per kind and reason. Detail shows `details` as labelled fields with links to the reservation, payment or stay. Resolving takes a note. A late-charge alert offers "Reembolsar" (M4-16).

## 10. Rules for the admin actions

1. **Reservation cancel** (M4-15): this is a new `admin` path in `reservations/cancel.go`. It takes the same locks as the driver cancel, releases slot loads, NOTIFYs, enqueues the cancel email, and lets the driver see "Cancelada por el parqueo".
2. **Force-close / lost ticket** (M4-13/14): `stay.not_closable` for `exited`/`voided`. A reservation stay's reservation moves to `completed`.
3. **Lot closure (M4-38):**
   - **Scheduling.** In one transaction: insert the closure (taking the lot row lock that create already takes, so no booking slips in). Every `confirmed` reservation whose hold window overlaps the closure moves to `cancelled` with `cancelled_by = system` and `refund_reason = facility_closed`, and gets a full refund queued and the cancellation email. `pending_payment` ones are cancelled without a charge. If `starts_at ≤ @now`, set `lots.status = closed` and NOTIFY.
   - **During a closure.** Checked-in reservations and active stays are untouched. Entries are refused while closed (existing behavior), and exits still work.
   - **The `lot_closure_boundary` job** (30 s) sets `lots.status` to match "is there an active closure at `@now`", and NOTIFYs on a change.
   - **Bookings.** Quote and create refuse an overlapping closure.
   - **Audit.** The audit rows list the cancelled counts. Ending or cancelling a closure restores nothing.
4. **Spaces out of service:** allowed while occupied (the car can still leave). `effective_capacity` and the reservable cap recompute (spec §5.2 rule 3), and no confirmed reservation is auto-cancelled.
5. **Tariff/policy save** (M4-17/18): a running stay or confirmed reservation keeps its captured version (existing capture rules). The exit-criterion test covers it.

## 11. Slices and build order

Each slice runs our usual loop: contract → `gen:contracts` → Go (TDD) → web → a demo-script section → CI-equivalent checks → the user decides on merge. Branches: `feat/m4-ops`, `feat/m4-config`, `feat/m4-analytics`, `feat/m4-monitoring`, each from `main` after the previous merge.

| Slice | Contents | Done when |
|---|---|---|
| 1 Ops | migration 00012; shell + nav; admin BFF + stream; dashboard; reservations; stays; lot + spaces + close/open; snapshot, heartbeat and reconciliation jobs (the alert *view* comes in slice 4, and the bell counts from day one) | Dashboard live with the simulator `weekday` scenario; closing the lot refunds overlapping reservations (test) |
| 2 Config | tariffs/policies, devices, employee cards, users (suspend cancels reservations), admins page, the account-deletion block (M4-39, web + mobile) | The tariff-version exit criterion passes |
| 3 Analytics | history seed; analytics queries; reports page; CSV | The heatmap and peaks render from the seeded history |
| 4 Monitoring | alerts list/detail/resolve; admin refund; audit log | `sensor_drift` raises an alert (scenario test); a late-charge alert is settled by refund |

Docs updated per slice: spec §8 boxes, §10.2 (a new item 45 for M4 decisions), `architecture.md` (§4.4 admin stream, §10 jobs, §11 tables, §13 charts), and `docs/m4-demo-script.md`.

## 12. History seed detail

- The generator lives in `internal/features/analytics/seedhistory`, pure Go with an injected RNG and clock. It produces per-5-minute occupancy from a weekday/weekend curve with noise, then derives stays (entry/exit pairs matching the curve) and payments from the **current** tariff version. It also produces about 15 reservations per weekday with the spec's outcome mix: about 70% completed, 10% cancelled before arrival, 8% no-show, 12% expired unpaid.
- It writes in batches of 1,000 and stays within the role grants (`occupancy_snapshots` is insert-only, which is fine).
- **Unit tests:** determinism (same seed gives the same rows), weekday peak > weekend peak, at least one full run per week.

## 13. Security

- **Admin access:** every admin route is `AdminOnly` (startup-validated), and every service re-checks `RoleAdmin`. The BFF re-checks the role.
- **Audit:** reason and audit rows come with every mutation, and the audit log is read-only.
- **Secrets:** device secrets are shown once and never logged (the log-leak test extends to the device create/rotate responses). Card UIDs are never stored or logged.
- **CSV:** downloads carry the formula-injection guard and are admin-only, with no PII beyond what the screen shows. The users CSV is not exported.
- **Rate limits:** a `rate_limit` rule for admin mutations (60/min per admin) and for the analytics endpoints (30/min).

## 14. Testing

- **Go unit:** fee untouched by a new tariff version; the M4-18 validators; the M4-20 drift timer (fake clock: 9:59 no alert, 10:00 alert, no duplicate); the M4-21 thresholds; the M4-23 bucketing at time-zone and DST-free boundaries; the CSV writer (BOM, quoting, injection); seed determinism.
- **Integration (Postgres 18):**
  - every endpoint's happy path and its errors
  - lot close refunds overlapping reservations and leaves stays alone
  - force-close decrements occupancy and frees the employee card
  - the grants tests for the new tables
  - the `sensor_state` backfill and the return-to-service path
- **Scenario (`cmd/api`):**
  - `sensor_drift` for 10 fake minutes opens exactly one alert (exit criterion)
  - a tariff change mid-stay keeps the old fee (exit criterion)
  - a late-charge alert settled by admin refund
- **Contract:** `TestOpenAPI_NoPendingOperations` passes per slice, and so do the fixtures for every new schema.
- **Web (vitest + MSW):**
  - every screen's loading, empty, error and success states
  - `ReasonDialog`
  - stream manager reconnect/fallback
  - chart table fallbacks
  - CSV button
  - nav active state
  - layout at 360 px and 1280 px
- **Coverage:** keeps NFR-TEST-1 (statement coverage ≥ 90% on Go services).

## 15. Risks

- **R1.** Slice 1 is large. Mitigation: its plan splits it into tasks, foundation first.
- **R2.** Analytics queries on the 8-week seed (about 16k snapshots and tens of thousands of stays) must stay under 500 ms. `EXPLAIN` runs in slice 3 and indexes are added only if needed.
- **R3.** Recharts and React 19 / Next 16 compatibility. Verify in slice 1 before building on it, and fall back to hand-built SVG if needed.
- **R4.** The extra `sensor_state` write on every sensor event. Negligible: the same row is already updated.

## 16. Left to the builder

Exact component names; query SQL; icon choices from the existing set; copy wording (es-DO first, reviewed in the mockup); the timeline reconstruction details; chart styling within the dataviz rules.

## 17. Questions resolved by the user (2026-11-24)

- **Q1. Opening hours:** display only (M4-33).
- **Q2. Suspending a driver with a reservation:** cancel it with a full refund (M4-30).
- **Q3. Lot closure:** a closure window with an optional end, which cancels only overlapping reservations (M4-38).
- **Q4. Account deletion:** blocked while a reservation, fee or refund is pending (M4-39). This adds a small mobile change in slice 2.

Still open, but not blocking: official brand assets (spec §11), and approval of each slice's contract by both developers.
