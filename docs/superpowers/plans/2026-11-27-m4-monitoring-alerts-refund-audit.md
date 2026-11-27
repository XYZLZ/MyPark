# M4 Slice 4 — Monitoring: Alerts, Admin Refund and Audit Log. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build M4 slice 4 (Monitoring) on `feat/m4-monitoring`. It covers:
- the reconciliation alerts list, detail and resolve (FR-ADMIN-9), including the `sensor_drift` lock order;
- the admin refund that settles late-charge alerts (M4-16);
- the read-only audit log (FR-ADMIN-10);
- the Alertas and Auditoría pages, and the header bell as a link.

**Architecture:**
- Contract first. The five operations go into `apps/server/api/openapi.yaml` with `x-mypark-pending: m4-monitoring`. Task 9 removes the markers when it serves them.
- **Go.**
  - A new feature `internal/features/monitoring` owns the alert views, the resolve action, the admin refund and the audit list, with its own `queries/monitoring.sql`. It is a new package because `payments` already imports `alerts`, so an alerts service that reads refund rules would create an import cycle.
  - The refund rules are a pure function in `payments` (`RefundEligibility`). The alert detail and the refund action both call it, so the web never copies the rules.
  - The refund processor (`payments/postgres/refunds.go`) learns to finalize a refund of a `failed` payment (N8), so a late-charge refund can settle at all.
  - The admin stream needs no server change: the `reconciliation_alerts_notify_changed` trigger (00012) already sends `alert_changed` when `resolved_at` changes.
- **Web.** Two routes under Monitoreo and Configuración: `/admin/alerts[/id]` and `/admin/settings/audit`. They reuse the admin BFF, `ReasonDialog`, `FilterBar`, `LoadMore`, `AdminStatusPill` and the live manager.
- No mobile change apart from the shared `errors.*` keys.

**Tech Stack:** Go 1.27, pgx/v5, sqlc, goose, PostgreSQL 18; Next.js 16, React 19, next-intl 4, TanStack Query 5, zod 4, Tailwind 4, vitest. No new dependency. Expo dependency versions are not touched (drift deferred to M5 by the user).

**Spec:** `docs/superpowers/specs/2026-11-24-m4-admin-analytics-tariffs-design.md`, cited as "design §N" or "M4-N". Slice 4 is the §11 row "4 Monitoring", §6.2 (slice 4 row), §6.4, §7, §9.1, §9.4 (Alerts), §10, §13, §14, M4-7, M4-16, M4-19..21, M4-31, M4-32, M4-34..36.
- Also binding:
  - `docs/spec.md` FR-ADMIN-9, FR-ADMIN-10, §8 M4 and §10.2 items 45 to 47 (P, C and A rulings where relevant; item 45.23 lists the slice-4 carry-overs);
  - `docs/architecture.md`;
  - `docs/policies.md` (§1.8 audited personal-data reads; refund rules).
- Template: `docs/superpowers/plans/2026-11-26-m4-analytics-reports-csv.md`.

## Plan decisions (gaps and contradictions resolved while planning)

| # | Decision | Why |
|---|---|---|
| N1 | **Pending markers.** Operations carry `x-mypark-pending: m4-monitoring`. Task 1 re-adds a temporary `inProgressSlice = "m4-monitoring"` skip to `TestOpenAPI_NoPendingOperations` (slice 3 deleted its own), and Task 16 deletes it | The test fails as soon as Task 2 publishes the pending operations |
| N2 | **Alert list** `GET /v1/admin/reconciliation?state&kind&limit&cursor`.<br>- `state` is `open` (default) or `resolved`. `kind` is optional, one of the four kinds. Anything else is `422 validation.failed` (`oneof`).<br>- Order: open by `(opened_at desc, public_id desc)`, resolved by `(resolved_at desc, public_id desc)`. Cursor `keyset.Encode(t, public_id)`, limit `keyset.ParseAdminLimit` (M4-31).<br>- Row `AlertSummary`: `id`, `kind`, `reason` (`details.reason` or null), `state`, `opened_at`, `resolved_at`, and the subject ids `reservation_id`, `stay_id`, `payment_id` lifted from `details` (null when absent).<br>- Not audited: `details` holds public ids and short codes only (item 45.23) | Plain list pages without a search are not audited (M4-34) |
| N3 | **Alert detail** `GET /v1/admin/reconciliation/{id}`.<br>- `AlertDetail` = `AlertSummary` + `details` (the string map as stored), `resolved_by` (`{id, email}` of the admin, or null), `resolution_note`, `automatic` (true when resolved with `resolved_by` null), and `refund`.<br>- `refund` is null unless `details.payment_id` is set. Otherwise it is `RefundEligibility {payment_id, amount_cents, eligible, reason}` from `payments.RefundEligibility` (N6), computed for the current state of the payment.<br>- A malformed id, an unknown id or another lot's alert is the same `404 alert.not_found`. Not audited (N2) | One server rule. No oracle on other lots |
| N4 | **Resolve** `POST /v1/admin/reconciliation/{id}/resolve {note}`.<br>- The body field stays `note` (design §6.2). It follows the `admin.ParseReason` rules (3..500 runes, trimmed, else `422 admin.reason_required`), because M4-7 requires a reason on every mutation.<br>- The note goes to `resolution_note` **and** the audit `reason`.<br>- Steps, in one transaction with `admin.SetTxLimits`:<br>  1. An unlocked read of `lot_id` and `kind` by public id (both immutable). Unknown → 404.<br>  2. If `kind = sensor_drift`: `LockReconciliationState(lot)`, then `UpsertReconciliationState(lot, null)` (carry-over 1, M4-36). This is the reconciliation job's order: state row first, alert second.<br>  3. `ResolveAlert … where public_id = @id and lot_id = @lot and resolved_at is null returning …`. Zero rows → `409 alert.already_resolved {resolved_at}`, and the transaction rolls back (so the drift state is untouched).<br>  4. Audit `alert.resolved` (entity_type `reconciliation_alert`, entity_id the public id, `before {state: open}`, `after {state: resolved, kind, reason}`).<br>- Answers `AlertDetail`. The trigger notifies `alert_changed`. Rate limit `AdminWriteUser` | Lock order from `ops/reconcile.go`. The reason rule from M4-7 |
| N5 | **Quiet period** (M4-36). After a drift resolve, `drift_since` is null. If the gap still holds, the next job run sets `drift_since = now`, so a new alert can open no sooner than 10 minutes after the resolve | Design M4-36, pinned by a test in Task 6 and the scenario in Task 10 |
| N6 | **Refund eligibility** (M4-16, carry-overs 2 and 3, U1). `payments.RefundEligibility(in EligibilityInput) Eligibility` answers in this order, first match wins:<br>1. `kind = parking_fee` → `not_gateway` (the processor's claim inner-joins `reservations`, so it would never be claimed).<br>2. `idempotency_key` or `provider_ref` starts with `hist:` → `history` (seeded rows have no `sim_gateway_charges` row).<br>3. `status = pending` → `pending` (this covers `apply_failed`: the charge may still be applied).<br>4. A live refund `pending` → `refund_in_progress`; `succeeded`, or `status = refunded` → `already_refunded`.<br>5. An open `refund_failed` alert on the payment with reason `finalize_failed` → `already_returned` (the gateway refunded, and the books failed; a second refund would be refused by the gateway's one-refund-per-charge rule, or doubled by a real one).<br>6. Eligible: `status = succeeded` with an open `max_attempts` alert, or `status = failed` with an open `duplicate_charge`, `orphan_charge` or `gateway_inconsistent` alert.<br>7. Otherwise → `no_open_alert`.<br>The reasons are the enum `NotRefundableReason` | Every refusal has a code, a test and a plain-language line in the UI |
| N7 | **Admin refund** `POST /v1/admin/payments/{id}/refund {reason, alert_id?}`.<br>- Steps, in one transaction with `SetTxLimits`:<br>  1. An unlocked read of the payment by public id in the pilot lot (`reservations.lot_id`). Unknown, malformed or another lot → `404 payment.not_found`.<br>  2. **Locks, design §8.1 order:** `LockReservationOfFee` (reservation), then `LockPaymentForRefund` (payment).<br>  3. Re-read the status, the live refund and the open `refund_failed` alerts naming the payment, then `RefundEligibility`. Not eligible → `409 payment.not_refundable {reason}`.<br>  4. `alert_id`, when sent, must be one of those open alerts. Unknown, another payment's or another kind → `404 alert.not_found`. Already resolved → `409 alert.already_resolved`.<br>  5. `QueueRefund(full amount, admin_override, now)`. A `refunds_payment_live_key` unique violation (a race past the lock) → `409 payment.not_refundable {reason: refund_in_progress}`.<br>  6. Resolve **every** open `refund_failed` alert naming the payment (`resolved_by` the admin, `resolution_note` the reason). That is the alert-id rule of M4-16 extended to duplicates, through the existing `reconciliation_alerts_open_payment_idx`.<br>  7. One audit row `payment.refunded_by_admin` (entity_type `payment`, `before {status, open_alert_ids}`, `after {refund_id, amount_cents, refund_reason: admin_override, resolved_alert_ids}`, `reason`).<br>- Answers `AdminRefundResult {payment_id, refund {id, status: pending, amount_cents, reason}, resolved_alert_ids}`.<br>- The refund processor settles it later and sends `refund_succeeded` (a deleted owner gets no email, M3). If the refund fails for good, the processor opens a new `max_attempts` alert, which can be refunded again.<br>- Rate limit `AdminWriteUser` | Lock order of design §8.1, then alerts last. The reservation lock keeps `lateCharge` from queueing a refund at the same time |
| N8 | **Finalizing a refund of a `failed` payment** (U2). Every late-charge alert (`duplicate_charge`, `orphan_charge`, `gateway_inconsistent`) names a payment in status `failed`: `ErrSuccessAfterFinal` is only raised for a `failed` payment (`reservations/apply.go` `settled`, `lateCharge`). Today `RefundRepo.Succeed` calls `MarkPaymentRefunded`, which matches only `succeeded`. It treats zero rows as an error, so a late-charge refund would end `finalize_failed`, and the exit criterion could never pass.<br>- Change: `LockPaymentForRefund` returns `status`. `succeeded` → `MarkPaymentRefunded` (unchanged). `failed` → no payment update: the payment stays `failed` (its `failed_at`/`failure_code` checks still hold) and the succeeded refund row is the money record. Any other status → the existing error.<br>- Analytics (A8): `RevenueRefunds` gains `and p.status <> 'failed'`, because the gross never counted that charge. The cohort query already counts only `succeeded`/`refunded` payments. | Without it M4-16 cannot settle anything but `max_attempts` |
| N9 | **Audit list** `GET /v1/admin/audit?actor&action&entity_type&entity_id&from&to&limit&cursor` (M4-32).<br>- `actor`: a UUID matches the actor's public id. A value with `@` (at most 254 chars) matches `users.email` exactly (citext). Anything else → `422 validation.failed {field: actor, rule: pattern}`.<br>- `action`: a prefix matching `^[a-z_]+(\.[a-z_]*)?$`, at most 60 chars. SQL uses `action like @pattern` with `_` escaped in Go (`\_`), so `reservation.cancelled_by_` matches literally.<br>- `entity_type` `^[a-z_]{1,40}$` (exact); `entity_id` `^[A-Za-z0-9_.:-]{1,100}$` (exact).<br>- `from` and `to`: optional lot-local dates, inclusive, as `[from 00:00, to+1 00:00)` in the lot time zone. A malformed date → `pattern`. `from > to` → `validation.failed {field: to, rule: after, param: from}` (the slice-1 `after` rule). No length cap and no future check.<br>- Order `(occurred_at desc, id desc)`, cursor `keyset.EncodeID`. Each row's `id` is that same opaque string, so the internal bigint never leaves the server.<br>- `AuditEntry`: `id`, `occurred_at`, `actor {kind, id, email}`, `action`, `entity_type`, `entity_id`, `reason`, `before`, `after`, `request_id`. No `ip` (U6).<br>- `actor.email` is set only for an actor whose role is `admin`. A driver actor shows its public id (U6).<br>- An `actor` email filter on the **first page** (no cursor) writes `admin.searched` with `admin.QueryHash` and `after {scope: "audit", fields: ["actor"]}`. Other filters are not audited.<br>- The read runs inside `InTx` + `SetTxLimits`, so the 2 s statement timeout bounds it | M4-32 and M4-34. Slice 2 wrote `admin.searched` per page (item 46.6), and new code writes it once per search |
| N10 | **Audit index** (design §5.2). Task 10 runs `EXPLAIN (ANALYZE, BUFFERS)` on a scratch database with 200,000 generated audit rows. It adds `00014_audit_indexes.sql` with `(action text_pattern_ops, occurred_at desc)` only if the action-prefix query for a rare action (≤ 0.1% of rows), with `limit 50`, has a median of 5 runs ≥ 250 ms. The outcome goes into item 48 | The design allows the index only on evidence |
| N11 | **Rate limits.** The three `GET` routes are plain `AdminOnly`, like the other admin lists. Resolve and refund use `ratelimit.AdminWriteUser` (60/min) | Design §13 |
| N12 | **Live updates.** No server change (N-Architecture). In the web live manager, an `alerts` frame also invalidates `adminKeys.alertsAll`. A resolve or refund mutation invalidates `alertsAll`, the alert detail and, when set, the reservation detail | The bell already counts from the frame (slice 1) |
| N13 | **Nav** (M4-4, design §9.1). Monitoreo gains **Alertas** (`alerts`, `/admin/alerts`) first, before Estadías and Simulador. Configuración gains **Auditoría** (`settingsAudit`, `/admin/settings/audit`) last. The bell becomes a link to `/admin/alerts` with the accessible name "Alertas abiertas: N" (this reverses P11, item 45.11) | Only finished sections are listed (slice-1 U6) |
| N14 | **Alerts page** (design §9.4).<br>- The open view groups the loaded rows by kind in a fixed order: `refund_failed`, `reservation_unadmitted`, `stay_overrun`, `sensor_drift` (money first). Each group has a heading with its count of loaded rows. "Cargar más" appends and regroups.<br>- The resolved view is a flat list.<br>- Filters in the URL: `state` tabs (Abiertas / Resueltas) and a kind select | Open alerts are few, so client grouping over keyset pages is enough. No extra endpoint |
| N15 | **Alert detail page.** `details` shows as labelled fields. Known keys: `reservation_id` and `stay_id` (links to the existing detail pages), `payment_id`, `refund_id`, `occupied`, `sensor_occupied`, `since`, `status`, `live_fee_status`, `reason`. Any other key shows as raw key and value.<br>- Actions on an open alert: **Resolver** (a `ReasonDialog` with the label "Nota"), and **Reembolsar RD$X** when `refund.eligible` (a `ReasonDialog` whose consequence reads "Se reembolsarán RD$150,00 a la tarjeta del pago. Las alertas abiertas de este pago se resolverán."). A not-eligible refund shows its reason in plain words.<br>- An open `stay_overrun` alert shows a warning with a link to the stay ("Cierra la estadía primero o la alerta volverá a abrirse", U3) | Design §9.4 and item 45.23 |
| N16 | **`ReasonDialog` label.** It gains an optional `label` prop (default "Motivo"). The hint "No incluyas datos personales" stays (M4-35) | The resolve dialog asks for a note |
| N17 | **Audit page.** A filter bar synced to the URL: actor (text), action (a select of the known prefixes from `AUDIT_ACTION_PREFIXES`, plus "Todas"), entity type (a select from `AUDIT_ENTITY_TYPES`), entity id (text), and from and to (dates). The table shows date, actor, action, entity, reason. An expand button per row shows `before`/`after` as formatted JSON. `reservation`, `stay`, `user` and `reconciliation_alert` entities link to their pages. Below 640 px rows stack as cards | M4-32 |
| N18 | **Exit-criterion scenarios** (design §14). Two tests in `cmd/api`:<br>- `TestScenario_SensorDriftOpensOneAlert` runs the simulator `sensor_drift` scenario on the scenario rig and calls the reconciler once per fake minute. `DriftSensors(3, 0.1)` picks stuck-occupied or stuck-free at random, so the faults can cancel out. The implementer probes seeds 1..50 once, picks the first seed whose \|gap\| ≥ 3 holds for at least 15 fake minutes within the first virtual hour, and pins it with a comment.<br>- `TestScenario_LateChargeSettledByRefund` builds the `duplicate_charge` case of `TestApply_LateChargeWhileRepaid` (`cmd/api/pay_apply_test.go`), refunds through the endpoint and runs the refund processor | Design §11 "done when" and §14 scenario rows |

## Decisions for the user

Recommendations first. Each U-item is pending until the user answers.

All U1–U9 approved by the user as recommended (2026-11-27). U9 still needs the second developer's approval (recorded as pending in spec §10.2 item 48).

- **U1. Which payments the admin refund accepts.**
  - Recommended: only a payment named by an open `refund_failed` alert whose reason can be settled (N6 step 6).
  - Why: M4-16 is the alert settlement path. A general refund on any succeeded fee would bypass the cancel refund rules (M4-37, `policies.md` "refund per the rules, unless the admin overrides with a written reason"), and a confirmed reservation would keep a refunded fee.
  - Alternative: also accept a `succeeded` fee of a terminal reservation (`completed`, `expired_no_show`, cancelled without refund) as a goodwill refund.
- **U2. A refund of a `failed` (late-charge) payment** (N8).
  - Recommended: the payment stays `failed`, and the succeeded refund row records the money returned. Revenue excludes refunds of `failed` payments.
  - Consequence: the driver's receipts show that payment as "fallido" with a succeeded refund under it. That is accurate (the charge was refused by MyPark and returned) and needs no client change.
  - Alternative: a new payment status `refunded_late`. It needs a migration, changes to four check constraints and the live-fee index, and client changes.
- **U3. Resolving a `stay_overrun` alert while the stay is still over.**
  - Recommended: allow it, and show the warning and the stay link (N15). The job reopens it the next minute, which is the honest state.
  - Alternative: `409 alert.condition_active` until the stay is closed. It is one more code and a lookup per resolve.
- **U4. Carry-over: a transient `apply_failed` alert stays open after a later success.**
  - Recommended: defer to M5. In this slice staff resolve it with a note, and the detail explains that the charge may have been applied later ("Revisa la reserva: si está confirmada, el cobro ya se aplicó").
  - Alternative: in scope. The reconcile job would resolve it as `automatic` after a successful apply, with an `alert.resolved` audit row from the system actor.
- **U5. Carry-over: a gateway *failed* outcome whose apply keeps failing is not moved to the back of the reconcile batch.**
  - Recommended: defer to M5 (no alert exists for that case, so ordering by alert does not apply).
- **Closed, not a U-item:** the index on alerts `details->>'payment_id'` already exists (`reconciliation_alerts_open_payment_idx`, 00012). CLAUDE.md still lists it as open; Task 15 fixes that line.
- **U6. What the audit list shows** (N9).
  - Recommended: the actor's email only for admin actors. A driver actor shows its public id and links to its user page, which writes `user.viewed` (M4-34). No `ip` column.
  - Why: the audit screen should not become an unaudited way to read driver emails.
  - Alternative: show every actor's email, and audit each audit-list page as a personal-data read.
- **U7. The spec §8 exit box "sensor drift raises an alert; a late-charge alert is settled by refund".**
  - Recommended: tick it from tests, as the tariff and heatmap boxes were: `TestScenario_SensorDriftOpensOneAlert` and `TestScenario_LateChargeSettledByRefund`. The demo still shows both.
  - Alternative: tick it only after the demo runs.
- **U8. No mockup for Alertas and Auditoría.**
  - Recommended: approve the layout in Tasks 12 and 14 (design §9.4 and N14 to N17, built from the existing list and detail screens) without a new mockup.
  - Alternative: a quick HTML mockup before Task 12.
- **U9. Contract additions** beyond design §6.2 and §6.4 need both developers' approval:
  - the code `alert.not_found`;
  - `payment.not_refundable` `details.reason` with the seven N6 values;
  - `alert.already_resolved` `details.resolved_at`;
  - the `refund` eligibility block and `automatic` on the alert detail (N3);
  - the `AuditEntry` shape with no `ip` and the admin-only email (N9, U6);
  - the `actor`, `action`, `entity_type` and `entity_id` patterns;
  - the subject ids on `AlertSummary` (N2).
  - Precedent (slices 2 and 3): the user's approval suffices to start the web tasks, and the second developer's approval is recorded as pending in item 48 until given.

## Global Constraints

- **Skills.**
  - Go: `.claude/skills/golang-patterns/SKILL.md`, `.claude/skills/golang-pro/SKILL.md`, `C:\Users\benja\.claude\skills\go-testing\SKILL.md`.
  - SQL and the optional migration: `.claude/skills/supabase-postgres-best-practices/SKILL.md`, `sql-optimization-patterns`.
  - Web: `next-best-practices`, `react-best-practices`, `composition-patterns`, `tailwind-css-patterns`, `accessibility`, `zod`.
  - Every task: `superpowers:test-driven-development`. The repo docs win over any skill.
- **Go.**
  - Go 1.27, module `github.com/XYZLZ/MyPark/apps/server`, modern idioms (`errors.AsType`, `t.Context()`). No new module.
  - Business time is always `clock.Clock` `@now` (spec item 40.3). `resolved_at` and the refund times use it.
  - The lot comes from `admin.PilotLot` (P10), its time zone from `admin.Lot.Timezone`.
  - Lock order (design §8.1): lot, reservation, slots, payment, refund, then alerts. A `sensor_drift` resolve locks `reconciliation_state` before the alert (N4).
- **Admin actions.**
  - Services re-check `admin.Require(p)`.
  - Each mutation writes exactly one audit row in its own transaction, with `reason` (M4-7). `before`/`after` hold public ids, statuses, kinds and amounts only.
  - Routes use `router.Policy{Roles: router.AdminOnly}` (reads) or `{..., Limit: &ratelimit.AdminWriteUser}` (mutations), and each gets its rows in `cmd/api/authz_matrix_test.go`.
- **Contract.**
  - Bodies are strict JSON (`httpx.DecodeJSONStrict`).
  - Every new code gets `errors.<code>` in es-DO and en in **both** `apps/web/src/i18n/messages/` and `apps/mobile/src/lib/i18n/locales/` (P8).
  - Run `npm run gen:contracts` after every `openapi.yaml` edit, and commit the generated files.
- **Web.**
  - UI copy only via i18n (es-DO source, en). `admin.alerts.*` and `admin.audit.*` are web-only.
  - Tokens only (`check:tokens`), with no new tokens.
  - Times are shown in `America/Santo_Domingo`, money with `formatMoney`.
  - Tests stub at the fetch boundary (`stubFetch`/`jsonResponse`) with fixtures from `@mypark/contracts/fixtures`.
  - Layout at 360 px and 1280 px is covered by vitest class assertions (P12), with no horizontal page scroll.
- **Go commands.** Run from `apps/server` with the slice-1 helper:

  ```bash
  gox() { MSYS_NO_PATHCONV=1 docker run --rm -v "$(cd ../.. && pwd -W)":/repo -w /repo/apps/server \
    -v mypark-gomod:/go/pkg/mod -v mypark-gocache:/root/.cache/go-build \
    -e TEST_DATABASE_URL='postgres://postgres:test@host.docker.internal:55432/postgres?sslmode=disable' \
    golang:1.27 "$@"; }
  ```

  - sqlc: `gox go tool sqlc generate -f internal/infrastructure/database/sqlc.yaml`.
  - Error codes: `gox go generate ./internal/domain/errcodes/...`.
  - The test DB: `docker run -d --name mypark-pg-test -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:18`.
  - LSP diagnostics are stale. Trust `gox go test` and `npm run typecheck`.
- **Test scope (user rule, 2026-11-26).**
  - Each task runs only its new tests plus the tests that cover existing code it changes.
  - The full suites run twice: the Go suite at the end of Task 10 (the last backend task) and the JS suites at the end of Task 14 (the last client task).
  - Task 16 runs the CI-equivalent checks.
- **Commits.**
  - Conventional Commits, scopes `server|contracts|web|mobile|docs`.
  - **No Co-Authored-By and no AI attribution of any kind**, even if a tool reminder asks for one.
  - One work-unit commit per task, at most about 400 hand-written lines (generated files don't count).
- **Sensitive tasks.**
  - **Opus review:** Task 3 (refund finalization), Task 6 (lock order), Task 7 (money), Task 9 (the HTTP edge) and Task 11 (the BFF allow-list).
  - Tasks 7 and 11 also get `review-risk`.

## Review Focus

1. **Two staff act on the same alert at once.**
   - Input: two resolves of one alert; a resolve racing a refund that also resolves it; two refunds of one payment.
   - Expected: exactly one succeeds. The other gets `409 alert.already_resolved` or `409 payment.not_refundable {refund_in_progress}`. One refund row, one audit row per success.
   - Tests: Task 6 `TestResolve_ConcurrentOnlyOneWins`; Task 7 `TestAdminRefund_ConcurrentOnlyOneRefund`.
2. **Resolving drift while the job runs.**
   - Input: a `sensor_drift` resolve while `Reconciler.Run` holds the state row.
   - Expected: no deadlock. The resolve waits at most 1 s (lock timeout) or wins, `drift_since` ends null, and no second drift alert opens before 10 minutes.
   - Tests: Task 6 `TestResolve_DriftClearsStateFirst`, `TestResolve_DriftRaceWithReconciler`; Task 10 the drift scenario.
3. **Refunding the wrong thing.**
   - Input: a seeded `hist:` payment, a parking fee, a pending (`apply_failed`) payment, a `finalize_failed` alert, a payment already refunded, another lot's payment, an `alert_id` of another payment.
   - Expected: the N6/N7 code for each, and no refund row, no alert change and no audit row.
   - Tests: Task 4 `TestRefundEligibility`; Task 7 `TestAdminRefund_Refusals`.
4. **A late-charge refund all the way through.**
   - Input: a `duplicate_charge` alert, refunded by an admin, then the processor runs.
   - Expected: the refund succeeds, the payment stays `failed`, the sim charge is refunded once, the alert is resolved, and revenue for the day is unchanged.
   - Tests: Task 3 `TestRefundSucceed_FailedPaymentStaysFailed`, `TestAnalytics_RevenueIgnoresLateChargeRefund`; Task 10 `TestScenario_LateChargeSettledByRefund`.
5. **Audit filters with awkward input.**
   - Input: an action prefix with `_` (`reservation.cancelled_by_`), an unknown email, a driver's email, `from > to`, a single day at the lot's midnight edge.
   - Expected: `_` matches literally; an unknown email gives an empty page (not 404); a driver actor's row has no email; the `after` error; a row at 23:59 local is inside its day and one at 00:00 the next day is not.
   - Tests: Task 5 `TestParseAuditFilter`; Task 8 `TestAuditList_Filters`, `TestAuditList_DayBounds`, `TestAuditList_ActorEmailOnlyForAdmins`.

---

## File Structure

```
apps/server/
├─ api/openapi.yaml                                            # T2; markers removed in T9
├─ cmd/api/{main.go, openapi_test.go, authz_matrix_test.go, envelope_test.go,
│          admin_alerts_test.go, admin_refund_test.go, admin_audit_test.go,
│          scenario_monitoring_test.go}                         # T1, T9, T10
├─ internal/domain/errcodes/{errcodes.go, errcodes_test.go}    # T1
├─ internal/features/audit/audit.go                            # T1 (AlertResolved, PaymentRefundedByAdmin)
├─ internal/features/payments/{eligibility.go, eligibility_test.go}   # T4
├─ internal/features/payments/postgres/{refunds.go, repo_test.go}     # T3
├─ internal/features/analytics/service_test.go                 # T3 (revenue case)
├─ internal/features/monitoring/
│  ├─ filters.go, filters_test.go                              # T5 (pure parsing)
│  ├─ service.go, alerts.go, alerts_test.go                    # T5 list/detail
│  ├─ resolve.go, resolve_test.go                              # T6
│  ├─ refund.go, refund_test.go                                # T7
│  ├─ auditlog.go, auditlog_test.go                            # T8
│  └─ http.go                                                  # T9
├─ internal/infrastructure/database/{queries/{monitoring.sql, payments.sql, analytics.sql}, dbgen/,
│     migrations/00014_audit_indexes.sql (only if T10 needs it)}
└─ scripts/covergate.sh                                        # T16
packages/contracts/src/{error-codes.ts, openapi.d.ts, index.ts, m4/{monitoring.ts, monitoring.test.ts},
                        m4.types.test.ts, fixtures/{m4.ts, index.ts}}
apps/web/src/
├─ lib/admin-bff/{allowlist.ts, allowlist.test.ts}                                  # T11
├─ features/admin/{api.ts, api.test.ts, keys.ts}, features/admin/live/{manager.ts, manager.test.ts}  # T11
├─ components/shell/{nav-items.ts, nav-items.test.ts, NavIcon.tsx, AlertBell.tsx, AlertBell.test.tsx}  # T12
├─ components/admin/{ReasonDialog.tsx, ReasonDialog.test.tsx}                       # T13
├─ features/admin/alerts/{AlertsList.tsx, AlertDetail.tsx, AlertFields.tsx, ResolveAction.tsx,
│                         RefundAction.tsx, alert-copy.ts, alerts.test.tsx}         # T12, T13
├─ features/admin/audit/{AuditList.tsx, AuditFilters.tsx, audit.test.tsx}           # T14
├─ app/[locale]/(admin)/admin/{alerts/page.tsx, alerts/[id]/page.tsx, settings/audit/page.tsx}
└─ i18n/messages/{en,es-DO}.json
apps/mobile/src/lib/i18n/locales/{en,es-DO}.json                                     # T1 (errors keys only)
docs/{spec.md, architecture.md, m4-demo-script.md}, CLAUDE.md                        # T15
```

---

## Task 1: Contract part 1 — codes, audit actions, the in-progress skip, error copy

Design §6.4, N1, N4, N7. About 120 lines.

**Files:**
- Modify: `internal/domain/errcodes/{errcodes.go,errcodes_test.go}`, `packages/contracts/src/error-codes.ts` (generated), `internal/features/audit/audit.go`, `cmd/api/openapi_test.go`
- Modify: `apps/web/src/i18n/messages/{en,es-DO}.json`, `apps/mobile/src/lib/i18n/locales/{en,es-DO}.json`

**Interfaces:**
- Produces:
  - `errcodes.AlertNotFound = "alert.not_found"`, `errcodes.AlertAlreadyResolved = "alert.already_resolved"`, `errcodes.PaymentNotRefundable = "payment.not_refundable"`.
  - `audit.AlertResolved = "alert.resolved"`, `audit.PaymentRefundedByAdmin = "payment.refunded_by_admin"`, under a "M4 slice 4" comment.
  - In `openapi_test.go`, `const inProgressSlice = "m4-monitoring"`. `TestOpenAPI_NoPendingOperations` skips operations whose marker equals it.
- Copy (both apps):
  - `errors.alert.not_found` = "No encontramos esa alerta." / "We couldn't find that alert."
  - `errors.alert.already_resolved` = "Otra persona ya resolvió esta alerta." / "Someone already resolved this alert."
  - `errors.payment.not_refundable` = "Este pago no se puede reembolsar desde aquí." / "This payment can't be refunded from here."

- [ ] **Step 1: Write the failing tests**

```go
func TestCatalog_M4Monitoring(t *testing.T)         // the three codes in Catalog(), <domain>.<reason>, no duplicates
func TestOpenAPI_InProgressSliceOnly(t *testing.T)  // a marker other than "m4-monitoring" still fails NoPendingOperations (table over a fake op list)
```

- [ ] **Step 2: Run** `gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'Catalog_M4Monitoring|InProgressSlice'` → FAIL.
- [ ] **Step 3: Implement.** Add the codes, run `gox go generate ./internal/domain/errcodes/...`, add the audit constants and the copy.
- [ ] **Step 4: Run** `gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'Catalog|OpenAPI' && npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): add the m4 monitoring error codes and audit actions"`

---

## Task 2: Contract part 2 — the five operations, schemas, zod and fixtures

Design §6.2 slice-4 row, N2–N9. Two commits: (a) yaml + `gen:contracts`, (b) zod + fixtures. Ends with the U9 approval.

**Files:**
- Modify: `apps/server/api/openapi.yaml`, `packages/contracts/src/{openapi.d.ts (generated), index.ts, m4.types.test.ts}`, `packages/contracts/src/fixtures/{m4.ts,index.ts}`
- Create: `packages/contracts/src/m4/{monitoring.ts,monitoring.test.ts}`

**Interfaces:**
- **Operations**, tag `admin`, `x-mypark-pending: m4-monitoring`:
  - `listAlerts GET /v1/admin/reconciliation` (query `state`, `kind`, `limit`, `cursor`)
  - `getAlert GET /v1/admin/reconciliation/{id}`
  - `resolveAlert POST /v1/admin/reconciliation/{id}/resolve` (body `ResolveAlertRequest`; 404, 409, 422, 429)
  - `refundPayment POST /v1/admin/payments/{id}/refund` (body `AdminRefundRequest`; 404 `payment.not_found` or `alert.not_found`, 409 `payment.not_refundable` or `alert.already_resolved`, 422, 429)
  - `listAuditEntries GET /v1/admin/audit` (query `actor`, `action`, `entity_type`, `entity_id`, `from`, `to`, `limit`, `cursor`)
- **Schemas:**
  - `AlertKind`: `reservation_unadmitted|refund_failed|sensor_drift|stay_overrun`. `AlertState`: `open|resolved`.
  - `AlertSummary {id: uuid, kind, reason: string|null, state, opened_at, resolved_at: date-time|null, reservation_id: uuid|null, stay_id: uuid|null, payment_id: uuid|null}`.
  - `NotRefundableReason`: `not_gateway|history|pending|refund_in_progress|already_refunded|already_returned|no_open_alert`.
  - `RefundEligibility {payment_id: uuid, amount_cents: integer, eligible: boolean, reason: NotRefundableReason|null}` (`reason` null exactly when `eligible`).
  - `AlertDetail = AlertSummary + {details: {additionalProperties: string}, resolved_by: {id: uuid, email: string}|null, resolution_note: string|null, automatic: boolean, refund: RefundEligibility|null}`.
  - `ResolveAlertRequest {note: string 3..500}`; `AdminRefundRequest {reason: string 3..500, alert_id?: uuid}` (`additionalProperties: false`).
  - `AdminRefundResult {payment_id: uuid, refund: {id: uuid, status: pending, amount_cents, reason: admin_override}, resolved_alert_ids: uuid[]}`.
  - `AuditEntry {id: string, occurred_at, actor: {kind: user|admin|system|anonymous, id: uuid|null, email: string|null}, action, entity_type: string|null, entity_id: string|null, reason: string|null, before: object|null, after: object|null, request_id: string|null}`.
  - `PaymentNotRefundableDetails {reason: NotRefundableReason}`; `AlertAlreadyResolvedDetails {resolved_at: date-time}`.
  - Document N4 (drift lock order and the quiet period), N6, N7 and N9 in the operation descriptions.
- **Zod exports** in `m4/monitoring.ts`, each with a `z.output` type:
  - `alertSummarySchema`, `alertDetailSchema`, `adminRefundResultSchema`, `auditEntrySchema`, `paymentNotRefundableDetailsSchema`, `alertAlreadyResolvedDetailsSchema`, `resolveAlertRequestSchema`, `adminRefundRequestSchema`;
  - constants `ALERT_KINDS`, `ALERT_STATES`, `REFUND_FAILED_REASONS = ['max_attempts','finalize_failed','apply_failed','duplicate_charge','orphan_charge','gateway_inconsistent'] as const`, `NOT_REFUNDABLE_REASONS`, `AUDIT_ENTITY_TYPES = ['analytics','device','employee_card','lot','lot_closure','payment','policy_version','reconciliation_alert','reservation','session','space','stay','tariff_version','user'] as const`, `AUDIT_ACTION_PREFIXES = ['admin.','alert.','analytics.','auth.','card.','device.','gate.','lot.','payment.','policy.','reservation.','space.','stay.','tariff.','user.'] as const`.
- **Fixtures** (`fixtures/m4.ts`):
  - `alertListFixture`: 4 open alerts, one per kind; the `refund_failed` one has reason `duplicate_charge`.
  - `alertDetailDuplicateChargeFixture`: `refund {eligible: true, amount_cents: 15000}`.
  - `alertDetailFinalizeFailedFixture`: `refund {eligible: false, reason: already_returned}`.
  - `alertDetailDriftFixture` (details `occupied`, `sensor_occupied`, `since`; `refund: null`), `alertDetailOverrunFixture` (details `stay_id`, `status`, `since`).
  - `alertResolvedFixture`: resolved by an admin with a note; `alertAutoResolvedFixture`: `automatic: true`, `resolved_by: null`.
  - `adminRefundResultFixture`; `auditPageFixture`: 3 entries (an admin cancel with reason, a driver login with `actor.email` null, a system entry).
  - `paymentNotRefundableErrorFixture` (reason `history`), `alertAlreadyResolvedErrorFixture`.

- [ ] **Step 1: Write the failing tests**

```ts
test('every m4 monitoring fixture parses with its schema')
test('refundEligibility: reason is null exactly when eligible')          // {eligible: true, reason: 'history'} is an issue
test('alertDetailSchema rejects a non-string details value')              // details {occupied: 3} is an issue
test('adminRefundRequestSchema: reason 3..500 after trim; unknown key is an issue')
test('auditEntrySchema accepts a system actor with null id and email')
// m4.types.test.ts: AlertDetail, AdminRefundResult, AuditEntry keys match their schema outputs
```

- [ ] **Step 2: Run** `npm test -w packages/contracts` → FAIL.
- [ ] **Step 3: Implement** the yaml, run `npm run gen:contracts`, then the zod schemas and fixtures.
- [ ] **Step 4: Run** `npm test -w packages/contracts && npm run typecheck -w packages/contracts && gox go test ./cmd/api/ -run OpenAPI` → PASS.
- [ ] **Step 5: Commit**, twice: `git commit -m "feat(contracts): publish the m4 monitoring operations as pending"`, then `git commit -m "feat(contracts): add the m4 monitoring zod schemas and fixtures"`. Ask for the U9 approval before Task 11.

---

## Task 3: Finalize a refund of a late-charge payment

**Opus review.** N8, U2, Review Focus 4. About 150 lines.

**Files:**
- Modify: `internal/infrastructure/database/queries/payments.sql` (`LockPaymentForRefund` returns `id, status`), `queries/analytics.sql` (`RevenueRefunds`), `dbgen/*`, `internal/features/payments/postgres/{refunds.go,repo_test.go}`, `internal/features/analytics/service_test.go`

**Interfaces:**
- `RefundRepo.Succeed(ctx, c payments.RefundClaim, providerRef string, now time.Time) (bool, error)` keeps its signature. After the payment lock: `succeeded` → `MarkPaymentRefunded` (must touch 1 row, as today); `failed` → no payment update; any other status → the existing "payment is not succeeded" error.
- `RevenueRefunds` adds `and p.status <> 'failed'`.

- [ ] **Step 1: Write the failing tests** (Postgres 18)

```go
func TestRefundSucceed_FailedPaymentStaysFailed(t *testing.T)
// a failed/not_submitted fee payment with a claimed refund → Succeed true; refund succeeded with provider_ref;
// payment status failed, failure_code not_submitted, refunded_at null (all checks hold)
func TestRefundSucceed_SucceededPaymentBecomesRefunded(t *testing.T) // unchanged behavior: status refunded, refunded_at = now
func TestRefundSucceed_PendingPaymentErrors(t *testing.T)            // a pending payment → error, refund still pending
func TestAnalytics_RevenueIgnoresLateChargeRefund(t *testing.T)
// fee A succeeded 15000 on 2026-11-23; failed payment B (late charge) refunded (succeeded) 15000 on 2026-11-23
// → reservation_fee gross 15000, refunds 0, net 15000
```

- [ ] **Step 2: Run** `gox go test -race ./internal/features/payments/... ./internal/features/analytics/ -run 'RefundSucceed|RevenueIgnoresLateCharge'` → FAIL.
- [ ] **Step 3: Implement.** Run sqlc generate.
- [ ] **Step 4: Run** the step-2 command plus `gox go test -race ./internal/features/payments/... ./internal/features/analytics/ ./cmd/api/ -run 'Refund|Revenue|Analytics'` (the existing refund and revenue tests) → PASS.
- [ ] **Step 5: Commit** `git commit -m "fix(server): settle a refund of a late-charge payment without marking it refunded"`

---

## Task 4: Refund eligibility rules (pure)

N6, U1, Review Focus 3. About 180 lines.

**Files:**
- Create: `internal/features/payments/{eligibility.go,eligibility_test.go}`

**Interfaces:**
- `type NotRefundableReason string` with the seven N6 constants `NotRefundableNotGateway = "not_gateway"`, `NotRefundableHistory = "history"`, `NotRefundablePending = "pending"`, `NotRefundableInProgress = "refund_in_progress"`, `NotRefundableAlreadyRefunded = "already_refunded"`, `NotRefundableAlreadyReturned = "already_returned"`, `NotRefundableNoOpenAlert = "no_open_alert"`.
- `const HistoryPrefix = "hist:"`.
- `type EligibilityInput struct { Kind, Status, IdempotencyKey, ProviderRef string; LiveRefund string /* "", "pending" or "succeeded" */; OpenAlertReasons []string /* details.reason of the open refund_failed alerts naming the payment */ }`.
- `type Eligibility struct { Eligible bool; Reason NotRefundableReason /* "" when eligible */ }`.
- `func RefundEligibility(in EligibilityInput) Eligibility`: the N6 order.
- `var SettleableReasons = map[string]string{"max_attempts": StatusSucceeded, "duplicate_charge": StatusFailed, "orphan_charge": StatusFailed, "gateway_inconsistent": StatusFailed}` (alert reason → the payment status it requires).

- [ ] **Step 1: Write the failing tests**

```go
func TestRefundEligibility(t *testing.T) // table:
// parking_fee succeeded + max_attempts → not_gateway
// key "hist:fee:7" → history; provider_ref "hist:7" with a normal key → history
// pending + apply_failed → pending
// succeeded, LiveRefund pending → refund_in_progress; LiveRefund succeeded → already_refunded; status refunded → already_refunded
// succeeded + [finalize_failed] → already_returned; succeeded + [max_attempts, finalize_failed] → already_returned
// succeeded + [max_attempts] → eligible
// failed + [duplicate_charge] / [orphan_charge] / [gateway_inconsistent] → eligible
// failed + [max_attempts] → no_open_alert (status mismatch); succeeded + [duplicate_charge] → no_open_alert
// succeeded + [] → no_open_alert; failed + [] → no_open_alert
```

- [ ] **Step 2: Run** `gox go test ./internal/features/payments/ -run RefundEligibility` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same with `-cover` → PASS, `eligibility.go` coverage 100%.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the admin refund eligibility rules"`

---

## Task 5: Monitoring filters, the alert list and the alert detail

N2, N3, N9 (parsing only), M4-31. About 380 lines.

**Files:**
- Create: `internal/features/monitoring/{filters.go,filters_test.go,service.go,alerts.go,alerts_test.go}`, `internal/infrastructure/database/queries/monitoring.sql`
- Modify: `dbgen/*`

**Interfaces:**
- Pure parsing (`filters.go`):
  - `type AlertState string` (`StateOpen`, `StateResolved`); `type AlertFilter struct { State AlertState; Kind string; Cursor string; Limit int }`; `func ParseAlertFilter(q url.Values) (AlertFilter, error)`.
  - `type AuditFilter struct { ActorID *uuid.UUID; ActorEmail string; ActionPattern string /* already escaped, ends with % */; EntityType, EntityID string; Start, End *time.Time; Cursor string; Limit int }`; `func ParseAuditFilter(q url.Values, loc *time.Location) (AuditFilter, error)` (N9 rules).
- Queries:
  - `ListAlerts :many (lot_id, open bool, kind nullable, has_cursor, cursor_at, cursor_id, row_limit)` → `public_id, kind, details, opened_at, resolved_at`.
  - `GetAlert :one (lot_id, public_id)` → the row plus `resolved_by_public_id`, `resolved_by_email`, `resolution_note`.
  - `GetPaymentForRefund :one (lot_id, public_id)` and `GetPaymentForRefundByID :one (id)` → `id, public_id, kind, status, amount_cents, idempotency_key, provider_ref, reservation_id`, scoped by `reservations.lot_id`.
  - `GetLiveRefundStatus :one (payment_id)` → `status` of the `pending`/`succeeded` refund (no row = none).
  - `ListOpenRefundAlertsForPayment :many (lot_id, payment_public_id text)` → `public_id, reason`.
- Service:
  - `type Deps struct { Tx database.TxRunnerPort; Pool *pgxpool.Pool; Audit audit.Recorder; Fees payments.Fees; Clock clock.Clock; Log *slog.Logger }`; `func New(d Deps) *Service`.
  - `func (s *Service) ListAlerts(ctx context.Context, p authz.Principal, lotID int64, f AlertFilter) ([]AlertSummary, string, error)`.
  - `func (s *Service) GetAlert(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID) (AlertDetail, error)`.
  - Unexported `eligibilityFor(ctx, q *dbgen.Queries, lotID int64, paymentPublicID uuid.UUID) (*RefundEligibility, error)`. Task 7 reuses it after its locks.
  - `AlertSummary`, `AlertDetail`, `RefundEligibility` mirror the Task 2 schemas with JSON tags. A `details` value that is not a valid UUID under `reservation_id`/`stay_id`/`payment_id` lifts to null (old rows carry text).

- [ ] **Step 1: Write the failing tests**

```go
func TestParseAlertFilter(t *testing.T) // {} → open, no kind, limit default; state=resolved ok; state=x → oneof; kind=sensor_drift ok; kind=x → oneof; limit=101 → max
func TestParseAuditFilter(t *testing.T)
// actor=<uuid> → ActorID; actor=a@b.do → ActorEmail; actor=abc → pattern; actor of 255 chars with @ → pattern
// action=reservation.cancelled_by_ → ActionPattern `reservation.cancelled\_by\_%`; action=Reservation → pattern; action of 61 chars → pattern
// entity_type=lot_closure ok; entity_type=Lot → pattern; entity_id=MP-00000123 ok; entity_id with a space → pattern
// from=2026-11-23&to=2026-11-23 (loc Santo Domingo) → Start 2026-11-23T04:00Z, End 2026-11-24T04:00Z
// from=2026-11-24&to=2026-11-23 → field to rule after param from; from=2026-13-01 → pattern
func TestAlerts_ListOrderAndCursor(t *testing.T) // 3 open alerts at t1<t2<t3 → t3,t2,t1; limit 2 → cursor; next page → t1; resolved ones absent; state resolved → ordered by resolved_at desc
func TestAlerts_ListKindFilterAndOtherLot(t *testing.T) // kind filter; a second lot's alerts never listed
func TestAlerts_DetailFields(t *testing.T)       // details map as stored; subject ids lifted; resolved_by {id, email}; automatic false; a resolved_by-null resolved row → automatic true
func TestAlerts_DetailRefundEligibility(t *testing.T) // a duplicate_charge alert on a failed payment → refund {eligible true, amount 15000}; a finalize_failed alert → {eligible false, reason already_returned}; a sensor_drift alert → refund null
func TestAlerts_NotFound(t *testing.T)            // unknown id and another lot's alert → 404 alert.not_found
func TestAlerts_DriverForbidden(t *testing.T)     // a driver principal → 403 auth.forbidden from both methods
```

- [ ] **Step 2: Run** `gox go test -race ./internal/features/monitoring/ -run 'ParseAlertFilter|ParseAuditFilter|Alerts_'` → FAIL.
- [ ] **Step 3: Implement** the queries, sqlc and the service.
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the reconciliation alert list and detail"`

---

## Task 6: Resolve an alert, with the drift lock order

**Opus review.** N4, N5, M4-36, carry-over 1, Review Focus 1 and 2. About 300 lines.

**Files:**
- Create: `internal/features/monitoring/{resolve.go,resolve_test.go}`
- Modify: `queries/monitoring.sql`, `dbgen/*`

**Interfaces:**
- Queries: `GetAlertKind :one (lot_id, public_id)` → `id, kind`; `ResolveAlert :one (lot_id, public_id, resolved_by, note, now)` → the resolved row, or no row when already resolved. It reuses `LockReconciliationState` and `UpsertReconciliationState` from `ops.sql`.
- `func (s *Service) ResolveAlert(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, note string) (AlertDetail, error)`: the N4 steps. On `409` it reads `resolved_at` for the details.

- [ ] **Step 1: Write the failing tests** (Postgres 18, fake clock at `2026-11-27T15:00Z`)

```go
func TestResolve_WritesNoteAndAudit(t *testing.T) // an open refund_failed alert → resolved_at = now, resolved_by = admin, resolution_note = trimmed note; one alert.resolved row: entity reconciliation_alert/<id>, before {state open}, after {state resolved, kind refund_failed, reason duplicate_charge}, reason = note
func TestResolve_NoteRules(t *testing.T)          // "  ab " → 422 admin.reason_required {min 3, max 500}; 501 runes → same; nothing written
func TestResolve_AlreadyResolved(t *testing.T)    // second resolve → 409 alert.already_resolved {resolved_at}; still one audit row
func TestResolve_ConcurrentOnlyOneWins(t *testing.T) // two goroutines resolve the same alert → one 200, one 409; one audit row
func TestResolve_DriftClearsStateFirst(t *testing.T)
// reconciliation_state.drift_since = now−15 min, an open sensor_drift alert → resolve → drift_since null, alert resolved
// an already-resolved drift alert → 409 and drift_since unchanged (rolled back)
func TestResolve_DriftRaceWithReconciler(t *testing.T) // a tx holding the state row lock for 300 ms while resolve runs → resolve completes after it, no deadlock error
func TestResolve_DriftQuietPeriod(t *testing.T)
// gap 4 held; resolve at T → Reconciler.Run at T+1m sets drift_since T+1m, no alert; at T+10m no alert; at T+11m one new open sensor_drift alert
func TestResolve_NotifiesAlertChanged(t *testing.T) // LISTEN alert_changed receives "<lot>:<public_id>" after commit
func TestResolve_NotFoundAndForbidden(t *testing.T) // another lot's alert → 404 alert.not_found; driver → 403
```

- [ ] **Step 2: Run** `gox go test -race ./internal/features/monitoring/ -run Resolve_` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command plus `gox go test -race ./internal/features/ops/ -run Reconciler` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): resolve reconciliation alerts with a note, clearing drift first"`

---

## Task 7: The admin refund

**Opus review + `review-risk`.** N6, N7, M4-16, carry-overs 2 and 3, Review Focus 1 and 3. About 380 lines.

**Files:**
- Create: `internal/features/monitoring/{refund.go,refund_test.go}`
- Modify: `queries/monitoring.sql`, `dbgen/*`

**Interfaces:**
- Consumes: `payments.RefundEligibility` (Task 4), `eligibilityFor` (Task 5), `payments.Fees.QueueRefund` and `payments.RefundAdminOverride`, `LockReservationOfFee`, `LockPaymentForRefund` (Task 3 returns status).
- Query: `ResolveOpenRefundAlertsForPayment :many (lot_id, payment_public_id text, resolved_by, note, now)` → `public_id`, ordered by `opened_at`.
- `type RefundInput struct { Reason string; AlertID *uuid.UUID }`.
- `type RefundResult struct { PaymentID uuid.UUID; Refund RefundRow; ResolvedAlertIDs []uuid.UUID }` and `RefundRow {ID uuid.UUID; Status string; AmountCents int64; Reason string}`, JSON as `AdminRefundResult`.
- `func (s *Service) RefundPayment(ctx context.Context, p authz.Principal, lotID int64, paymentID uuid.UUID, in RefundInput) (RefundResult, error)`: the N7 steps. The reason is checked by `admin.ParseReason` before the transaction.

- [ ] **Step 1: Write the failing tests** (Postgres 18; fee 15000; the alerts inserted directly with the real `details` shapes)

```go
func TestAdminRefund_SettlesDuplicateCharge(t *testing.T)
// failed/not_submitted payment A + open refund_failed duplicate_charge alert naming A, alert_id given
// → 200; one refund (pending, 15000, admin_override, key refund:<id>, next_attempt_at now); A still failed;
// alert resolved (resolved_by admin, note = reason); result resolved_alert_ids [alert]; one payment.refunded_by_admin row:
// entity payment/<A>, before {status failed, open_alert_ids [alert]}, after {refund_id, amount_cents 15000, refund_reason admin_override, resolved_alert_ids [alert]}
func TestAdminRefund_SettlesMaxAttempts(t *testing.T)   // succeeded payment, latest refund failed, open max_attempts alert, no alert_id → 200; new pending refund
func TestAdminRefund_ResolvesEveryOpenAlertOfThePayment(t *testing.T) // two open refund_failed alerts naming A (duplicate_charge twice) → both resolved; another payment's alert untouched
func TestAdminRefund_Refusals(t *testing.T) // each → the code, and no refund row, no alert change, no audit row:
// parking_fee payment → 409 payment.not_refundable {reason not_gateway}
// seeded payment key hist:fee:1 (with a hand-inserted alert) → {reason history}
// pending payment with an apply_failed alert → {reason pending}
// succeeded payment with an open finalize_failed alert → {reason already_returned}
// payment with a pending refund → {reason refund_in_progress}; status refunded → {reason already_refunded}
// succeeded payment with no alert → {reason no_open_alert}
// another lot's payment and a malformed id → 404 payment.not_found
func TestAdminRefund_AlertIDChecks(t *testing.T) // alert_id unknown or of another payment or a sensor_drift alert → 404 alert.not_found; a resolved alert of A → 409 alert.already_resolved
func TestAdminRefund_ReasonRequired(t *testing.T) // reason "ab" → 422 admin.reason_required before any read
func TestAdminRefund_ConcurrentOnlyOneRefund(t *testing.T) // two goroutines refund A → one 200, one 409 payment.not_refundable {refund_in_progress}; one refund row, one audit row
func TestAdminRefund_LockOrder(t *testing.T)     // a tx holding the reservation row lock for 300 ms → the refund waits and then succeeds (reservation before payment)
```

- [ ] **Step 2: Run** `gox go test -race ./internal/features/monitoring/ -run AdminRefund_` → FAIL.
- [ ] **Step 3: Implement.** Map the `refunds_payment_live_key` unique violation with `errors.AsType[*pgconn.PgError]` (code `23505`, constraint name).
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the admin refund that settles late-charge alerts"`

---

## Task 8: The audit list

N9, M4-32, M4-34, U6, Review Focus 5. About 300 lines.

**Files:**
- Create: `internal/features/monitoring/{auditlog.go,auditlog_test.go}`
- Modify: `queries/monitoring.sql`, `dbgen/*`

**Interfaces:**
- Query: `ListAuditEntries :many (has_actor_id, actor_id uuid, has_actor_email, actor_email citext, has_action, action_pattern, entity_type nullable, entity_id nullable, has_start, start_at, has_end, end_at, has_cursor, cursor_at, cursor_id bigint, row_limit)` → `id, occurred_at, actor_kind, actor_public_id, actor_email /* null unless users.role = 'admin' */, action, entity_type, entity_id, reason, before, after, request_id`. It joins `users` on `actor_user_id`, uses `action like @action_pattern escape '\'`, and orders by `occurred_at desc, id desc`.
- `type AuditEntry struct` mirroring the Task 2 schema (`ID` = `keyset.EncodeID(occurred_at, id)`).
- `func (s *Service) ListAudit(ctx context.Context, p authz.Principal, f AuditFilter) ([]AuditEntry, string, error)`: in `InTx` + `SetTxLimits`; writes `admin.searched` (N9) when `f.ActorEmail != ""` and `f.Cursor == ""`.

- [ ] **Step 1: Write the failing tests** (Postgres 18; audit rows inserted through `audit.Recorder` and directly for `occurred_at`)

```go
func TestAuditList_OrderAndCursor(t *testing.T)   // 5 rows → newest first; limit 2 → three pages; the ids are opaque (no bare integer)
func TestAuditList_Filters(t *testing.T)
// actor by admin public id; actor by admin email (case-insensitive); unknown email → empty page, not 404
// action "reservation." → reservation.* only; "reservation.cancelled_by_" → only reservation.cancelled_by_admin (the _ is literal: a seeded "reservation.cancelledXbyXadmin" row is excluded)
// entity_type user + entity_id <uuid> → that user's rows only
func TestAuditList_DayBounds(t *testing.T)         // from=to=2026-11-23: a row at 2026-11-24T03:59Z (23:59 local) is in, 2026-11-24T04:00Z is out
func TestAuditList_ActorEmailOnlyForAdmins(t *testing.T) // an auth.login_succeeded row of a driver → actor {kind user, id <driver>, email null}; an admin row → email set; a system row → id and email null
func TestAuditList_EmailSearchAudited(t *testing.T) // actor=email, first page → one admin.searched row with after {scope audit, fields [actor], q_hash} and no email text anywhere in the row; the next page (cursor) → no new row; actor=<uuid> → no row
func TestAuditList_NoIP(t *testing.T)              // a row recorded with an ip → the entry JSON has no "ip" key
func TestAuditList_DriverForbidden(t *testing.T)
```

- [ ] **Step 2: Run** `gox go test -race ./internal/features/monitoring/ -run AuditList_` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the filtered audit log list"`

---

## Task 9: Endpoints, wiring, the authz matrix and the markers

**Opus review.** Design §6.2 slice-4 row, §13, N2–N11. About 350 lines.

**Files:**
- Create: `internal/features/monitoring/http.go`, `cmd/api/{admin_alerts_test.go,admin_refund_test.go,admin_audit_test.go}`
- Modify: `cmd/api/{main.go,authz_matrix_test.go,envelope_test.go}`, `openapi.yaml` (remove the 5 markers)

**Interfaces:**
- `type Handler struct` from `NewHandler(s *Service, pilot func(context.Context) (admin.Lot, error), log *slog.Logger)`, and `func (h *Handler) Register(r *router.Router)`:
  - `GET /v1/admin/reconciliation`, `GET /v1/admin/reconciliation/{id}`, `GET /v1/admin/audit`: `router.Policy{Roles: router.AdminOnly}`;
  - `POST /v1/admin/reconciliation/{id}/resolve`, `POST /v1/admin/payments/{id}/refund`: `{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}`;
  - lists answer `response.List` with `response.Page`; the rest `response.OK`; bodies via `httpx.DecodeJSONStrict`. A malformed path id is the same 404 as an unknown one (`alert.not_found`, `payment.not_found`).
- `cmd/api/main.go` builds `monitoring.New` and registers the handler.

- [ ] **Step 1: Write the failing tests**

```go
func TestAdminAlerts_ListDetailResolve(t *testing.T) // GET list → 200 {data, meta.page}; GET detail → refund block; POST resolve {note} → 200 resolved; again → 409 alert.already_resolved; unknown body key → 400
func TestAdminAlerts_StreamSeesResolve(t *testing.T) // a connected admin stream receives an alerts frame with open_count decremented after a resolve
func TestAdminRefund_Endpoint(t *testing.T)    // duplicate_charge alert → POST refund {reason, alert_id} → 200 AdminRefundResult; the GET detail then shows resolved and refund {eligible false, reason refund_in_progress}
func TestAdminRefund_HistoryPaymentRefused(t *testing.T) // seedhistory.Seed 1 week, a hist: fee → 409 payment.not_refundable {reason history} (carry-over 3)
func TestAdminAudit_Endpoint(t *testing.T)     // after the resolve and refund above, GET audit?action=alert. → the alert.resolved row; ?entity_type=payment&entity_id=<A> → payment.refunded_by_admin; ?from=2026-11-24&to=2026-11-23 → 422 validation.failed to after
func TestAdminMonitoring_RateLimit(t *testing.T) // 60 resolves/refunds by one admin pass the limiter (409/200 mix), the 61st → 429 Retry-After
// authz_matrix_test.go: the 5 routes — anonymous 401, driver 403, admin 2xx/4xx domain answer
// envelope_test.go: the 5 routes answer envelopes
```

- [ ] **Step 2: Run** `gox go test -race ./cmd/api/ -run 'AdminAlerts|AdminRefund|AdminAudit|AdminMonitoring|Authz|Envelope|OpenAPI'` → FAIL.
- [ ] **Step 3: Implement and wire.** Remove the 5 `x-mypark-pending: m4-monitoring` markers.
- [ ] **Step 4: Run** the step-2 command plus `gox go test -race ./internal/features/monitoring/...` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): serve the alerts, admin refund and audit endpoints"`

---

## Task 10: Exit-criterion scenarios, the audit EXPLAIN, and the backend full suite

N10, N18, U7, design §5.2 slice 4, §14 scenario rows. About 300 lines, plus about 20 if the index is needed.

**Files:**
- Create: `cmd/api/scenario_monitoring_test.go`
- Create (only if N10 fires): `internal/infrastructure/database/migrations/00014_audit_indexes.sql`, plus a case in `grants_m4_test.go` asserting the index exists
- Record: the measurements and the pinned seed for Task 15 (item 48)

**Interfaces:**
- Consumes: the scenario rig (`newScenarioRig`, `r.start`, `r.pace.runTo` in `cmd/api/scenario_test.go`), `ops.NewReconciler`, the `feeEnv` late-charge setup in `cmd/api/pay_apply_test.go` (`TestApply_LateChargeWhileRepaid`), `payments.RefundProcessor`.

- [ ] **Step 1: Write the failing tests**

```go
func TestScenario_SensorDriftOpensOneAlert(t *testing.T)
// rig at a weekday 10:00 local; r.start(simulator.ScenarioSensorDrift, <pinned seed>, N18);
// every fake minute: r.pace.runTo(next), then Reconciler.Run(now).
// Let m0 be the first run that sets drift_since. Runs before m0+10 min → zero sensor_drift alerts;
// the run at m0+10 min → exactly one open alert whose details.since = m0; m0+11 and m0+12 → still exactly one.
// Then POST resolve → drift_since null; the next 9 runs → no new alert; the run 10 min after the next drift_since → one new alert.
func TestScenario_LateChargeSettledByRefund(t *testing.T)
// the duplicate_charge case: payment A failed/not_submitted, B succeeded, open alert naming A.
// GET alert → refund.eligible; POST /v1/admin/payments/A/refund {reason, alert_id} → 200; alert resolved.
// RefundProcessor.Run → 1 settled; refund succeeded; A still failed; sim_gateway_charges row of A refunded once;
// B still succeeded and the reservation confirmed; revenue for the day = 15000 (B only); one refund_succeeded outbox row unless the owner is deleted.
```

- [ ] **Step 2: Pin the seed.** Write a throwaway probe (not committed) that runs the scenario for seeds 1..50 for one virtual hour and logs the longest run of |gap| ≥ 3. Pin the first seed with a run of at least 15 fake minutes, with a comment naming the run length.
- [ ] **Step 3: Run** `gox go test -race ./cmd/api/ -run 'Scenario_(SensorDrift|LateCharge)'` → PASS (they exercise Tasks 3–9; a FAIL here is a bug in those tasks, fixed in this task's commit).
- [ ] **Step 4: Measure (N10).**
  1. In a **separate** migrated `postgres:18` container, insert 200,000 audit rows with `generate_series`: actions spread over the 15 `AUDIT_ACTION_PREFIXES`, with one rare action at 0.1%, and `occurred_at` over 90 days.
  2. Run `EXPLAIN (ANALYZE, BUFFERS)` five times on `ListAuditEntries` for: no filter; the rare action prefix; an actor id; an entity type and id; a one-day range. All with `limit 51`.
  3. If the rare-prefix median is ≥ 250 ms, write `00014_audit_indexes.sql` (`-- +goose Up` only, `create index if not exists audit_log_action_idx on audit_log (action text_pattern_ops, occurred_at desc)`), apply it and re-measure. Otherwise no file: write "no index needed" with the numbers.
  4. Drop the container.
- [ ] **Step 5: Backend full suite.** `gox go vet ./...` and `gox go test -race -timeout 20m ./...` → PASS. Known flakes (`TestReconcile_RaceWithPayTx2`, item 46.5) are rerun once and reported if they recur.
- [ ] **Step 6: Commit** `git commit -m "test(server): prove the m4 monitoring exit criteria with scenario tests"` (add the migration and its test to this commit if Step 4 needed it).

---

## Task 11: Web — the BFF allow-list, the API client and live invalidation

**`review-risk`.** M4-8, design §9.2, N12. About 250 lines.

**Files:**
- Modify: `apps/web/src/lib/admin-bff/{allowlist.ts,allowlist.test.ts}`, `apps/web/src/features/admin/{api.ts,api.test.ts,keys.ts}`, `apps/web/src/features/admin/live/{manager.ts,manager.test.ts}`

**Interfaces:**
- New allow-list entries:
  - `GET reconciliation` with `{state: /^(open|resolved)$/, kind: ALERT_KINDS regex, ...PAGE}`;
  - `GET reconciliation/:id`, `POST reconciliation/:id/resolve`, `POST payments/:id/refund`;
  - `GET audit` with `{actor: /^([0-9a-f-]{36}|[^\s@\u0000-\u001f]{1,64}@[^\s@\u0000-\u001f]{1,189})$/i, action: /^[a-z_]+(\.[a-z_]*)?$/ (≤ 60), entity_type: /^[a-z_]{1,40}$/, entity_id: /^[A-Za-z0-9_.:-]{1,100}$/, from: LOCAL_DATE, to: LOCAL_DATE, ...PAGE}`.
- `api.ts`:
  - `type AlertFilters = { state?: AlertState; kind?: AlertKind }`, `type AuditFilters = { actor?: string; action?: string; entity_type?: string; entity_id?: string; from?: string; to?: string }`;
  - `listAlerts(params: AlertFilters & Cursor): Promise<Paged<AlertSummary>>`, `getAlert(id: string, signal?): Promise<AlertDetail>`, `resolveAlert(id: string, note: string): Promise<AlertDetail>`, `refundPayment(id: string, body: AdminRefundRequest): Promise<AdminRefundResult>`, `listAuditEntries(params: AuditFilters & Cursor): Promise<Paged<AuditEntry>>`, each parsed with its Task 2 schema.
- `adminKeys.alertsAll`, `adminKeys.alerts(filters)`, `adminKeys.alert(id)`, `adminKeys.audit(filters)`.
- `manager.ts`: the `alerts` frame also calls `invalidateQueries({queryKey: adminKeys.alertsAll})`.

- [ ] **Step 1: Write the failing tests**

```ts
test('the alert routes reach Go with the bearer; state=x and kind=x are 422 without an upstream call')
test('audit: actor uuid and email pass; actor "abc" → 422 field actor; action "Reservation" → 422; unknown params dropped')
test('POST reconciliation/:id/resolve and payments/:id/refund need CSRF; GET payments/:id is 404 without upstream')
test('resolveAlert and refundPayment parse their results; a 409 payment.not_refundable throws ApiError with details.reason')
test('an alerts frame invalidates the alert queries as well as updating the count')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/lib/admin-bff src/features/admin/api src/features/admin/live` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command and `npm run typecheck -w apps/web` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): allow the monitoring routes in the admin bff and add their client"`

---

## Task 12: Web — the Alertas list, the nav and the bell link

Design §9.1, §9.4, N13, N14, U8. About 380 lines.

**Files:**
- Create: `app/[locale]/(admin)/admin/alerts/page.tsx`, `features/admin/alerts/{AlertsList.tsx,alert-copy.ts,alerts.test.tsx}`
- Modify: `components/shell/{nav-items.ts,nav-items.test.ts,NavIcon.tsx,AlertBell.tsx,AlertBell.test.tsx}`, `i18n/messages/{en,es-DO}.json` (`admin.alerts.*`, `common.nav.alerts`, `common.nav.settingsAudit`, `admin.bell.*`)

**Interfaces:**
- `alert-copy.ts`: `alertTitleKey(kind: AlertKind, reason: string | null): string` → an `admin.alerts.kinds.*` key; `ALERT_GROUP_ORDER = ['refund_failed','reservation_unadmitted','stay_overrun','sensor_drift'] as const`; `groupAlerts(rows: AlertSummary[]): { kind: AlertKind; rows: AlertSummary[] }[]` (fixed order, empty groups dropped).
- Copy (es-DO source; en in parallel), the titles:
  - `refund_failed` + `max_attempts`: "Un reembolso no se pudo completar"; + `finalize_failed`: "Reembolso enviado sin confirmar en el sistema"; + `apply_failed`: "Cobro recibido sin aplicar a la reserva"; + `duplicate_charge`: "Cobro duplicado sin reembolso"; + `orphan_charge`: "Cobro sin pago asociado"; + `gateway_inconsistent`: "La pasarela contradijo un rechazo".
  - `reservation_unadmitted`: "Reserva que no pudo entrar"; `sensor_drift`: "Los sensores no coinciden con el conteo"; `stay_overrun`: "Estadía que excedió el tiempo".
- `AlertsList`: state tabs (Abiertas / Resueltas) and a kind select in the URL (`router.replace`); react-query on `adminKeys.alerts(filters)`; `LoadMore`; loading, empty ("No hay alertas abiertas"), and error states. Open: grouped sections with `h2` headings and counts. Resolved: flat, with "Resuelta por <email>" or "Resuelta automáticamente". Each row links to `/admin/alerts/<id>` and shows the opened time.
- Nav: `NavKey` gains `'alerts'` and `'settingsAudit'`, `NavHref` gains `'/admin/alerts'` and `'/admin/settings/audit'`. The Auditoría item is added here, and its page lands in Task 14 (the same branch, before the merge).
- `AlertBell` becomes a `Link` to `/admin/alerts` with `aria-label` "Alertas abiertas: N" (null count: "Alertas"), and the badge stays `aria-hidden`.

- [ ] **Step 1: Write the failing tests**

```ts
test('groupAlerts orders refund_failed, reservation_unadmitted, stay_overrun, sensor_drift and drops empty groups')
test('alertTitleKey maps every kind and refund_failed reason; an unknown reason falls back to the kind title')
test('the alerts page lists the open fixture grouped by kind with counts')
test('Resueltas shows the resolver email, or Resuelta automáticamente for an automatic one')
test('the kind filter updates the URL and refetches with kind')
test('empty and error states')
test('admin nav: Monitoreo lists Alertas, Estadías, Simulador; Configuración ends with Auditoría; currentHref marks /admin/alerts/<id> as Alertas')
test('the bell is a link to /admin/alerts named "Alertas abiertas: 3"; a null count is named "Alertas"')
test('alert rows stack below 640 px')   // class assertions (P12)
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/alerts src/components/shell` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command and `npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the alerts list and link the header bell to it"`

---

## Task 13: Web — the alert detail, resolve and refund

Design §9.4 Alerts, N3, N15, N16, U3, U4. About 380 lines.

**Files:**
- Create: `app/[locale]/(admin)/admin/alerts/[id]/page.tsx`, `features/admin/alerts/{AlertDetail.tsx,AlertFields.tsx,ResolveAction.tsx,RefundAction.tsx}`
- Modify: `components/admin/{ReasonDialog.tsx,ReasonDialog.test.tsx}`, `features/admin/alerts/alerts.test.tsx`, `i18n/messages/{en,es-DO}.json`

**Interfaces:**
- `ReasonDialog` gains `label?: string` (default the existing "Motivo").
- `AlertFields({ details: Record<string, string> })`: a `dl` with labelled known keys (N15), links for `reservation_id` (`/admin/reservations/<id>`) and `stay_id` (`/admin/stays/<id>`), `since` shown in lot time, and unknown keys as raw key and value.
- `ResolveAction({ alert: AlertDetail })`: a "Resolver" button → `ReasonDialog` (`label` "Nota", consequence "La alerta pasará a resueltas con tu nota."). The `409 alert.already_resolved` error shows inline and refetches.
- `RefundAction({ alert: AlertDetail })`: rendered when `alert.refund` is set and the alert is open.
  - Eligible: a "Reembolsar RD$150,00" button → `ReasonDialog` with the N15 consequence; on success a toast "Reembolso en curso" and invalidation (N12).
  - Not eligible: a line per `NotRefundableReason` (`admin.alerts.refund.reasons.*`), for example `already_returned` "La pasarela ya devolvió este cobro. Revisa y resuelve la alerta con una nota."
- Extra notes on the detail: an open `stay_overrun` shows the U3 warning with the stay link; an `apply_failed` alert shows the U4 hint.

- [ ] **Step 1: Write the failing tests**

```ts
test('detail shows labelled fields with reservation and stay links, and unknown keys raw')
test('resolve sends {note} and shows the resolved state; the dialog field is labelled Nota')
test('resolve 409 already_resolved shows the error inline and refetches')
test('an eligible duplicate charge offers Reembolsar RD$150,00 and sends {reason, alert_id}')
test('a finalize_failed alert shows the already_returned text and no refund button')
test('a stay_overrun alert warns and links to the stay; an apply_failed alert shows the hint')
test('a resolved alert shows the resolver, the note and no actions')
test('ReasonDialog label prop replaces Motivo and keeps the no-personal-data hint')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/alerts src/components/admin/ReasonDialog` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the alert detail with resolve and refund"`

---

## Task 14: Web — the audit log page, and the client full suite

M4-32, N17, U6. About 350 lines.

**Files:**
- Create: `app/[locale]/(admin)/admin/settings/audit/page.tsx`, `features/admin/audit/{AuditList.tsx,AuditFilters.tsx,audit.test.tsx}`
- Modify: `i18n/messages/{en,es-DO}.json` (`admin.audit.*`)

**Interfaces:**
- `AuditFilters`: the N17 fields on the existing `FilterBar`, synced to the URL. Apply on submit. Client checks mirror the allow-list (actor shape, `from ≤ to`) and show inline errors without a request.
- `AuditList`: react-query on `adminKeys.audit(filters)`, `LoadMore`, and loading, empty ("No hay registros con estos filtros") and error states. Columns: Fecha (lot time), Actor (email, or the kind label "Conductor" with the id linked to `/admin/users/<id>`, or "Sistema"), Acción (the raw action in monospace), Entidad (type + id, linked per N17), Motivo. A "Ver cambios" toggle per row shows `before`/`after` in a `pre` (`aria-expanded`).

- [ ] **Step 1: Write the failing tests**

```ts
test('the audit page lists the fixture: admin email, Conductor with a user link, Sistema')
test('filters write the URL and request action=reservation.&entity_type=reservation')
test('from after to shows an inline error without a request')
test('Ver cambios toggles before and after with aria-expanded')
test('entity links go to the reservation, stay, user and alert pages; other types are plain text')
test('rows stack as cards below 640 px; the table shows at 1280 px')   // class assertions (P12)
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/audit` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command → PASS. Then the **client full suite**: `npm run check:react && npm run check:i18n && npm run check:layout && npm run check:tokens && npm run test:scripts`, `npm run typecheck -w packages/contracts && npm run typecheck -w apps/web && npm run typecheck -w apps/mobile`, `npm run lint -w apps/web && npm run lint -w apps/mobile`, and `npm test -w packages/contracts && npm test -w apps/web && npm test -w apps/mobile` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the audit log page"`

---

## Task 15: Docs

Design §11 docs row. About 220 lines.

**Files:**
- Modify:
  - `docs/spec.md`:
    - §8 M4: tick the monitoring exit box if U7 is approved, citing both scenario tests with file and line;
    - update the slice line (line 554: slice 4 built);
    - item 45.11: note that P11 is reversed by N13;
    - add §10.2 item 48.
  - `docs/architecture.md`, the three "slice 4" sentences:
    - §4.4 table row (line 184): the five endpoints and their rules;
    - §10 jobs (line 422): replace "The alert resolve flow arrives in slice 4." with the resolve flow (N4, N5) and the admin refund (N7);
    - §11 `reconciliation_alerts` row (line 463): replace "The resolve flow arrives in slice 4" with who writes `resolved_at`, `resolved_by` and `resolution_note`, and the refund-of-a-`failed`-payment rule (N8);
    - plus `audit_log`: the read path and, if Task 10 added it, the 00014 index.
  - `CLAUDE.md`: the "Where we are" M4 row, and the M3 leftover list (the admin refund hook is done; the `payment_id` index line is closed; U4 and U5 carry to M5).
  - `docs/m4-demo-script.md`: add the "Monitoring (slice 4)" section.

**Content:**
- **Item 48** "M4 slice 4 (Monitoring)", in the item-47 layout:
  - N1–N18, one sentence each;
  - the U answers, or "pending";
  - the contract additions for approval (U9), with the second developer's approval recorded as pending until given;
  - the Task 10 measurements, the index outcome and the pinned drift seed.
  - Known limits:
    - a driver's receipt shows a late-charge payment as failed with a succeeded refund (U2);
    - `stay_overrun` reopens after a resolve while the stay is still over (U3);
    - a transient `apply_failed` alert stays open until staff resolve it (U4);
    - tariff and policy audit rows carry the internal version id as `entity_id` (slice 2), so the entity filter takes that number;
    - `admin.searched` for an actor email is written on the first page only.
- **Demo "Monitoring"** (marked "written, not yet run"):
  1. Start the simulator `sensor_drift` scenario. After about 10 minutes the bell count rises.
  2. Open the bell → Alertas → the drift alert. Read the fields, resolve with a note, and see the count drop.
  3. Keep the scenario running: a new drift alert opens no sooner than 10 minutes later.
  4. Produce a late charge (the CI test `TestScenario_LateChargeSettledByRefund`, or the SQL in the notes), open its alert, refund it, and watch the refund settle on the reservation detail.
  5. Show a `history` refusal on a seeded payment (SQL insert of an alert, dev only).
  6. Open Auditoría and filter by `alert.` and by `payment.`, then by the admin's email.
- **Checklist:** NVDA on the grouped list headings, the dialogs and "Ver cambios"; 360 px and 1280 px; 200% zoom; the bell link with the keyboard.

- [ ] **Step 1:** Write the docs, using the `cognitive-doc-design` skill.
- [ ] **Step 2: Commit** `git commit -m "docs: record the m4 monitoring slice decisions and demo script"`

---

## Task 16: Pending markers gone, the coverage gate, and the CI-equivalent run

N1, design §14 contract row, NFR-TEST-1. About 40 lines.

**Files:** modify `cmd/api/openapi_test.go` (delete `inProgressSlice` and `TestOpenAPI_InProgressSliceOnly`) and `scripts/covergate.sh`. The gate gains `internal/features/payments/eligibility.go` and `internal/features/monitoring/filters.go`; update its header comment too.

- [ ] **Step 1:** `grep -n "x-mypark-pending: m4-monitoring" apps/server/api/openapi.yaml` → no output. Delete the skip, then `gox go test ./cmd/api/ -run OpenAPI` → PASS, including `TestOpenAPI_NoPendingOperations`.
- [ ] **Step 2: Go checks.** All of these pass:
  - `gox go vet ./...` and `gox go test -race -timeout 20m ./...`;
  - `gox go tool sqlc diff -f internal/infrastructure/database/sqlc.yaml`;
  - `gox go run golang.org/x/vuln/cmd/govulncheck@latest ./...`;
  - golangci-lint v2.15.0 (the CLAUDE.md command);
  - the coverage gate (statement coverage ≥ 90%).
- [ ] **Step 3: JS checks.** Every command in CLAUDE.md "Checks (CI-equivalent)" passes, including `npm run build -w apps/web`, `(cd apps/mobile && npx expo install --check)` and `npm audit --omit=dev --audit-level=high`. Do not change Expo dependency versions to silence `expo install --check`; report any drift (deferred to M5).
- [ ] **Step 4: Commit** `git commit -m "test(server): drop the m4 monitoring pending allowance and extend the coverage gate"`
- [ ] **Step 5: Stop.** Report to the user and ask about merge and push; both need their explicit OK. Deploy order stays worker before API: Task 3 changes how the worker finalizes refunds. If 00014 exists, migrate before the API.

---

## Task dependencies

```
1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10
2 → 11 (tests only; a live check needs 9) → 12 → 13 → 14
all → 15 → 16
```

## Self-review notes

- **Spec coverage.**
  - FR-ADMIN-9: Tasks 5, 6, 9, 12, 13. FR-ADMIN-10: Tasks 8, 9, 14. FR-ADMIN-11 (live): the existing stream plus N12 in Task 11.
  - M4-16: Tasks 3, 4, 7, 13. M4-19..21: existing (slice 1), consumed by the copy and the scenario. M4-31: Tasks 5, 8. M4-32: Tasks 8, 14. M4-34: Task 8 (`admin.searched`), and reads otherwise not audited (N2, N3). M4-35: N16. M4-36: Task 6 `TestResolve_DriftQuietPeriod`, Task 10.
  - Design §5.2 slice 4 → Task 10 Step 4. §6.4 codes `alert.already_resolved` and `payment.not_refundable` → Task 1. §7 stream → N12. §9.1 bell and nav → Task 12. §9.4 Alerts → Tasks 12, 13. §13 → N11, Task 9. §14 scenario rows → Task 10. The §11 "done when" row → both scenario tests.
  - Carry-overs: 1 → Task 6; 2 → Tasks 3, 4, 7; 3 → Tasks 4, 9; 4 → closed (index) and U4, U5; 5 → N1, Task 2, Task 16; 6 → Global Constraints; 7 → Tasks 12, 15; 8 → Task 16 Step 3.
- **Types.**
  - `payments.RefundEligibility` and `NotRefundableReason` (Task 4) are used by Tasks 5 and 7, and mirrored by `NOT_REFUNDABLE_REASONS` (Task 2).
  - `AlertFilter`, `AuditFilter` and the parsers (Task 5) are used by Tasks 8 and 9.
  - `Service` (Task 5) gains `ResolveAlert` (6), `RefundPayment` (7) and `ListAudit` (8), all called by `Handler` (9).
  - The zod types (Task 2) feed `api.ts` (Task 11), used by Tasks 12–14. `adminKeys.alertsAll` (Task 11) is invalidated in Tasks 11 and 13.
- **Proportion.** The plan holds signatures, test names with values, the lock orders, the refusal table and the pinned copy titles. SQL bodies, markup and most copy are left to the builder (design §16).
