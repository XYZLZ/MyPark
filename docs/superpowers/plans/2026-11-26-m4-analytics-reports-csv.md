# M4 Slice 3 — Analytics: History Seed, Reports and CSV. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build M4 slice 3 (Analytics) on `feat/m4-analytics`. It covers:
- the deterministic 8-week history seed;
- the five analytics reads (occupancy history, heatmap, peaks, reservation metrics, revenue), each with an audited CSV twin;
- the Reportes page.

**Architecture:**
- Contract first. The ten operations go into `apps/server/api/openapi.yaml` with `x-mypark-pending: m4-analytics`. Task 8 removes the markers when it serves them.
- **Go.**
  - A new feature `internal/features/analytics` owns the range rules, the CSV writer, the read service and the HTTP handler.
  - It reads snapshots, reservations, stays, payments and refunds through its own `queries/analytics.sql`. It writes only `audit_log`.
  - The history generator is pure Go in `analytics/seedhistory` (design §12). A writer inserts its plan, and `cmd/seed` calls it behind `SEED_HISTORY_WEEKS`.
- **Web.** One route, `/admin/reports`, under a new **Reportes** nav item. It reuses:
  - the admin BFF, extended with a CSV passthrough;
  - Recharts 3.10.1 for the history chart (already pinned, M4-27);
  - a hand-built SVG heatmap;
  - `KpiCard` for the metric cards.
- No mobile change apart from the shared `errors.analytics.range_invalid` key.

**Tech Stack:** Go 1.27, pgx/v5, sqlc, goose, PostgreSQL 18; Next.js 16, React 19, next-intl 4, TanStack Query 5, zod 4, Tailwind 4, Recharts 3.10.1, vitest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-24-m4-admin-analytics-tariffs-design.md`, cited as "design §N" or "M4-N". Slice 3 is the §11 row "3 Analytics", §6.3, M4-22..26, M4-34, §12, §13 and §14.
- Also binding:
  - `docs/spec.md` FR-ANALYTICS-1..8 and §10.2 items 45 and 46 (the slice-1 and slice-2 rulings, P1–P19 and C1–C22 where relevant);
  - `docs/architecture.md`;
  - `docs/policies.md`.
- Template: `docs/superpowers/plans/2026-11-25-m4-config-tariffs-devices-users.md`.

## Plan decisions (gaps and contradictions resolved while planning)

| # | Decision | Why |
|---|---|---|
| A1 | **Pending markers.** Operations carry `x-mypark-pending: m4-analytics`. Task 1 adds a temporary `inProgressSlice = "m4-analytics"` skip to `TestOpenAPI_NoPendingOperations`, and Task 15 deletes it | Slice 2 removed its skip (item 46 C1), so the test fails as soon as Task 2 publishes the pending operations |
| A2 | **Range input.** `from` and `to` are lot-local dates (`YYYY-MM-DD`), both optional and inclusive. The instants are `[from 00:00 local, to+1 00:00 local)`.<br>- Defaults: `to` = today in the lot; `from` = `to − 55 days` (8 weeks, 56 days). This holds on **all five** endpoints, not only the heatmap (design gives only the heatmap's default).<br>- A malformed date is `422 validation.failed {field, rule: pattern, param: "YYYY-MM-DD"}`, the `parseDay` precedent in `reservations/admin_http.go`.<br>- `from > to` is `422 analytics.range_invalid {reason: order}`. More than 366 days is `{reason: too_long}`. A `to` after today is `{reason: future}` | Design §6.3 says "from ≤ to, at most 366 days" and names one code. A future day can only return empty buckets, and the web never sends one |
| A3 | **Resolution** by inclusive day count: ≤ 2 → `5m` (the raw points), 3..31 → `1h`, 32..366 → `1d`. Hourly and daily buckets are truncated in the lot time zone (M4-23) | Exact boundaries for the tests |
| A4 | **Averages.** `occupancy_pct` is `100 × avg(occupied / effective_capacity)` over the bucket's snapshots, rounded to one decimal.<br>- Snapshots with `effective_capacity = 0` are skipped from the average but still counted in `samples`. All skipped means `occupancy_pct: null`.<br>- `occupied_avg`, `available_avg` and `effective_capacity_avg` are rounded to one decimal. Buckets with no snapshot are **absent**, and the client draws a break (Task 11) | No division by zero. The anti-goal "a map that shows something false" applies to charts too: a line across a worker outage would invent data |
| A5 | **Heatmap** always returns 168 cells in the order weekday 1..7 (ISO, Monday = 1), then hour 0..23, with `samples`. An empty cell has `occupancy_pct: null`.<br>**Peaks** are derived in Go from the same cells. The non-null cells are sorted by `occupancy_pct desc, weekday asc, hour asc`, and the top `n` are kept (`n` 1..20, default 5; out of range → `validation.failed` `min`/`max`) | One query serves both. The tie order is deterministic for the CSV |
| A6 | **Times full** (M4-23) is the number of maximal runs of snapshots with `available = 0` in which each next snapshot is exactly 5 min after the previous one. A missing bucket ends a run. It is computed in Go (`CountFullRuns`) from the ordered zero-available instants | Pure and testable. A worker outage during a full spell may count it twice. That is accepted, and it is stated in the endpoint description |
| A7 | **Reservation metrics** (M4-24) form a cohort by `created_at` in the range. They come as totals plus one row per local day; days with no reservations appear with zeros.<br>- `confirmed` = `confirmed_at is not null`.<br>- `cancelled_with_refund` = `cancelled` with **any** refund row on its fee payment (M4-37: "decided by whether a refund row exists"); `cancelled_without_refund` = the other `cancelled`.<br>- `no_show_rate` = `expired_no_show / (completed + expired_no_show)`, 0..1 rounded to 4 decimals, `null` when the denominator is 0.<br>- `fee_revenue_cents` = the cohort's fee payments with status `succeeded` or `refunded`, minus their `succeeded` refunds | The design pins the cohort basis for this card |
| A8 | **Payments that became `refunded`.** `MarkPaymentRefunded` flips a refunded fee from `succeeded` to `refunded`. Gross therefore counts `status in ('succeeded','refunded')` by `payments.succeeded_at`, and refunds count `refunds.status = 'succeeded'` by `refunds.succeeded_at` | Otherwise a refunded fee is subtracted from a gross that no longer includes it. Design §5.2's candidate index changes to `payments(succeeded_at) where status in ('succeeded','refunded')` |
| A9 | **Revenue lines** (M4-24, FR-ANALYTICS-6) are always three, in this order:<br>- `reservation_fee` (`credential_kind: null`);<br>- `parking_fee` / `ticket`;<br>- `parking_fee` / `reservation`.<br>Each line has `payments`, `gross_cents`, `refunds_cents` and `net_cents`, plus `total_net_cents`. Employee-card stays are RD$0 (spec §5.1) and have no line. The lot comes from `coalesce(stays.lot_id, reservations.lot_id)` | A fixed shape gives a stable CSV and fixed cards. The revenue basis is U2 |
| A10 | **CSV format** (M4-25):<br>- Written by `encoding/csv` with `UseCRLF = true`, after the UTF-8 BOM `EF BB BF`.<br>- **Typed cells.** Only text cells get the formula guard. A text cell whose first character is `= + - @`, TAB or CR gets a leading `'`. TAB and CR are an OWASP addition to the design's four.<br>- **Numbers.** Numeric cells (ints, decimals, cents) are never prefixed, so `-1500` stays a number.<br>- **Money.** The DOP column is `RD$1,500.00`; a negative is `RD$-15.00` (it never starts with `-`).<br>- **Times.** ISO-8601 with the lot offset, `2026-11-23T00:00:00-04:00`. Null is empty.<br>- **Response headers.** `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="mypark-<table>-<from>-<to>.csv"` and `Cache-Control: no-store`.<br>- **Errors** stay JSON envelopes | A guard on every cell would corrupt negative net revenue |
| A11 | **CSV tables and headers** (English snake_case):<br>- `occupancy`: `bucket_start,occupied_avg,available_avg,effective_capacity_avg,occupancy_pct,samples`<br>- `heatmap` (168 rows): `weekday,hour,occupancy_pct,samples`<br>- `peaks`: `rank,weekday,hour,occupancy_pct,samples`<br>- `reservations` (one row per day): `date,created,confirmed,cancelled_with_refund,cancelled_without_refund,completed,expired_no_show,fee_revenue_cents,fee_revenue_dop`<br>- `revenue` (3 rows): `kind,credential_kind,payments,gross_cents,refunds_cents,net_cents,net_dop`<br>`times_full` and the reservation totals are single figures, not tables. They are shown on screen and are not in a CSV | FR-ANALYTICS-7 says "every analytics table". The per-day rows sum to the totals |
| A12 | **Audit (M4-34).**<br>- A CSV download reads and audits in **one** transaction: `admin.SetTxLimits`, the read, then `audit.AnalyticsExported` (`"analytics.exported"`, entity_type `analytics`, entity_id = the table name, `after {table, from, to, rows}`).<br>- The CSV is buffered and written after commit.<br>- JSON views are not audited, but they also run inside `InTx` + `SetTxLimits`, so the 2 s statement timeout bounds every analytics query | `Recorder.Record` needs a transaction. The audit row holds no personal data |
| A13 | **Rate limit** (design §13). One rule, `ratelimit.AnalyticsReadUser = {Name: "analytics_read_user", Limit: 30, Window: time.Minute, Key: KeyUser, Prefix: "anl:", FailOpen: true}`, is shared by all ten routes (U4) | Keyed by user because every admin reaches Go through the BFF IP (P19) |
| A14 | **Envelope test.** `TestEveryRouteReturnsEnvelope` gets an exemption for the `*.csv` patterns, like the admin stream's. For an admin, the answer is `200 text/csv` starting with the BOM. Every error is still an envelope | The test walks every registered route |
| A15 | **BFF CSV passthrough** (design §9.2):<br>- `AdminEntry` gains `csv?: true`.<br>- For those entries the handler sends `Accept: text/csv`.<br>- It reads the upstream body as **bytes** (`arrayBuffer()`), because `Response.text()` strips the BOM.<br>- It copies `Content-Disposition` onto the answer. The shared `PASSTHROUGH_HEADERS` list is unchanged, so the driver BFF is untouched | The BOM must reach Excel. The slice-1 handler has no passthrough |
| A16 | **The download button** fetches the CSV, checks for `content-type: text/csv`, and saves a blob through an object URL. The name comes from `Content-Disposition`, with a fallback to the computed name. A non-CSV answer is parsed as an `ApiError` and shown inline (422, 429 with Retry-After) | A bare `<a download>` would save a JSON error as `.csv` |
| A17 | **History seed range.**<br>- **Idempotency marker.** The seed skips (logs `history seed skipped`) when `history+001@example.invalid` exists. The design's "range already has snapshots" check is not enough on its own, because the range below moves.<br>- **The range.** Otherwise `end` = the earlier of today's lot-local midnight and the local midnight of the day of the earliest existing snapshot; `start = end − weeks × 7 days`.<br>- **Overlap.** Snapshot inserts keep `on conflict do nothing` | Ending at the live data's first day means seeded stays never add to days the slice-1 job already recorded. Gate count and snapshots stay equal (anti-goal §1.4) |
| A18 | **No version rows.** The seed reads the tariff and policy versions in force at seed time (`GetTariffVersionAt`, `GetPolicyVersionAt` at `@now`) and references their ids. It **never inserts** a tariff or policy version. Parking amounts use `tariffs.AmountDue` with that version | `DefaultTariff.EffectiveFrom` is 2026-11-01, which is later than most of an 8-week range. A back-dated row would win the C2 `id desc` rule for every later instant (item 46.5 carry-over). Historic rows therefore reference a version whose `effective_from` is after them. This is a known limit, and no read path re-prices exited stays |
| A19 | **Synthetic drivers.**<br>- 40 accounts, `history+001..040@example.invalid`, first name `Historial`, last name `Conductor NNN`.<br>- `status active`, `email_verified_at` and the legal versions set, and `password_hash` **null**, so they cannot log in and no argon2 runs.<br>- One vehicle each, plate `HST-NNN` (never `SIM-NNN`) | Design M4-26 names the addresses. `password_hash` is nullable (invited admins) |
| A20 | **Seed shape** (design §12):<br>- **Curve.** Weekday base about 15% at night, peak 10:00–14:00 near 90%, about 20% by 19:00. Weekends peak about 40%. ±3% noise. One weekday per week (picked by the RNG) holds `available = 0` for 15–40 min around 11:00.<br>- **Reservations.** 15 per weekday and 4 per weekend day. The outcome mix is 70% completed, 10% cancelled before arrival (succeeded refund, payment `refunded`), 8% no-show and 12% expired unpaid (no payment row).<br>- **Snapshots.** `occupied` = the seeded stays inside at `captured_at`; `effective_holds` from the seeded confirmed windows; `sensor_occupied = occupied ± ≤ 2`; `capacity = effective_capacity` = the lot capacity.<br>- **Every row is terminal.** Stays `exited`; reservations `completed`, `cancelled`, `expired_no_show` or `expired_unpaid`; refunds `succeeded`. Every window ends before `end`.<br>- **Timestamps.** `created_at`, `accepted_at` and `updated_at` are set explicitly (their defaults are `now()`).<br>- **Fee payments** carry synthetic values that pass the column checks: `client_key` `hist-%06d` (the check is `^[A-Za-z0-9_-]{8,64}$`), a 32-byte fingerprint from the RNG, brand `visa`, last4 `4242`, `provider_ref` `hist:<n>`. Idempotency keys use distinct prefixes: `hist:fee:<n>` for fees and `hist:stay:<n>` for parking. No `sim_gateway_charges` rows are written.<br>- **Confirmed-ever reservations** (completed, cancelled, no-show) get a 16-byte `qr_nonce` from the RNG (`reservations_confirmed_check`). A cancelled one has `cancelled_by = 'driver'` and `refund_reason = 'cancelled_before_arrival'`.<br>- **Zero-amount stays** (within grace) get no payment row.<br>- **RNG.** `math/rand/v2` PCG with the fixed seed `20261126` | No job ever claims a seeded row, and `lot_occupancy` and the slot loads stay untouched |
| A21 | **Seed config.** `SEED_HISTORY_WEEKS`: unset or `0` = off; `1..12` = on; anything else is a config error. A value above 0 with `APP_ENV=production` is refused (the `LoadSeedDrivers` pattern). History runs in its **own** transaction after the base seed commits, in batches of 1,000 rows. Compose passes `SEED_HISTORY_WEEKS: ${SEED_HISTORY_WEEKS:-0}` | A history failure never rolls back the lot or the admin. Off by default |
| A22 | **R2 (under 500 ms).** Task 9 runs `EXPLAIN (ANALYZE, BUFFERS)` for each read on the 8-week seed over the default range and over 366 days. It adds `00014_analytics_indexes.sql` with only the named candidates (`reservations(lot_id, created_at)`, `payments(succeeded_at) where status in ('succeeded','refunded')`), and only for a query whose median of 5 runs is ≥ 250 ms or that seq-scans `payments` or `reservations`. The outcome, with or without a migration, goes into item 47 | Half the budget is the headroom. The design allows indexes only on evidence |
| A23 | **Nav.** **Reportes** (`reports`, `/admin/reports`) is a leaf between Usuarios and Configuración (M4-4 order). It lands with the finished page in Task 11 | Only finished sections appear (slice-1 U6) |
| A24 | **Page defaults.**<br>- Presets: `today`, `7d`, `8w` (default), `custom`. In the URL: `?range=8w`, or `?from=&to=` for custom. A custom range applies on "Aplicar".<br>- Queries use `staleTime` 5 min and `refetchOnWindowFocus: false`.<br>- One `ApiError` per section shows inline. A 429 shows `errors.rate_limit.exceeded` with the Retry-After seconds | One page view costs 5 of the 30/min (U4) |

## Decisions for the user

All U1–U7 approved by the user as recommended (2026-11-26). U7 still needs the second developer's approval (recorded as pending in spec §10.2 item 47).

- **U1. Heatmap color scale.**
  - Recommended:
    - five bins (0–20, 20–40, 40–60, 60–80, 80–100%), each a `color-mix(in oklab, var(--color-brand-navy) X%, var(--color-surface))` at X = 12/30/48/66/84;
    - cell text in `--color-ink` on the first three bins and `--color-brand-primary-contrast` on the last two;
    - "no data" as `--color-surface-sunken` with a hairline border and "—";
    - a legend and a table toggle.
  - Why: no new token is needed. A new token would also need the mobile tokens and spec §9.1 (`check:tokens` parity).
  - The contrast of the two text colors on each bin is checked in Task 12.
- **U2. The revenue basis.**
  - Recommended:
    - the revenue summary is cash basis: money in by `payments.succeeded_at`, refunds out by `refunds.succeeded_at` (A8);
    - the reservation card's fee revenue stays a cohort by `created_at`, as M4-24 says;
    - the two cards say which basis they use ("Cobrado en el período" and "De las reservas creadas en el período").
  - Why: the design pins the cohort for the reservation metrics but not for the revenue summary.
  - Consequence: a range can show a negative net (a refund for an earlier charge).
- **U3. No reports mockup.**
  - The approved design has only the dashboard JPEG. Recommended: approve the layout in Task 11 (design §9.4 order, built from the dashboard's cards and chart) without a new mockup.
  - Alternative: a quick HTML mockup before Task 11.
- **U4. The 30/min analytics rate limit.**
  - The design value is shared by the 5 views and 5 CSVs, so a page load costs 5 and the sixth range change in a minute is a 429.
  - Recommended: keep 30/min and use the A24 client mitigations.
  - Alternative: 30/min on the CSV routes only, and 120/min on the views.
- **U5. `SEED_HISTORY_WEEKS` on the Railway review deployment.**
  - Recommended: run the seed once with `8` through the temporary job service (all services run `APP_ENV=development`).
  - Accept that 40 synthetic drivers show in Usuarios (`q=history` finds them), and that live data after the seed date follows the seeded weeks.
- **U6. The spec §8 exit box "The heatmap and peak periods render from seeded history".**
  - Recommended: tick it from tests, as the tariff box was:
    - `TestAdminAnalytics_SeededHistory` (Go, the 8-week seed through the endpoints);
    - the web `renders the heatmap and peaks from the seeded fixture` test.
  - The demo still confirms it visually.
  - Alternative: tick it only after the demo runs (the dashboard box precedent).
- **U7. Contract additions** beyond design §6.4 need both developers' approval:
  - `analytics.range_invalid` with `details.reason` `order|too_long|future` (A2);
  - the `n` parameter bounds 1..20 (A5);
  - the defaults on all five endpoints (A2);
  - the CSV column sets (A11).

## Global Constraints

- **Skills.**
  - Go: `.claude/skills/golang-patterns/SKILL.md`, `.claude/skills/golang-pro/SKILL.md`, `C:\Users\benja\.claude\skills\go-testing\SKILL.md`.
  - SQL and the optional migration: `.claude/skills/supabase-postgres-best-practices/SKILL.md`, `sql-optimization-patterns`.
  - Web: `next-best-practices`, `react-best-practices`, `composition-patterns`, `tailwind-css-patterns`, `accessibility`, `zod`.
  - Charts: the `dataviz` skill (load it before Tasks 11 and 12).
  - Every task: `superpowers:test-driven-development`. The repo docs win over any skill.
- **Go.**
  - Go 1.27, module `github.com/XYZLZ/MyPark/apps/server`, modern idioms (`errors.AsType`, `t.Context()`). No new module.
  - Business time is always `clock.Clock` `@now`.
  - The lot comes from `admin.PilotLot` (P10), and its time zone from `admin.Lot.Timezone`. SQL gets the zone name as a parameter (`at time zone @tz`), never a literal.
- **Admin reads.**
  - Services re-check `admin.Require(p)`.
  - Routes use `router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AnalyticsReadUser}`, and each gets its rows in `cmd/api/authz_matrix_test.go`.
  - A CSV download writes exactly one `analytics.exported` row. A view writes none.
- **Contract.**
  - Query parameters only (no bodies).
  - Every new code gets `errors.<code>` in es-DO and en in **both** `apps/web/src/i18n/messages/` and `apps/mobile/src/lib/i18n/locales/` (P8).
  - Run `npm run gen:contracts` after every `openapi.yaml` edit, and commit the generated files.
- **Web.**
  - UI copy only via i18n (es-DO source, en). `admin.reports.*` is web-only.
  - Tokens only (`check:tokens`), with no new tokens.
  - Recharts children are never wrapped in a Fragment (`OccupancyChart.tsx` note).
  - Every chart has a table fallback. Times are shown in `America/Santo_Domingo`, money with `formatMoney`.
  - Tests stub at the fetch boundary (`stubFetch`/`jsonResponse`) with fixtures from `@mypark/contracts/fixtures`.
  - Layout at 360 px and 1280 px is covered by vitest class assertions (P12), with no horizontal page scroll.
- **Go commands.** Run from `apps/server` with the slice-1 helper:

  ```bash
  gox() { MSYS_NO_PATHCONV=1 docker run --rm -v "$(cd ../.. && pwd -W)":/repo -w /repo/apps/server \
    -v mypark-gomod:/go/pkg/mod -v mypark-gocache:/root/.cache/go-build \
    -e TEST_DATABASE_URL='postgres://postgres:test@host.docker.internal:55432/postgres?sslmode=disable' \
    golang:1.27 "$@"; }
  ```

  - sqlc: `gox go tool sqlc generate -f internal/infrastructure/database/sqlc.yaml`. New files in `queries/` are picked up automatically.
  - Error codes: `gox go generate ./internal/domain/errcodes/...`.
  - The test DB: `docker run -d --name mypark-pg-test -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:18`.
  - LSP diagnostics are stale. Trust `gox go test` and `npm run typecheck`.
- **Test scope (user rule, 2026-11-26).**
  - Each task runs only its new tests plus the tests that cover existing code it changes.
  - The full suites run twice: the Go suite at the end of Task 9 (the last backend task) and the JS suites at the end of Task 13 (the last client task).
  - Task 15 runs the CI-equivalent checks.
- **Commits.**
  - Conventional Commits, scopes `server|contracts|web|mobile|docs`.
  - **No Co-Authored-By and no AI attribution of any kind**, even if a tool reminder asks for one.
  - One work-unit commit per task, at most about 400 hand-written lines (generated files don't count).
- **Sensitive tasks.**
  - **Opus review:** Task 5 (the seed writes into live tables), Task 8 (the CSV injection guard, audit and rate limit at the HTTP edge) and Task 10 (the BFF passthrough).
  - Task 10 also gets `review-risk`.

## Review Focus

1. **A CSV opened in Excel.**
   - Input: a text value starting with `=`, `+`, `-` or `@`, and a negative net revenue.
   - Expected: the text gets a leading `'`, and the number stays a number. Accents show correctly, because the BOM survives the BFF and Excel reads UTF-8.
   - Tests: Task 3 `TestWriteCSV_Guard`, `TestFormatDOP`; Task 8 `TestAdminAnalytics_CSVDownload`; Task 10 `csv passes through with the BOM and the filename`.
2. **Ranges at the edges.**
   - Input: one day, 2 / 3 / 31 / 32 days, exactly 366 and 367 days, `from > to`, a `to` of tomorrow, a malformed date, a snapshot at 23:55 local on Sunday.
   - Expected: the A2/A3 answers, and the Sunday snapshot lands in weekday 7, hour 23, inside the Sunday date, not Monday's.
   - Tests: Task 3 `TestParseRange`, `TestResolution`; Task 6 `TestAnalytics_HeatmapLocalBuckets`; Task 11 `custom range errors show inline`.
3. **Refunds counted once.**
   - Input: a fee charged on day 1 and refunded on day 2.
   - Expected: day 1 gross RD$150, day 2 refunds RD$150, both days together net RD$0, never −RD$150. The reservation card counts the cancellation "con reembolso".
   - Tests: Task 7 `TestAnalytics_RevenueRefundNotDoubleCounted`, `TestAnalytics_ReservationMetrics`.
4. **Seeding a database that already has live data or was seeded before.**
   - Expected: a second run does nothing. Seeded days end before the first live snapshot. No open stay, no pending payment or refund, unchanged `lot_occupancy`, slot loads and versions in force. The synthetic drivers cannot log in.
   - Tests: Task 5 `TestSeedHistory_WritesAndIsIdempotent`, `TestSeedHistory_EndsBeforeLiveSnapshots`, `TestSeedHistory_LeavesLiveStateAlone`, `TestSeedHistory_DriversCannotLogIn`.
5. **Holes and zeros in the history.**
   - Input: a worker outage (missing buckets), all spaces out of service (`effective_capacity = 0`), a range before any data.
   - Expected: the chart breaks the line at the gap, a zero-capacity cell is "—" with no error, and an empty range shows the empty state on every section with zero counts, not an error.
   - Tests: Task 6 `TestAnalytics_HeatmapZeroCapacity`, `TestAnalytics_EmptyRange`; Task 11 `history chart breaks the line at a missing bucket`; Task 12 `null cells render as no data`.

---

## File Structure

```
apps/server/
├─ api/openapi.yaml                                          # T2; markers removed in T8
├─ cmd/api/{main.go, openapi_test.go, authz_matrix_test.go, envelope_test.go, admin_analytics_test.go}
├─ cmd/seed/{main.go, main_test.go}                          # T5
├─ internal/config/{seed.go, config_seed_test.go}            # T4
├─ internal/domain/errcodes/{errcodes.go, errcodes_test.go}  # T1
├─ internal/infrastructure/ratelimit/rules.go                # T8
├─ internal/features/audit/audit.go                          # T1 (AnalyticsExported)
├─ internal/features/analytics/
│  ├─ range.go, range_test.go                                # T3 ranges, resolution
│  ├─ csv.go, csv_test.go                                    # T3 writer, DOP, guard
│  ├─ runs.go, runs_test.go                                  # T3 CountFullRuns
│  ├─ occupancy.go                                           # T6 history, heatmap, peaks
│  ├─ metrics.go                                             # T7 reservations, revenue
│  ├─ service.go, service_test.go                            # T6, T7 (integration)
│  ├─ export.go, http.go                                     # T8
│  └─ seedhistory/{curve.go, generate.go, generate_test.go, write.go, write_test.go}  # T4, T5
├─ internal/infrastructure/database/{queries/{analytics.sql, analytics_seed.sql}, dbgen/,
│     migrations/00014_analytics_indexes.sql (only if T9 needs it)}
└─ scripts/covergate.sh                                      # T15
packages/contracts/src/{error-codes.ts, openapi.d.ts, index.ts, m4/{analytics.ts, analytics.test.ts},
                        m4.types.test.ts, fixtures/{m4.ts, index.ts}}
apps/web/src/
├─ lib/admin-bff/{allowlist.ts, allowlist.test.ts, handler.ts, handler.test.ts}   # T10
├─ features/admin/{api.ts, api.test.ts, keys.ts}                                   # T10
├─ components/shell/{nav-items.ts, nav-items.test.ts, NavIcon.tsx}                 # T11
├─ components/admin/{HistoryChart.tsx, HistoryChart.test.tsx, Heatmap.tsx, Heatmap.test.tsx}  # T11, T12
├─ features/admin/reports/{ReportsPage.tsx, range.ts, range.test.ts, RangePicker.tsx, HistorySection.tsx,
│                          HeatmapSection.tsx, PeaksSection.tsx, MetricsSection.tsx, CsvButton.tsx,
│                          download.ts, reports.test.tsx}                         # T11–T13
├─ app/[locale]/(admin)/admin/reports/page.tsx                                     # T11
└─ i18n/messages/{en,es-DO}.json
apps/mobile/src/lib/i18n/locales/{en,es-DO}.json                                   # T1 (errors key only)
deploy/compose/docker-compose.yml                                                    # T5 (SEED_HISTORY_WEEKS)
docs/{spec.md, architecture.md, m4-demo-script.md}, CLAUDE.md                       # T14
```

---

## Task 1: Contract part 1 — the code, the audit action, the in-progress skip, error copy

Design §6.4, A1, A2, A12. About 120 lines.

**Files:**
- Modify: `internal/domain/errcodes/{errcodes.go,errcodes_test.go}`, `packages/contracts/src/error-codes.ts` (generated), `internal/features/audit/audit.go`, `cmd/api/openapi_test.go`
- Modify: `apps/web/src/i18n/messages/{en,es-DO}.json`, `apps/mobile/src/lib/i18n/locales/{en,es-DO}.json`

**Interfaces:**
- Produces:
  - `errcodes.AnalyticsRangeInvalid = "analytics.range_invalid"`.
  - `audit.AnalyticsExported = "analytics.exported"`.
  - In `openapi_test.go`, `const inProgressSlice = "m4-analytics"`. `TestOpenAPI_NoPendingOperations` skips operations whose marker equals it.
- Copy:
  - `errors.analytics.range_invalid` = "El rango de fechas no es válido." / "The date range is not valid." (both apps).
  - Web-only reasons: `admin.reports.range.{order,too_long,future}` = "La fecha inicial debe ser anterior a la final." / "El rango no puede pasar de 366 días." / "El rango no puede terminar después de hoy."

- [ ] **Step 1: Write the failing tests**

```go
func TestCatalog_M4Analytics(t *testing.T)          // AnalyticsRangeInvalid in Catalog(), <domain>.<reason>, no duplicates
func TestOpenAPI_InProgressSliceOnly(t *testing.T)  // a pending marker other than "m4-analytics" still fails NoPendingOperations (table over a fake op list)
```

- [ ] **Step 2: Run** `gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'Catalog_M4Analytics|InProgressSlice'` → FAIL.
- [ ] **Step 3: Implement.** Add the code and run `gox go generate ./internal/domain/errcodes/...`. Add the audit constant under a "M4 slice 3" comment and the copy.
- [ ] **Step 4: Run** `gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'Catalog|OpenAPI' && npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): add the m4 analytics error code and export audit action"`

---

## Task 2: Contract part 2 — the ten operations, schemas, zod and fixtures

Design §6.3, A2–A11. Two commits: (a) yaml + `gen:contracts`, (b) zod + fixtures. Ends with both developers approving the contract (U7).

**Files:**
- Modify: `apps/server/api/openapi.yaml`, `packages/contracts/src/{openapi.d.ts (generated), index.ts, m4.types.test.ts}`, `packages/contracts/src/fixtures/{m4.ts,index.ts}`
- Create: `packages/contracts/src/m4/{analytics.ts,analytics.test.ts}`

**Interfaces:**
- **Operations**, tag `admin`, `x-mypark-pending: m4-analytics`. Each is a pair, JSON first and then the CSV twin:
  - `getAnalyticsOccupancy GET /v1/admin/analytics/occupancy`, `getAnalyticsOccupancyCsv GET /v1/admin/analytics/occupancy.csv`
  - `getAnalyticsHeatmap`, `getAnalyticsHeatmapCsv` (`/heatmap`, `/heatmap.csv`)
  - `getAnalyticsPeaks`, `getAnalyticsPeaksCsv` (`/peaks`, `/peaks.csv`; extra query `n`)
  - `getAnalyticsReservations`, `getAnalyticsReservationsCsv`
  - `getAnalyticsRevenue`, `getAnalyticsRevenueCsv`
- **Shared parameters:** `AnalyticsFrom`, `AnalyticsTo` (`format: date`, optional), and `PeaksN` (integer 1..20, default 5).
- **CSV responses:** `200 text/csv` (`type: string`), with the headers `Content-Disposition` and `Cache-Control`. Errors: `422`, `429`, `401`, `403` as envelopes.
- **Schemas:**
  - `AnalyticsRange {from: date, to: date}`.
  - `OccupancyHistory = AnalyticsRange + {granularity: 5m|1h|1d, points: OccupancyBucket[]}`.
    - `OccupancyBucket {bucket_start: date-time, occupied_avg: number, available_avg: number, effective_capacity_avg: number, occupancy_pct: number|null, samples: integer}`.
  - `Heatmap = AnalyticsRange + {cells: HeatmapCell[168]}`.
    - `HeatmapCell {weekday: 1..7, hour: 0..23, occupancy_pct: number|null, samples: integer}`.
  - `Peaks = AnalyticsRange + {n, cells: PeakCell[], times_full: integer}`.
    - `PeakCell = HeatmapCell + {rank: integer}`, with `occupancy_pct` non-null.
  - `ReservationMetrics = AnalyticsRange + {totals: ReservationTotals, days: ReservationMetricsDay[]}`.
    - `ReservationMetricsDay {date, created, confirmed, cancelled_with_refund, cancelled_without_refund, completed, expired_no_show, fee_revenue_cents}`.
    - `ReservationTotals` = the same counters without `date`, plus `no_show_rate: number|null`.
  - `RevenueSummary = AnalyticsRange + {lines: RevenueLine[3], total_net_cents}`.
    - `RevenueLine {kind: reservation_fee|parking_fee, credential_kind: ticket|reservation|null, payments, gross_cents, refunds_cents, net_cents}`.
  - `AnalyticsRangeInvalidDetails {reason: order|too_long|future}`.
  - Document A4, A6, A8 and U2 in the operation descriptions.
- **Zod exports** in `m4/analytics.ts`, each with a `z.output` type:
  - `occupancyHistorySchema`, `heatmapSchema`, `peaksSchema`, `reservationMetricsSchema`, `revenueSummarySchema`, `analyticsRangeInvalidDetailsSchema`;
  - constants `ANALYTICS_TABLES = ['occupancy','heatmap','peaks','reservations','revenue'] as const`, `ANALYTICS_MAX_DAYS = 366`, `PEAKS_N = {min: 1, max: 20, default: 5}`.
- **Fixtures:**
  - `occupancyHistoryFixture`: granularity `1h`, 4 points, with a gap between the 2nd and 3rd.
  - `heatmapFixture`: 168 cells, weekdays 10–14 h at 85–92%, weekends about 40%, and one null cell (weekday 7, hour 3).
  - `peaksFixture`: n 5, `times_full` 9.
  - `reservationMetricsFixture`: 2 days.
  - `revenueSummaryFixture`: 3 lines, with the reservation-fee line at net −15000.
  - `analyticsRangeInvalidErrorFixture`: reason `too_long`.

- [ ] **Step 1: Write the failing tests**

```ts
test('every m4 analytics fixture parses with its schema')
test('heatmapSchema requires exactly 168 cells; weekday 0 and hour 24 are issues')
test('revenueSummarySchema accepts a negative net; credential_kind null only on reservation_fee')
test('analyticsRangeInvalidDetailsSchema rejects an unknown reason')
// m4.types.test.ts: OccupancyHistory, Peaks, RevenueSummary keys match their schema outputs
```

- [ ] **Step 2: Run** `npm test -w packages/contracts` → FAIL.
- [ ] **Step 3: Implement** the yaml, run `npm run gen:contracts`, then the zod schemas and fixtures.
- [ ] **Step 4: Run** `npm test -w packages/contracts && npm run typecheck -w packages/contracts && gox go test ./cmd/api/ -run OpenAPI` → PASS.
- [ ] **Step 5: Commit**, twice: `git commit -m "feat(contracts): publish the m4 analytics operations as pending"`, then `git commit -m "feat(contracts): add the m4 analytics zod schemas and fixtures"`. Ask both developers to approve before Task 10.

---

## Task 3: Pure rules — ranges, resolution, full runs and the CSV writer

A2, A3, A6, A10, design §14 Go unit. About 350 lines.

**Files:**
- Create: `internal/features/analytics/{range.go,range_test.go,csv.go,csv_test.go,runs.go,runs_test.go}`

**Interfaces:**
- `type Range struct { From, To time.Time /* local midnights; To is the last day, inclusive */; Start, End time.Time /* UTC instants, [Start, End) */; Days int }`
- `func ParseRange(fromRaw, toRaw string, now time.Time, loc *time.Location) (Range, error)`. It applies the A2 defaults and errors (`apperr` 422 `analytics.range_invalid` with `details {reason}`; `keyset.FieldError(field, "pattern", "YYYY-MM-DD")`).
- `func (r Range) FileStem(table string) string` → `"mypark-<table>-<from>-<to>"`.
- `type Granularity string` with `Gran5m = "5m"`, `Gran1h = "1h"`, `Gran1d = "1d"`, and `func ResolutionFor(days int) Granularity`.
- `func ParsePeaksN(raw string) (int, error)`: empty → 5; 1..20; else `validation.failed` (`min "1"` or `max "20"`; non-integer → `pattern`).
- `func CountFullRuns(zeroAvailableAt []time.Time) int`. The input is sorted ascending. A run continues only when the gap is exactly 5 min.
- CSV:
  - `type Cell struct` (unexported fields), built by `Text(s string)`, `Int(n int64)`, `Dec(v float64, places int)`, `NullableDec(v *float64, places int)`, `TimeIn(t time.Time, loc *time.Location)`, `DOP(cents int64)`.
  - `func WriteCSV(w io.Writer, header []string, rows [][]Cell) error`: BOM, `encoding/csv` with `UseCRLF`, the guard on `Text` only (A10).
  - `func FormatDOP(cents int64) string`.

- [ ] **Step 1: Write the failing tests** (now = `2026-11-26T15:00:00Z`, loc = `America/Santo_Domingo`)

```go
func TestParseRange(t *testing.T)
// ("","") → From 2026-10-02, To 2026-11-26, Start 2026-10-02T04:00Z, End 2026-11-27T04:00Z, Days 56
// ("2026-11-23","2026-11-23") → Start 2026-11-23T04:00Z, End 2026-11-24T04:00Z, Days 1
// ("2026-11-01","") → To 2026-11-26; ("","2026-11-10") → From 2026-09-16
// ("2025-11-26","2026-11-26") → Days 366 ok; ("2025-11-25","2026-11-26") → 422 range_invalid {reason: too_long}
// ("2026-11-24","2026-11-23") → {reason: order}; ("","2026-11-27") → {reason: future}
// ("2026-13-01","") → 422 validation.failed field from rule pattern param YYYY-MM-DD
func TestParseRange_LateEveningIsStillToday(t *testing.T) // now 2026-11-27T03:30Z (23:30 local) → default To 2026-11-26; "2026-11-27" → future
func TestResolution(t *testing.T)   // 1 → 5m, 2 → 5m, 3 → 1h, 31 → 1h, 32 → 1d, 366 → 1d
func TestParsePeaksN(t *testing.T)  // "" → 5; "1" ok; "20" ok; "0" → min 1; "21" → max 20; "x" → pattern
func TestCountFullRuns(t *testing.T) // [] → 0; [10:00,10:05,10:10] → 1; [10:00,10:05,10:15] → 2 (missing 10:10); [10:00,11:00] → 2
func TestWriteCSV_Format(t *testing.T) // starts EF BB BF; CRLF line ends; header line; Text("a,\"b\"") → "a,""b"""; NullableDec(nil) → empty; TimeIn(2026-11-23T04:00Z) → 2026-11-23T00:00:00-04:00; Dec(150, 1) → 150.0
func TestWriteCSV_Guard(t *testing.T)  // Text "=SUM(A1)" → '=SUM(A1); "+1" → '+1; "-x" → '-x; "@x" → '@x; "\tx" → '\tx (quoted); "\rx" → '\rx (quoted); Int(-1500) → -1500 (no prefix); DOP(-1500) → RD$-15.00
func TestFormatDOP(t *testing.T)      // 0 → RD$0.00; 15000 → RD$150.00; 150000 → RD$1,500.00 (quoted in CSV); 123456789 → RD$1,234,567.89; -1500 → RD$-15.00
func TestRange_FileStem(t *testing.T) // heatmap 2026-11-23..2026-11-24 → mypark-heatmap-2026-11-23-2026-11-24
```

- [ ] **Step 2: Run** `gox go test ./internal/features/analytics/ -run 'ParseRange|Resolution|PeaksN|FullRuns|WriteCSV|FormatDOP|FileStem'` → FAIL.
- [ ] **Step 3: Implement.** Day arithmetic uses `time.Date(y, m, d+n, 0, 0, 0, 0, loc)`, never `24 h` multiples.
- [ ] **Step 4: Run** the same command with `-race -cover` → PASS, with statement coverage of the three files ≥ 90%.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the analytics range, resolution and csv rules"`

---

## Task 4: Seed config and the history generator (pure)

M4-26, design §12, A18–A21. About 400 lines.

**Files:**
- Create: `internal/features/analytics/seedhistory/{curve.go,generate.go,generate_test.go}`
- Modify: `internal/config/{seed.go,config_seed_test.go}`

**Interfaces:**
- Config:
  - `config.EnvSeedHistoryWeeks = "SEED_HISTORY_WEEKS"`.
  - `type SeedHistory struct{ weeks int }` with `Enabled() bool` and `Weeks() int`.
  - `func LoadSeedHistory(getenv func(string) string) (SeedHistory, error)` (A21).
- Generator:
  - `type Input struct { Start, End time.Time; Loc *time.Location; Capacity int; Tariff tariffs.Tariff; FeeCents int64; Drivers int /* 40 */; Seed uint64 }`.
  - `type Plan struct { Snapshots []Snapshot; Stays []Stay; Reservations []Reservation }`.
  - Row types:
    - `Snapshot {At time.Time; Occupied, Available, EffectiveHolds, SensorOccupied, Capacity, EffectiveCapacity int}`;
    - `Stay {Kind string /* ticket|reservation */; ReservationIdx int /* -1 for ticket */; AcceptedAt, EnteredAt, PaidAt, ExitedAt time.Time; AmountCents int64; TicketHash [32]byte}`;
    - `Reservation {DriverIdx int; ArrivalAt, WindowStart, WindowEnd, CreatedAt, PaymentDueAt time.Time; Outcome Outcome; ConfirmedAt, CancelledAt, CheckedInAt, CompletedAt, ExpiredAt, FeePaidAt, RefundedAt *time.Time; Fingerprint [32]byte; QRNonce [16]byte /* set when ConfirmedAt is */}`.
  - `Outcome` is `completed|cancelled_before_arrival|expired_no_show|expired_unpaid`.
  - `func Generate(in Input) Plan`: no clock, no I/O; the RNG is `rand.New(rand.NewPCG(in.Seed, in.Seed))`.
  - `const DefaultSeed uint64 = 20261126`.
  - `func TargetOccupancy(at time.Time, loc *time.Location) float64`: the A20 curve as a fraction of capacity, without noise.
- The hold window follows the policy in force (early arrival 15 min, grace 20 min), passed in through `Input`. Arrival times are 5-minute aligned.

- [ ] **Step 1: Write the failing tests** (Input: Start `2026-10-01T04:00Z` (local midnight, Thu Oct 1), End `2026-11-26T04:00Z`, Capacity 280, `tariffs.DefaultTariff()`, FeeCents 15000, Seed `DefaultSeed`)

```go
func TestLoadSeedHistory(t *testing.T)            // unset → off; "0" → off; "8" → 8; "12" ok; "13", "-1", "x" → error naming SEED_HISTORY_WEEKS; APP_ENV=production + "8" → error; production + "0" → ok
func TestGenerate_Deterministic(t *testing.T)     // two runs deep-equal; Seed+1 differs
func TestGenerate_SnapshotCount(t *testing.T)     // 56 × 288 = 16 128 snapshots, 5-min aligned, Start ≤ At < End
func TestGenerate_WeekdayPeakAboveWeekend(t *testing.T) // mean occupied/capacity over weekday 10:00–14:00 local in [0.85, 1.0]; weekend same hours in [0.30, 0.50]
func TestGenerate_FullRunEachWeek(t *testing.T)   // CountFullRuns over each ISO week's available = 0 instants ≥ 1
func TestGenerate_SnapshotsMatchStays(t *testing.T) // every snapshot Occupied == count(stays with EnteredAt ≤ At < ExitedAt); Available == max(0, cap − occ − holds); |SensorOccupied − Occupied| ≤ 2
func TestGenerate_AllTerminal(t *testing.T)       // every ExitedAt and WindowEnd < End; Outcome set; expired_unpaid has no FeePaidAt; cancelled has RefundedAt > FeePaidAt and CancelledAt < ArrivalAt
func TestGenerate_ReservationsPerDay(t *testing.T) // 15 created per weekday, 4 per weekend day (local CreatedAt date)
func TestGenerate_OutcomeMix(t *testing.T)        // completed 65–75%, cancelled 7–13%, no-show 5–11%, expired unpaid 9–15%
func TestGenerate_FeesFromTariff(t *testing.T)    // each stay AmountCents == tariffs.AmountDue(tariff, stay, PaidAt); each completed reservation has exactly one reservation stay entering inside its window
```

- [ ] **Step 2: Run** `gox go test ./internal/features/analytics/seedhistory/ ./internal/config/ -run 'Generate|LoadSeedHistory'` → FAIL.
- [ ] **Step 3: Implement.** Build the reservations first. Then build the ticket stays so that the occupancy at each bucket meets the noisy target, counting reservation stays as occupied. Then compute the snapshots from the stays.
- [ ] **Step 4: Run** the same command with `-race -cover` → PASS. `generate.go` and `curve.go` coverage ≥ 90%.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the deterministic analytics history generator"`

---

## Task 5: Write the history and wire `cmd/seed`

**Opus review.** M4-26, A17–A21, Review Focus 4. About 380 lines.

**Files:**
- Create: `internal/features/analytics/seedhistory/{write.go,write_test.go}`, `internal/infrastructure/database/queries/analytics_seed.sql`
- Modify: `dbgen/*`, `cmd/seed/{main.go,main_test.go}`, `deploy/compose/docker-compose.yml` (seed env)

**Interfaces:**
- Queries:
  - `HistoryMarkerExists :one` (`history+001@example.invalid` exists);
  - `EarliestSnapshotAt :one` (nullable);
  - `InsertHistoryDriver :one` (`password_hash` null, `status active`, `email_verified_at`, legal versions, `created_at` set);
  - `InsertHistoryVehicle :one`;
  - the batched inserts (multi-row `unnest`, `returning id`) `InsertHistoryReservations`, `InsertHistoryStays`, `InsertHistoryPayments`, `InsertHistoryRefunds`;
  - `InsertHistorySnapshots` (`on conflict (lot_id, captured_at) do nothing`).
- `type Result struct { Skipped bool; Start, End time.Time; Snapshots, Stays, Reservations, Payments, Refunds int }`.
- `func Seed(ctx context.Context, tx database.TxRunnerPort, lotID int64, weeks int, now time.Time, loc *time.Location) (Result, error)`. It runs one transaction:
  1. The marker check → `Skipped`.
  2. The A17 range.
  3. The versions in force at `now` (A18).
  4. `Generate`.
  5. The drivers and vehicles.
  6. The rows, in batches of 1,000.
- The rows written per outcome:
  - Fee payments: `kind reservation_fee`, `method gateway_sim`, `status succeeded`, or `refunded` with `refunded_at` for a cancelled reservation.
  - Refunds: `reason cancelled_before_arrival`, `status succeeded`, `attempts 1`, `idempotency_key refund:hist:<n>`, `provider_ref hist:refund:<n>` (`refunds_provider_check`), and `created_at` = `next_attempt_at` = the cancel time, with `succeeded_at` = `RefundedAt`.
  - Fee payments: `idempotency_key hist:fee:<n>`, `created_at` = `succeeded_at` = `FeePaidAt`.
  - Parking payments: `kind parking_fee`, `method cash`, `idempotency_key hist:stay:<n>`, `device_id` null, `created_at` = `succeeded_at` = `PaidAt`.
- `cmd/seed`:
  - `run` loads `config.LoadSeedHistory`.
  - After the base transaction commits, when enabled, it calls `seedhistory.Seed` with the pilot lot id, `clock.System{}` and the lot's time zone.
  - It logs `history seeded` with the counts, or `history seed skipped`.

- [ ] **Step 1: Write the failing tests** (Postgres 18; fake now `2026-11-26T15:00Z`; weeks 8 unless stated)

```go
func TestSeedHistory_WritesAndIsIdempotent(t *testing.T)   // 16 128 snapshots in [2026-10-01T04:00Z, 2026-11-26T04:00Z); 40 drivers; second Seed → Skipped, every count unchanged
func TestSeedHistory_EndsBeforeLiveSnapshots(t *testing.T) // a live snapshot at 2026-11-20T15:00Z → End 2026-11-20T04:00Z; the live row unchanged
func TestSeedHistory_LeavesLiveStateAlone(t *testing.T)    // lot_occupancy row, reservation_slot_loads, count(tariff_versions), count(policy_versions) and the version in force at now unchanged; zero stays in entry_pending|active|paid; zero pending payments or refunds; zero non-terminal reservations
func TestSeedHistory_DriversCannotLogIn(t *testing.T)      // POST /v1/auth/login history+001@example.invalid with any password → the same 401 as a wrong password
func TestSeedHistory_AsAppRole(t *testing.T)               // runs as mypark_app (grants: snapshots insert-only, reservations no delete)
func TestSeedRun_HistoryFlag(t *testing.T)                 // cmd/seed run with SEED_HISTORY_WEEKS=1 logs "history seeded" with snapshots 2016; again → "history seed skipped"; unset → no history log; APP_ENV=production + 1 → error before any write
```

- [ ] **Step 2: Run** `gox go test -race ./internal/features/analytics/seedhistory/ ./cmd/seed/ -run 'SeedHistory|SeedRun_History'` → FAIL.
- [ ] **Step 3: Implement.** Run sqlc generate, then the writer, the wiring and the compose variable (`SEED_HISTORY_WEEKS: ${SEED_HISTORY_WEEKS:-0}` with the comment `# dev only; 8 for the demo`).
- [ ] **Step 4: Run** the step-2 command plus `gox go test -race ./internal/features/lots/ ./internal/config/ -run 'Seed'` (the existing seed tests) → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): seed weeks of analytics history behind SEED_HISTORY_WEEKS"`

---

## Task 6: Occupancy history, heatmap and peaks

M4-23, A3–A6. About 350 lines.

**Files:**
- Create: `internal/features/analytics/{occupancy.go,service.go,service_test.go}`, `internal/infrastructure/database/queries/analytics.sql`
- Modify: `dbgen/*`

**Interfaces:**
- Queries:
  - `OccupancyBuckets :many (lot_id, tz text, unit text /* minute|hour|day */, start_at, end_at)` → `bucket_start, occupied_avg, available_avg, effective_capacity_avg, ratio_avg /* null when every effective_capacity is 0 */, samples`. It uses `date_trunc(@unit, captured_at at time zone @tz) at time zone @tz`.
  - `HeatmapCells :many (lot_id, tz, start_at, end_at)` → `weekday` (`isodow`), `hour`, `ratio_avg`, `samples`.
  - `ZeroAvailableAt :many (lot_id, start_at, end_at)` → `captured_at` ordered.
- `type Service struct` from `New(Deps{Tx database.TxRunnerPort; Pool *pgxpool.Pool; Audit audit.Recorder; Clock clock.Clock})`.
- Methods:
  - `func (s *Service) Occupancy(ctx context.Context, p authz.Principal, r Range) (OccupancyHistory, error)`
  - `func (s *Service) Heatmap(ctx, p, r Range) (Heatmap, error)`: fills 168 cells (A5).
  - `func (s *Service) Peaks(ctx, p, r Range, n int) (Peaks, error)`: cells from `Heatmap`, plus `CountFullRuns`.
  - Each runs in `InTx` + `admin.SetTxLimits` (A12), through unexported `load…(ctx, q *dbgen.Queries, lot admin.Lot, r Range, …)` helpers that Task 8's export reuses.
- Go types mirror the Task 2 schemas (`OccupancyBucket`, `HeatmapCell`, `PeakCell`, with JSON tags). Percentages are `*float64`, rounded per A4.

- [ ] **Step 1: Write the failing tests** (snapshots inserted directly; lot capacity 280)

```go
func TestAnalytics_OccupancyBuckets(t *testing.T)
// 2-day range → granularity 5m, one point per snapshot
// 10-day range with local 10:00 occ 100 and 10:05 occ 200 (cap 280) → 1h bucket 2026-11-23T14:00Z occupied_avg 150.0, occupancy_pct 53.6, samples 2
// 40-day range → 1d buckets starting at local midnight (…T04:00Z)
// a missing hour → absent, not a zero bucket
func TestAnalytics_HeatmapLocalBuckets(t *testing.T) // snapshot 2026-11-23T03:55Z → cell (7, 23); 2026-11-23T04:00Z → (1, 0); 168 cells, the others samples 0 and pct null; range 2026-11-23..2026-11-23 excludes the 03:55Z one
func TestAnalytics_HeatmapZeroCapacity(t *testing.T) // one snapshot with effective_capacity 0 → its cell pct null, samples 1; no error
func TestAnalytics_PeaksOrderAndFullRuns(t *testing.T) // cells (2,10) and (1,11) both 90.0% → (1,11) rank 1, (2,10) rank 2; n 1 → one cell; available 0 at 10:00, 10:05, 10:15 → times_full 2
func TestAnalytics_EmptyRange(t *testing.T)          // no snapshots → points [], 168 null cells, peaks cells [], times_full 0
func TestAnalytics_OtherLotIgnored(t *testing.T)     // a second lot's snapshots never count
func TestAnalytics_DriverForbidden(t *testing.T)     // a driver principal → 403 auth.forbidden from every method
```

- [ ] **Step 2: Run** `gox go test -race ./internal/features/analytics/ -run 'Analytics_(Occupancy|Heatmap|Peaks|EmptyRange|OtherLot|Driver)'` → FAIL.
- [ ] **Step 3: Implement** the queries, sqlc and the service.
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the occupancy history, heatmap and peaks reads"`

---

## Task 7: Reservation metrics and the revenue summary

M4-24, A7–A9, U2, Review Focus 3. About 350 lines.

**Files:**
- Create: `internal/features/analytics/metrics.go`
- Modify: `queries/analytics.sql`, `dbgen/*`, `internal/features/analytics/service_test.go`

**Interfaces:**
- Queries:
  - `ReservationCohortByDay :many (lot_id, tz, start_at, end_at)` → `day date`, the six counters, `fee_revenue_cents` (A7). Use `count(*) filter (where …)` and `exists` on refunds through `payments.reservation_id`.
  - `RevenueGross :many (lot_id, start_at, end_at)` → `kind, credential_kind, payments, gross_cents`. Payments `status in ('succeeded','refunded')` with `succeeded_at` in range.
  - `RevenueRefunds :many (lot_id, start_at, end_at)` → `kind, credential_kind, refunds_cents`. Refunds `status = 'succeeded'` with `succeeded_at` in range.
- Methods:
  - `func (s *Service) Reservations(ctx, p, r Range) (ReservationMetrics, error)`: zero-filled days; totals are the day sums; `no_show_rate` per A7.
  - `func (s *Service) Revenue(ctx, p, r Range) (RevenueSummary, error)`: the three fixed lines (A9), `net = gross − refunds`.

- [ ] **Step 1: Write the failing tests** (fee 15000; reservations A–E created 2026-11-23 local, range 2026-11-23..2026-11-24)

```go
func TestAnalytics_ReservationMetrics(t *testing.T)
// A completed (fee paid), B cancelled before arrival (fee paid, refund succeeded, payment refunded),
// C cancelled after arrival (fee paid, no refund), D expired_no_show (fee paid), E expired_unpaid (no payment)
// → totals created 5, confirmed 4, cancelled_with_refund 1, cancelled_without_refund 1, completed 1, expired_no_show 1, no_show_rate 0.5, fee_revenue_cents 45000
// → days: 2026-11-23 the same counters; 2026-11-24 all zeros
func TestAnalytics_CancelledWithFailedRefundCountsAsRefunded(t *testing.T) // a cancelled reservation whose only refund is failed → cancelled_with_refund 1 (M4-37: a row exists)
func TestAnalytics_NoShowRateNullWithoutOutcomes(t *testing.T)            // only a cancelled reservation → no_show_rate null
func TestAnalytics_RevenueCashBasis(t *testing.T)
// fee F1 succeeded 2026-11-23, F2 succeeded 2026-11-23; ticket stay paid 7500 cash 2026-11-23; reservation stay paid 2500 2026-11-24; employee-card stay (0, method none)
// → range 23..24: reservation_fee payments 2 gross 30000 refunds 0 net 30000; parking ticket 7500; parking reservation 2500; total_net 40000; exactly 3 lines in A9 order
func TestAnalytics_RevenueRefundNotDoubleCounted(t *testing.T)
// F1 charged 2026-11-23, refunded (succeeded) 2026-11-24, payment now status refunded
// → range 23..23: reservation_fee gross 15000, refunds 0; range 24..24: gross 0, refunds 15000, net −15000; range 23..24: net 0
```

- [ ] **Step 2: Run** `gox go test -race ./internal/features/analytics/ -run 'Analytics_(Reservation|Cancelled|NoShow|Revenue)'` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `gox go test -race ./internal/features/analytics/...` → PASS (this package only; Tasks 3–7 own it).
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the reservation metrics and revenue reads"`

---

## Task 8: Endpoints, CSV twins, audit and the rate limit

**Opus review.** Design §6.3, §13, M4-25, M4-34, A10–A14, the exit criterion (U6). About 400 lines.

**Files:**
- Create: `internal/features/analytics/{export.go,http.go}`, `cmd/api/admin_analytics_test.go`
- Modify: `internal/infrastructure/ratelimit/rules.go`, `cmd/api/{main.go,authz_matrix_test.go,envelope_test.go}`, `openapi.yaml` (remove the 10 markers)

**Interfaces:**
- `ratelimit.AnalyticsReadUser` (A13).
- `type Table string` with the five `ANALYTICS_TABLES` names.
- `func (s *Service) Export(ctx context.Context, p authz.Principal, t Table, r Range, n int) (body []byte, filename string, err error)`: one transaction with `SetTxLimits`, the `load…` helper, `WriteCSV` into a buffer, and the audit row (A12).
- `type Handler struct` from `NewHandler(s *Service, clk clock.Clock)`, and `func (h *Handler) Register(r *router.Router)`:
  - routes `GET /v1/admin/analytics/{occupancy,heatmap,peaks,reservations,revenue}` and the same with `.csv`;
  - JSON through `response.OK`. The CSV answer carries the A10 headers and status 200;
  - parse order: `ParseRange` (and `ParsePeaksN` for peaks), then the service. Unknown query parameters are ignored, as in the other admin lists.
- `cmd/api/main.go` builds `analytics.New` and registers the handler.

- [ ] **Step 1: Write the failing tests**

```go
func TestAdminAnalytics_Views(t *testing.T)      // each of the 5 JSON routes → 200 {data, meta}; data.from/to echo the range; heatmap 168 cells
func TestAdminAnalytics_RangeErrors(t *testing.T) // from=2026-11-24&to=2026-11-23 → 422 analytics.range_invalid details.reason order; 367 days → too_long; to tomorrow → future; from=2026-13-01 → 422 validation.failed from pattern; peaks n=21 → max; the same errors on the .csv twins are JSON envelopes
func TestAdminAnalytics_CSVDownload(t *testing.T)
// heatmap.csv?from=2026-11-23&to=2026-11-24 → 200, Content-Type text/csv; charset=utf-8,
// Content-Disposition attachment; filename="mypark-heatmap-2026-11-23-2026-11-24.csv", Cache-Control no-store,
// body starts EF BB BF, 169 CRLF lines, header weekday,hour,occupancy_pct,samples;
// revenue.csv with net −15000 → a row ending -15000,RD$-15.00 (A10)
func TestAdminAnalytics_ExportAudited(t *testing.T)  // one CSV → exactly one audit row analytics.exported, actor_kind admin, entity_type analytics, entity_id heatmap, after {table, from, to, rows: 168}; the 5 JSON views → no audit rows
func TestAdminAnalytics_RateLimit(t *testing.T)      // 30 mixed JSON and CSV requests by one admin → 200; the 31st → 429 with Retry-After; a second admin is unaffected
func TestAdminAnalytics_SeededHistory(t *testing.T)  // exit criterion (U6): seedhistory.Seed 8 weeks, then GET heatmap → mean pct of weekday 10–14 h cells > mean of weekend 10–14 h cells + 30; peaks n 5 → every cell weekday 1..5, hour 10..13; times_full ≥ 8
// authz_matrix_test.go: the 10 routes — anonymous 401, driver 403, admin 200
// envelope_test.go: the *.csv patterns answer an admin with text/csv starting with the BOM (A14)
```

- [ ] **Step 2: Run** `gox go test -race ./cmd/api/ -run 'AdminAnalytics|Authz|Envelope|OpenAPI'` → FAIL.
- [ ] **Step 3: Implement and wire.** Remove the 10 `x-mypark-pending: m4-analytics` markers.
- [ ] **Step 4: Run** the step-2 command plus `gox go test -race ./internal/features/analytics/... ./internal/infrastructure/ratelimit/...` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): serve the admin analytics reads and their audited csv twins"`

---

## Task 9: R2 — EXPLAIN on the 8-week seed, optional indexes, and the backend full suite

R2, design §5.2 slice 3, A22. About 60 lines, or 0 when no index is needed.

**Files:**
- Create (only if the rule in A22 fires): `internal/infrastructure/database/migrations/00014_analytics_indexes.sql`, plus a case in `grants_m4_test.go` asserting the indexes exist
- Record: the per-query timings for Task 14 (item 47)

- [ ] **Step 1: Measure.**
  1. In a **separate** migrated database (a second `postgres:18` container, not the shared test DB, whose tests count every snapshot), run `cmd/seed` with `SEED_HISTORY_WEEKS=8`. Drop it before Step 3.
  2. For each of the six queries (`OccupancyBuckets` at each unit, `HeatmapCells`, `ZeroAvailableAt`, `ReservationCohortByDay`, `RevenueGross`, `RevenueRefunds`), run `EXPLAIN (ANALYZE, BUFFERS)` five times over the default range and over 366 days.
  3. Note the median execution time and any `Seq Scan` on `payments` or `reservations`.
- [ ] **Step 2: Decide by A22.**
  - If an index is needed: write `00014_analytics_indexes.sql` (`-- +goose Up` only, `create index if not exists`, only the named candidates that the measurements justify), apply it, and re-measure.
  - If none is needed: no file. Write "no index needed" with the numbers.
- [ ] **Step 3: Backend full suite.** `gox go vet ./...` and `gox go test -race ./...` → PASS. Known flakes (item 46.5) are rerun once and reported if they recur.
- [ ] **Step 4: Commit** (only with a migration) `git commit -m "perf(server): index the analytics reads on the seeded history"`

---

## Task 10: Web — the BFF CSV passthrough, the allow-list and the API client

M4-8, design §9.2, A15, A16. **Review with `review-risk`.** About 300 lines.

**Files:**
- Modify: `apps/web/src/lib/admin-bff/{allowlist.ts,allowlist.test.ts,handler.ts,handler.test.ts}`, `apps/web/src/features/admin/{api.ts,api.test.ts,keys.ts}`

**Interfaces:**
- `AdminEntry` and `AdminRoute` gain `csv?: true`.
- New entries:
  - `GET analytics/{occupancy,heatmap,reservations,revenue}` with query `{from: LOCAL_DATE, to: LOCAL_DATE}`;
  - `GET analytics/peaks` with `{from, to, n: /^([1-9]|1[0-9]|20)$/}`;
  - the same five paths with `.csv` and `csv: true`.
- `handleAdminBff`: for a `csv` route it sends `Accept: text/csv`, reads `await upstream.arrayBuffer()`, and answers with the bytes, `Content-Type`, `Content-Disposition` (when present) and `Cache-Control: no-store`. Error statuses go through `passthrough` unchanged.
- `api.ts`:
  - `getOccupancy(r: ReportRange)`, `getHeatmap(r)`, `getPeaks(r, n?)`, `getReservationMetrics(r)`, `getRevenue(r)`, each parsed with its Task 2 schema;
  - `downloadAnalyticsCsv(table: AnalyticsTable, r: ReportRange, n?: number): Promise<{ blob: Blob; filename: string }>`. It throws `ApiError` for a non-CSV answer (A16). The fallback name is `mypark-<table>-<from>-<to>.csv`.
- `adminKeys.analytics(table, from, to, n?)`.

- [ ] **Step 1: Write the failing tests**

```ts
test('each analytics route reaches Go with the bearer and only from/to (and n on peaks)') // unknown params dropped
test('from=2026-1-1 → 422 field from pattern without an upstream call; n=21 → field n')
test('csv passes through with the BOM and the filename')   // upstream bytes EF BB BF …; answer bytes identical; Content-Disposition and text/csv kept; no-store
test('csv error answers stay JSON envelopes')               // upstream 429 JSON → 429 with Retry-After
test('POST analytics/heatmap.csv and analytics/heatmap.xlsx are 404 without upstream')
test('downloadAnalyticsCsv returns the blob and the server filename; a 422 throws ApiError analytics.range_invalid')
test('the proxy matcher covers /api/admin/v1/analytics/heatmap.csv')   // the dotted path still gets the session refresh (proxy.ts config.matcher)
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/lib/admin-bff src/features/admin/api` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command and `npm run typecheck -w apps/web` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): allow the analytics routes and pass csv downloads through the admin bff"`

---

## Task 11: Web — Reportes page, range picker, history chart and the nav

Design §9.4, A3, A4, A23, A24, U3, Review Focus 2 and 5. About 400 lines.

**Files:**
- Create: `app/[locale]/(admin)/admin/reports/page.tsx`, `features/admin/reports/{ReportsPage.tsx,range.ts,range.test.ts,RangePicker.tsx,HistorySection.tsx,reports.test.tsx}`, `components/admin/{HistoryChart.tsx,HistoryChart.test.tsx}`
- Modify: `components/shell/{nav-items.ts,nav-items.test.ts,NavIcon.tsx}`, `i18n/messages/{en,es-DO}.json` (`admin.reports.*`, `common.nav.reports`)

**Interfaces:**
- `range.ts`:
  - `type ReportPreset = 'today' | '7d' | '8w' | 'custom'`;
  - `type ReportRange = { preset: ReportPreset; from: string; to: string }`;
  - `lotToday(now: Date): string` (America/Santo_Domingo);
  - `presetRange(preset: Exclude<ReportPreset, 'custom'>, today: string): ReportRange`;
  - `rangeFromSearchParams(params: URLSearchParams, today: string): ReportRange` (an invalid URL falls back to `8w`);
  - `validateCustom(from: string, to: string, today: string): 'order' | 'too_long' | 'future' | null`.
- `RangePicker`: a segmented control (Hoy / 7 días / 8 semanas / Personalizado). Custom shows two `type="date"` inputs and "Aplicar". The choice writes the URL with `router.replace`.
- **Page order** (U3): header and range picker; the history chart; the heatmap (Task 12); peaks and "veces lleno" (Task 12); the reservation and revenue cards (Task 13). Layout: one column below 1024 px; two columns for heatmap/peaks and the cards at ≥ 1280 px.
- `HistoryChart({ history: OccupancyHistory; view: 'chart' | 'table' })`:
  - Recharts area of `occupied_avg` plus a dashed `effective_capacity_avg` line, in the `OccupancyChart` style and tokens;
  - x labels `formatClock` for `5m`, day + hour for `1h`, `formatDayMonth` for `1d`;
  - a `null` row inserted where the next `bucket_start` is more than one bucket after the previous one (`connectNulls={false}`);
  - the table lists every bucket with `occupancy_pct` or "—".
- `HistorySection`: react-query (A24), chart/table toggle, loading/empty/error states, and a `CsvButton` slot (Task 13).
- Nav: `NavKey` gains `'reports'` and `NavHref` gains `'/admin/reports'`. The icon is a bar-chart glyph in `NavIcon`.

- [ ] **Step 1: Write the failing tests**

```ts
test('presetRange: 8w on 2026-11-26 → 2026-10-02..2026-11-26; 7d → 2026-11-20; today → 2026-11-26 both')
test('lotToday at 2026-11-27T03:30Z is 2026-11-26')
test('validateCustom: 2026-11-24..2026-11-23 → order; 2025-11-25..2026-11-26 → too_long; ..2026-11-27 → future')
test('the page defaults to 8 semanas and requests from=2026-10-02&to=2026-11-26')
test('choosing 7 días updates the URL and refetches; custom applies only on Aplicar')
test('custom range errors show inline without a request')
test('history chart breaks the line at a missing bucket')      // occupancyHistoryFixture → a null row between points 2 and 3
test('history table fallback lists every bucket with — for a null percentage')
test('admin nav shows Reportes after Usuarios and before Configuración; currentHref marks it')
test('report sections stack below 1024 px and use two columns at 1280 px')     // class assertions (P12)
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/reports src/components/admin/HistoryChart src/components/shell` → FAIL.
- [ ] **Step 3: Implement.** Load the `dataviz` skill first.
- [ ] **Step 4: Run** the step-2 command and `npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the reports page with the range picker and occupancy history"`

---

## Task 12: Web — the heatmap and the peaks

Design §9.4, M4-27, A5, A6, U1, Review Focus 5. About 350 lines.

**Files:**
- Create: `components/admin/{Heatmap.tsx,Heatmap.test.tsx}`, `features/admin/reports/{HeatmapSection.tsx,PeaksSection.tsx}`
- Modify: `features/admin/reports/{ReportsPage.tsx,reports.test.tsx}`, `i18n/messages/{en,es-DO}.json`

**Interfaces:**
- `heatmapBin(pct: number | null): 0 | 1 | 2 | 3 | 4 | null`: `[0,20) → 0`, `[20,40) → 1`, `[40,60) → 2`, `[60,80) → 3`, `[80,100] → 4`; null → null.
- `Heatmap({ cells: HeatmapCell[]; view: 'chart' | 'table' })`:
  - The chart is an SVG with `viewBox` 7 rows (Lun..Dom) × 24 columns at `width="100%"`, so it never scrolls horizontally at 360 px.
  - Hour labels are every 3 h below 640 px and every hour at ≥ 1280 px. Each cell has a `<title>` with "Lun 10:00 · 88,4 % · 96 muestras".
  - Fill and text follow U1. A null cell uses the no-data style.
  - The legend lists the five bins and "Sin datos".
  - The table view is 7 rows × 24 columns with `scope` headers, inside its own `overflow-x-auto` region (allowed: the page itself does not scroll).
- `PeaksSection`: a table with rank, weekday + hour range ("Mar 10:00–11:00") and percentage. Beside it a `KpiCard` "Veces lleno: N" with the help text "Cada vez que el parqueo llegó a 0 espacios libres".

- [ ] **Step 1: Write the failing tests**

```ts
test('heatmapBin: 0 → 0; 19.9 → 0; 20 → 1; 59.9 → 2; 80 → 4; 100 → 4; null → null')
test('heatmap renders 168 cells with a title each, from heatmapFixture')
test('null cells render as no data')                       // weekday 7, hour 3 → "Sin datos" style and — in the table
test('the cell text color switches to the contrast color on bins 3 and 4')
test('heatmap table fallback has 7 rows and 24 columns with row and column headers')
test('renders the heatmap and peaks from the seeded fixture') // peaksFixture: 5 rows in rank order, Veces lleno 9 (U6)
test('peaks empty state when cells is empty and times_full 0')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/components/admin/Heatmap src/features/admin/reports` → FAIL.
- [ ] **Step 3: Implement.** Check that `--color-ink` and `--color-brand-primary-contrast` reach 4.5:1 on each bin they are used on (the dataviz validator, or a quick computation of the `color-mix` result). Record the five ratios in the commit body.
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the occupancy heatmap and peak periods"`

---

## Task 13: Web — reservation and revenue cards, CSV buttons, and the client full suite

M4-24, M4-25, FR-ANALYTICS-5..7, A16, U2. About 350 lines.

**Files:**
- Create: `features/admin/reports/{MetricsSection.tsx,CsvButton.tsx,download.ts}`
- Modify: `features/admin/reports/{ReportsPage.tsx,HistorySection.tsx,HeatmapSection.tsx,PeaksSection.tsx,reports.test.tsx}`, `i18n/messages/{en,es-DO}.json`

**Interfaces:**
- **Reservation cards:** creadas, confirmadas, canceladas con reembolso, canceladas sin reembolso, tasa de no-show (`45,0 %`, or "—" when null), and ingresos por tarifas with the U2 subtitle "De las reservas creadas en el período". Plus a per-day table (collapsed by default).
- **Revenue cards:**
  - the three A9 lines (Tarifas de reserva, Estadías con ticket, Estadías con reserva), each with bruto, reembolsos and neto;
  - a total;
  - the U2 subtitle "Cobrado en el período";
  - a negative net shown as `-RD$150.00` in `--color-danger`.
- `saveBlob(blob: Blob, filename: string): void` in `download.ts` (object URL → anchor click → revoke).
- `CsvButton({ table: AnalyticsTable; range: ReportRange; n?: number })`:
  - a button "Descargar CSV" with `aria-describedby` naming the table;
  - disabled while downloading;
  - errors inline: `errors.<code>`, and for 429 the Retry-After seconds;
  - it never writes the CSV into the query cache.
- One CSV button per table: history, heatmap, peaks, reservations (the daily rows) and revenue.

- [ ] **Step 1: Write the failing tests**

```ts
test('reservation cards show the fixture totals and — for a null no-show rate')
test('revenue cards show three lines and a negative net in the danger color')
test('CSV button downloads with the server filename')      // stub fetch → text/csv blob; saveBlob called with mypark-revenue-2026-10-02-2026-11-26.csv
test('CSV button shows a 429 with the retry seconds and stays usable')
test('CSV button is disabled while a download is in flight')
test('each section shows its own error without hiding the others')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/reports` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command → PASS. Then the **client full suite**: `npm run check:react && npm run check:i18n && npm run check:layout && npm run check:tokens && npm run test:scripts`, `npm run typecheck -w packages/contracts && npm run typecheck -w apps/web && npm run typecheck -w apps/mobile`, `npm run lint -w apps/web`, and `npm test -w packages/contracts && npm test -w apps/web && npm test -w apps/mobile` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the reservation and revenue cards with csv downloads"`

---

## Task 14: Docs

Design §11 docs row. About 220 lines.

**Files:**
- Modify:
  - `docs/spec.md`:
    - §8 M4: tick "The heatmap and peak periods render from seeded history" if U6 is approved, citing `TestAdminAnalytics_SeededHistory` with its file and line;
    - update the slice line;
    - add §10.2 item 47.
  - `docs/architecture.md`:
    - §4.4: the analytics endpoints and CSV twins;
    - §10: the history seed (not a job) and `SEED_HISTORY_WEEKS`;
    - §11: `occupancy_snapshots` gets seeded rows, plus the 00014 indexes if Task 9 added them;
    - §13: the heatmap bins (U1) and the CSV download path through the BFF.
  - `CLAUDE.md`: the "Where we are" M4 row.
  - `docs/m4-demo-script.md`: add the "Analytics" section.

**Content:**
- **Item 47** "M4 slice 3 (Analytics)":
  - A1–A24, one sentence each;
  - the U answers, or "pending";
  - the contract additions for approval (U7);
  - the Task 9 measurements and the index outcome.
  - Known limits:
    - historic rows reference a version whose `effective_from` is later (A18);
    - an outage during a full spell may count it twice (A6);
    - seeding queues one `reservation_changed` NOTIFY per seeded reservation at commit, which a connected admin stream receives;
    - synthetic drivers are listed in Usuarios.
- **Demo "Analytics"** (marked "written, not yet run"):
  1. `SEED_HISTORY_WEEKS=8` on a fresh compose.
  2. Open Reportes on 8 semanas: the weekday 10–14 h band and the weekends.
  3. Read the top peaks and "Veces lleno".
  4. Switch to Hoy (5-minute points) and 7 días (hourly).
  5. Read the reservation and revenue cards.
  6. Download each CSV and open the revenue one in Excel: accents, the formatted DOP column, and a negative net on a refund-only day.
  7. Check the audit row (slice 4's page, or SQL).
- **Checklist:** NVDA on the heatmap table and the CSV buttons, 360 px and 1280 px, 200% zoom, Excel and LibreOffice opening the CSVs.

- [ ] **Step 1:** Write the docs, using the `cognitive-doc-design` skill.
- [ ] **Step 2: Commit** `git commit -m "docs: record the m4 analytics slice decisions and demo script"`

---

## Task 15: Pending markers gone, the coverage gate, and the CI-equivalent run

A1, design §14 contract row, NFR-TEST-1. About 40 lines.

**Files:** modify `cmd/api/openapi_test.go` (delete `inProgressSlice` and `TestOpenAPI_InProgressSliceOnly`) and `scripts/covergate.sh`. The gate gains `internal/features/analytics/{range,csv,runs}.go` and `internal/features/analytics/seedhistory/{curve,generate}.go`; update its header comment too.

- [ ] **Step 1:** `grep -n "x-mypark-pending: m4-analytics" apps/server/api/openapi.yaml` → no output. Delete the skip, then `gox go test ./cmd/api/ -run OpenAPI` → PASS, including `TestOpenAPI_NoPendingOperations`.
- [ ] **Step 2: Go checks.** All of these pass:
  - `gox go vet ./...` and `gox go test -race ./...`;
  - `gox go tool sqlc diff -f internal/infrastructure/database/sqlc.yaml`;
  - `gox go run golang.org/x/vuln/cmd/govulncheck@latest ./...`;
  - golangci-lint v2.15.0 (the CLAUDE.md command);
  - the coverage gate (statement coverage ≥ 90%).
- [ ] **Step 3: JS checks.** Every command in CLAUDE.md "Checks (CI-equivalent)" passes, including `npm run build -w apps/web`, `(cd apps/mobile && npx expo install --check)` and `npm audit --omit=dev --audit-level=high`.
- [ ] **Step 4: Commit** `git commit -m "test(server): drop the m4 analytics pending allowance and extend the coverage gate"`
- [ ] **Step 5: Stop.** Report to the user and ask about merge and push; both need their explicit OK. Deploy order stays worker before API. If 00014 exists, migrate before the API.

---

## Task dependencies

```
1 → 2 → 3 → 6 → 7 → 8 → 9
3 → 4 → 5 → 8 (the seeded-history test), 5 → 9 (the measurement seed)
2 → 10 (needs 8 for a live check, not for tests) → 11 → 12 → 13
all → 14 → 15
```

## Self-review notes

- **Spec coverage.**
  - FR-ANALYTICS-1: already built by the slice-1 snapshot job; nothing to do.
  - FR-ANALYTICS-2: Tasks 6, 11. FR-ANALYTICS-3: Tasks 6, 12. FR-ANALYTICS-4: Tasks 3, 6, 12. FR-ANALYTICS-5: Tasks 7, 13. FR-ANALYTICS-6: Tasks 7, 13. FR-ANALYTICS-7: Tasks 3, 8, 10, 13. FR-ANALYTICS-8: Tasks 4, 5.
  - M4-22 exists. M4-23 to Tasks 3 and 6, M4-24 to Task 7, M4-25 to Tasks 3, 8 and 10, M4-26 to Tasks 4 and 5, M4-27 to Tasks 11 and 12, M4-34 to Task 8.
  - Design §5.2 slice 3 → Task 9. §12 → Tasks 4 and 5. §13 CSV and the rate limit → Tasks 8 and 10. The §14 slice-3 rows (bucketing, CSV writer, seed determinism, chart table fallbacks, CSV button) → Tasks 3, 4, 6, 11, 12 and 13. R2 → Task 9. The §11 "done when" row → `TestAdminAnalytics_SeededHistory` and the web seeded-fixture test.
- **Types.**
  - `Range` and `ParseRange` (Task 3) are used by Tasks 6–8.
  - `CountFullRuns` (Task 3) is used by Tasks 4 and 6.
  - `seedhistory.Generate`/`Seed` (Tasks 4, 5) are used by Tasks 8 and 9.
  - `Service` and its `load…` helpers (Tasks 6, 7) are used by `Export` (Task 8).
  - `ReportRange`, `AnalyticsTable` and `downloadAnalyticsCsv` (Tasks 10, 11) are used by Tasks 12 and 13.
- **Proportion.** The plan holds signatures, test names with values, the pinned CSV and copy, and the A-rows. SQL bodies, the generator's algorithm beyond its invariants, markup and most copy are left to the builder (design §16).
