# M5 Slice 2: Analytics Filters Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every Reportes item its own optional filters, applied on the server, on branch `feat/m5-analytics-filters`. Each item's CSV carries exactly the filters of its view, and the screen shows every column its CSV has. With no filter, every answer is today's. The client asked for this at the last review: "there should be more optional filters for each item being measured and downloaded, since for some items only a download option is visible—which implies downloading everything". The branch has one merge at the end, and the user decides when to merge and push.

**Architecture:**
- **Server (approach A, chosen by the user).** The handler parses one `Filters` value per request after the range. The view and its `.csv` twin call the same loader with it, so they cannot drift. The filters become SQL predicates, in the lot time zone, on the queries that exist today. A new grouping becomes a `date_trunc(@unit, …)` (D4, D7, D9).
- **Compatibility.** The M4 responses are `z.strictObject`, and the revenue `lines` array is `.length(3)`. So an extra key breaks the deployed web. New response keys appear **only when a new parameter asks for them**, so a request without filters gets the M4 shape exactly (D1).
- **Audit.** The `analytics.exported` row gains `after.filters` in the same transaction. The file name gains a short suffix when filters are set (D10, D11).
- **Web.** Each item's filters live in the URL under an item prefix. One function builds the query for both the view and its CSV button. The URL write is debounced, and the query key holds only that item's filters, so a change refetches only that item (D13, D14).

**Tech Stack:**
- Server: Go 1.27, pgx/v5, sqlc, PostgreSQL 18.
- Web: Next.js 16.4, React 19.3, next-intl 4, TanStack Query, vitest 5.
- Contracts: zod 4.6.7 and openapi-typescript (`npm run gen:contracts`).
- No new dependency and no migration.

**Spec:** `docs/superpowers/specs/2026-12-02-m5-hardening-demo-design.md`, cited as "design §N". Slice 2 is the design §5 "Slice 2 — Analytics filters" table and its "Shared semantics". §2 (anti-goal: "A CSV that holds data the screen does not show"), §3 (constraints), §6 and §7 also apply.
- **Also binding:**
  - `CLAUDE.md` (rules, checks, Windows notes);
  - `docs/spec.md` §10.2 item 47 (A1–A24, U1–U7: the range rules A2, the resolutions A3, the ratios A4, the heatmap and peaks A5 and A6, the reservation cohort A7, the revenue lines A8, A9 and U2, the CSV A10 and A11, the audit A12, and the rate limit A13);
  - the M4 design `docs/superpowers/specs/2026-11-24-m4-admin-analytics-tariffs-design.md` §6.3.
- **Format model:** `docs/superpowers/plans/2026-12-02-m5-demo-ready-base.md`.
- **Precondition:** local `main` at `f3923a2` (slice 1 merged). The executor creates `feat/m5-analytics-filters` from it.

## Open questions for the user

One question, with a recommendation. Everything else is decided below.

- **Q1. Reservation status columns — answered A by the user (2026-12-02): add the four counters.** Today the reservations table and CSV count `created`, `confirmed` (ever confirmed), `cancelled_with_refund`, `cancelled_without_refund`, `completed` and `expired_no_show`. Three of the seven statuses have no column: `pending_payment`, `checked_in` and `expired_unpaid`. Neither does `confirmed` as a current status (confirmed, not arrived yet).
  - **Recommended (A):** add four counters: `pending_payment`, `awaiting_arrival` (status `confirmed`), `checked_in` and `expired_unpaid`. Then every status has a column, and "statuses that are filtered out show 0" (design §5) holds literally. A filter on `expired_unpaid` shows its count in its own column. The CSV header changes once in this slice and is then stable (D8).
  - **B:** keep today's columns. A filter on one of the four statuses then shows only `created`, with every other status column at 0. Task 4 drops the four counters, and Task 9 drops their columns.
  - The plan is written for A. B is a strict subset of it.

**Human actions** (not tasks):
- After the merge, deploy the API, then the web (D19). No worker, simulator or APK change is needed.
- Run the analytics step of `docs/final-demo-script.md` (step 3b) during the next rehearsal.

## Plan decisions (gaps resolved while planning)

| # | Decision | Why |
|---|---|---|
| D1 | **Compatibility: a new key appears only when a new parameter asks for it.**<br>- With no new parameter, every JSON response has exactly the M4 keys.<br>- A grouped shape appears only with reservations `group` (any value), or with revenue `group` = `day`, `week` or `month`.<br>- `granularity: "1w"` appears only with `bucket=1w`.<br>- The filters themselves (`weekdays`, `status`, `source`, …) change values, never keys.<br>An old web never sends a new parameter, so it keeps parsing. Pinned by Task 6 `TestAdminAnalytics_DefaultsKeepTheM4Shape` and Task 1 `the M4 fixtures still parse with the unchanged default schemas` | Design §5 says the additions are "additive, so an old web still parses them". The M4 schemas are `z.strictObject`, and revenue `lines` is `.length(3)`. So a plain additive field would break the deployed web (the slice 5 backlog item "non-strict zod" confirms responses are strict today) |
| D2 | **List parameters** (`weekdays`, `status`, `refund_reason`, `source`, `method`) are one comma-separated value, never repeated keys.<br>- An empty value (`weekdays=`) is absent.<br>- Duplicates are dropped and the list is sorted (weekdays numerically, the rest in their contract order).<br>- A full set normalizes to "no filter": 7 weekdays, 7 statuses, 3 sources or 2 methods. `hour_from=0` and `hour_to=24` normalize to the defaults.<br>- `refund_reason` never normalizes: its full set still drops reservations that have no reason, so it is not "no filter" | One query string shape that the BFF allow-list can check with one regex per key. The suffix and the audit `filters` must show a filter only when one really narrows the result |
| D3 | **Validation**, all `422 validation.failed` with `details.fields[0]`, through `keyset.FieldError`:<br>- An unknown list item or enum value, or an empty item (`1,,2`): rule `oneof`, with the allowed values space-separated as `param` (as in `devices/admin.go`). This covers `bucket`, `weekdays`, `status`, `refund_reason`, `group`, `source` and `method`.<br>- `hour_from` / `hour_to` not an integer: rule `integer`.<br>- `hour_from` outside 0..23: rule `min` 0 or `max` 23. `hour_to` outside 1..24: rule `min` 1 or `max` 24.<br>- `hour_from >= hour_to`: field `hour_to`, rule `after`, param `hour_from`. This is the `to`/`after`/`from` precedent of `gate/admin_http.go:96`.<br>- Peaks `n`: unchanged (`ParsePeaksN`).<br>**Order:** the range (`ParseRange`) first. Then, for the parameters the table accepts, in this order: `n`, `bucket`, `weekdays`, `hour_from`, `hour_to`, hour order, `status`, `refund_reason`, `group`, `source`, `method`. Last, `bucket_too_fine` (D4). A parameter the table does not accept is ignored, as today. `VALIDATION_RULES` does not change | Design "Shared semantics": an unknown value or an inverted hour range answers 422 with the rule name. Every rule name is already known to the clients |
| D4 | **`bucket`** (occupancy only): `5m`, `1h`, `1d` or `1w`. Absent means today's automatic choice (`ResolutionFor`, A3).<br>- An explicit bucket finer than the range allows is `422 analytics.range_invalid` with `details.reason = "bucket_too_fine"`. The limits are `5m` up to 7 days, `1h` up to 92 days, and `1d`/`1w` for any range. The automatic choice never breaks them.<br>- `1w` uses `date_trunc('week', …)` in the lot time zone, so a bucket starts on a Monday at 00:00. The first bucket's `bucket_start` can fall before `from`, but its samples come only from the range.<br>- `unitFor(Gran1w) = "week"` | Design "Shared semantics" and §7 (no 100,000-row answer) |
| D5 | **Weekday and hour predicates** apply to the snapshot's `captured_at at time zone @tz`, with ISO `isodow` and `hour`, half-open `[hour_from, hour_to)`:<br>`and (coalesce(cardinality(@weekdays::int[]), 0) = 0 or extract(isodow from captured_at at time zone @tz::text)::int = any(@weekdays::int[]))`<br>`and extract(hour from captured_at at time zone @tz::text)::int >= @hour_from::int and extract(hour …)::int < @hour_to::int`<br>**Use `coalesce(cardinality(…), 0)`.** pgx encodes a nil slice as NULL, and `cardinality(NULL) = 0` is not true, so a bare check would drop every row.<br>Where they apply:<br>- `OccupancyBuckets`, `HeatmapCells` and `ZeroAvailableAt` (which gains `@tz`).<br>- On the heatmap, a cell outside the filter has `occupancy_pct` null and `samples` 0, as a cell without data does today. The CSV keeps all 168 rows.<br>- Peaks takes `weekdays` only. It ignores the hour parameters, as the design table lists | Design §5 table and "Shared semantics" |
| D6 | **Peaks:**<br>- `n` stays 1..20 on the server, default 5. The screen offers 5, 10 and 20, and both the view and the CSV send it.<br>- The peaks CSV gains a last column `times_full`, holding the same value on every row.<br>- With zero ranked cells, the CSV has one row whose first five cells are empty and whose `times_full` holds the count. The figure is never lost | Design §5 table and §6 (where "times full" goes is the builder's call). A trailing summary row would break the rectangular table that spreadsheets expect |
| D7 | **Reservations:**<br>- `status` filters `reservations.status`. `refund_reason` filters `reservations.refund_reason`, which has 5 values, `none_after_arrival` among them; `refunds.reason` has only 4. Both filters must match (AND). With `refund_reason` set, reservations whose reason is NULL drop out.<br>- `confirmed` keeps its M4 meaning, "ever confirmed" (`confirmed_at is not null`). So `status=completed` still shows `confirmed` > 0.<br>- `group` is `day`, `week` or `month`. Every period of the range appears, with zeros when empty. `period_start` is `date_trunc(unit, created_at local)` clipped up to `from`, and `period_end` is the period's last day clipped down to `to`. So the first and last week or month can be partial, and their dates say so.<br>- The totals and `no_show_rate` are computed from the filtered rows (design).<br>- The query becomes `ReservationCohort` with `@unit`, `@statuses` and `@refund_reasons`, plus the four Q1 counters. The legacy path calls it with `unit = 'day'` | Design §5 table. Clipping keeps every row inside the range the admin picked |
| D8 | **Reservations shapes.**<br>- **JSON without `group`:** today's `ReservationMetrics` (`days`, M4 counters only), with `status` and `refund_reason` applied.<br>- **JSON with `group`:** `ReservationPeriods` `{from, to, group, totals, periods[]}`. `totals` and each period carry the M4 counters plus `pending_payment`, `awaiting_arrival`, `checked_in` and `expired_unpaid` (Q1 A). Each period adds `period_start` and `period_end`.<br>- **CSV (always):** `period_start,period_end,created,confirmed,pending_payment,awaiting_arrival,checked_in,completed,cancelled_with_refund,cancelled_without_refund,expired_unpaid,expired_no_show,fee_revenue_cents,fee_revenue_dop`. Without `group` it is per day. The header is the same whatever the filters, and a filtered-out status shows 0 | Design §7 (a stable column set). The header changes once, here, and goes into spec item 54 as a CSV contract change |
| D9 | **Revenue:**<br>- **`source`** is computed in SQL from the payment and its stay:<br>&nbsp;&nbsp;`case when p.kind = 'reservation_fee' or s.credential_kind = 'reservation' then 'reservation' when s.credential_kind = 'ticket' and s.issued_channel = 'desk' then 'desk_ticket' when s.credential_kind = 'ticket' then 'ticket' end`.<br>&nbsp;&nbsp;So `reservation` selects both the fee line and the reservation-stay line. `ticket` (device-issued) and `desk_ticket` (the staff desk) both feed the `parking_fee/ticket` line. Employee-card stays give NULL and stay excluded, as does `lineIndex`.<br>- **`method`** (`gateway_sim`, `cash`) filters `p.method` in both `RevenueGross` and `RevenueRefunds`. A refund follows the method of the payment it returns. Free exits (`none`, 0 cents) stay excluded.<br>- **The three lines are fixed.** A filtered-out line shows 0 and keeps its place, so `lines` stays `.length(3)`.<br>- **`group`** is `none`, `day`, `week` or `month`. `none` (or absent) gives today's `RevenueSummary`. Any other value adds `group` and `periods[]`, where each period is `{period_start, period_end, lines[3], total_net_cents}`, clipped as in D7. Gross is grouped by `succeeded_at` and refunds by the refund's `succeeded_at`, both local (cash basis, U2).<br>- **CSV (always):** `period_start,period_end,kind,credential_kind,payments,gross_cents,refunds_cents,net_cents,net_dop`, three rows per period. Without a group there is one period, which is the range | Design §5 table. Keeping the lines stable avoids a fourth line, which would break the old web (D1) |
| D10 | **What counts as a filter.** A parameter counts only when it changes the rows or the data compared with a request without it: `weekdays`, the hours, `status`, `refund_reason`, `source`, `method`, an explicit `bucket`, reservations `group` `week`/`month`, revenue `group` `day`/`week`/`month`, and peaks `n` other than 5. Reservations `group=day` does **not** count: it is the legacy per-day CSV, and the new web always sends it (D13). `Narrowed`, `Audit` and `FileStem` all use this one rule.<br>**Audit:** `after.filters` is an object holding only the parameters that count, normalized (D2): `weekdays` as `[1,3]`, `hour_from` and `hour_to` as numbers, the lists as string arrays, and `bucket` and `group` as strings. For peaks it always holds `n`. With no filter it is `{}`. `table`, `from`, `to` and `rows` are unchanged. The row is still written in the read's transaction | Design "Shared semantics" |
| D11 | **File name:** `mypark-<table>-<from>-<to>.csv` as today. When any parameter counts (D10), the name becomes `mypark-<table>-<from>-<to>-f<8 hex>.csv`. The hex is the first 8 of `sha256(Filters.Canonical(t))`, and `Canonical(t)` is the normalized query string of the counting parameters, with sorted keys. The audit row's `filters` maps a file back to its filters. The name uses only `[a-z0-9-]` and stays below the web's 200-character `FILENAME` limit | Design §6 (the builder picks the format). Readable values would make names unbounded |
| D12 | **Go shape:**<br>- `type Filters struct` with `ParseFilters(t Table, q url.Values, r Range) (Filters, error)`.<br>- `Filters.Granularity(r Range) Granularity`, `Filters.Narrowed(t Table) bool`, `Filters.Canonical(t Table) string`, `Filters.Audit(t Table) map[string]any`, and `Filters.FileStem(t Table, r Range) string`.<br>- Every `Service` read takes `(ctx, p, r Range, f Filters)`. `n` moves into `Filters.N`.<br>- The reservation and revenue loaders always build the grouped value, which has `Legacy()` for the no-group view. `Export(ctx, p, t, r, f)` | One parsed value per request. The view and the CSV share the loaders (approach A) |
| D13 | **Web URL.** The global range keeps `range`/`from`/`to`. The item parameters are `occ_bucket`, `occ_weekdays`, `occ_hour_from`, `occ_hour_to`, `hm_weekdays`, `hm_hour_from`, `hm_hour_to`, `pk_n`, `pk_weekdays`, `res_status`, `res_refund_reason`, `res_group`, `rev_source`, `rev_method` and `rev_group`. The values have the API format.<br>- An invalid URL value falls back to its default without a request, as the range does today.<br>- A bucket too fine for the current range falls back to automatic.<br>- `RangePicker` keeps every item parameter when it writes the range (today it drops them).<br>- Reservations always send `group`, default `day`, so the screen gets the full column set. The other items omit defaults | Design "Web: each item's filters live in the URL, prefixed per item". The back button and a shared link restore them |
| D14 | **Web fetching:**<br>- `analyticsSearch(table, range, filters): string` (in `features/admin/reports/filters.ts`) is the only query builder. The view API calls and `downloadAnalyticsCsv` both use it, so the CSV always carries the view's filters.<br>- `adminKeys.analytics(table, range, search)` keys each item by its own search.<br>- The controls update a local draft at once (chips pressed, select shown). The URL is written **400 ms after the last change**, so a burst of toggles is one request.<br>- When the timer fires, the write merges into the **latest** URL (`new URLSearchParams(window.location.search)`), never into params captured when the change was scheduled. So two items changed within 400 ms, or an item change followed by a range change, never erase each other.<br>- Each hour select commits on change, with options that cannot form an inverted range disabled.<br>- `REPORT_QUERY` (5-minute `staleTime`) is unchanged, so toggling back to a seen filter set costs no request | Design: "changing an item's filters refetches only that item". The 30/min shared `analytics_read_user` budget (A13) stays, and a page load already spends 5 of it |
| D15 | **Every CSV column on screen:**<br>- the history table gains "Disponibles (promedio)" and "Muestras";<br>- each heatmap table cell shows its sample count under the percent;<br>- the peaks table gains "Muestras", and "Veces lleno" stays as its card;<br>- the reservations table is always visible (no collapse), with one row per period and every D8 column;<br>- revenue with a group shows a period table with one row per period and line (payments, gross, refunds, net). Without a group, today's cards already show every column | Design §2 anti-goal and the §5 rule |
| D16 | **Copy.** New keys go only under `admin.reports.filters.*` and `admin.reports.*`, which are web-only (`admin` is not in `SHARED_NAMESPACES`). Existing labels are reused for the values: statuses from `reservations.status.*`, which is read-only here so the shared parity does not change, and refund reasons from `admin.reservations.refunds.reason.*`. The method labels are new (`receipts.method` has `card`, not `gateway_sim`). The exact es-DO and English strings are in Global Constraints | `CLAUDE.md` (i18n only, es-DO is the source, shared parity) |
| D17 | **Rate limit:** `AnalyticsReadUser` (30/min per admin, shared by the 10 routes, fail-open) is unchanged. No new rule | Design §4 A and §3 |
| D18 | **No index and no migration.** The predicates ride on today's `(lot_id, captured_at)` and `(lot_id, created_at)` scans. Task 6 re-times `TestAdminAnalytics_SeededHistory` with every filter on a 366-day range, and records the time in item 54 | The 366-day range limit already bounds the scans (A2) |
| D19 | **Deploy:** the API MUST be live before the web. With D1 an old web keeps working against the new API, but a new web against the old API does not: the M4 handler ignores unknown parameters, so Reservas always fails (the new web always sends `group=day` and the strict `reservationPeriodsSchema` rejects the M4 shape), Revenue fails the same way when a group is set, and every other section silently ignores its filters (chips look active, the view and CSV hold everything, no file name suffix). Rollback: roll the web back before the API. No worker, simulator or APK change | `docs/architecture.md` §15 |

## Global Constraints

- **Skills.**
  - Go: `golang-patterns`, `golang-pro`, `C:\Users\benja\.claude\skills\go-testing\SKILL.md`.
  - SQL: `supabase-postgres-best-practices`.
  - Web: `react-best-practices`, `next-best-practices`, `accessibility`, `zod`.
  - Every task: `superpowers:test-driven-development`. The repo docs win over any skill.
- **Go.**
  - Go 1.27, module `github.com/XYZLZ/MyPark/apps/server`, modern idioms. No new module.
  - Business time comes from the injected `clock.Clock`, never SQL `now()`.
  - Commands run from `apps/server` through `gox`, with the test DB on `host.docker.internal:55432`:
    ```bash
    gox() { MSYS_NO_PATHCONV=1 docker run --rm -v "$(cd ../.. && pwd -W)":/repo -w /repo/apps/server \
      -v mypark-gomod:/go/pkg/mod -v mypark-gocache:/root/.cache/go-build \
      -e TEST_DATABASE_URL='postgres://postgres:test@host.docker.internal:55432/postgres?sslmode=disable' \
      golang:1.27 "$@"; }
    ```
  - sqlc: `gox go tool sqlc generate -f internal/infrastructure/database/sqlc.yaml`.
- **Contract first** (Task 1). Edit `apps/server/api/openapi.yaml` and `packages/contracts/src/m4/analytics.ts`, run `npm run gen:contracts`, and commit `packages/contracts/src/openapi.d.ts`. The operations already exist and are served, so **no `x-mypark-pending`**: `TestOpenAPI_PendingOperationsAreNotServed` would fail on a served operation carrying it. Every addition goes into spec §10.2 item 54 for the second developer's approval (design §3).
- **Allowed values** (one source per side; Task 2 tests that the Go values equal the OpenAPI enums):
  - `bucket`: `5m 1h 1d 1w`. `BUCKET_MAX_DAYS`: `5m` 7, `1h` 92.
  - `weekdays`: `1..7`. `hour_from`: `0..23`. `hour_to`: `1..24`.
  - `status`: `pending_payment confirmed checked_in completed cancelled expired_unpaid expired_no_show`.
  - `refund_reason`: `cancelled_before_arrival none_after_arrival facility_unavailable facility_closed admin_override`.
  - reservations `group`: `day week month`. Revenue `group`: `none day week month`.
  - `source`: `reservation ticket desk_ticket`. `method`: `gateway_sim cash`.
  - Peaks `n`: 1..20 on the server, and 5/10/20 on screen.
- **Copy** (web only, es-DO first, then English):
  - `admin.reports.filters.weekdays` "Días" / "Days". `…weekdaysHint` "Sin selección: todos los días." / "None selected: every day."
  - `…hours` "Horario" / "Hours". `…hourFrom` "Desde" / "From". `…hourTo` "Hasta" / "Until".
  - `…bucket` "Agrupar por" / "Group by". `…bucketOption.auto` "Automático" / "Automatic", `5m` "5 minutos" / "5 minutes", `1h` "Hora" / "Hour", `1d` "Día" / "Day", `1w` "Semana" / "Week". `…bucketTooFine` "No disponible para este rango" / "Not available for this range".
  - `…count` "Mostrar" / "Show". `…countOption` "Los {n} principales" / "Top {n}".
  - `…status` "Estado" / "Status". `…refundReason` "Motivo del reembolso" / "Refund reason".
  - `…group` "Agrupar por" / "Group by". `…groupOption.none` "Sin agrupar" / "No grouping", `day` "Día" / "Day", `week` "Semana" / "Week", `month` "Mes" / "Month".
  - `…source` "Origen" / "Source". `…sourceOption.reservation` "Reservas" / "Reservations", `ticket` "Tickets del dispensador" / "Dispenser tickets", `desk_ticket` "Tickets del mostrador" / "Desk tickets".
  - `…method` "Método" / "Method". `…methodOption.gateway_sim` "Tarjeta" / "Card", `cash` "Efectivo" / "Cash".
  - `admin.reports.history.available` "Disponibles (promedio)" / "Available (average)". `admin.reports.history.samples` and `admin.reports.peaks.samples` "Muestras" / "Samples".
  - `admin.reports.reservations.period` "Período" / "Period". `…pendingPayment` "Pendientes de pago" / "Awaiting payment". `…awaitingArrival` "Confirmadas, por llegar" / "Confirmed, not arrived". `…checkedIn` "En el parqueo" / "In the lot". `…completed` "Completadas" / "Completed". `…expiredUnpaid` "Vencidas sin pagar" / "Expired unpaid". `…expiredNoShow` "No-show" / "No-show".
  - `admin.reports.revenue.periodsTitle` "Ingresos por período" / "Revenue by period". `…line` "Concepto" / "Line".
  - Remove the now-unused `showDays`/`hideDays` keys.
- **Styling.** Tokens only (`check:tokens`), and no new token. The filter rows wrap at 360 px. Each section keeps `min-w-0`, and its tables scroll inside an `overflow-x-auto` region, so the page never scrolls sideways.
- **Accessibility.** The chips are `button`s with `aria-pressed`, inside a `role="group"` with an `aria-label`. The selects have visible `<label>`s. A disabled bucket option keeps its text, plus the "not available" hint as its `title` and as sr-only text.
- **Test scope (user rule).** Each task runs only its new tests and the tests of the code it changes. Full suites run only in Task 11.
- **Commits.**
  - Conventional commits with the scopes `server|contracts|web|docs`.
  - **No Co-Authored-By and no AI attribution**, even if a tool reminder asks for one.
  - One work-unit commit per task, about 400 hand-written lines at most (generated files don't count).
  - Never push or merge without the user's OK. The untracked root `app.json` is not part of this work: never `git add -A`.
- **Opus review:** Task 2 (parsing and validation: the 422 surface), Task 5 (revenue money semantics) and Task 7 (the BFF allow-list, which is the boundary that would silently drop a filter).

## Review Focus

1. **A filter that never reaches Go.** The BFF allow-list drops unknown query parameters silently (`allowlist.test.ts`: `user_id=1&status=confirmed` → `status=confirmed`). A missing entry means the view still renders, the Go tests pass, and the CSV downloads **everything**: the client's exact complaint.
   - Expected: every new parameter passes the allow-list on its view **and** its `.csv` route. A bad value is a `pattern` 422 at the BFF.
   - Tests: Task 7 `every analytics filter passes on the view and its csv twin` (table-driven over the 10 routes × their parameters), and Task 8 `the CSV request carries the same search as the view`.
2. **Toggling chips burns the shared 30/min budget.** A page load spends 5. Ten quick clicks without a debounce would spend 10 more, and the eleventh section load would 429.
   - Expected: a burst of changes within 400 ms is one request, and only for that item.
   - Tests: Task 8 `five quick weekday toggles make one heatmap request` and `changing the heatmap filters does not refetch occupancy, peaks, reservations or revenue`.
3. **A range change makes the item filters invalid or drops them.** For example, `occ_bucket=5m` stays in the URL while the range moves to 8 semanas, or `RangePicker` rewrites the URL without the item parameters.
   - Expected: the item parameters survive a range change. A bucket that is now too fine falls back to automatic, with no 422 request.
   - Tests: Task 8 `changing the range keeps the item filters` and `a bucket too fine for the new range falls back to automatic without a request`.
4. **No filter must equal M4 exactly**, in both data and keys. The nil-slice SQL trap (D5) would empty every report, and an extra key would break the deployed web (D1).
   - Expected: every default view returns the M4 key set, with the M4 numbers.
   - Tests: Task 3 `TestAnalytics_NoFilterMatchesM4`, Task 6 `TestAdminAnalytics_DefaultsKeepTheM4Shape`, and Task 1 `the M4 fixtures still parse with the unchanged default schemas`.
5. **The edges of the time windows.** A snapshot at exactly `hour_to` local, Sunday (ISO 7, while Go's `time.Sunday` is 0), and a week that starts before `from`.
   - Expected: `[hour_from, hour_to)` excludes 18:00 when `hour_to=18`; `weekdays=7` selects Sunday; the first week period starts on `from`.
   - Tests: Task 3 `TestAnalytics_HourWindowIsHalfOpen` and `TestAnalytics_WeekdaySevenIsSunday`, and Task 4 `TestAnalytics_ReservationWeeksClipToRange`.

---

## File Structure

```
apps/server/api/openapi.yaml                       (10 routes: parameters; schemas; bucket_too_fine)   # T1
packages/contracts/src/
├─ openapi.d.ts (generated)                                                                          # T1
├─ m4/{analytics.ts, analytics.test.ts}            (constants, grouped schemas, 1w, reason)          # T1
├─ fixtures/m4.ts                                  (grouped reservations and revenue, 1w occupancy)  # T1
└─ m4.types.test.ts                                (key sets and assignability of the new shapes)    # T1
apps/server/internal/features/analytics/
├─ filters.go, filters_test.go (new)               (Filters, ParseFilters, Canonical, Audit, FileStem) # T2
├─ http.go, service.go                             (Filters through every read)                      # T2
├─ range.go, range_test.go                         (Gran1w, CheckBucket)                             # T2
├─ occupancy.go                                    (weekday and hour predicates, 1w)                 # T3
├─ metrics.go                                      (ReservationPeriods, RevenueReport, Legacy())     # T4, T5
├─ export.go                                       (CSV headers, times_full, audit filters, suffix)  # T3–T6
└─ service_test.go                                                                                   # T3–T5
apps/server/internal/infrastructure/database/{queries/analytics.sql, dbgen/}                         # T3–T5
apps/server/cmd/api/{admin_analytics_test.go, openapi_test.go}                                       # T2, T6
apps/web/src/
├─ lib/admin-bff/{allowlist.ts, allowlist.test.ts}                                                   # T7
├─ features/admin/{api.ts, keys.ts}                                                                  # T7
├─ features/admin/reports/
│  ├─ filters.ts, filters.test.ts (new)            (URL parse/write, analyticsSearch, bucket limits) # T7
│  ├─ useItemFilters.ts (new)                      (draft + 400 ms URL write)                        # T8
│  ├─ FilterControls.tsx (new)                     (WeekdayChips, HourRange, ChoiceSelect, MultiChips) # T8
│  ├─ RangePicker.tsx, ReportsPage.tsx, CsvButton.tsx                                                # T8
│  ├─ HistorySection.tsx, HeatmapSection.tsx, PeaksSection.tsx                                       # T8
│  ├─ MetricsSection.tsx                                                                             # T9
│  └─ reports.test.tsx                                                                               # T8, T9
├─ components/admin/{HistoryChart.tsx, Heatmap.tsx}                                                  # T8
└─ i18n/messages/{es-DO,en}.json                                                                     # T8, T9
docs/{spec.md, final-demo-script.md}, CLAUDE.md                                                      # T10
```

---

## Task 1: Contracts: publish the filters and the grouped shapes

**Files:**
- Modify: `apps/server/api/openapi.yaml`:
  - new `components/parameters`: `AnalyticsBucket`, `AnalyticsWeekdays`, `AnalyticsHourFrom`, `AnalyticsHourTo`, `AnalyticsReservationStatus`, `AnalyticsRefundReason`, `AnalyticsReservationGroup`, `AnalyticsRevenueSource`, `AnalyticsRevenueMethod` and `AnalyticsRevenueGroup`;
  - the 10 routes;
  - the schemas `OccupancyHistory.granularity` (adds `1w`), `AnalyticsRangeInvalidDetails.reason` (adds `bucket_too_fine`), the new `ReservationPeriods` and `RevenueReport`, and the `oneOf` on the reservations and revenue 200 responses;
  - the CSV descriptions (D6, D8, D9, D11).
- Modify: `packages/contracts/src/m4/analytics.ts`, `packages/contracts/src/fixtures/m4.ts`
- Generated: `packages/contracts/src/openapi.d.ts`
- Test: `packages/contracts/src/m4/analytics.test.ts`, `packages/contracts/src/m4.types.test.ts`

**Interfaces:**
- Produces (exported from `@mypark/contracts`):
  - `ANALYTICS_BUCKETS = ['5m','1h','1d','1w'] as const`, `BUCKET_MAX_DAYS = { '5m': 7, '1h': 92 } as const`;
  - `ISO_WEEKDAYS = [1,2,3,4,5,6,7] as const`;
  - `REFUND_REASONS` (the 5, D7 order), `RESERVATION_GROUPS = ['day','week','month'] as const`;
  - `REVENUE_SOURCES = ['reservation','ticket','desk_ticket'] as const`, `REVENUE_METHODS = ['gateway_sim','cash'] as const`, `REVENUE_GROUPS = ['none','day','week','month'] as const`;
  - `PEAKS_N_OPTIONS = [5, 10, 20] as const`;
  - `reservationPeriodsSchema`, `revenueReportSchema`, and the types `ReservationPeriods`, `ReservationPeriod`, `RevenueReport`, `RevenuePeriod`;
  - `occupancyHistorySchema.granularity` accepts `1w`, and `analyticsRangeInvalidDetailsSchema.reason` accepts `bucket_too_fine`;
  - the fixtures `reservationPeriodsFixture` (group `week`, 2 periods, the first clipped), `revenueReportFixture` (group `day`, 2 periods) and `occupancyWeeklyFixture` (`1w`, 2 points).
- `reservationMetricsSchema`, `revenueSummarySchema`, `heatmapSchema` and `peaksSchema` are **unchanged** (D1).

- [ ] **Step 1: Write the failing tests.**

```ts
test('the M4 fixtures still parse with the unchanged default schemas')           // the five M4 fixtures; reservationMetricsSchema still rejects a `periods` key and a `pending_payment` total
test('the grouped fixtures parse')                                                // reservationPeriodsSchema(reservationPeriodsFixture), revenueReportSchema(revenueReportFixture), occupancyHistorySchema(occupancyWeeklyFixture)
test('reservationPeriodsSchema requires every D8 counter and period dates')       // dropping awaiting_arrival or period_end fails; group 'none' fails
test('revenueReportSchema keeps three lines per period')                          // a period with 4 lines fails; group 'none' fails (none is the legacy shape)
test('bucket_too_fine is a range_invalid reason')
test('filter constants')                                                          // the exact arrays above; BUCKET_MAX_DAYS; PEAKS_N_OPTIONS
// m4.types.test.ts
test('M5 analytics key sets match the zod output')                                // ReservationPeriods, RevenueReport, and the period rows
test('M5 analytics zod types are assignable to the OpenAPI types')
test('every analytics route declares its filter parameters')                      // expectTypeOf<paths['/v1/admin/analytics/heatmap.csv']['get']['parameters']['query']>() has weekdays, hour_from, hour_to; the same for each D-table row, view and csv
```

- [ ] **Step 2: Run** `npm test -w packages/contracts -- src/m4/analytics.test.ts src/m4.types.test.ts`. Expected: FAIL (missing exports).
- [ ] **Step 3: Implement.**
  - OpenAPI first. Each parameter is `in: query`, optional, and has a `pattern` that lists the allowed values. Use `^(5m|1h|1d|1w)$` for `bucket`. Use `^[1-7](,[1-7]){0,6}$` for `weekdays`. Use `^(a|b|…)(,(a|b|…))*$` for the lists. Use `integer` with `minimum`/`maximum` for the hours.
  - The description states D2's normalization and D3's rules.
  - Reservations and revenue answer `oneOf: [legacy, grouped]`. Both schemas keep `additionalProperties: false`, as every response schema in the file does, so a body matches exactly one. The description says that the grouped shape answers only with `group` (D1).
  - Then run `npm run gen:contracts`, then the zod schemas and fixtures.
- [ ] **Step 4: Run** the step 2 command, then `npm run typecheck -w packages/contracts`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): publish the analytics filters and grouped report shapes"`

---

## Task 2: Go: parse and validate the filters

**Files:**
- Create: `apps/server/internal/features/analytics/filters.go`, `filters_test.go`
- Modify: `range.go` (`Gran1w`, `CheckBucket`), `http.go` (`parsed` returns `(Range, Filters, error)`), `service.go` and `export.go` (signatures only; behavior unchanged in this task)
- Test: `filters_test.go`, `range_test.go`, `apps/server/cmd/api/openapi_test.go`

**Interfaces:**
- Produces:

```go
const Gran1w Granularity = "1w"

type Filters struct {
	Bucket           Granularity // "" = automatic (A3)
	Weekdays         []int       // sorted, unique ISO days; nil = every day
	HourFrom, HourTo int         // [from, to); 0 and 24 when unset
	N                int         // peaks only; 5 when unset
	Statuses         []string    // nil = every status
	RefundReasons    []string    // nil = no reason filter
	Group            string      // "" = legacy shape; reservations day|week|month, revenue day|week|month
	Sources, Methods []string    // nil = no filter
}

func ParseFilters(t Table, q url.Values, r Range) (Filters, error) // D2, D3, D4; only the table's parameters
func CheckBucket(g Granularity, days int) error                     // nil or rangeInvalid("bucket_too_fine")
func (f Filters) Granularity(r Range) Granularity                   // f.Bucket, or ResolutionFor(r.Days)
func (f Filters) Narrowed(t Table) bool                             // any parameter that counts (D10); reservations group=day does not
func (f Filters) Canonical(t Table) string                          // sorted-key query string, e.g. "hour_from=8&hour_to=18&weekdays=1,2"
func (f Filters) Audit(t Table) map[string]any                      // D10
func (f Filters) FileStem(t Table, r Range) string                  // D11: r.FileStem(t) [+ "-f" + 8 hex]
// Exported for the OpenAPI parity test:
func AllowedValues() map[string][]string // "bucket", "weekdays", "status", "refund_reason", "reservations.group", "revenue.group", "source", "method"
```

  - The `Service` reads become `Occupancy(ctx, p, r, f)`, `Heatmap(ctx, p, r, f)`, `Peaks(ctx, p, r, f)`, `Reservations(ctx, p, r, f)`, `Revenue(ctx, p, r, f)` and `Export(ctx, p, t, r, f)`.
  - `Filters` per table: occupancy has bucket, weekdays and hours; heatmap has weekdays and hours; peaks has n and weekdays; reservations has status, refund_reason and group; revenue has source, method and group. A parameter outside the table's set is ignored.

- [ ] **Step 1: Write the failing tests.**

```go
func TestParseFilters_DefaultsAreNoFilter(t *testing.T)      // empty query, every table: zero Filters but HourTo 24, N 5; Narrowed false; Canonical ""; Audit {} ({"n":5} for peaks)
func TestParseFilters_Normalizes(t *testing.T)               // "weekdays=3,1,3" -> [1 3]; "weekdays=1,2,3,4,5,6,7" -> nil; "weekdays=" -> nil; "status=<all seven>" -> nil; "source=ticket,reservation,desk_ticket" -> nil; "method=cash,gateway_sim" -> nil; hour 0/24 -> defaults; "refund_reason=<all five>" stays five; revenue "group=none" -> ""
func TestParseFilters_Rules(t *testing.T)                    // table-driven, field/rule/param: weekdays=0 oneof "1 2 3 4 5 6 7"; weekdays=1,,2 oneof; bucket=2h oneof "5m 1h 1d 1w"; hour_from=x integer; hour_from=24 max 23; hour_to=0 min 1; hour_to=25 max 24; hour_from=18&hour_to=8 -> hour_to after hour_from; status=open oneof; refund_reason=other oneof; reservations group=none oneof "day week month"; source=card oneof; method=none oneof "gateway_sim cash"
func TestParseFilters_OrderIsFixed(t *testing.T)             // "weekdays=9&bucket=2h" reports bucket; "hour_to=x&weekdays=9" reports weekdays; peaks "n=0&weekdays=9" reports n
func TestParseFilters_IgnoresOtherTablesParams(t *testing.T) // peaks with hour_from=99 -> ok; heatmap with bucket=bad -> ok; revenue with status=bad -> ok
func TestCheckBucket(t *testing.T)                           // 5m: 7 ok, 8 bucket_too_fine; 1h: 92 ok, 93 bucket_too_fine; 1d and 1w: 366 ok; ParseFilters runs it after every pattern check
func TestFilters_CanonicalAndFileStem(t *testing.T)          // same filters in any query order -> same Canonical and stem; stem matches ^mypark-heatmap-2026-11-23-2026-11-24-f[0-9a-f]{8}$; no filter -> today's stem; peaks n=5 -> today's stem, n=10 -> suffixed; reservations group=day only -> today's stem, group=week -> suffixed
func TestFilters_Audit(t *testing.T)                         // weekdays [1 3] as []int, hour_from 8, hour_to 18, status ["completed"], group "week"; peaks always has n; reservations group=day only -> {}
// cmd/api/openapi_test.go
func TestOpenAPI_AnalyticsFilterEnumsMatchServer(t *testing.T) // each parameter pattern / min / max in openapi.yaml equals analytics.AllowedValues() and the hour bounds
```

- [ ] **Step 2: Run** `gox go test ./internal/features/analytics/ -run 'ParseFilters|CheckBucket|Filters_' ` and `gox go test ./cmd/api/ -run TestOpenAPI_AnalyticsFilterEnumsMatchServer`. Expected: FAIL.
- [ ] **Step 3: Implement** `filters.go`. Then thread `Filters` through `http.go` → `Service` → the loaders. In this task the loaders still ignore it, except `N`, which replaces the old `n` argument. Every error goes through `keyset.FieldError` or `rangeInvalid`.
- [ ] **Step 4: Run** the step 2 commands, then `gox go test ./internal/features/analytics/ ./cmd/api/ -run 'Analytics|OpenAPI'` (the M4 behavior is unchanged). Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): parse and validate the analytics filters"`

---

## Task 3: Go: occupancy, heatmap and peaks filters

**Files:**
- Modify: `apps/server/internal/infrastructure/database/queries/analytics.sql` (`OccupancyBuckets`, `HeatmapCells` and `ZeroAvailableAt` gain `@weekdays::int[]`, `@hour_from::int` and `@hour_to::int`, and `ZeroAvailableAt` gains `@tz`), `dbgen/` (generated), `occupancy.go` (`unitFor(Gran1w) = "week"`, the loaders pass the filters), `export.go` (the peaks `times_full` column, D6)
- Test: `apps/server/internal/features/analytics/service_test.go`

**Interfaces:**
- Consumes: `Filters`, `Filters.Granularity` (Task 2).
- Produces: `loadOccupancy(ctx, q, lot, r, f)`, `loadHeatmap(ctx, q, lot, r, f)` and `loadPeaks(ctx, q, lot, r, f)`. The peaks CSV header is `rank,weekday,hour,occupancy_pct,samples,times_full`.

- [ ] **Step 1: Write the failing tests** (lot time zone `America/Santo_Domingo`, UTC−4, using `f.snap`).

```go
func TestAnalytics_NoFilterMatchesM4(t *testing.T)              // the M4 fixtures of TestAnalytics_OccupancyBuckets/HeatmapLocalBuckets/PeaksOrderAndFullRuns give identical values with Filters{HourTo: 24, N: 5}
func TestAnalytics_HourWindowIsHalfOpen(t *testing.T)           // snaps at 07:55, 08:00, 17:55, 18:00 local; hour_from 8, hour_to 18 -> occupancy 1h has buckets 08:00 and 17:00 only; heatmap hour 7 and 18 are null with samples 0
func TestAnalytics_WeekdaySevenIsSunday(t *testing.T)           // snaps on Sun 2026-11-22 and Mon 2026-11-23 local; weekdays [7] -> heatmap weekday 7 has data, weekday 1 null; occupancy 1d has only 2026-11-22
func TestAnalytics_HeatmapFilteredCellsAreBlank(t *testing.T)   // 168 cells always; outside cells occupancy_pct nil, samples 0
func TestAnalytics_OccupancyBucketOverride(t *testing.T)        // 3-day range with bucket 5m -> granularity 5m (raw points); 60-day range with 1w -> granularity 1w, bucket_start a Monday 00:00 local (04:00Z), the first one may precede from
func TestAnalytics_PeaksWeekdaysFilterCellsAndFullRuns(t *testing.T) // two full runs, Monday and Tuesday; weekdays [1] -> times_full 1, cells only weekday 1
func TestAnalytics_PeaksCSVTimesFull(t *testing.T)              // header ends ",times_full"; every row ends with the same count; zero cells and 2 runs -> exactly one row ",,,,,2"
```

- [ ] **Step 2: Run** `gox go test ./internal/features/analytics/ -run 'NoFilterMatchesM4|HourWindow|WeekdaySeven|HeatmapFiltered|BucketOverride|PeaksWeekdays|PeaksCSV'`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add the SQL predicates exactly as in D5, with `coalesce(cardinality(…), 0)`. Pass `[]int32` for the weekdays. Regenerate sqlc. Then pass the filters through the loaders and the CSV writer.
- [ ] **Step 4: Run** the step 2 command, then `gox go test ./internal/features/analytics/` and `gox go tool sqlc diff -f internal/infrastructure/database/sqlc.yaml`. Expected: PASS, and no diff.
- [ ] **Step 5: Commit** `git commit -m "feat(server): filter occupancy, heatmap and peaks by weekday and hour"`

---

## Task 4: Go: reservation filters and periods

**Files:**
- Modify: `analytics.sql` (`ReservationCohortByDay` → `ReservationCohort` with `@unit`, `@statuses::text[]`, `@refund_reasons::text[]` and the counters `pending_payment`, `awaiting_arrival`, `checked_in` and `expired_unpaid`), `dbgen/`, `metrics.go`, `export.go` (`reservationsTable`, D8 header)
- Test: `service_test.go`

**Interfaces:**
- Consumes: `Filters` (Task 2).
- Produces:

```go
type ReservationStatusCounts struct {
	PendingPayment  int64 `json:"pending_payment"`
	AwaitingArrival int64 `json:"awaiting_arrival"` // status confirmed
	CheckedIn       int64 `json:"checked_in"`
	ExpiredUnpaid   int64 `json:"expired_unpaid"`
}
type ReservationPeriod struct {
	PeriodStart string `json:"period_start"`
	PeriodEnd   string `json:"period_end"`
	ReservationCounters
	ReservationStatusCounts
}
type ReservationPeriods struct {
	From, To string; Group string `json:"group"`
	Totals  struct { ReservationCounters; ReservationStatusCounts; NoShowRate *float64 `json:"no_show_rate"` } `json:"totals"`
	Periods []ReservationPeriod `json:"periods"`
}
func loadReservationPeriods(ctx context.Context, q *dbgen.Queries, lot admin.Lot, r Range, f Filters) (ReservationPeriods, error) // unit = f.Group or "day"
func (v ReservationPeriods) Legacy() ReservationMetrics // days from the periods, M4 counters only
```

  - The view returns `Legacy()` when `f.Group == ""` (D1, D8).

- [ ] **Step 1: Write the failing tests** (the existing `insertReservation`/`insertFee`/`insertRefund` helpers; `resSpec` gains `RefundReason`).

```go
func TestAnalytics_ReservationStatusFilter(t *testing.T)         // 1 completed, 1 expired_no_show, 1 cancelled; status [completed] -> created 1, completed 1, expired_no_show 0, cancelled_* 0, no_show_rate 0
func TestAnalytics_ReservationRefundReasonFilter(t *testing.T)   // cancelled facility_closed and admin_override plus a completed (NULL reason); refund_reason [facility_closed] -> created 1; the NULL-reason row is gone
func TestAnalytics_ReservationConfirmedMeansEverConfirmed(t *testing.T) // status [completed] still has confirmed 1
func TestAnalytics_ReservationStatusCounters(t *testing.T)       // one row per status -> pending_payment 1, awaiting_arrival 1, checked_in 1, expired_unpaid 1 in the totals and its period
func TestAnalytics_ReservationWeeksClipToRange(t *testing.T)     // range Wed 2026-11-18..Tue 2026-12-01, week -> periods [11-18..11-22], [11-23..11-29], [11-30..12-01]; empty weeks are zeros
func TestAnalytics_ReservationMonths(t *testing.T)               // range 2026-10-15..2026-11-10, month -> [10-15..10-31], [11-01..11-10]
func TestAnalytics_ReservationLegacyEqualsM4(t *testing.T)       // TestAnalytics_ReservationMetrics data: Legacy() deep-equals the M4 ReservationMetrics; json.Marshal has no pending_payment key
func TestAnalytics_ReservationsCSVStableHeader(t *testing.T)     // header == the D8 list with and without filters; status [completed] row has 0 in every other status column
```

- [ ] **Step 2: Run** `gox go test ./internal/features/analytics/ -run 'Reservation'`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **SQL.** The period is `date_trunc(@unit::text, r.created_at at time zone @tz::text)::date`. The status predicates use `coalesce(cardinality(…), 0)` as in D5.
  - **Go.** Walk the periods from `r.From` to `r.To` on UTC calendar dates (as `loadReservations` does today), and clip each period. Sum the totals from the periods.
- [ ] **Step 4: Run** the step 2 command, then `gox go test ./internal/features/analytics/` and the sqlc diff. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): filter and group the reservation metrics"`

---

## Task 5: Go: revenue sources, methods and periods

**Files:**
- Modify: `analytics.sql` (`RevenueGross`/`RevenueRefunds` gain `@unit`, a `period` column, `@sources::text[]` with the D9 `case`, and `@methods::text[]` on `p.method`), `dbgen/`, `metrics.go`, `export.go` (`revenueTable`, D9 header)
- Test: `service_test.go` (new helper `insertDeskStay(t, lotID, at) int64`, which sets `issued_channel 'desk'`, `issued_by` an admin, and `plate_display`, as the 00016 checks need)

**Interfaces:**
- Consumes: `Filters` (Task 2).
- Produces:

```go
type RevenuePeriod struct {
	PeriodStart   string        `json:"period_start"`
	PeriodEnd     string        `json:"period_end"`
	Lines         []RevenueLine `json:"lines"` // always 3 (A9)
	TotalNetCents int64         `json:"total_net_cents"`
}
type RevenueReport struct {
	RevenueSummary                 // the range totals: from, to, lines, total_net_cents
	Group   string          `json:"group"`
	Periods []RevenuePeriod `json:"periods"`
}
func loadRevenueReport(ctx context.Context, q *dbgen.Queries, lot admin.Lot, r Range, f Filters) (RevenueReport, error) // unit = f.Group or "day"; with no group, one period = the range
func (v RevenueReport) Legacy() RevenueSummary
```

- [ ] **Step 1: Write the failing tests.**

```go
func TestAnalytics_RevenueSourceFilter(t *testing.T)          // fee 15000 card, reservation stay 20000 card, device ticket 10000 cash, desk ticket 30000 cash, employee card 5000 cash; source [desk_ticket] -> ticket line gross 30000, other lines 0, 3 lines; [ticket] -> 10000; [reservation] -> fee 15000 and reservation stays 20000
func TestAnalytics_RevenueMethodFilter(t *testing.T)          // method [cash] -> fee line 0, ticket line 40000; a refund of a gateway_sim fee is not subtracted under [cash]
func TestAnalytics_RevenueExclusionsHold(t *testing.T)        // employee-card stays and 0-cent `none` exits never count, with or without filters
func TestAnalytics_RevenueDayPeriods(t *testing.T)            // charge on 11-23, its refund on 11-24 -> day periods: 11-23 net +15000, 11-24 net -15000; range totals equal the sum of periods
func TestAnalytics_RevenueLegacyEqualsM4(t *testing.T)        // TestAnalytics_RevenueCashBasis data: Legacy() deep-equals today's RevenueSummary; json.Marshal of Legacy() has no "periods"
func TestAnalytics_RevenueCSVHasPeriods(t *testing.T)         // header == D9 list; no group -> 3 rows with period_start=from, period_end=to; group day over 2 days -> 6 rows
```

- [ ] **Step 2: Run** `gox go test ./internal/features/analytics/ -run 'Revenue'`. Expected: FAIL.
- [ ] **Step 3: Implement.** Gross is grouped by `date_trunc(@unit, p.succeeded_at at time zone @tz)`, and refunds by `rf.succeeded_at`. `lineIndex` stays the only line mapper. The periods are clipped as in Task 4.
- [ ] **Step 4: Run** the step 2 command, then `gox go test ./internal/features/analytics/` and the sqlc diff. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): filter revenue by source and method and group it by period"`

---

## Task 6: Go: the routes, the audit and the file name end to end

**Files:**
- Modify: `apps/server/internal/features/analytics/http.go` (the view picks `Legacy()` or the grouped value; `Export` uses `f.FileStem`), `export.go` (`after.filters` = `f.Audit(t)`)
- Test: `apps/server/cmd/api/admin_analytics_test.go`

**Interfaces:**
- Consumes: Tasks 2–5.
- Produces: the wire behavior of Task 1's contract.

- [ ] **Step 1: Write the failing tests.**

```go
func TestAdminAnalytics_DefaultsKeepTheM4Shape(t *testing.T)      // the 5 views without params: top-level and nested JSON key sets equal M4's (reservations has days, no periods; revenue no group)
func TestAdminAnalytics_FiltersReachViewAndCSV(t *testing.T)      // heatmap ?hour_from=8&hour_to=18: JSON cell (1, 7) null; the CSV row "1,7,,0"; reservations ?status=completed&group=week -> periods; revenue ?group=day -> periods
func TestAdminAnalytics_FilterErrors(t *testing.T)                // 422 validation.failed field/rule for weekdays=0 (oneof), hour_from=18&hour_to=8 (hour_to after hour_from); bucket=5m over 8 days -> 422 analytics.range_invalid reason bucket_too_fine; none audits
func TestAdminAnalytics_ExportAuditsFilters(t *testing.T)         // heatmap.csv?weekdays=3,1&hour_from=8&hour_to=18 -> after.filters == {"weekdays":[1,3],"hour_from":8,"hour_to":18}; table/from/to/rows unchanged; without params after.filters == {}
func TestAdminAnalytics_FilteredFileName(t *testing.T)            // Content-Disposition matches mypark-heatmap-2026-11-23-2026-11-24-f[0-9a-f]{8}.csv; the same filters in another order give the same name
// update: TestAdminAnalytics_CSVDownload (the revenue header is now the D9 list; the fee row ends -15000,RD$-150.00)
// update: TestAdminAnalytics_SeededHistory (also every filter on a 366-day range; log the elapsed time for item 54, D18)
```

- [ ] **Step 2: Run** `gox go test ./cmd/api/ -run 'TestAdminAnalytics_'`. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement** the view switch, the audit map and the file stem.
- [ ] **Step 4: Run** the step 2 command, then `gox go test -race ./internal/features/analytics/ ./cmd/api/ -run 'Analytics|OpenAPI'`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): audit analytics filters and name filtered csv files"`

---

## Task 7: Web: the BFF allow-list, the API client and the filter model

**Files:**
- Modify: `apps/web/src/lib/admin-bff/allowlist.ts` (per-table query maps), `apps/web/src/features/admin/api.ts` (the five reads and `downloadAnalyticsCsv` take a search), `apps/web/src/features/admin/keys.ts`
- Create: `apps/web/src/features/admin/reports/filters.ts`, `filters.test.ts`
- Test: `apps/web/src/lib/admin-bff/allowlist.test.ts`, `filters.test.ts`

**Interfaces:**
- Consumes: the Task 1 constants and schemas.
- Produces:

```ts
export type OccupancyFilters = { bucket: AnalyticsBucket | null; weekdays: number[]; hourFrom: number; hourTo: number };
export type HeatmapFilters = { weekdays: number[]; hourFrom: number; hourTo: number };
export type PeaksFilters = { n: 5 | 10 | 20; weekdays: number[] };
export type ReservationFilters = { status: ReservationStatus[]; refundReason: RefundReason[]; group: ReservationGroup };
export type RevenueFilters = { source: RevenueSource[]; method: RevenueMethod[]; group: RevenueGroup };
export type ItemFilters = { occupancy: OccupancyFilters; heatmap: HeatmapFilters; peaks: PeaksFilters; reservations: ReservationFilters; revenue: RevenueFilters };

export const ITEM_PREFIX = { occupancy: 'occ_', heatmap: 'hm_', peaks: 'pk_', reservations: 'res_', revenue: 'rev_' } as const;
export function filtersFromSearchParams(params: URLSearchParams, range: ReportRange): ItemFilters; // D13 fallbacks
export function writeItemFilters<T extends AnalyticsTable>(params: URLSearchParams, table: T, value: ItemFilters[T]): URLSearchParams; // drops defaults, keeps everything else
export function bucketAllowed(bucket: AnalyticsBucket, days: number): boolean;     // BUCKET_MAX_DAYS
export function analyticsSearch<T extends AnalyticsTable>(table: T, range: AnalyticsRangeQuery, filters: ItemFilters[T]): string; // "?from=…&to=…&…", API names, normalized as D2 (sorted, full set omitted); reservations always has group (day counts as no filter, D10)
// api.ts
export function getOccupancy(search: string, signal?: AbortSignal): Promise<OccupancyHistory>;
export function getHeatmap(search: string, signal?: AbortSignal): Promise<Heatmap>;
export function getPeaks(search: string, signal?: AbortSignal): Promise<Peaks>;
export function getReservationPeriods(search: string, signal?: AbortSignal): Promise<ReservationPeriods>;
export function getRevenue(search: string, signal?: AbortSignal): Promise<RevenueSummary | RevenueReport>; // revenueReportSchema when the search has group, else revenueSummarySchema
export function downloadAnalyticsCsv(table: AnalyticsTable, search: string, signal?: AbortSignal): Promise<{ blob: Blob; filename: string }>;
// keys.ts
analytics: (table: AnalyticsTable, search: string) => ['admin', 'analytics', table, search] as const
```

- [ ] **Step 1: Write the failing tests.**

```ts
test('every analytics filter passes on the view and its csv twin')            // table-driven over the 10 paths × their D-table params with a valid value: ok, search unchanged
test('bad analytics filter values are a pattern error at the BFF')            // weekdays=8, bucket=2h, hour_to=25, status=open, source=card, method=none, group=year (each on the matching path)
test('filters of another item are dropped by the BFF')                        // heatmap?status=completed -> search has no status
test('filtersFromSearchParams reads each prefix and falls back per value')    // occ_weekdays=1,9 -> []; occ_hour_from=18&occ_hour_to=8 -> 0/24; pk_n=7 -> 5; res_group missing -> 'day'
test('a bucket too fine for the range falls back to automatic')              // occ_bucket=5m with the 8w range -> null; with 7d -> '5m'
test('analyticsSearch normalizes like the server')                            // weekdays [3,1,3] -> "weekdays=1,3"; all 7 -> absent; hours 0/24 -> absent; reservations default -> "group=day"; revenue group none -> absent
test('writeItemFilters keeps the range and the other items')                  // range=7d&hm_weekdays=1 + occupancy change -> both kept
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/lib/admin-bff/allowlist.test.ts src/features/admin/reports/filters.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Build the allow-list regexes from the Task 1 constants, never by hand. Keep `RANGE` and `PEAKS`, and add `OCCUPANCY`, `HEATMAP`, `RESERVATIONS` and `REVENUE` query maps, the same map for the view and the `.csv` entry.
  - `getReservationMetrics` is replaced by `getReservationPeriods`: the new web always sends `group` (D13).
- [ ] **Step 4: Run** the step 2 command, then `npm run typecheck -w apps/web`. Expected: the tests PASS. Typecheck still fails at the section call sites until Task 8. If so, fold the call-site signature updates into this commit, with today's behavior (empty filters).
- [ ] **Step 5: Commit** `git commit -m "feat(web): allow the analytics filters through the BFF and model them per item"`

---

## Task 8: Web: the filter controls on occupancy, heatmap and peaks

**Files:**
- Create: `apps/web/src/features/admin/reports/useItemFilters.ts`, `FilterControls.tsx`
- Modify: `ReportsPage.tsx` (parses `ItemFilters` once and hands each section and its `CsvButton` the same value), `RangePicker.tsx` (keeps the item parameters), `CsvButton.tsx` (`search` prop instead of `range`/`n`), `HistorySection.tsx`, `HeatmapSection.tsx`, `PeaksSection.tsx`, `apps/web/src/components/admin/HistoryChart.tsx` (`STEP_MS['1w'] = 604_800_000`, `labelFor` `1w` = day-month of the week start, the table's available and samples columns), `Heatmap.tsx` (the samples under each table cell), `apps/web/src/i18n/messages/{es-DO,en}.json`
- Test: `apps/web/src/features/admin/reports/reports.test.tsx`

**Interfaces:**
- Consumes: Task 7.
- Produces:

```ts
export function useItemFilters<T extends AnalyticsTable>(table: T, current: ItemFilters[T]): [draft: ItemFilters[T], set: (next: ItemFilters[T]) => void]; // URL write 400 ms after the last set (router.replace, scroll: false), merged into window.location.search at fire time (D14)
export function WeekdayChips(props: { value: number[]; onChange: (v: number[]) => void; label: string }): JSX.Element;
export function HourRange(props: { from: number; to: number; onChange: (from: number, to: number) => void }): JSX.Element;
export function ChoiceSelect<V extends string | number>(props: { label: string; value: V; options: readonly { value: V; label: string; disabled?: boolean; hint?: string }[]; onChange: (v: V) => void }): JSX.Element;
export function MultiChips<V extends string>(props: { label: string; value: V[]; options: readonly { value: V; label: string }[]; onChange: (v: V[]) => void }): JSX.Element;
```

- [ ] **Step 1: Write the failing tests** (vitest with fake timers for the debounce, counting the fetch mock by path).

```ts
test('five quick weekday toggles make one heatmap request')                     // advance 399 ms -> 0 new requests; 400 ms -> 1, with weekdays=1,2,3,4,5
test('changing the heatmap filters does not refetch occupancy, peaks, reservations or revenue')
test('the CSV request carries the same search as the view')                     // per section: the csv URL search === the last view URL search
test('changing the range keeps the item filters')                               // hm_weekdays=1 survives choosing 7 días
test('two items changed within 400 ms both stay in the URL')                     // hm weekdays, then pk n=10 within 400 ms -> URL has hm_weekdays and pk_n; one heatmap and one peaks request
test('a bucket too fine for the new range falls back to automatic without a request') // the 5m option is disabled with the hint; no 422 request
test('the hour selects cannot form an inverted range')                          // "Hasta" options <= "Desde" are disabled
test('peaks offers 5, 10 and 20 and sends n')                                   // choosing 10 -> peaks?…n=10 and peaks.csv?…n=10
test('weekly occupancy draws one point per week')                               // occupancyWeeklyFixture renders 2 rows in the table view
test('the history table shows every CSV column')                                // headers: Período, Ocupados, Disponibles, Capacidad efectiva, Ocupación, Muestras
test('the peaks table shows the samples column')
test('filter chips are toggle buttons in a labelled group')                     // role=group name "Días"; aria-pressed flips
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/reports`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The controls sit in a wrapping row under each section title, and the `CsvButton` stays in the action slot.
  - The section's query key is `adminKeys.analytics(table, analyticsSearch(table, range, filters))`, built from the URL value, not the draft.
  - Add the copy from Global Constraints to both locale files.
- [ ] **Step 4: Run** the step 2 command, then `npm run typecheck -w apps/web && npm run lint -w apps/web && npm run check:i18n && npm run check:tokens`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add per-item filters to occupancy, heatmap and peaks"`

---

## Task 9: Web: the reservation and revenue filters and tables

**Files:**
- Modify: `apps/web/src/features/admin/reports/MetricsSection.tsx` (the status and reason chips, the group select, the always-visible period table; the source and method chips, the group select, the period table), `apps/web/src/i18n/messages/{es-DO,en}.json` (the reservation and revenue keys from Global Constraints; remove `showDays` and `hideDays`)
- Test: `apps/web/src/features/admin/reports/reports.test.tsx`

**Interfaces:**
- Consumes: Task 7 (`getReservationPeriods`, `getRevenue`) and Task 8 (`useItemFilters` and the controls).

- [ ] **Step 1: Write the failing tests.**

```ts
test('the reservations table is visible and has every CSV column')        // reservationPeriodsFixture: column headers = Período + the 12 D8 counters (fee revenue as money); one row per period, "2026-11-18 – 2026-11-22" on the clipped one
test('reservation status chips filter the request and the totals')       // choose Completadas -> reservations?…status=completed&group=day; the cards show the fixture totals
test('the reservation group select sends group')                         // Semana -> group=week; the CSV search equals it
test('the no-show rate card reads the filtered totals')                  // null -> "—"
test('revenue source and method chips filter the request')               // Tickets del mostrador + Efectivo -> revenue?…source=desk_ticket&method=cash
test('revenue with a group shows the period table')                      // Día -> revenueReportFixture: 2 periods × 3 lines, columns Período, Concepto, Pagos, Bruto, Reembolsos, Neto
test('revenue without a group keeps the three cards and no period table')
// update: 'the per-day reservation table is collapsed until asked for' is removed (D15)
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/reports`. Expected: FAIL.
- [ ] **Step 3: Implement.** The period label is `period_start` when it equals `period_end`, else `period_start – period_end`. Negative money keeps the danger color. Both tables sit in `overflow-x-auto` regions with a `caption`.
- [ ] **Step 4: Run** the step 2 command, then `npm run typecheck -w apps/web && npm run lint -w apps/web && npm run check:i18n && npm run check:tokens && npm run check:layout`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): filter and group the reservation and revenue reports"`

---

## Task 10: Docs: spec item 54, the demo script and CLAUDE.md

**Files:**
- Modify: `docs/spec.md`, `docs/final-demo-script.md`, `CLAUDE.md`

**Content:**
- **`spec.md` §10.2, new item 54, "M5 slice 2 (Analytics filters)".** Name the source: the client's request at the last review, quoted. Name the design, this plan, and the branch `feat/m5-analytics-filters` (not merged; the user decides, no push). Sub-items:
  1. D1 to D19, one line each.
  2. Q1, with the user's answer.
  3. **Contract additions**, for the second developer's approval:
     - the new parameters on the 10 routes;
     - `granularity` `1w`;
     - the `bucket_too_fine` reason;
     - `ReservationPeriods` and `RevenueReport`, returned only on request (D1);
     - `after.filters` in the `analytics.exported` audit row;
     - the file-name suffix;
     - **the CSV header changes**: the reservations D8 header, the revenue D9 period columns, and the peaks `times_full` column.
  4. The D18 timing (the 366-day range with every filter), with the machine.
  5. **Known limits:**
     - no level or block split (design §2 non-goal);
     - `1w` buckets can start before `from`;
     - the filters do not narrow the range check (366 days).
  6. **Deploy:** API, then web (D19). No migration.
- **`final-demo-script.md` step 3b:**
  - replace "Not built yet (slice 2): skip this line" with the real steps, using the exact labels: in "Ocupación por día y hora" choose the "Días" chips "Lun"…"Vie" and the "Horario" "Desde" 8 "Hasta" 18; in "Reservas" choose "Estado" "Completadas" and "Agrupar por" "Semana"; then "Descargar CSV";
  - give the expected file name pattern (`mypark-reservations-…-f<8 hex>.csv`), and say that its rows match the table on screen;
  - point to the "Auditoría" entry with the `filters`;
  - add an "if X fails" line: a 429 means wait for the seconds shown, and do not click repeatedly.
- **`CLAUDE.md`:** the M5 row reads "Slice 2 (analytics filters) on `feat/m5-analytics-filters`, not merged", with the plan path. "Next: slice 3 (Playwright e2e)".

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Check** that every D number, parameter name, label and file path named in item 54 and step 3b exists in this plan, the locale files and the code (`grep`).
- [ ] **Step 3: Commit** `git commit -m "docs: record the m5 analytics filters decisions and demo step"`

---

## Task 11: CI-equivalent run (full suites)

- [ ] **Step 1: JS.** Run every command in `CLAUDE.md` "Checks", in order:

```bash
npm run check:react && npm run check:i18n && npm run check:layout && npm run check:tokens && npm run test:scripts
npm run typecheck -w packages/contracts && npm run typecheck -w apps/web && npm run typecheck -w apps/mobile
npm run lint -w apps/web && npm run lint -w apps/mobile
npm test -w packages/contracts && npm test -w apps/web && npm test -w apps/mobile
npm run build -w apps/web
(cd apps/mobile && npx expo install --check)    # known drift, deferred to slice 5: report, do not fix
npm audit --omit=dev --audit-level=high
```

- [ ] **Step 2: Go.**

```bash
gox go vet ./...
gox go test -race -timeout 20m ./...          # TestReconcile_RaceWithPayTx2 is a known M3 flake (slice 5): rerun once, report
gox go test ./cmd/api/ -run 'TestOpenAPI_'
gox go tool sqlc diff -f internal/infrastructure/database/sqlc.yaml
gox go run golang.org/x/vuln/cmd/govulncheck@latest ./...
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W)":/src -w /src golangci/golangci-lint:v2.15.0 golangci-lint run ./...
```

- [ ] **Step 3:** Fix any failure in the task that owns the code, re-running only the affected tests, then the failing suite once.
- [ ] **Step 4:** Run `graphify update .` from the repo root.
- [ ] **Step 5:** Report:
  - the results;
  - the `expo install --check` drift;
  - any flake;
  - the D18 timing.

  Ask the user before merge or push.

---

## Self-review

- **Spec coverage:**

  | Design item (§5 slice 2) | Tasks |
  |---|---|
  | Occupancy: `bucket` (default automatic), `weekdays`, hours; grouping select, chips, hour range | T1, T2 (D4), T3, T8 |
  | Heatmap: `weekdays`, hours, outside cells blank | T3 (D5), T8 |
  | Peaks: `n` 5/10/20 (1–20 on the server), `weekdays`; the CSV gains times full | T2, T3 (D6), T8 |
  | Reservations: `status`, `refund_reason`, `group`; visible grouped table with every CSV column; totals and no-show rate from filtered rows | T4 (D7, D8, Q1), T9 |
  | Revenue: `source`, `method`, `group`; chips, select, period table | T5 (D9), T9 |
  | Weekdays as an ISO comma list; half-open hours in the lot time zone | T2 (D2), T3 (D5) |
  | Unknown value or inverted hours → 422 `validation.failed` with the rule | T2 (D3), T6 |
  | `bucket_too_fine` with the 7/92-day limits; the web disables those options | T1, T2 (D4), T7, T8 |
  | Audit `after.filters` | T6 (D10) |
  | File-name suffix only with filters | T2, T6 (D11) |
  | Filters in the URL per item; only that item refetches | T7, T8 (D13, D14) |
  | Employee-card stays and free exits stay out of revenue | T5 `TestAnalytics_RevenueExclusionsHold` |
  | Contract additions recorded for the second developer | T1, T10 (item 54) |
  | "With none, the answer is today's" / "an old web still parses" | D1; T3, T4, T5 legacy tests, T6 `DefaultsKeepTheM4Shape`, T1 |
  | §2 anti-goal: no CSV column the screen lacks | D15; T8, T9 column tests |
  | Demo script part 2 analytics step | T10 |

- **Deviation from the design text, and why:** design §5 says the additions are "additive fields, so an old web still parses them". With strict zod that holds only if the new keys are opt-in, so D1 makes them opt-in.
- **Additions beyond the design text:**
  - the four status counters (Q1);
  - the period columns in the revenue and reservations CSVs (D8, D9);
  - the samples columns on screen (D15), which the "every CSV column" rule needs.
- **Type consistency:**
  - `Filters` (T2) is consumed by T3–T6.
  - `ReservationPeriods`/`RevenueReport` (T4, T5) match `reservationPeriodsSchema`/`revenueReportSchema` (T1). The key sets are pinned in `m4.types.test.ts`.
  - The `analyticsSearch` parameter names (T7) are the OpenAPI names (T1), and they are not the URL-prefixed names (D13).
  - `adminKeys.analytics(table, search)` (T7) is used by T8 and T9.
  - `AllowedValues()` (T2) is checked against the OpenAPI enums (T2) and feeds nothing on the web: the web uses the T1 constants.
- **Proportion:** the plan holds decisions, signatures, test names and exact copy. The bodies are left to the implementers.
