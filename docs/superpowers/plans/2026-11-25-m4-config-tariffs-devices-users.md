# M4 Slice 2 — Configuration: Tariffs, Policies, Devices, Cards and Users. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build M4 slice 2 (Config) on `feat/m4-config`: versioned tariffs and policies with the shared M3B-48/49 validator, devices (create, rotate, disable, with a secret shown once), employee cards, the driver directory (search, detail, suspend and reactivate, where a suspension cancels the live reservation), the admins page, and the account-deletion block (M4-39) on web and mobile.

**Architecture:**
- Contract first. The slice's operations go into `apps/server/api/openapi.yaml` with `x-mypark-pending: m4-config`. Each Go task removes the markers of the operations it serves.
- **Go.** Admin behavior lives in the feature that owns the rows (slice-1 rule):
  - `tariffs`: tariff and policy versions. Both tables are already written only by `tariffs` (`queries/tariffs.sql`). The shared validator moves here, and `reservations.CheckPhase1` calls it (reservations already imports tariffs, so there is no cycle).
  - `devices`: the device registry admin.
  - `gate`: employee cards (gate owns `employee_cards`, `HashCardUID`, `NormalizeCardUID`).
  - `users`: the driver directory, suspend and reactivate, and the deletion block. `users` reaches reservations through a port (`users.Reservations`) that `*reservations.Service` implements. `users` may import `reservations` for its types: nothing under `reservations` imports `users` (checked).
- **Web.** New admin routes under `app/[locale]/(admin)/admin/` (`users`, `users/[id]`, `admins`, `cards`, `settings/{tariffs,policies,devices}`). They reuse the slice-1 parts: `ReasonDialog`, `OnceSecretDialog`, `FilterBar`, `LoadMore`, `AdminStatusPill`, the admin BFF and `features/admin/api.ts`.
- **Mobile.** Only the delete-account screen and the shared `errors.*` keys change.

**Tech Stack:** Go 1.27, pgx/v5, sqlc, goose, PostgreSQL 18. Next.js 16, React 19, next-intl 4, TanStack Query 5, rhf + zod 4, Tailwind 4, vitest. Expo (jest). No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-24-m4-admin-analytics-tariffs-design.md` (cited as "design §N" or "M4-N"). Slice 2 is the §11 row "2 Config" and the §6.2 row "2 Config". Also binding: `docs/spec.md` (§10.2 item 45 holds the slice-1 rulings), `docs/architecture.md`, `docs/policies.md`. Slice-1 plan for the conventions: `docs/superpowers/plans/2026-11-24-m4-ops-admin-foundation.md` (P1–P19 still apply where relevant).

## Plan decisions (gaps and contradictions resolved while planning)

| # | Decision | Why |
|---|---|---|
| C1 | **Pending markers.** Operations carry `x-mypark-pending: m4-config`. `TestOpenAPI_NoPendingOperations` gets a temporary `inProgressSlice = "m4-config"` skip in Task 1, which Task 19 deletes. Each Go task removes its own markers | Slice 1 left no allowlist, so the test fails as soon as Task 2 publishes the pending operations |
| C2 | **Which version is in force.** `GetTariffVersionAt` and `GetPolicyVersionAt` become "the most recently **saved** version (`id desc`) whose `effective_from <= @at`". A scheduled future version is superseded by any later save whose `effective_from` is at or before it. The version list reports a computed `state`: `current`, `scheduled`, `superseded` or `past` | M4-17 promises "superseded by saving another", but with `order by effective_from desc` a version saved today can never replace one already scheduled for Dec 1. The unique `(lot_id, effective_from)` blocks a same-instant replacement. The new rule never changes the past: a new version's `effective_from` is never earlier than its own `created_at`, so it never qualifies for an earlier instant |
| C3 | **`effective_from` input.** Optional. Omitted means exactly `@now`. A given value is truncated to the minute. A value in `[now−60 s, now]` becomes `@now`. An older value is `422 tariff.effective_from_invalid {field: effective_from, reason: past}`. A value more than 30 days ahead is `{reason: too_far}`. A unique clash is `{reason: taken}`. **Both** forms (tariffs and policies) use this one code | One rule shared by two forms (M4-17). This follows the slice-1 "slightly past is now" ruling for closures |
| C4 | **Field errors are `validation.failed`** with the usual `details.fields`, and two new rules: `multiple_of` (param `"5"`) and `gte_field` (param = the other field, for `daily_cap_cents ≥ first_hour_cents`). The fixed Phase-1 values use `oneof` (param `"1"` or `"5"`). The design's `policy.invalid` is **not** added | The web forms already map `validation.failed` fields onto inputs (`useApiForm`). A second code with the same shape adds nothing |
| C5 | **Shared validator.** `tariffs.CheckPolicy(PolicyValues) []validation.FieldError` and `tariffs.CheckTariff(Tariff) []validation.FieldError` are the single source. `reservations.CheckPhase1` wraps `CheckPolicy`, and the create path's fee check wraps `CheckTariff`, keeping their logged-500 behavior | M4-18: "the tariffs service shares the reservation service's validator". `tariffs` cannot import `reservations` (cycle), so the rule moves down |
| C6 | **Bounds the design does not give**, chosen for the forms: money fields 0..10 000 000 centavos (RD$100 000), `reservation_fee_cents ≥ 100`, `exit_grace_min` 0..120, `post_payment_exit_min` 1..120 (both the DB checks), `max_reservable_pct` 0..100, `booking_horizon_days` 1..30, `arrival_grace_min` and `early_arrival_min` 5..60 and multiples of 5, `payment_timeout_min` 1..30, `noshow_block_threshold` 1..10, `noshow_window_days` 1..90, `noshow_block_days` 1..90 | A form needs upper bounds, and an unbounded value is a typo waiting to happen. Each bound is one constant in `tariffs/validate.go` (U3) |
| C7 | **Migration 00013** (`00013_admin_config.sql`) swaps the `sessions.revoked_reason` check to add `account_suspended`. No table is added | Design §5.2 says "no tables". Suspension must revoke every session with a truthful reason, and the current check rejects any new value |
| C8 | **Fleet devices.** `AdminDevice.fleet` is true for the ids in `devicefleet.Devices()`. Rotating a fleet device is `409 device.fleet_managed`: the simulator derives its key (ADR-15), and `cmd/seed` would re-seal the derived secret on its next run. Disabling a fleet device is allowed, and nothing re-enables it in slice 2 (U4) | Otherwise the admin sees a rotate that silently reverts |
| C9 | **Device secret format.** 32 bytes from `crypto/rand`, sealed with `secretbox.Sealer.Seal`, and shown once as unpadded base64url (43 characters). The device decodes it and uses the 32 raw bytes as its HMAC key, which is what `devicesig.Verify` does with the fleet secrets. The response field is `secret`. It never reaches a log, an audit row or the react-query cache | ADR-15 says "random secrets, shown once, in M4" without giving an encoding |
| C10 | **Device codes added:** `device.not_found` (design), `device.name_taken` (unique `(lot_id, name)`), `device.revoked` (rotate on a revoked device), `device.fleet_managed` (C8). Disabling an already revoked device is a 200 with no audit row | The endpoints need them. The idempotent disable follows the slice-1 space rule |
| C11 | **Card codes added:** `card.not_found`. `card.uid_taken` (design) answers for **any** existing hash, including a revoked card and a card of another lot, because `card_uid_hash` is unique across lots. Revoking an already revoked card is a 200 with no audit row. A bad UID is `422 validation.failed card_uid pattern` (`gate.NormalizeCardUID`: 8..20 hex after dropping `: -` and spaces) | The schema allows only one row per UID ever. Re-issuing a found card is U5 |
| C12 | **User codes added:** `user.not_found`, and `user.not_suspendable` (design) with `details {role, status}`. Suspend accepts only a `driver` with status `active`. An already `suspended` driver is a 200 with no audit row. Reactivate accepts only `suspended`. An `active` driver is a 200 with no audit row. Anything else (an admin, `pending_verification`, `deleted`) is `409 user.not_suspendable` | Reactivating a pending user would skip email verification |
| C13 | **Suspension cancels (user Q2, M4-30).** In one transaction, in the global lock order: the user's live reservation (lot lock when its window holds now → reservation → slots → payments → refunds), then `users` `FOR UPDATE`, set `suspended`, `RevokeUserSessions(account_suspended)`, audit. A `confirmed` reservation is cancelled with `cancelled_by admin`, `refund_reason admin_override` (always, per Q2, not the M4-37 rule), a full refund and the cancel email. A `pending_payment` one is cancelled with no charge. **With a fee charge in flight, it answers `409 payment.in_progress`**: the admin retries once the charge settles (at most `payment_timeout_min`). A `checked_in` reservation is untouched, because the car is inside and can still leave | "Cancelled with no charge" cannot be promised while a charge is in flight. The admin-cancel path already answers this code |
| C14 | **Suspend vs. a racing create.** After it locks the user row, suspend re-reads "has a live reservation". If one appeared (a create committed in between), the transaction rolls back and the service retries once from the start. A second miss is a logged 500. `Create` takes the driver's own row `FOR SHARE` (`LockUserForBooking`, status `active`) right after the lot lock, so a create that loses the race sees `suspended` → `403 auth.account_suspended`, or `deleted` → `401 auth.unauthenticated` | Without a lock on the create side, a booking can commit for a suspended or deleted driver |
| C15 | **Lock order addendum.** `Create` takes `users` (`FOR SHARE`) after `lots` and **before** the vehicle (`GetVehicleForShare`). That is the order every vehicle flow already uses (`LockVehicleOwner` then vehicles). Account deletion takes `users` `FOR UPDATE` first, then vehicles. Taking the user row after the vehicle would deadlock a create against a delete of the same driver (create holds the vehicle share and waits on the user; delete holds the user and waits to erase the vehicle). The global order then reads `lots` → `lot_occupancy` → [create only: own `users` row → `vehicles`] → `reservations` → slots → `stays` → `payments` → `refunds` → `users` | The deadlock analysis needs it written down. A create that holds `users` passes `HasActive` only when the driver has no live reservation, so it never waits on a suspend or no-show transaction that holds that driver's slots |
| C16 | **Deletion block (M4-39).** `DELETE /v1/me` runs, inside its transaction: `LockUserForDelete` (`FOR UPDATE`) → `GetDeletionBlockers` (one query, three booleans) → if any is true, `409 account.deletion_blocked` with `details.reasons` in the fixed order `active_reservation`, `pending_payment`, `pending_refund` → otherwise the existing anonymize steps. The password check stays outside the transaction (M1). A `failed` refund does **not** block (design list; U6) | Design §2.2 M4-39. One query keeps the check cheap |
| C17 | **Existing admin endpoints.** `GET/POST /v1/admin/admins` keep their M1 contract (no `reason`): inviting is not a money or stay action, and it already writes `admin.created` / `admin.invitation_reissued`. `POST` gains `Limit: &ratelimit.AdminWriteUser`. The web BFF allow-list gains both | Changing an approved M1 contract would break the review clients for no safety gain (U7) |
| C18 | **Users list search.** `q` is trimmed and matched case-insensitively, with `starts_with`, against the email, the first name, the last name and the public id text (only when `q` looks like a hex or uuid prefix). `role` defaults to `driver`. `status` defaults to every status except `deleted`, which only an explicit `status=deleted` lists. A search with `q` audits `admin.searched` (`after {query_hash, filter: "users.q"}`). The detail audits `user.viewed` | M4-34. `starts_with` needs no LIKE escaping, so `%` and `_` are plain characters |
| C19 | **User detail.** It holds the profile (no password data), `reservation_blocked_until`, the live vehicles (plate, make, model, color), the 20 newest reservations of the pilot lot (`AdminReservation`, through the port), and `active_reservation_id`. It has no stays list, because stays carry no user link | Design §6.2 "with reservations". Plates help staff match a car at the gate |
| C20 | **Employee card stays.** `GET /employee-cards/{id}/stays` reuses `gate.Admin.List` with a new `StayFilter.CardID int64` and is not audited (a plain list). The card list `q` matches the holder name or employee code prefix, and is audited like any search | One stays query, one keyset |
| C21 | **Nav (U6 of slice 1).** Task 13 adds **Usuarios** (Conductores `/admin/users`, Administradores `/admin/admins`, Tarjetas `/admin/cards`). Task 15 adds Tarifas, Políticas and Dispositivos under Configuración. Each lands with its finished screen | Only finished sections appear |
| C22 | **Audit actions added:** `tariff.version_created`, `policy.version_created`, `device.created`, `device.key_rotated`, `device.disabled`, `card.registered`, `card.revoked`, `user.suspended`, `user.reactivated`, `user.viewed`. `before`/`after` hold ids, statuses, changed field names and amounts only. They never hold a secret, a UID, a UID hash, a holder name, an email or a plate | M4-7, M4-35, policies §1.8 |

## Decisions for the user

- **U1.** C2 changes which version is in force (newest **saved** version already effective, instead of the latest `effective_from`). It is the only way "superseded" (M4-17) can work under the unique index. History does not change.
- **U2.** Contract additions beyond design §6.4 need both developers' approval: `device.name_taken`, `device.revoked`, `device.fleet_managed`, `card.not_found`, `user.not_found`, `account.deletion_blocked` (M4-39 names it), the validation rules `multiple_of` and `gte_field`, the dropped `policy.invalid` (C4), and the one `tariff.effective_from_invalid` code shared by both forms (C3).
- **U3.** The form bounds in C6 (for example a booking horizon of at most 30 days, and a reservation fee of at least RD$1).
- **U4.** A disabled device, fleet or real, cannot be re-enabled in slice 2. A real device can be replaced by creating a new one. A disabled fleet device stops the simulator until the database is re-seeded (C8).
- **U5.** A revoked card's UID can never be registered again (`card.uid_taken`), because the hash is unique (C11). Re-issuing a found card would need a reactivate action.
- **U6.** A refund that has permanently `failed` does not block account deletion (the design lists only `pending`). Staff can still settle it in slice 4.
  - **U6a (accepted 2026-11-26, known limit).** A late charge can still land after deletion. The path:
    1. A fee times out (`failed/not_submitted`) and the reservation becomes `expired_unpaid`.
    2. No blocker remains, so the driver can delete the account.
    3. An in-flight charge then lands. `lateCharge` (`reservations/apply.go`) marks the payment `succeeded` and queues a `pending` refund on the already-deleted account.

    The same applies to the `duplicate_charge`, `orphan_charge` and `gateway_inconsistent` alerts. In each case the refund still goes to the card. M3 already skips the emails of a deleted owner. Staff settle the alerts in slice 4. No fourth deletion reason is added, so the contract enum stays at three.
- **U7.** The admin invite keeps its M1 contract, with no reason field (C17).
- **U8.** Suspending a driver whose fee charge is still in flight answers `409 payment.in_progress`, and the admin retries (C13).
- **U9.** Migration 00013 alters a constraint even though the design says slice 2 needs no migration (C7). Deploy order stays worker before API.

## Global Constraints

- **Skills.**
  - Go: `.claude/skills/golang-patterns/SKILL.md`, `.claude/skills/golang-pro/SKILL.md`, `C:\Users\benja\.claude\skills\go-testing\SKILL.md`.
  - SQL and the migration: `.claude/skills/supabase-postgres-best-practices/SKILL.md`.
  - Web: `next-best-practices`, `react-best-practices`, `composition-patterns`, `tailwind-css-patterns`, `accessibility`, `zod` (under `.claude/skills/`).
  - Mobile: `uniwind`, `building-native-ui`.
  - Every task: `superpowers:test-driven-development`. The repo docs win over any skill.
- **Go.** Go 1.27, module `github.com/XYZLZ/MyPark/apps/server`, modern idioms (`errors.AsType`, `t.Context()`). No new module. Business time is always `clock.Clock` `@now` (spec §10.2 item 40.3).
- **Transactions.** Admin mutations call `admin.SetTxLimits` first. The lock order is the global one plus C15. No network I/O inside a transaction.
- **Admin actions (M4-7, M4-34, M4-35).**
  - Every new mutation takes `reason` through `admin.ParseReason` (`422 admin.reason_required {min: 3, max: 500}`). It writes exactly one `audit_log` row in the same transaction, with `actor_kind admin`, `actor_user_id`, `reason` and the C22 rules for `before`/`after`.
  - Services re-check `admin.Require(p)`. Endpoints act on `admin.PilotLot` (slice-1 P10).
  - Searches audit `admin.searched` with `admin.QueryHash`. Detail reads audit `user.viewed`. Plain lists are not audited.
- **Routes.** `router.Policy{Roles: router.AdminOnly}`. Mutations add `Limit: &ratelimit.AdminWriteUser`. Every route gets its rows in `cmd/api/authz_matrix_test.go`. Lists use `response.List` (the envelope test requires it), `keyset.ParseAdminLimit` (1..100, default 50) and `keyset.Encode/Decode` on `(created_at, public_id)`. Request bodies use `httpx.DecodeJSONStrict[T]`.
- **Contract.** Request schemas have `additionalProperties: false`. Every new code and rule gets `errors.<code>` / `validation.<rule>` in es-DO and en in **both** `apps/web/src/i18n/messages/` and `apps/mobile/src/lib/i18n/locales/` (slice-1 P8). Run `npm run gen:contracts` after every `openapi.yaml` edit, and commit the generated files.
- **Secrets.** Device secrets and card UIDs never appear in a log, an audit row, an error, the URL, a store or the react-query cache. `cmd/api/logleak_test.go` covers both.
- **Web.** UI copy only via i18n (es-DO source, en). `admin.*` keys are web-only. Tokens only (`check:tokens`), with no new tokens. Admin confirmations use the native-`<dialog>` `ReasonDialog` and `OnceSecretDialog` (slice-1 P18). Tests stub at the fetch boundary (`stubFetch`/`jsonResponse`) with fixtures from `@mypark/contracts/fixtures`. Times are shown in `America/Santo_Domingo`. Money is shown as `RD$` from centavos with the existing money formatter.
- **Go commands.** Run them from `apps/server` with the slice-1 helper:

  ```bash
  gox() { MSYS_NO_PATHCONV=1 docker run --rm -v "$(cd ../.. && pwd -W)":/repo -w /repo/apps/server \
    -v mypark-gomod:/go/pkg/mod -v mypark-gocache:/root/.cache/go-build \
    -e TEST_DATABASE_URL='postgres://postgres:test@host.docker.internal:55432/postgres?sslmode=disable' \
    golang:1.27 "$@"; }
  ```

  - sqlc: `gox go tool sqlc generate -f internal/infrastructure/database/sqlc.yaml`.
  - Codes: `gox go generate ./internal/domain/errcodes/...`.
  - The test DB container: `docker run -d --name mypark-pg-test -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:18`.
  - LSP diagnostics are stale. Trust `gox go test` and `npm run typecheck`.
- **Commits.** Conventional Commits, scopes `server|contracts|web|mobile|docs`. **No Co-Authored-By and no AI attribution of any kind.** One work-unit commit per task, at most about 400 hand-written lines. Generated files don't count.
- **Sensitive tasks.**
  - **Opus review:** Tasks 4 (the version capture and the "in force" rule), 6 (device secrets), 7 (card UID hashing), 9 (suspend cancellations and the race) and 10 (the deletion block under the user row lock).
  - Task 11 (BFF allow-list) also gets `review-risk`.

## Review Focus

1. **A scheduled version and a "now" version.** An admin schedules a tariff for Dec 1, then saves a corrected one effective now. Expected: the corrected one is in force today and on Dec 1. The Dec 1 row is listed as `superseded`. A stay that entered before either save is billed with its original version. Test: Task 4 `TestTariffs_SupersedeScheduled`.
2. **Suspending a driver mid-payment or mid-booking.** The driver's fee charge is in flight, or the driver books in another tab at the same moment. Expected: `409 payment.in_progress` with nothing changed. A racing create either commits and is then cancelled by the suspension, or is refused with `403 auth.account_suspended`. Never a suspended driver with a live reservation, never a deadlock. Test: Task 9 `TestSuspend_PendingFeeInFlight`, `TestSuspend_RacesCreate`.
3. **Deleting the account while a booking or refund is in flight.** Expected: `409 account.deletion_blocked` lists exactly the true reasons in fixed order. A create racing the delete either blocks the delete or is refused `401`. Never a deleted account with a live reservation. The web and mobile screens show each reason as a sentence. Test: Task 10 `TestDelete_BlockedReasons`, `TestDelete_RacesCreate`; Task 18 `shows each blocking reason`.
4. **Card UIDs typed by staff.** Lowercase, with colons or spaces (`04:a3:2b:11`), too short, non-hex, the same card again, a revoked card. Expected: normalized like the gate does, so the registered card opens the barrier; `422 card_uid pattern` for bad input; `409 card.uid_taken` for any existing card; the UID never appears in the response, logs or audit. Test: Task 7 `TestCards_UIDInputs`, `TestCards_RegisteredCardEnters`.
5. **A device secret leaking or outliving a disable.** Expected: the secret appears only in the create or rotate response body. A rotated device's old secret is refused 401 at once. A disabled device's next event is 401. The web dialog clears the secret on close and never caches it. Test: Task 6 `TestDevices_RotateInvalidatesOldSecret`, `TestDevices_DisableRefusesEvents`, the log-leak case; Task 15 `secret is not in the query cache after close`.

---

## File Structure

```
apps/server/
├─ api/openapi.yaml                                         # T2; markers removed per task
├─ cmd/api/{main.go, openapi_test.go, authz_matrix_test.go, logleak_test.go, deleted_user_test.go,
│           admin_tariffs_test.go, admin_devices_test.go, admin_cards_test.go, admin_users_test.go,
│           admin_suspend_test.go, tariff_version_scenario_test.go}
├─ internal/domain/errcodes/errcodes.go                     # T1
├─ internal/features/
│  ├─ audit/audit.go                                        # T3 actions
│  ├─ tariffs/{validate.go, validate_test.go, versions.go, admin.go, admin_http.go, postgres/repo.go}   # T3, T4, T5
│  ├─ reservations/{domain.go, service.go, create.go, suspend.go, user_read.go, postgres/repo.go}       # T3, T8, T9
│  ├─ devices/{admin.go, admin_http.go, postgres/repo.go}   # T6
│  ├─ gate/{cards.go, cards_http.go, admin.go, postgres/repo.go}                                        # T7
│  └─ users/{directory.go, directory_http.go, suspend.go, ports.go, service.go, admins_http.go, postgres/repo.go}  # T8, T9, T10
├─ internal/infrastructure/database/{migrations/00013_admin_config.sql, queries/{tariffs.sql,
│     reservations.sql, devices.sql, gate.sql, users.sql, auth.sql}, dbgen/, grants_m4_test.go}
└─ scripts/covergate.sh                                     # T19
packages/contracts/src/{error-codes.ts, openapi.d.ts, index.ts, m1/validation.ts,
                        m4/{config.ts, config.test.ts}, m4.types.test.ts, fixtures/m4.ts}
apps/web/src/
├─ lib/admin-bff/{allowlist.ts, allowlist.test.ts, handler.test.ts}
├─ components/shell/{nav-items.ts, nav-items.test.ts}
├─ features/admin/{api.ts, keys.ts, users/, admins/, cards/, tariffs/, policies/, devices/}
├─ app/[locale]/(admin)/admin/{users/page.tsx, users/[id]/page.tsx, admins/page.tsx, cards/page.tsx,
│                              settings/{tariffs,policies,devices}/page.tsx}
├─ features/profile/{DeleteAccountForm.tsx, DeleteAccountForm.test.tsx, DeletionBlocked.tsx}
└─ i18n/messages/{en,es-DO}.json
apps/mobile/src/{features/profile/{DeleteAccountForm.tsx, DeleteAccountForm.test.tsx, DeletionBlocked.tsx},
                 lib/i18n/locales/{en,es-DO}.json}
docs/{spec.md, architecture.md, m4-demo-script.md}, CLAUDE.md
```

---

## Task 1: Contract part 1 — codes, rules, the in-progress skip, error copy

Design §6.4, C1, C3, C4, C10–C12, C16. About 250 lines.

**Files:**
- Modify: `internal/domain/errcodes/{errcodes.go,errcodes_test.go}`, `packages/contracts/src/error-codes.ts` (generated), `packages/contracts/src/m1/validation.ts`, `cmd/api/openapi_test.go`
- Modify: `apps/web/src/i18n/messages/{en,es-DO}.json`, `apps/mobile/src/lib/i18n/locales/{en,es-DO}.json`

**Interfaces:**
- Produces Go constants, appended after the slice-1 codes:
  - `TariffEffectiveFromInvalid "tariff.effective_from_invalid"`
  - `DeviceNotFound "device.not_found"`, `DeviceNameTaken "device.name_taken"`, `DeviceRevoked "device.revoked"`, `DeviceFleetManaged "device.fleet_managed"`
  - `CardNotFound "card.not_found"`, `CardUIDTaken "card.uid_taken"`
  - `UserNotFound "user.not_found"`, `UserNotSuspendable "user.not_suspendable"`
  - `AccountDeletionBlocked "account.deletion_blocked"`
- `VALIDATION_RULES` gains `'multiple_of'` and `'gte_field'`.
- Shared reason keys (both apps, parity-checked under `errors.*`): `errors.account.deletion_blocked_reasons.{active_reservation,pending_payment,pending_refund}`.
- `openapi_test.go`: `const inProgressSlice = "m4-config"`. `TestOpenAPI_NoPendingOperations` skips operations whose marker equals it. Task 19 deletes the constant.

- [ ] **Step 1: Write the failing tests**

```go
func TestCatalog_M4Config(t *testing.T) // every code above is in Catalog(), <domain>.<reason>, no duplicates
func TestOpenAPI_InProgressSliceOnly(t *testing.T) // a pending marker other than "m4-config" still fails NoPendingOperations (table over a fake op list)
```

- [ ] **Step 2: Run** `gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'Catalog_M4Config|InProgressSlice'` → FAIL.
- [ ] **Step 3: Implement.** Add the codes, run `gox go generate ./internal/domain/errcodes/...`, and add the rules. Copy in plain words, "tú", "parqueo". For example:
  - `errors.account.deletion_blocked` = "Aún no puedes eliminar tu cuenta."
  - `…reasons.active_reservation` = "Tienes una reserva activa. Cancélala o espera a que termine."
  - `…reasons.pending_payment` = "Hay un pago de reserva en proceso."
  - `…reasons.pending_refund` = "Hay un reembolso en camino. Normalmente llega en menos de 2 horas."
  - `errors.device.fleet_managed` = "Este dispositivo es del simulador; su clave no se puede cambiar."
  - `validation.multiple_of` = "Debe ser múltiplo de {param}." and `validation.gte_field` = "No puede ser menor que el otro valor." (web uses `{param}`, mobile `{{param}}`).
- [ ] **Step 4: Run** `gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'Catalog|OpenAPI' && npm run check:i18n && npm test -w packages/contracts` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): add the m4 config error codes and validation rules"`

---

## Task 2: Contract part 2 — slice-2 operations, schemas, zod and fixtures

Design §6.2 row 2, C2–C4, C8, C9, C16, C19. Two commits: (a) yaml + `gen:contracts`, (b) zod + fixtures. Ends with both developers approving the contract (U2).

**Files:**
- Modify: `apps/server/api/openapi.yaml`, `packages/contracts/src/{openapi.d.ts (generated), index.ts, m4.types.test.ts}`, `packages/contracts/src/fixtures/{m4.ts,index.ts}`
- Create: `packages/contracts/src/m4/{config.ts,config.test.ts}`

**Interfaces:**
- Operations, tag `admin`, `x-mypark-pending: m4-config`:
  - `listTariffVersions GET /v1/admin/tariffs`, `createTariffVersion POST /v1/admin/tariffs`
  - `listPolicyVersions GET /v1/admin/policies`, `createPolicyVersion POST /v1/admin/policies`
  - `listDevices GET /v1/admin/devices` (query `kind, status, limit, cursor`), `createDevice POST /v1/admin/devices`, `rotateDeviceKey POST /v1/admin/devices/{id}/rotate-key`, `disableDevice POST /v1/admin/devices/{id}/disable`
  - `listEmployeeCards GET /v1/admin/employee-cards` (query `status, q, limit, cursor`), `registerEmployeeCard POST /v1/admin/employee-cards`, `revokeEmployeeCard POST /v1/admin/employee-cards/{id}/revoke`, `listEmployeeCardStays GET /v1/admin/employee-cards/{id}/stays` (query `limit, cursor`)
  - `listAdminUsers GET /v1/admin/users` (query `q, status, role, limit, cursor`), `getAdminUser GET /v1/admin/users/{id}`, `suspendUser POST /v1/admin/users/{id}/suspend`, `reactivateUser POST /v1/admin/users/{id}/reactivate`
  - `DELETE /v1/me` gains a `409` response whose example is `account.deletion_blocked` with `details.reasons` (not pending: already served).
- Schemas:
  - `TariffValues {first_hour_cents, additional_hour_cents, daily_cap_cents, lost_ticket_cents, reservation_fee_cents, exit_grace_minutes, post_payment_exit_minutes}`. The names match the public `Tariff`.
  - `TariffVersion = TariffValues + {id: integer, effective_from, created_at, created_by: AdminDriver|null, state: current|scheduled|superseded|past}`.
  - `CreateTariffRequest = TariffValues + {effective_from?, reason}`.
  - `PolicyValues {max_reservable_pct, booking_horizon_days, arrival_grace_min, early_arrival_min, payment_timeout_min, max_active_per_user, slot_min, noshow_block_threshold, noshow_window_days, noshow_block_days}`.
  - `PolicyVersion = PolicyValues + {id, effective_from, created_at, created_by, state}`, `CreatePolicyRequest = PolicyValues + {effective_from?, reason}`.
  - `AdminDevice {id, kind (6 kinds), name, status: active|revoked, fleet: boolean, last_seen_at|null, created_at, revoked_at|null}`, `CreateDeviceRequest {kind, name 1..60, reason}`, `DeviceSecretResult {device: AdminDevice, secret: string (43 chars)}`.
  - `EmployeeCard {id, holder_name, employee_code, status: active|revoked, created_at, revoked_at|null, open_stay_id|null}`, `RegisterCardRequest {card_uid: string 8..40, holder_name 1..80, employee_code 1..20, reason}`.
  - `AdminUserSummary {id, email|null (null when deleted), first_name, last_name, role, status, created_at}`.
  - `AdminUserDetail = AdminUserSummary + {phone|null, locale, email_verified_at|null, reservation_blocked_until|null, vehicles: AdminVehicle[], reservations: AdminReservation[≤20], active_reservation_id|null}`, `AdminVehicle {id, plate_display, make|null, model|null, color|null}`.
  - `SuspendResult {user: AdminUserDetail, cancelled_reservation_id|null, refund_id|null}`.
  - `DeletionBlockedDetails {reasons: ('active_reservation'|'pending_payment'|'pending_refund')[] (min 1, unique)}`.
- Zod exports in `m4/config.ts` (each with a `z.output` type):
  - responses: `tariffVersionSchema`, `policyVersionSchema`, `adminDeviceSchema`, `deviceSecretResultSchema`, `employeeCardSchema`, `adminUserSummarySchema`, `adminUserDetailSchema`, `suspendResultSchema`, `deletionBlockedDetailsSchema`;
  - requests: `createTariffRequestSchema`, `createPolicyRequestSchema` (the C6 bounds; `max_active_per_user` literal 1, `slot_min` literal 5, `multipleOf(5)` on both windows; `daily_cap_cents >= first_hour_cents` with a refinement on path `daily_cap_cents`, rule `gte_field`), `createDeviceRequestSchema`, `registerCardRequestSchema`;
  - `inviteAdminRequestSchema` (Task 13; the M1 contract has no zod for it);
  - the constants `TARIFF_BOUNDS`, `POLICY_BOUNDS` (C6 values), `DEVICE_KINDS`, `DELETION_BLOCK_REASONS`.
- Fixtures: `tariffVersionsFixture` (3 rows: current, scheduled, past), `policyVersionsFixture`, `adminDevicesFixture` (the 6 fleet devices plus one real one), `deviceSecretResultFixture` (a fake 43-character value), `employeeCardsFixture`, `adminUsersFixture`, `adminUserDetailFixture`, `deletionBlockedErrorFixture`.

- [ ] **Step 1: Write the failing tests**

```ts
test('every m4 config fixture parses with its schema')
test('createPolicyRequestSchema: seed values ok; max_active_per_user 2 → issue; early_arrival_min 12 → multiple_of; 65 → max')
test('createTariffRequestSchema: daily cap below first hour → issue on daily_cap_cents; reservation fee 0 → min')
test('deletionBlockedDetailsSchema rejects an empty or unknown reason')
// m4.types.test.ts: TariffVersion, AdminUserDetail, DeviceSecretResult keys match their schema outputs
```

- [ ] **Step 2: Run** `npm test -w packages/contracts` → FAIL.
- [ ] **Step 3: Implement** the yaml, run `npm run gen:contracts`, then the zod schemas and fixtures. Document the C9 secret encoding and the C2 state rule in the operation descriptions.
- [ ] **Step 4: Run** `npm test -w packages/contracts && npm run typecheck -w packages/contracts && gox go test ./cmd/api/ -run OpenAPI` → PASS.
- [ ] **Step 5: Commit**, twice: `git commit -m "feat(contracts): publish the m4 config admin operations as pending"`, then `git commit -m "feat(contracts): add the m4 config zod schemas and fixtures"`. Ask both developers to approve before Task 11.

---

## Task 3: Migration 00013, the shared validator, and the new audit actions

C4–C7, C22, M4-18. About 300 lines.

**Files:**
- Create: `internal/infrastructure/database/migrations/00013_admin_config.sql`, `internal/features/tariffs/{validate.go,validate_test.go}`
- Modify: `internal/infrastructure/database/grants_m4_test.go`, `internal/features/reservations/{domain.go,domain_test.go,service.go}`, `internal/features/audit/audit.go`, `internal/features/auth/ports.go`

**Interfaces:**
- `00013_admin_config.sql` (`-- +goose Up` only): drop the `sessions` revoked_reason check by its generated name and re-add it with `account_suspended`. Find the name with `\d sessions` and pin it in the test.
- `auth.ReasonAccountSuspended = "account_suspended"`.
- `type tariffs.PolicyValues struct { MaxReservablePct, BookingHorizonDays, ArrivalGraceMin, EarlyArrivalMin, PaymentTimeoutMin, MaxActivePerUser, SlotMin, NoShowThreshold, NoShowWindowDays, NoShowBlockDays int }`.
- `func tariffs.CheckPolicy(p PolicyValues) []validation.FieldError`: JSON field names, rules `oneof` (param `1` / `5`), `multiple_of` (`5`), `min`, `max`. The fields come out in a fixed order.
- `func tariffs.CheckTariff(t Tariff) []validation.FieldError`: rules `min`, `max`, `gte_field` (param `first_hour_cents`).
- `func tariffs.FieldsError(f []validation.FieldError) error`: `422 validation.failed` with `details.fields`, or nil when empty.
- `reservations.CheckPhase1(p Policy) error` keeps its signature. It maps `p` to `PolicyValues` and returns `ErrPolicyUnsupported` wrapping the first field when `CheckPolicy` reports any. The create check's fee test becomes `len(tariffs.CheckTariff(tv.Tariff)) > 0` → the same logged 500.
- New audit constants (C22).

- [ ] **Step 1: Write the failing tests**

```go
func TestCheckPolicy(t *testing.T)   // seed values → none; MaxActivePerUser 2 → {max_active_per_user, oneof, "1"}; SlotMin 10 → oneof "5"; EarlyArrivalMin 12 → multiple_of "5"; 65 → max "60"; BookingHorizonDays 0 → min "1"; 31 → max "30"
func TestCheckTariff(t *testing.T)   // DefaultTariff → none; ReservationFee 0 → min "100"; DailyCap < FirstHour → gte_field "first_hour_cents"; FirstHour 10_000_001 → max
func TestCheckPhase1_UsesSharedValidator(t *testing.T) // every M3 domain_test case still fails; seed policy passes
func TestGrants_SessionsSuspendedReason(t *testing.T)  // update sessions set revoked_reason 'account_suspended' ok; 'bogus' → 23514
```

- [ ] **Step 2: Run** `gox go test ./internal/features/tariffs/ ./internal/features/reservations/ ./internal/infrastructure/database/ -run 'Check|SessionsSuspended'` → FAIL.
- [ ] **Step 3: Implement.** Run sqlc generate (no query change yet).
- [ ] **Step 4: Run** `gox go test -race ./internal/features/tariffs/... ./internal/features/reservations/... ./internal/infrastructure/database/...` → PASS. The M3 create suite stays green.
- [ ] **Step 5: Commit** `git commit -m "feat(server): share the tariff and policy validator and allow the suspended session reason"`

---

## Task 4: Tariff and policy versions — the in-force rule, list and create

**Opus review.** M4-17, M4-18, C2, C3, §10 rule 5, the exit criterion. About 400 lines.

**Files:**
- Create: `internal/features/tariffs/{versions.go,versions_test.go,admin.go}`, `cmd/api/tariff_version_scenario_test.go`
- Modify: `queries/{tariffs.sql,reservations.sql}`, `dbgen/*`, `internal/features/tariffs/postgres/repo.go`

**Interfaces:**
- `GetTariffVersionAt` and `GetPolicyVersionAt`: `where lot_id = @lot_id and effective_from <= @at order by id desc limit 1` (C2). Update their comments.
- New queries:
  - `ListTariffVersions`, `ListPolicyVersions`: keyset on `(created_at desc, id desc)`, joined to `users` for `created_by`.
  - `InsertTariffVersionBy :one`, `InsertPolicyVersionBy :one`: with `created_by`, no `on conflict`, so `23505` maps to `{reason: taken}`.
- `func tariffs.VersionState(v, all []VersionRef, now time.Time) State` (pure), with `VersionRef{ID int64; EffectiveFrom time.Time}`:
  - `superseded` if some w with `w.ID > v.ID` and `w.EffectiveFrom <= v.EffectiveFrom`;
  - otherwise `current` if v is what the C2 rule picks at `now`;
  - otherwise `scheduled` if `EffectiveFrom > now`;
  - otherwise `past`.
- `func tariffs.NormalizeEffectiveFrom(raw *time.Time, now time.Time) (time.Time, error)` (C3): nil → `now`. Truncate to the minute. `[now−60s, now]` → `now`. Older → `past`. After `now+30×24h` → `too_far`.
- `type tariffs.Admin struct` from `tariffs.NewAdmin(tx database.TxRunnerPort, pool *pgxpool.Pool, audit audit.Recorder, clk clock.Clock)`:
  - `ListTariffs(ctx, p, after *keyset cursor, limit int) ([]TariffVersionView, string, error)`;
  - `CreateTariff(ctx, p, in TariffInput{Values Tariff; EffectiveFrom *time.Time; Reason string}) (TariffVersionView, error)`: `ParseReason` → `CheckTariff` → `NormalizeEffectiveFrom` → transaction: `SetTxLimits`, insert, audit `tariff.version_created` with `after {version_id, effective_from, changed: [fields that differ from the version in force]}`;
  - `ListPolicies` and `CreatePolicy` mirror these with `PolicyValues` and `policy.version_created`.
  - The state of each listed row is computed from every version id and `effective_from` of the lot (the table is small; one extra query).

- [ ] **Step 1: Write the failing tests**

```go
func TestVersionState(t *testing.T)            // v1 Nov1 id1, v2 Dec1 id2, v3 Nov25 id3, now Nov26 → v1 past, v2 superseded, v3 current; without v3 → v1 current, v2 scheduled
func TestNormalizeEffectiveFrom(t *testing.T)  // nil → now; now−30s → now; now−2m → past; 10:05:42 future → 10:05:00; now+30d ok; now+30d+1m → too_far
func TestTariffs_CreateAndList(t *testing.T)   // POST → 201 state current, created_by = admin; GET lists it first; public GET /v1/lots/{id}/tariff shows the new prices; audit tariff.version_created after.changed = ["first_hour_cents"]
func TestTariffs_Errors(t *testing.T)          // fee 0 → 422 validation.failed reservation_fee_cents min; cap < first → gte_field; same minute twice → 422 tariff.effective_from_invalid reason taken; past → reason past; no reason → 422 admin.reason_required; unknown field → 422 unknown_field; driver → 403
func TestTariffs_SupersedeScheduled(t *testing.T) // Review Focus 1: schedule Dec1, then save now; fake clock to Dec 2 → in force = the now version; list shows superseded
func TestPolicies_CreateValidates(t *testing.T)   // max_active_per_user 2 → 422 oneof; early_arrival_min 12 → multiple_of; valid → 201 and reservations Create uses it (booking_horizon_days 3 → arrival 4 days ahead → 422 reservation.beyond_horizon)
// cmd/api/tariff_version_scenario_test.go — the exit criterion (spec §8 M4):
func TestScenario_TariffChangeKeepsRunningStays(t *testing.T) // ticket stay enters at 10:00 (first hour 5000); a confirmed reservation is created; admin saves first_hour 9000 at 10:30; exit at 11:15 is billed with the old version (7500); the reservation stay entering at 11:20 uses the reservation's captured version; a new ticket at 11:30 exiting at 12:00 pays 9000; tariff_versions has 2 rows
```

- [ ] **Step 2: Run** `gox go test -race ./internal/features/tariffs/... ./cmd/api/ -run 'VersionState|NormalizeEffective|Tariffs_|Policies_|Scenario_TariffChange'` → FAIL.
- [ ] **Step 3: Implement** the queries, sqlc and the service (no HTTP yet: Task 5 serves it).
- [ ] **Step 4: Run** `gox go test -race ./...` → PASS. The M2 tariff and M3 create suites stay green under the new in-force rule.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add versioned tariff and policy saves with supersede"`

## Task 5: Tariff and policy endpoints

§6.2. About 200 lines.

**Files:** create `internal/features/tariffs/admin_http.go`, `cmd/api/admin_tariffs_test.go`. Modify `cmd/api/{main.go,authz_matrix_test.go}` and `openapi.yaml` (remove 4 markers).

**Interfaces:**
- `func (h *AdminHandler) Register(r *router.Router)` with the four routes. The POSTs carry `AdminWriteUser`.
- Bodies via `httpx.DecodeJSONStrict[createTariffRequest]`. The minute fields map to `time.Duration`. Lists through `response.List`.

- [ ] **Step 1: Write the failing tests** — the HTTP shapes of Task 4's cases (the service tests stay in Task 4), plus `TestAdminTariffs_ListPagesAndEnvelope` (limit 1 → cursor; meta present).
- [ ] **Step 2–4:** Run → FAIL. Implement and wire. Run `gox go test -race ./cmd/api/ -run 'AdminTariffs|Authz|OpenAPI|Envelope'` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): serve the admin tariff and policy endpoints"`

---

## Task 6: Devices — list, create, rotate key, disable

**Opus review.** M4-28, C8–C10, design §13 secrets. About 380 lines.

**Files:**
- Create: `internal/features/devices/{admin.go,admin_http.go,admin_test.go}`, `cmd/api/admin_devices_test.go`
- Modify: `queries/devices.sql`, `dbgen/*`, `internal/features/devices/postgres/repo.go`, `cmd/api/{main.go,authz_matrix_test.go,logleak_test.go}`, `openapi.yaml` (4 markers)

**Interfaces:**
- Queries:
  - `ListAdminDevices` (keyset `created_at desc, public_id desc`, filters `kind`, `status`);
  - `InsertDevice :one`;
  - `GetDeviceForUpdate` (`lot_id, public_id`, `for update`);
  - `RotateDeviceSecret` (`where status = 'active'`);
  - `RevokeDevice` (`status 'revoked', revoked_at @now`).
- `func devices.NewSecret(r io.Reader) (raw []byte, shown string, err error)`: 32 bytes, `shown` is base64url without padding (C9).
- `func devices.IsFleet(id uuid.UUID) bool` (from `devicefleet.Devices()`).
- `type devices.Admin struct` from `devices.NewAdmin(tx, pool, sealer *secretbox.Sealer, audit audit.Recorder, clk clock.Clock, rand io.Reader)`:
  - `List(ctx, p, f DeviceFilter{Kind, Status string; After *cursor; Limit int}) ([]AdminDevice, string, error)`;
  - `Create(ctx, p, in CreateInput{Kind authz.DeviceKind; Name, Reason string}) (AdminDevice, string, error)`: trimmed name 1..60; `23505` on `(lot_id, name)` → `409 device.name_taken`; audit `device.created` `after {device_id, kind}`;
  - `RotateKey(ctx, p, id uuid.UUID, reason string) (AdminDevice, string, error)`: unknown → `404 device.not_found`; fleet → `409 device.fleet_managed`; revoked → `409 device.revoked`; audit `device.key_rotated`;
  - `Disable(ctx, p, id, reason) (AdminDevice, error)`: already revoked → 200, no audit; else audit `device.disabled` `before/after {status}`.
- The secret leaves only as the second return value. The handler writes `DeviceSecretResult` with `Cache-Control: no-store`.

- [ ] **Step 1: Write the failing tests**

```go
func TestNewSecret(t *testing.T)                       // 32 raw bytes, shown is 43 chars base64url, decodes back to raw
func TestDevices_CreateThenSignedEventAccepted(t *testing.T) // create sensor_gateway → secret; an event signed with the decoded secret → 200; device lists active, fleet false
func TestDevices_RotateInvalidatesOldSecret(t *testing.T)    // rotate → new secret; old-signed event → 401 device.unauthenticated; new-signed → 200
func TestDevices_DisableRefusesEvents(t *testing.T)          // disable → status revoked; next event → 401; disable again → 200, one audit row
func TestDevices_Errors(t *testing.T)                  // fleet rotate → 409 device.fleet_managed; revoked rotate → 409 device.revoked; dup name → 409 device.name_taken; bad kind → 422 oneof; garbage/unknown id → identical 404; no reason → 422; driver → 403
func TestDevices_AuditHasNoSecret(t *testing.T)        // audit rows of create/rotate contain no secret substring
// logleak_test.go: the create and rotate response secrets never appear in the captured logs
```

- [ ] **Step 2–4:** Run → FAIL. Implement and wire. Run `gox go test -race ./internal/features/devices/... ./cmd/api/ -run 'Devices|NewSecret|LogLeak|Authz|OpenAPI'` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add admin device create, key rotation and disable"`

---

## Task 7: Employee cards — list, register, revoke, stays

**Opus review.** M4-29, C11, C20, Review Focus 4. About 350 lines.

**Files:**
- Create: `internal/features/gate/{cards.go,cards_http.go,cards_test.go}`, `cmd/api/admin_cards_test.go`
- Modify: `queries/{gate.sql,admin.sql}`, `dbgen/*`, `internal/features/gate/{admin.go,postgres/repo.go}`, `cmd/api/{main.go,authz_matrix_test.go,logleak_test.go}`, `openapi.yaml` (4 markers)

**Interfaces:**
- Queries:
  - `ListEmployeeCards` (keyset; `status`; `q` with `starts_with(lower(holder_name), lower(@q)) or starts_with(lower(employee_code), lower(@q))`; `open_stay_id` from the open stay);
  - `InsertAdminEmployeeCard :one` (with `created_by`, no `on conflict`);
  - `GetCardForUpdate`, `RevokeEmployeeCard`.
- `StayFilter` gains `CardID int64` (0 = no filter).
- `type gate.Cards struct` from `gate.NewCards(tx, pool, admin *Admin, pepper []byte, audit audit.Recorder, clk clock.Clock)`:
  - `List(ctx, p, f CardFilter{Status, Q string; After *cursor; Limit int}) ([]EmployeeCard, string, error)`: with `Q`, audits `admin.searched` `{query_hash, filter: "cards.q"}`;
  - `Register(ctx, p, in RegisterInput{CardUID, HolderName, EmployeeCode, Reason string}) (EmployeeCard, error)`: `NormalizeCardUID` → `422 card_uid pattern`; `HashCardUID(pepper, n)`; `23505` on `card_uid_hash` → `409 card.uid_taken`; audit `card.registered` `after {card_id, employee_code}`;
  - `Revoke(ctx, p, id, reason) (EmployeeCard, error)`: unknown → `404 card.not_found`; already revoked → 200, no audit; else audit `card.revoked` `after {status, open_stay: bool}`;
  - `Stays(ctx, p, id uuid.UUID, after, limit) ([]AdminStay, string, error)`: via `Admin.List` with `CardID`.
- The pepper is `cfg.CardUIDPepper()`, passed in `cmd/api/main.go`.

- [ ] **Step 1: Write the failing tests**

```go
func TestCards_UIDInputs(t *testing.T)            // "04:a3:2b:11" and "04A32B11" are the same card (second → 409 card.uid_taken); "04A3" → 422 pattern; "ZZZZZZZZ" → 422; 21 hex → 422
func TestCards_RegisteredCardEnters(t *testing.T) // register via API, then an entry event with the lowercase UID → open, gate.employee_entry audit
func TestCards_RevokeWithOpenStay(t *testing.T)   // inside → revoke 200; exit with the card still opens (M2C-21); a new entry → deny credential_invalid; revoke again → 200, one audit row
func TestCards_TakenAcrossLotsAndRevoked(t *testing.T) // UID of a revoked card or of a second lot's card → 409 card.uid_taken
func TestCards_StaysAndSearch(t *testing.T)       // stays of the card newest first, paged; q "emp-0" matches the code prefix; admin.searched row has no raw q
func TestCards_NoUIDAnywhere(t *testing.T)        // response, audit row and logs contain neither the UID nor hex of its hash
```

- [ ] **Step 2–4:** Run → FAIL. Implement and wire. Run `gox go test -race ./internal/features/gate/... ./cmd/api/ -run 'Cards|LogLeak|Authz|OpenAPI'` → PASS. The M2 card entry and exit tests stay green.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add admin employee card registration, revoke and stays"`

---

## Task 8: Driver directory — list and detail

M4-31, M4-34, C18, C19. About 350 lines.

**Files:**
- Create: `internal/features/users/{directory.go,directory_http.go,directory_test.go}`, `internal/features/reservations/user_read.go`, `cmd/api/admin_users_test.go`
- Modify: `queries/{users.sql,reservations.sql}`, `dbgen/*`, `internal/features/users/{ports.go,postgres/repo.go}`, `cmd/api/{main.go,authz_matrix_test.go}`, `openapi.yaml` (2 markers)

**Interfaces:**
- `type users.Reservations interface` (port, implemented by `*reservations.Service`; Task 9 extends it):
  - `AdminListForUser(ctx context.Context, lotID, userID int64, limit int) ([]reservations.AdminReservation, error)`: newest first, not audited.
- Queries:
  - `ListAdminUsers` (keyset `created_at desc, public_id desc`; `role`, `status` per C18, `q` per C18);
  - `GetAdminUser` (by public id, any status);
  - `ListLiveVehiclesOfUser`;
  - `ListReservationsOfUser` (lot, user, limit).
- `type users.Directory struct` from `users.NewDirectory(tx, pool, res Reservations, audit audit.Recorder, clk clock.Clock)`:
  - `List(ctx, p, f UserFilter{Q, Status, Role string; After *cursor; Limit int}) ([]AdminUserSummary, string, error)`;
  - `Get(ctx, p, lotID int64, id uuid.UUID) (AdminUserDetail, error)`: unknown or garbage → `404 user.not_found`; audits `user.viewed`.
- Parse errors: `role` not `driver|admin` → `422 oneof`; `status` outside the 4 → `oneof`; `q` over 100 → `max`.
- A deleted user's `email` is null (its stored email is a placeholder after anonymizing; verify against `AnonymizeProfile` and `Accounts.Erase`).

- [ ] **Step 1: Write the failing tests**

```go
func TestUsers_ListDefaults(t *testing.T)    // 3 drivers + 1 admin + 1 deleted → 3 rows (role driver, no deleted); status=deleted → 1 with email null; role=admin → the admin
func TestUsers_SearchInputs(t *testing.T)    // " mar " matches "María" (trimmed, lower-cased; accents are not folded, so "maria" does not); "50%" and "a_b" match only literally; an upper-case uuid prefix matches; 101 chars → 422 max; one admin.searched per search, no raw q in audit
func TestUsers_DetailAudited(t *testing.T)   // 200 with vehicles, reservations newest first (≤ 20), active_reservation_id; audit user.viewed entity = user id; garbage/unknown id → identical 404 user.not_found
func TestUsers_Pagination(t *testing.T)      // limit 2 over 3 → cursor → 1; bad cursor → 422 cursor
```

- [ ] **Step 2–4:** Run → FAIL. Implement and wire. Run `gox go test -race ./internal/features/users/... ./cmd/api/ -run 'Users_|Authz|OpenAPI|Envelope'` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the admin driver directory and user detail"`

---

## Task 9: Suspend and reactivate, with the reservation cancel

**Opus review.** M4-30 (user Q2), C12–C15, Review Focus 2. About 400 lines.

**Files:**
- Create: `internal/features/reservations/suspend.go`, `internal/features/users/suspend.go`, `cmd/api/admin_suspend_test.go`
- Modify: `internal/features/reservations/{create.go,service.go,ports.go,postgres/repo.go}`, `queries/{reservations.sql,users.sql,auth.sql}`, `dbgen/*`, `internal/features/users/{ports.go,directory_http.go,postgres/repo.go}`, `cmd/api/authz_matrix_test.go`, `openapi.yaml` (2 markers)

**Interfaces:**
- `users.Reservations` gains `CancelForSuspension(ctx context.Context, userID int64, now time.Time) (reservations.SuspensionCancel, error)`, with `SuspensionCancel{ReservationID, RefundID uuid.UUID /* Nil when none */; Status Status /* the status before */}`. It runs in the caller's transaction:
  - an unlocked read of the user's `pending_payment`/`confirmed` reservation (none → zero value);
  - `LockLot` when its window holds `now`, then `LockInLot`, re-checking the status;
  - `confirmed`: `cancelSpec{By: admin, RefundReason: admin_override, Refund: true, Notify: true}`;
  - `pending_payment`: `cancelSpec{By: admin, Notify: true}` (`PendingFee` false → `409 payment.in_progress`);
  - `cancelLocked`.
- `func (s *Service) HasLiveReservation(ctx, userID int64) (bool, error)` (port method too), used for the C14 re-check.
- **Create (C14, C15):** `check` gains a `lockUser func(ctx, userID int64) error` argument next to `lockLot`. Create passes `repo.LockUserForBooking` (`select status, deleted_at from users where id = @id for share`). `suspended` → `403 auth.account_suspended`; deleted → `401 auth.unauthenticated`. Quote passes a no-op. It is called right after the lot lock and before `VehicleForShare`.
- Queries: `LockUserForBooking`, `LockUserForAdmin` (`for update`, by id), `SetUserStatus`, and `RevokeUserSessions` reused with `account_suspended`.
- `func (d *Directory) Suspend(ctx, p, lotID int64, id uuid.UUID, reason string) (SuspendResult, error)`: transaction, up to 2 attempts:
  1. `SetTxLimits`; the unlocked status read → C12 checks (no-op 200 when already `suspended`);
  2. `res.CancelForSuspension`;
  3. `LockUserForAdmin` → re-check status → `res.HasLiveReservation` true → return `errRetry` (rollback, attempt again; a second time → logged 500);
  4. `SetUserStatus(suspended)`, revoke sessions, audit `user.suspended` `after {status, cancelled_reservation_id?, refund_id?}`.
- `func (d *Directory) Reactivate(ctx, p, id uuid.UUID, reason string) (AdminUserDetail, error)`: C12. Audit `user.reactivated`. Sessions stay revoked.

- [ ] **Step 1: Write the failing tests**

```go
func TestSuspend_CancelsConfirmedWithRefund(t *testing.T) // confirmed, arrival tomorrow → cancelled_by admin, refund_reason admin_override, refund pending = fee, email queued; status suspended; sessions revoked account_suspended; the driver's token → 403 auth.account_suspended; AssertSlotInvariant; audit after has reservation and refund ids
func TestSuspend_AfterArrivalStillRefunds(t *testing.T)   // confirmed, arrival passed, window open → admin_override full refund; lot version +1
func TestSuspend_PendingNoCharge(t *testing.T)            // pending_payment, no attempt → cancelled, no refund row
func TestSuspend_PendingFeeInFlight(t *testing.T)         // pending fee → 409 payment.in_progress; user still active; reservation unchanged
func TestSuspend_CheckedInUntouched(t *testing.T)         // checked_in → suspended, reservation checked_in, the stay can exit
func TestSuspend_RacesCreate(t *testing.T)                // 20 rounds: create and suspend in parallel → never (suspended && live reservation); no 40P01; create gets 201 then is cancelled, or 403 auth.account_suspended
func TestSuspend_Rules(t *testing.T)                      // admin target → 409 user.not_suspendable {role: admin}; pending_verification → 409; deleted → 409; suspended again → 200, one audit row
func TestReactivate(t *testing.T)                         // suspended → active, audit; old refresh token still refused; active → 200 no audit; deleted → 409
func TestCreate_RefusesDeletedUserUnderLock(t *testing.T) // user row deleted between auth and the create transaction (test hook) → 401, no reservation row
```

- [ ] **Step 2–4:** Run → FAIL. Implement and wire. Run `gox go test -race ./...` → PASS. The M3 create, cancel and pay suites stay green.
- [ ] **Step 5: Commit** `git commit -m "feat(server): suspend and reactivate drivers, cancelling the live reservation"`

---

## Task 10: The account-deletion block

**Opus review.** M4-39, C15, C16, Review Focus 3. About 250 lines.

**Files:**
- Modify: `internal/features/users/{service.go,ports.go,postgres/repo.go,service_test.go}`, `queries/users.sql`, `dbgen/*`, `cmd/api/deleted_user_test.go`

**Interfaces:**
- Queries:
  - `LockUserForDelete` (`for update`, live user);
  - `GetDeletionBlockers :one` returning `active_reservation, pending_payment, pending_refund bool`:
    - reservations of the user in `pending_payment|confirmed|checked_in`;
    - `reservation_fee` payments `pending` joined through `reservations.user_id`;
    - refunds `pending` joined through payments and reservations.
- `Repo` gains `LockForDelete(ctx, id int64) error` and `DeletionBlockers(ctx, id int64) ([]string, error)` (fixed order).
- `Service.Delete`: the transaction starts with `LockForDelete`, then `DeletionBlockers`. If non-empty → `apperr.Conflict(errcodes.AccountDeletionBlocked).WithDetails(map[string]any{"reasons": reasons})`. Otherwise the steps are unchanged.

- [ ] **Step 1: Write the failing tests**

```go
func TestDelete_BlockedReasons(t *testing.T)  // table: confirmed → [active_reservation]; checked_in → [active_reservation]; pending_payment with a pending fee → [active_reservation, pending_payment]; cancelled with a pending refund → [pending_refund]; succeeded refund, completed reservation → 204; nothing changed when 409 (profile, vehicles, sessions intact)
func TestDelete_RacesCreate(t *testing.T)     // 20 rounds parallel delete + create → either 409 deletion_blocked and the reservation exists, or 204 and the create 401 with no reservation; never a deleted user owning a live reservation; no 40P01
func TestDelete_FailedRefundDoesNotBlock(t *testing.T) // U6
```

- [ ] **Step 2–4:** Run → FAIL. Implement. Run `gox go test -race ./internal/features/users/... ./cmd/api/ -run 'Delete'` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): block account deletion while a reservation, payment or refund is pending"`

---

## Task 11: Web — BFF allow-list and the API client

M4-8, C17. **Review with `review-risk`.** About 300 lines.

**Files:**
- Modify: `apps/web/src/lib/admin-bff/{allowlist.ts,allowlist.test.ts,handler.test.ts}`, `apps/web/src/features/admin/{api.ts,api.test.ts,keys.ts}`

**Interfaces:**
- New `ADMIN_BFF_ENTRIES`:
  - `GET/POST tariffs`, `GET/POST policies` (query `PAGE`);
  - `GET devices` (`kind` = the 6 kinds, `status` `^(active|revoked)$`, `PAGE`), `POST devices`, `POST devices/:id/rotate-key`, `POST devices/:id/disable`;
  - `GET employee-cards` (`status`, `q` `^[^\u0000-\u001f]{0,100}$`, `PAGE`), `POST employee-cards`, `POST employee-cards/:id/revoke`, `GET employee-cards/:id/stays` (`PAGE`);
  - `GET users` (`q`, `status` `^(pending_verification|active|suspended|deleted)$`, `role` `^(driver|admin)$`, `PAGE`), `GET users/:id`, `POST users/:id/suspend`, `POST users/:id/reactivate`;
  - `GET admins` (`PAGE`), `POST admins` (C17).
- Remove `['GET', ['admins']]` from the "rejects" table. The rejects table gains `POST devices/:id/delete` and `DELETE users/:id`.
- `api.ts` gains:
  - `listTariffs(cursor?)`, `createTariff(body)`, `listPolicies(cursor?)`, `createPolicy(body)`;
  - `listDevices(f)`, `createDevice(body): Promise<DeviceSecretResult>`, `rotateDeviceKey(id, reason): Promise<DeviceSecretResult>`, `disableDevice(id, reason)`;
  - `listCards(f)`, `registerCard(body)`, `revokeCard(id, reason)`, `listCardStays(id, cursor?)`;
  - `listUsers(f)`, `getUser(id)`, `suspendUser(id, reason): Promise<SuspendResult>`, `reactivateUser(id, reason)`;
  - `listAdmins(cursor?)`, `inviteAdmin(body)`.
- `adminKeys` gains `tariffs`, `policies`, `devices(f)`, `cards(f)`, `cardStays(id)`, `users(f)`, `user(id)`, `admins`. No key ever holds a secret or a card UID.

- [ ] **Step 1: Write the failing tests**

```ts
test('each slice-2 admin route reaches Go with the bearer')                   // table of the 20 entries
test('crafted ids and wrong methods are 404 without upstream')                 // devices/not-a-uuid/rotate-key, DELETE users/<uuid>
test('users query: role=root → 422 field role pattern; unknown param dropped')
test('createDevice returns the secret and sends X-CSRF-Token')
test('rotate and create answers carry Cache-Control no-store')
```

- [ ] **Step 2–4:** Run `npm test -w apps/web -- src/lib/admin-bff src/features/admin/api` → FAIL. Implement. Run again with `npm run typecheck -w apps/web` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): allow the m4 config admin routes and add their api calls"`

---

## Task 12: Web — Usuarios › Conductores (list, detail, suspend, reactivate)

§6.2, M4-30, C13, C18, C19. About 400 lines.

**Files:**
- Create: `app/[locale]/(admin)/admin/users/{page.tsx,[id]/page.tsx}`, `features/admin/users/{UsersList.tsx,UserDetail.tsx,SuspendAction.tsx,users.test.tsx}`
- Modify: `i18n/messages/{en,es-DO}.json` (`admin.users.*`)

**Interfaces:**
- List: `FilterBar` with `q` ("Correo, nombre o código"), status, role (Conductores / Administradores). Table: name, email (or "Cuenta eliminada"), status pill, created date. `LoadMore`. Empty, loading and error states.
- Detail: the profile block, the no-show block until, vehicles, a reservations table linking to `/admin/reservations/[id]`.
- `SuspendAction`:
  - "Suspender" (only `driver` + `active`) opens the `ReasonDialog`. Its consequence comes from the active reservation:
    - confirmed: "Se cancelará su reserva y se reembolsarán RD$X";
    - pending: "Se cancelará su reserva pendiente sin cobro";
    - none: "Se cerrarán todas sus sesiones".
  - "Reactivar" (only `suspended`).
  - `409 payment.in_progress` shows `errors.payment.in_progress` plus the hint `admin.users.retryAfterCharge`.
  - Success invalidates `user`, `users`, `reservations` and `dashboard`.

- [ ] **Step 1: Write the failing tests**

```tsx
test('list filters go to the URL and the request; Cargar más appends')
test('deleted account shows "Cuenta eliminada" instead of an email')
test('suspend consequence names the refund amount for a confirmed reservation')
test('suspend 409 payment.in_progress shows the retry hint')
test('reactivate appears only for suspended; admins have no actions')
```

- [ ] **Step 2–4:** Run `npm test -w apps/web -- src/features/admin/users` → FAIL. Implement. Run → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the admin driver list, detail and suspension"`

## Task 13: Web — Administradores, Tarjetas and the Usuarios nav

C17, C20, C21, M4-29. About 400 lines.

**Files:**
- Create: `app/[locale]/(admin)/admin/{admins,cards}/page.tsx`, `features/admin/admins/{AdminsPage.tsx,InviteAdminForm.tsx,admins.test.tsx}`, `features/admin/cards/{CardsPage.tsx,RegisterCardForm.tsx,CardStays.tsx,cards.test.tsx}`
- Modify: `components/shell/{nav-items.ts,nav-items.test.ts}`, `i18n/messages/{en,es-DO}.json` (`admin.admins.*`, `admin.cards.*`, `common.nav.*`)

**Interfaces:**
- `NavKey` gains `'users' | 'drivers' | 'admins' | 'cards'`. `NavHref` gains `'/admin/users' | '/admin/admins' | '/admin/cards'`. Group order per M4-4: Inicio, Reservas, Monitoreo, **Usuarios** (Conductores, Administradores, Tarjetas), Configuración.
- Admins page: a list (name, email, status pill "Invitación pendiente"/"Activo") with `LoadMore`, and `InviteAdminForm` (rhf + `inviteAdminRequestSchema` from Task 2, matching the M1 server validation: email ≤ 254, first name 1..60, last name 1..80, optional locale `es-DO|en`): email, first and last name, locale. 201 → toast "Invitación enviada"; 200 → "Invitación reenviada". No reason (C17).
- Cards page:
  - a list with status and `q`, showing "Dentro del parqueo" when `open_stay_id` is set;
  - `RegisterCardForm`: UID (`autoComplete="off"`, `type="text"`, `spellCheck=false`), holder name, employee code, then the `ReasonDialog`. After success the form resets so the UID leaves the DOM; the UID is never placed in a query key or the URL;
  - Revoke via the `ReasonDialog`, with the consequence "Si está dentro, podrá salir";
  - `CardStays` in an expandable row.

- [ ] **Step 1: Write the failing tests**

```ts
test('admin nav shows Usuarios with Conductores, Administradores, Tarjetas after Monitoreo')
test('currentHref marks Usuarios for /admin/users/<id>')
test('invite: 201 and 200 show different toasts; user.email_taken shows on the email field')
test('register card: 409 card.uid_taken on the UID field; success clears the UID input')
test('the card UID never appears in the query cache or location')
test('revoke shows the inside-the-lot consequence for a card with an open stay')
```

- [ ] **Step 2–4:** Run `npm test -w apps/web -- src/components/shell src/features/admin/admins src/features/admin/cards` → FAIL. Implement. Run, then `npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the admins and employee cards pages under Usuarios"`

---

## Task 14: Web — Configuración › Tarifas and Políticas

M4-17, M4-18, design §9.4, C2–C6. About 400 lines.

**Files:**
- Create: `app/[locale]/(admin)/admin/settings/{tariffs,policies}/page.tsx`, `features/admin/tariffs/{TariffForm.tsx,VersionHistory.tsx,EffectiveFromField.tsx,tariffs.test.tsx}`, `features/admin/policies/{PolicyForm.tsx,policies.test.tsx}`
- Modify: `i18n/messages/{en,es-DO}.json` (`admin.tariffs.*`, `admin.policies.*`)

**Interfaces:**
- `TariffForm`:
  - rhf + `createTariffRequestSchema`, prefilled from the `current` version;
  - money inputs in pesos with 2 decimals, converted to centavos (`Math.round(x * 100)`);
  - `EffectiveFromField`: "Ahora" (default) or "Programar" with a `datetime-local` read in the lot time zone. Reuse `features/admin/lot/lotTime.ts`;
  - the preview line "Aplicará desde {fecha} · estadías en curso conservan su tarifa";
  - save → `ReasonDialog`. Server `validation.failed` fields map onto the inputs; `tariff.effective_from_invalid` maps onto `EffectiveFromField` with the reason text (`admin.tariffs.effectiveFrom.{past,too_far,taken}`).
- `PolicyForm`: the same pattern. `max_active_per_user` and `slot_min` are read-only, with the note "Fijo en la fase 1". Window fields use `step=5`.
- `VersionHistory` (shared): effective from, created by, a state pill (Vigente / Programada / Reemplazada / Anterior), and a diff against the previous version that lists only the changed fields. `LoadMore`.

- [ ] **Step 1: Write the failing tests**

```tsx
test('tariff form prefills from the current version and sends centavos')           // "75.50" → 7550
test('daily cap below first hour blocks submit with validation.gte_field')
test('scheduling converts America/Santo_Domingo local time to UTC ISO')
test('server tariff.effective_from_invalid taken shows on the date field')
test('history shows Reemplazada for a superseded version and a diff of changed fields only')
test('policy form: fixed fields are read-only; 12 minutes shows validation.multiple_of')
```

- [ ] **Step 2–4:** Run `npm test -w apps/web -- src/features/admin/tariffs src/features/admin/policies` → FAIL. Implement. Run → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the tariff and policy version forms"`

## Task 15: Web — Configuración › Dispositivos and the Configuración nav

M4-28, C8, C9, Review Focus 5. About 350 lines.

**Files:**
- Create: `app/[locale]/(admin)/admin/settings/devices/page.tsx`, `features/admin/devices/{DevicesPage.tsx,CreateDeviceForm.tsx,devices.test.tsx}`
- Modify: `components/shell/{nav-items.ts,nav-items.test.ts}`, `i18n/messages/{en,es-DO}.json` (`admin.devices.*`, `common.nav.*`)

**Interfaces:**
- Configuración children become Parqueo, Espacios, Tarifas, Políticas, Dispositivos (keys `settingsTariffs`, `settingsPolicies`, `settingsDevices`).
- `DevicesPage`: filters kind and status. Columns: name, kind, a "Simulador" tag when `fleet`, status pill, last seen (relative, with "Nunca").
- Actions:
  - "Nueva clave" is hidden for `fleet` and revoked devices;
  - "Desactivar" goes through the `ReasonDialog` with the consequence "Sus eventos se rechazarán de inmediato" (fleet: "El simulador dejará de funcionar con este dispositivo").
- Create and rotate run through `useMutation` with `gcTime: 0` and no cache write. The result goes straight into component state for `OnceSecretDialog` and is cleared on close. The list is invalidated with the device row only.

- [ ] **Step 1: Write the failing tests**

```tsx
test('create shows the secret once; after close it is gone from the DOM and from the query cache')
test('rotate is hidden for fleet and revoked devices')
test('disable on a fleet device warns about the simulator')
test('409 device.name_taken shows on the name field')
test('nav lists Tarifas, Políticas and Dispositivos under Configuración')
```

- [ ] **Step 2–4:** Run `npm test -w apps/web -- src/features/admin/devices src/components/shell` → FAIL. Implement. Run → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the admin devices page with the one-time secret"`

---

## Task 16: Web — the deletion block on the profile screen

M4-39, C16, Review Focus 3. About 150 lines.

**Files:**
- Create: `apps/web/src/features/profile/DeletionBlocked.tsx`
- Modify: `apps/web/src/features/profile/{DeleteAccountForm.tsx,DeleteAccountForm.test.tsx}`

**Interfaces:**
- `DeletionBlocked({ reasons }: { reasons: readonly DeletionBlockReason[] })`: inside the error `Banner`, the heading is `errors.account.deletion_blocked` and each reason is a list item from `errors.account.deletion_blocked_reasons.<reason>`. An active reservation also gets a link to `/reservations`.
- `DeleteAccountForm.onError`: an `ApiError` with code `account.deletion_blocked` whose `details` parse with `deletionBlockedDetailsSchema` renders `DeletionBlocked` instead of the generic banner. The password field keeps its value. The session is untouched.

- [ ] **Step 1: Write the failing tests**

```tsx
test('shows each blocking reason in order with a link for the active reservation')
test('a malformed details object falls back to the generic message')
test('wrong password still shows on the field')                       // regression
```

- [ ] **Step 2–4:** Run `npm test -w apps/web -- src/features/profile` → FAIL. Implement. Run → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): explain why account deletion is blocked"`

## Task 17: Mobile — the deletion block

M4-39 ("mobile changes too"), C16. About 150 lines.

**Files:**
- Create: `apps/mobile/src/features/profile/DeletionBlocked.tsx`
- Modify: `apps/mobile/src/features/profile/{DeleteAccountForm.tsx,DeleteAccountForm.test.tsx}`

**Interfaces:**
- The same behavior as Task 16, with `AppText` inside the existing `Banner`, and a reservations link through `router.push('/(tabs)/reservations')` (route file `apps/mobile/src/app/(tabs)/reservations/index.tsx`). It renders inside the existing `ScreenScroll` screen, with no horizontal overflow at 360 dp.
- The keys come from Task 1, already in parity.

- [ ] **Step 1: Write the failing tests** (jest)

```tsx
test('shows each blocking reason from errors.account.deletion_blocked_reasons')
test('falls back to the generic banner for a malformed details object')
```

- [ ] **Step 2–4:** Run `npm test -w apps/mobile -- profile` → FAIL. Implement. Run, then `npm run check:layout && npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(mobile): explain why account deletion is blocked"`

---

## Task 18: Docs

Design §11 docs row. About 250 lines.

**Files:**
- Modify:
  - `docs/spec.md`:
    - §8 M4: tick "Changing the tariff creates a new version. Running stays keep their old version (test)", citing `TestScenario_TariffChangeKeepsRunningStays`;
    - replace the slice line with "Slices 1 (Ops) and 2 (Config) built…";
    - add §10.2 item 46;
    - in M3 leftovers, mark the account-deletion product decision as closed by M4-39.
  - `docs/architecture.md`:
    - §4.4: the slice-2 admin endpoints;
    - §7: the C15 lock-order addendum;
    - §11: the `sessions.revoked_reason` value and the "in force" query rule (C2).
  - `CLAUDE.md`: the "Where we are" M4 row, and remove the M3 account-deletion leftover.
  - `docs/m4-demo-script.md`: add the "Config" section.

**Content:**
- **Item 46:** "M4 slice 2 (Config)", with C1–C22 in one sentence each, the U items with their answers or "pending", and the contract additions (U2) for approval.
- **Demo "Config"** (marked "written, not yet run"):
  1. Schedule a tariff for tomorrow, then save a corrected one now; check the history states.
  2. Park a ticket car, raise the first hour, and exit: the old price applies.
  3. Create a device and copy the secret; rotate and disable it.
  4. Register a card (type the UID with colons) and enter with it in the simulator; revoke it while inside, then exit.
  5. Search a driver, open the detail, and suspend them with a confirmed reservation; check the refund and the email in Mailpit.
  6. Reactivate.
  7. As the driver, try to delete the account with a reservation and read the reasons on web and mobile.
  8. Invite an admin.
- **Checklist:** NVDA on `OnceSecretDialog` and the forms, 360 px and 1280 px, 200% zoom, mobile font scale 1.3 on the delete screen.

- [ ] **Step 1:** Write the docs, using the `cognitive-doc-design` skill.
- [ ] **Step 2: Commit** `git commit -m "docs: record the m4 config slice decisions and demo script"`

## Task 19: Pending markers gone, hardening, and the CI-equivalent run

C1, §14 contract row, NFR-TEST-1. About 80 lines.

**Files:** modify `cmd/api/openapi_test.go` (delete `inProgressSlice` and `TestOpenAPI_InProgressSliceOnly`), and `scripts/covergate.sh` (add `internal/features/tariffs/{validate,versions}.go` and `internal/features/devices/admin.go`'s pure `NewSecret`, if the gate lists files).

- [ ] **Step 1:** `grep -n "x-mypark-pending: m4-config" apps/server/api/openapi.yaml` → no output. Delete the skip, then `gox go test ./cmd/api/ -run OpenAPI` → PASS, including `TestOpenAPI_NoPendingOperations`.
- [ ] **Step 2: Go checks.** `gox go vet ./...`, `gox go test -race ./...`, `gox go tool sqlc diff -f internal/infrastructure/database/sqlc.yaml`, `gox go run golang.org/x/vuln/cmd/govulncheck@latest ./...`, golangci-lint v2.15.0 (CLAUDE.md command), and the coverage gate (service statement coverage ≥ 90%). All pass.
- [ ] **Step 3: JS checks.** Every command in CLAUDE.md "Checks (CI-equivalent)" passes.
- [ ] **Step 4: Commit** `git commit -m "test(server): drop the m4 config pending allowance and extend the coverage gate"`
- [ ] **Step 5: Stop.** Report to the user. Merge and push need their explicit OK. Deploy the worker before the API (00013).

---

## Task dependencies

```
1 → 2 → 3 → 4 → 5
3 → 6, 3 → 7, 3 → 8 → 9 → 10
2 → 11 → 12 (needs 8, 9), 13 (needs 7), 14 (needs 5), 15 (needs 6)
1 → 16, 17 (need 10 for a live check, not for tests)
all → 18 → 19
```

## Self-review notes

- **Spec coverage.** Every §6.2 slice-2 operation has a task:
  - tariffs and policies (4, 5, 14);
  - devices (6, 15);
  - employee cards and their stays (7, 13);
  - users list, detail, suspend and reactivate (8, 9, 12);
  - admins (11, 13);
  - M4-39 (10, 16, 17).

  M4-17, M4-18, M4-28, M4-29, M4-30 (with Q2), M4-31, M4-34, M4-35 and M4-39 each map to a task. The exit criterion is `TestScenario_TariffChangeKeepsRunningStays` (Task 4), and Task 18 ticks the spec box. The design §13 rate limit is `AdminWriteUser` on every mutation, including the invite (C17).
- **Types.**
  - `users.Reservations` is declared in Task 8 and extended in Task 9 (`CancelForSuspension`, `HasLiveReservation`), with `reservations.SuspensionCancel` defined there.
  - `tariffs.CheckPolicy` and `CheckTariff` (Task 3) are used by Tasks 4 and 9's create path.
  - `StayFilter.CardID` (Task 7) is used only there.
  - `DeviceSecretResult` and `deletionBlockedDetailsSchema` (Task 2) are used by Tasks 11, 15, 16 and 17.
- **Proportion.** Signatures, test names with values, and pinned copy only. SQL bodies, markup and most copy are left to the builder (design §16).
