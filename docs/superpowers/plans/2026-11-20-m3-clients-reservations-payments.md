# M3 Track B — Web and Mobile Clients: Reservations, Payments, QR, Receipts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a verified driver reserve a space, pay the fee on the simulated gateway (including the `402` decline and `202` processing paths), show the reservation QR (offline on mobile), manage active and past reservations, and read receipts, on web and mobile. Fix the two pre-existing CI failures first.

**Architecture:**
- `packages/contracts` gains an `m3/` folder:
  - strict zod schemas checked against `openapi.d.ts`;
  - pure rules: arrival picker, countdown, QR phase, cancel outcome, poll delay;
  - a pure pay-flow reducer. It holds the Idempotency-Key lifecycle and the step-2 state machine, never card fields.
  Both clients run the same rules.
- Web transport gains three things:
  - `apiFetch`: an `idempotencyKey`, a `timeoutMs`, and response headers passed to `parse`;
  - the BFF allow-list: typed `query` and `forwardHeaders` patterns;
  - the BFF response pass-through: `Idempotent-Replayed`.
- Mobile transport: `httpClient` gains `headers`, `query` and `replayed`, and reports success or failure to a connectivity store. A `savedQr` service keeps up to two QR records in `expo-secure-store`.
- Screens:
  - Web: `(driver)/reservations/*` and `(driver)/receipts`. RSC pages pass `lotId` and the public API `origin` as props.
  - Mobile: four tabs (Inicio · Mis reservas · Vehículos · Perfil). Reserve is a stack under Inicio.

**Tech Stack:** Next.js 16.4.5, React 19.3.0, TypeScript 6.0.3, Tailwind 4.3, next-intl 4.14.9, TanStack Query 5.106.1, zustand 5.1.0, zod 4.6.7, react-hook-form 7.91.0, vitest 5, `qrcode` (new, web). Expo SDK 58 (`expo` ~58.0.26, `expo-router` ~58.0.32 after Task 0), React Native 0.88.1, Uniwind 1.13.2, i18next, jest-expo ~58.0.15 with RN Testing Library 14, plus `react-native-svg`, `react-native-qrcode-svg` and `expo-brightness` (new, mobile).

**Spec:** `docs/superpowers/specs/2026-11-20-m3-clients-reservations-payments-design.md`, cited as "design §N" and "M3C-n". The visual reference for tokens, layout and copy is the mockup `docs/superpowers/specs/2026-11-20-m3-clients-mockup.html`. The backend contract is `apps/server/api/openapi.yaml`, with M3 backend design §7 (endpoints) and §9 (pay). Also binding: `docs/spec.md`, `docs/architecture.md`, `docs/policies.md`, `apps/web/AGENTS.md`, `apps/mobile/AGENTS.md`. This plan points at the design's tables and does not copy them; executors keep the design open.

## Global Constraints

- **Skills.** Before a task, load the skills that match it. The repo docs override any skill default.
  - Web: `.claude/skills/next-best-practices/SKILL.md`, `.claude/skills/react-best-practices/SKILL.md`, `.claude/skills/composition-patterns/SKILL.md`, `.claude/skills/tailwind-css-patterns/SKILL.md`.
  - Mobile: `.claude/skills/uniwind/SKILL.md`, `.claude/skills/building-native-ui/SKILL.md`, `.claude/skills/native-data-fetching/SKILL.md`. Also, under `C:\Users\benja\.claude\plugins\cache\claude-plugins-official\expo\1.13.9\skills\`: `expo-router/SKILL.md`, `expo-native-ui/SKILL.md`, `expo-data-fetching/SKILL.md` and `expo-upgrade/SKILL.md` (Task 0).
  - Both clients: `.claude/skills/accessibility/SKILL.md`.
  - Contracts and forms: `.claude/skills/zod/SKILL.md`, `.claude/skills/typescript-advanced-types/SKILL.md`.
  - Every task: `superpowers:test-driven-development`.
  - Docs (Task 27): `C:\Users\benja\.claude\skills\cognitive-doc-design\SKILL.md`.
- **Versions.** As in the Tech Stack. Before touching a Next.js API, read the matching guide in `node_modules/next/dist/docs/` (`apps/web/AGENTS.md`). Expo docs are pinned to `https://docs.expo.dev/versions/v58.0.0/`.
- **Packages.**
  - npm workspaces only. `npm install <pkg>` fails with ERESOLVE on this repo, so edit `package.json`, then run `npm install` at the root.
  - Exception (design I10): `npx expo install <pkg>` picks the Expo-native versions. If it fails, copy the versions it reports into `apps/mobile/package.json` and run root `npm install`.
- **Dependencies.** Exactly these (design §3.1):
  - mobile: `react-native-svg`, `react-native-qrcode-svg`, `expo-brightness`;
  - web: `qrcode` and `@types/qrcode` (dev);
  - root: one `overrides` entry for `picomatch`.
  No date picker, netinfo, MSW, crypto or toast library.
- **CI stays green from Task 0 on.** `(cd apps/mobile && npx expo install --check)` and `npm audit --omit=dev --audit-level=high` pass after every task. So do `npm run check:react` and `npm run check:tokens`.
- **Tokens.** None added (design §9). Status pills reuse the M2 status tokens.
  - `brand-orange` is decorative only.
  - Every state shows an icon and text.
  - No modals (CC-22): forms are pages, and mobile confirmation uses the native `Alert`.
- **Copy.**
  - Every string is a key in `es-DO` (the source) and `en`.
  - Register is "tú" and the word is "parqueo" (M3C-37).
  - Placeholders: next-intl uses `{param}`, i18next uses `{{param}}`.
  - No hardcoded `aria-label` or `accessibilityLabel`.
  - Times use `America/Santo_Domingo` and the active locale (M3C-36).
  - Copy never shows a raw code, `ApiError.message` or English in es-DO.
- **Shared namespaces.** `reservations`, `reserve`, `pay`, `qr`, `receipts` and `toast` join `lot`, `availability`, `spaces`, `tariff` and `money` in `SHARED_NAMESPACES` (Task 4). Their key sets must be equal in both apps.
  - Web-only keys never go in a shared namespace. Web nav keys are `common.nav.*`, the dev copy button uses `qrDev.*` (plan decision 2) and console keys are `simulator.*`.
  - Mobile tab keys are `nav.*`.
- **Errors.** Every response goes through `parseEnvelope`, `parseListEnvelope` or `parseNoContent`. Show `errors.<code>` or `validation.<rule>`, falling back to `errors.fallback`, unless the design §5.6 table gives a screen-specific message.
- **Secrets (M3C-12, M3C-15).**
  - Card fields live only in react-hook-form state. They are never in a query key, `useMutation` variables, a log, the URL, the pay-flow state or any store.
  - The QR token lives only in the query cache (`gcTime: 0` on web) and in `expo-secure-store` on mobile. It is never in a URL, a log, `localStorage` or `AsyncStorage`, and is never shown as text.
- **Web state.**
  - Server data lives in RSC props or TanStack Query.
  - Containers live in `features/<f>/`, presentational parts in `features/<f>/components/`.
  - `ref` is a regular prop.
  - Explicit variants, not boolean mode props.
- **Mobile.**
  - Routes only in `src/app/`, one screen per file, each rendering a container from `src/features/`. No tests in `src/app/`.
  - Every screen scrolls through `ScreenScroll` with `SCREEN_GUTTER`.
  - Controls are ≥ 48 dp. No fixed width above 328 dp (`check:layout`).
  - Never build Uniwind class names dynamically.
- **Tests.**
  - TDD, test first.
  - Stub at the fetch boundary with typed fixtures from `@mypark/contracts/fixtures`, never MSW (M3C-38):
    - web: `stubFetch`/`jsonResponse` from `apps/web/src/testing/fetch.ts`;
    - mobile: a fake `http.request` resolving `reply(...)` from `apps/mobile/src/testing/response.ts`.
  - No sleeps: fake timers, an injected `now`, an injected `random`.
  - Web tests on route handlers start with `// @vitest-environment node`.
  - es-DO times are compared after normalizing whitespace (`a. m.` uses narrow no-break spaces).
- **Commands.** Run from the repo root in Git Bash. Quote paths that contain `(` or `[`.
- **Commits.**
  - Conventional Commits with scopes `web|mobile|contracts|deps|docs`.
  - **No Co-Authored-By and no AI attribution of any kind**, in commits and PR descriptions alike.
- **Slice size.** Each task is one work-unit commit of ≤ 400 hand-written changed lines. `package-lock.json` and generated files are excluded. All tasks chain on `feat/m3-clients`.
- **Sensitive tasks.** Tasks 7 (`lib/bff`), 17 (saved-QR store) and 22 (offline QR) need, in their PR description:
  - the completed "Security checklist" from `.github/pull_request_template.md`;
  - an automated risk review (`review-risk` or `/security-review`) (M3C-39, policies §2.2).
- **Accessibility pass.** Each UI task ends with a keyboard and NVDA pass on web, or a TalkBack pass on the demo phone (design §11).

## Review Focus

1. **A machine time zone other than Santo Domingo** (CI in UTC, a phone set to Madrid). Expected:
   - `ceil5`, the day chips, the hour options and every displayed time are computed in `America/Santo_Domingo`;
   - `2026-12-01T15:00:00Z` shows as `11:00 a. m.` and the chip as "lun 1 dic".
   Tests:
   - Task 2 *arrival rules ignore the machine time zone*, run with `TZ=Europe/Madrid` set in-process;
   - Tasks 9 and 19 *the picker shows Santo Domingo hours on a UTC machine*.
2. **The app is hidden during `202` polling and comes back after `payment_due_at`.** Expected: no poll runs while hidden. On return, one refetch runs. If the payment is still `pending`, the state is `still_processing`, never `expired`; otherwise the state matches the server. Tests:
   - Task 10 *polling pauses while the page is hidden and settles on return after the due time*;
   - Task 20 *polling pauses in the background and settles on foreground after the due time*.
3. **A `202` with a missing or junk `Retry-After`** (`soon`, `-5`, `0`, `1e3`, `120`). Expected: the first poll waits 2 s for a missing or invalid value, and the delay is clamped to 1–10 s. It is never `NaN` or 0, and there is never a tight loop. Tests:
   - Task 2 *pollDelayMs defaults and clamps*;
   - Task 10 *a 202 with Retry-After soon polls after 2 s*.
4. **A corrupt or foreign saved QR record.** Inputs:
   - non-JSON text;
   - `v: 2`;
   - a record with an 85-character token;
   - another `user_id`;
   - three records.
   Expected: the bad data is deleted and never rendered, and the offline screen shows "Sin conexión" without a QR. Test: Task 17 *read deletes a corrupt, foreign or wrong-version payload*.
5. **Out-of-order quote answers.** The driver changes the time twice quickly, and the first quote answers after the second. Expected: only the latest quote is shown, and "Continuar al pago" uses the arrival that quote returned. Tests:
   - Task 9 *a stale quote answer never replaces a newer one*;
   - Task 19 *a stale quote answer never replaces a newer one*.

---

## File Structure

```
package.json                                     # T0 overrides.picomatch
apps/mobile/package.json                         # T0 expo bumps; T16 three new deps
apps/mobile/jest.config.js                       # T16 transformIgnorePatterns for react-native-svg, react-native-qrcode-svg
apps/web/package.json                            # T11 qrcode, @types/qrcode
packages/contracts/src/
├─ m3/{reservation,quote,pay,qr,receipt,errors}.ts + schemas.test.ts   # T1
├─ m3.schemas.types.test.ts                      # T1
├─ m3/rules.ts + rules.test.ts                   # T2 (+ qr.ts qrPhase, pay.ts helpers)
├─ m3/pay-flow.ts + pay-flow.test.ts             # T3
├─ m2/simulator.ts, m2/schemas.test.ts           # T26 scenarios, reservation_qr
├─ fixtures/m3.ts                                # T1 fixes and additions
└─ index.ts                                      # T1–T3 re-exports
scripts/check-i18n-parity.mjs + .test.mjs        # T4 SHARED_NAMESPACES
apps/web/src/
├─ i18n/messages/{es-DO,en}.json                 # T4, T5 shared; T8 common.nav; T11 qrDev; T26 simulator
├─ lib/api/client.ts + test                      # T6
├─ lib/bff/{allowlist,handler,upstream}.ts + tests   # T7 (sensitive)
├─ components/shell/nav-items.ts + test          # T8
├─ components/ui/Toast.tsx  lib/format/time.ts    # T8
├─ features/reservations/
│  ├─ api.ts  keys.ts                            # T6
│  ├─ components/{ReservationStatusPill,RefundLine,StaySummary}.tsx   # T8
│  ├─ reserve/{ReserveForm,ArrivalPicker,VehicleChoice,QuoteSummary,ReserveBlocked}.tsx  # T9
│  ├─ pay/{PayForm,CountdownCard,TestCardPanel,usePayFlow,useCountdown}.ts(x)   # T10
│  ├─ qr/{QrCode,QrPanel,DevCopyButton}.tsx  useActiveReservations.ts   # T11
│  ├─ MyReservations.tsx  ActiveReservationBlock.tsx  HistoryTable.tsx  ReservationDetail.tsx  # T12
│  ├─ CancelControl.tsx  ChangeVehicleForm.tsx   # T13
│  ├─ ActiveReservationCard.tsx  useWindowToast.ts   # T15
├─ features/payments/ReceiptList.tsx  api.ts     # T14
├─ features/lot/components/{CountCard,RatesList}.tsx  # T15 upcoming line, reservation fee
├─ features/simulator/{StartForm,InjectForm}.tsx # T26
└─ app/[locale]/(driver)/reservations/{page,new/page,[id]/page,[id]/pay/page,[id]/vehicle/page}.tsx, (driver)/receipts/page.tsx  # T9–T14
apps/mobile/src/
├─ lib/i18n/locales/{es-DO,en}.json              # T4, T5 shared; T18 nav.reservations
├─ services/{httpClient,connectivity}.ts + tests # T16
├─ testing/response.ts                           # T16 reply(..., replayed)
├─ services/savedQr.ts + test  services/session.ts  # T17
├─ features/reservations/
│  ├─ api.ts  keys.ts  useProactiveQrSave.ts      # T16, T17
│  ├─ components/{StatusPill,RefundLine,StaySummary,DateChips,TimeStepper}.tsx  # T18
│  ├─ reserve/ReserveScreen.tsx                  # T19
│  ├─ pay/{PayScreen,CountdownCard,TestCardPanel,usePayFlow}.ts(x)   # T20
│  ├─ qr/{QrTile,QrBlock,useBrightness}.ts(x)  MyReservationsScreen.tsx  ReservationDetailScreen.tsx  # T21
│  ├─ OfflineReservations.tsx  SavedQrScreen.tsx # T22
│  ├─ cancel.ts  ChangeVehicleScreen.tsx         # T23
│  ├─ ActiveReservationCard.tsx  useWindowToast.ts   # T25
├─ components/ui/Toast.tsx  store/toast.ts      # T20
├─ features/payments/{ReceiptsScreen,api}.ts(x)  # T24
├─ features/session/{tabs.ts,RestoreFailedScreen.tsx}  components/ui/TabIcon.tsx   # T18, T22
└─ app/(tabs)/_layout.tsx, (tabs)/reservations/{_layout,index,[id]/index,[id]/vehicle}.tsx,
   (tabs)/home/reserve/{index,[id]/pay}.tsx, (tabs)/profile/receipts.tsx, app/saved-qr.tsx, app/_layout.tsx  # T18–T24
docs/{spec,architecture}.md, docs/m3-demo-script.md, CLAUDE.md  # T0, T7, T18, T22, T27
```

**Slicing.** There are 28 tasks (0–27). They follow design §13: X0, C1, C2, W1–W7, M1–M6, S1, D1. These splits keep each slice ≤ 400 lines and let a reviewer reject one half while approving the other:
- C2 becomes Tasks 2 (rules) and 3 (pay flow).
- W2's copy becomes Tasks 4 and 5. About 110 shared keys × 4 locale files is more than 400 lines in one slice.
- W1 becomes Tasks 6 (`apiFetch` and the API module) and 7 (BFF, sensitive, kept small).
- W5 becomes Tasks 11 (QR panel and refetch hook) and 12 (page and history).
- W6 becomes Tasks 13 (cancel and vehicle) and 14 (receipts).
- M1 becomes Tasks 16 (deps and transport) and 17 (saved QR, sensitive).
- M2 becomes Tasks 18 (tabs and picker parts) and 19 (step 1).
- M4 becomes Tasks 21 (QR and Mis reservas) and 22 (offline, sensitive).
- M5 becomes Tasks 23 (cancel and vehicle) and 24 (receipts).

**Plan decisions.** The design leaves these open; Task 27 records them in spec §10.2.
1. **Shared pay flow in contracts.** `m3/pay-flow.ts` holds the step-2 state machine and the Idempotency-Key rule (M3C-7) as a pure reducer, so both clients run identical transitions. Its state holds `key`, `phase`, `dirty`, `retryAfterSec`, `failureCode` and `notice`, never card fields.
   - "Fields changed" is a `dirty` flag. The client sets it from a react-hook-form `watch` subscription on any card-field change after an attempt.
   - The previous attempt's card values are never kept for comparison.
2. **Web-only dev copy keys** live in `qrDev.copy` and `qrDev.copied`, not under `qr` as design §10 lists them. `qr` becomes a shared namespace (Task 4), and a web-only key there would fail parity.
3. **Web lot id.** The web has no `useLotId`. RSC pages call `listLots()` (first lot) and `readPublicApiOrigin()`, then pass `lotId` and `origin` as props. On web, `lot.not_found` runs `router.refresh()` once.
4. **Mobile `saved-qr.tsx`** is a root `Stack.Screen` outside every `Stack.Protected`, like `(recovery)`. If the guard or redirect still catches it while `restoreFailed` (design §14), the fallback renders `SavedQrScreen` inside `RestoreFailedScreen`.
5. **A reservation absent from a successful active list is terminal.** `scope=active` returns `pending_payment`, `confirmed` and `checked_in`, so `savedQr.sync` deletes any record missing from that list. It runs only after a successful fetch, never on an error.
6. **BFF validation errors** use rule names from `VALIDATION_RULES`:
   - `scope`: `oneof`;
   - `limit`: `numeric`;
   - `cursor`: `cursor`;
   - `Idempotency-Key`: `idempotency_key`.
   A repeated query parameter fails with the same rule. The body is `validationBody([{field, rule}])`, the same shape as the server's.
7. **Formatting.** The design's `formatTime` is the existing `formatClock(at, locale)` on both clients. `formatDate(at, locale)` is added for "lun 1 dic".

---
## Task 0: CI fix — Expo patch bumps and the picomatch audit (slice X0, about 60 lines + lockfile)

Design M3C-41, §3.1 "Known CI failures", §14 row 1, R5.

**Files:**
- Modify: `apps/mobile/package.json`:
  - `expo` `~58.0.25` → `~58.0.26`;
  - `expo-router` `~58.0.31` → `~58.0.32`;
  - `jest-expo` `~58.0.14` → `~58.0.15`.
- Modify: `package.json` (root `overrides`), `package-lock.json`.
- Modify: `CLAUDE.md`. In "M3 leftovers", delete the "Two CI-equivalent checks fail" bullet and its two sub-bullets (design §13 docs table).

**Interfaces:**
- Consumes: nothing.
- Produces: a lockfile on which `npx expo install --check` and `npm audit --omit=dev --audit-level=high` both exit 0. Every later task keeps them green.

- [ ] **Step 1: Record both failures**

Run: `(cd apps/mobile && npx expo install --check); npm audit --omit=dev --audit-level=high`
Expected: both exit non-zero.
- `expo install --check` lists exactly `expo`, `expo-router` and `jest-expo`.
- `npm audit` reports GHSA-fc5q-39xc-vjpf (picomatch).
If `expo install --check` asks for different versions than the three above, use the versions it prints.

- [ ] **Step 2: Bump the three Expo packages**

Edit `apps/mobile/package.json` to the three versions, then run `npm install` at the root. Do not use `npm install <pkg>`, which hits ERESOLVE here.
Run: `(cd apps/mobile && npx expo install --check)`
Expected: `Dependencies are up to date`, exit 0.

- [ ] **Step 3: Find every picomatch in the tree**

Run: `npm ls picomatch --all` and `npm audit --omit=dev --json`
Read from the JSON:
- `vulnerabilities.picomatch.range`;
- `fixAvailable`;
- the advisory's patched versions.
Note each installed picomatch major and its parent chain.

- [ ] **Step 4: Add the override**
  - **One vulnerable major:** add `"picomatch": "<lowest patched version of that major>"` to root `overrides`.
  - **More than one major:** add one nested override per parent instead, for example `"micromatch": {"picomatch": "^2.3.2"}`, so no parent is forced across a major.
  - Never run `npm audit fix --force`.
  - If the jest chain already has an upstream release that carries the fix, prefer bumping that parent (design §14).

Then run `npm install` at the root.

- [ ] **Step 5: Prove both checks and the three suites**

Run: `npm audit --omit=dev --audit-level=high && (cd apps/mobile && npx expo install --check) && npm test -w packages/contracts && npm test -w apps/web && npm test -w apps/mobile && npm run check:react`
Expected: `found 0 vulnerabilities` (or none at high or above), exit 0. The dependency check is clean, all three suites pass, and `check:react` reports one React.
If a suite fails because of the override, fall back per design §14: pin the lowest patched version the chain accepts.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json apps/mobile/package.json CLAUDE.md
git commit -m "fix(deps): bump expo patch releases and override picomatch for GHSA-fc5q-39xc-vjpf"
```

---

## Task 1: Contracts — M3 schemas, fixture fixes and additions (slice C1, about 380 lines)

Design §8 rows 1–6 and 8–9, M3C-34, §16 I1, I2, I3, I9.

**Files:**
- Create: `packages/contracts/src/m3/{reservation.ts,quote.ts,pay.ts,qr.ts,receipt.ts,errors.ts,schemas.test.ts}`, `packages/contracts/src/m3.schemas.types.test.ts`.
- Modify: `packages/contracts/src/fixtures/m3.ts`, `packages/contracts/src/index.ts` (re-export `./m3/*`).

**Interfaces:**
- Consumes: `components` from `./openapi`; `successBody`, `listBody`, `errorBody` and `validationBody` from `fixtures/m1.ts`.
- Produces (from `@mypark/contracts`). Every object schema is `z.strictObject`.
  - `reservation.ts`:
    - schemas: `reservationVehicleSchema`, `holdWindowSchema`, `latestPaymentSchema`, `reservationRefundSchema`, `reservationStaySchema`, `reservationSchema`;
    - `RESERVATION_STATUSES` (the seven, `as const`), `ACTIVE_FOR_CREATE = ['pending_payment', 'confirmed'] as const`, `TERMINAL_STATUSES = ['completed', 'cancelled', 'expired_unpaid', 'expired_no_show'] as const`;
    - types `Reservation`, `ReservationStatus`, `LatestPayment`, `FailureCode = 'card_declined' | 'card_not_supported' | 'not_submitted'`, `ReservationRefund`.
    - Lists are parsed with `parseListEnvelope(reservationSchema)`.
  - `quote.ts`: `quoteRequestSchema`, `quoteSchema`, `createReservationRequestSchema`, `changeVehicleRequestSchema`; types `Quote`, `QuoteRequest`, `CreateReservationRequest`.
  - `pay.ts` (schemas only; Task 2 adds the helpers): `payRequestSchema`, `payPendingSchema`, `payDeclinedDetailsSchema`, `IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/`; types `PayRequest`, `PayPending`.
  - `qr.ts`:
    - `QR_TOKEN_PATTERN = /^[A-Za-z0-9_-]{86}$/`;
    - `reservationQrSchema` (token matches the pattern);
    - `savedQrRecordSchema`: one record `{reservation_id, token, entry_valid_from, entry_valid_until, arrival_at, plate_display, status, saved_at}`;
    - `savedQrPayloadSchema`: `{v: z.literal(1), user_id, records: savedQrRecordSchema.array().max(2)}` (M3C-16, M3C-40);
    - types `ReservationQr`, `SavedQrRecord`, `SavedQrPayload`.
  - `receipt.ts`: `receiptSchema`; type `Receipt`.
  - `errors.ts`:
    - `blockedUntilDetailsSchema = z.object({blocked_until: z.string()})`;
    - `invalidStateDetailsSchema = z.object({status: z.enum(RESERVATION_STATUSES)})`.
    These are loose objects, because details may carry more keys.
  - `fixtures/m3.ts`:
    - **Fixes:**
      - I1: `payment_timeout_min: 10`, and `payment_due_at: '2026-11-30T13:10:00Z'` on both `reservationPendingFixture` and `reservationConfirmedFixture`.
      - I2: `receipt_no: 'MP-00000123'`.
      - I3: `payPendingFixture.reservation.latest_payment = {id: PAYMENT_ID, status: 'pending', failure_code: null}`.
      - I9: the header comment drops "and MSW handlers".
    - **Additions** (design §8):
      - `reservationPendingProcessingFixture`;
      - `reservationDeclinedFixture` (`failed`, `card_declined`);
      - `reservationNotSubmittedFixture` (`failed`, `not_submitted`);
      - `reservationExpiredUnpaidFixture`;
      - `reservationNoShowFixture`;
      - `reservationCompletedFixture`, with stay `{entered_at 15:02Z, exited_at 17:40Z, parking_paid_cents 7500}`;
      - `reservationCancelledNoRefundFixture` (`none_after_arrival`);
      - `reservationCancelledRefundedFixture` (refund `succeeded`, `succeeded_at` set);
      - `reservationLaterConfirmedFixture`: a second id, arrival `2026-12-02T15:00:00Z`, for M3C-40;
      - `receiptCashParkingFixture` (`parking_fee`, `cash`, 7500);
      - `receiptRefundedFixture` (`refunded`, refund `succeeded`);
      - `receiptFailedFixture` (`failed`, `card_declined`, `receipt_no: null`);
      - `blockedNoShowsErrorFixture` (`409 reservation.blocked_no_shows`, `details.blocked_until '2026-12-08T04:00:00Z'`);
      - `savedQrPayloadFixture` (`user_id` = the M1 user fixture's id, one confirmed record).
    - Keep `satisfies Schemas[...]` on each.

- [ ] **Step 1: Write the failing tests**

```ts
// m3/schemas.test.ts
test('every m3 fixture parses through its schema')        // table: [fixture, schema] for all reservation*, quote, payPending, qr, receipt*, savedQrPayload
test('reservationSchema rejects an extra key and an unknown status') // {...confirmed, extra: 1}; status 'paid'
test('I1: the payment timeout is 10 minutes')              // quoteFixture.payment_timeout_min === 10; due - created === 600_000 ms on pending and confirmed
test('I2: receipt numbers are MP- plus 8 digits')          // every receipt fixture with receipt_no matches /^MP-\d{8}$/
test('I3: a 202 body carries a pending latest payment')    // payPendingFixture.reservation.latest_payment?.status === 'pending'
test('reservationQrSchema requires an 86-character base64url token') // 85 chars fails; '+' fails
test('savedQrPayloadSchema rejects v 2, three records and a short token')
test('blockedUntilDetailsSchema reads blocked_until from the error fixture')
test('payDeclinedDetailsSchema reads payment_id and failure_code')
// m3.schemas.types.test.ts — toEqualTypeOf<Schemas[...]> for Reservation, ReservationVehicle, HoldWindow, LatestPayment,
// ReservationRefund, ReservationStay, Quote, QuoteRequest, CreateReservationRequest, ChangeVehicleRequest, PayRequest,
// PayPending, ReservationQr, Receipt
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w packages/contracts -- src/m3`
Expected: FAIL (cannot resolve `./reservation`).

- [ ] **Step 3: Implement** the six `m3/` modules, the fixture fixes and additions, and the `index.ts` re-exports. `m3.types.test.ts` keeps passing unchanged.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w packages/contracts && npm run typecheck -w packages/contracts`
Expected: all pass. The type tests only bite under `typecheck`.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts
git commit -m "feat(contracts): add m3 reservation, quote, pay, qr and receipt schemas and fix m3 fixtures"
```

---

## Task 2: Contracts — arrival, countdown, QR phase, cancel and card rules (slice C2 part 1, about 300 lines)

Design §8 row `rules.ts`, M3C-8, M3C-9, M3C-13, M3C-18, M3C-24, M3C-30, §6.1, §12.1 row "Contracts".

**Files:**
- Create: `packages/contracts/src/m3/rules.ts`, `packages/contracts/src/m3/rules.test.ts`.
- Modify: `packages/contracts/src/m3/pay.ts` (helpers), `packages/contracts/src/m3/qr.ts` (`qrPhase`), `packages/contracts/src/m3/schemas.test.ts` (`payFormSchema`).

**Interfaces:**
- Consumes: Task 1 types.
- Produces:
  - **Booking constants:** `BOOKING_HORIZON_DAYS = 7`, `LOT_TIME_ZONE = 'America/Santo_Domingo'`, `LOT_UTC_OFFSET = '-04:00'` (no DST).
  - **Arrival rules:**
    - `ceil5(at: number): number` returns the next 5-minute boundary, or `at` itself when it is already on one.
    - `defaultArrival(now: number): number` is `ceil5(now + 30 min)`.
    - `arrivalBounds(now: number): {earliest: number; latest: number}`: `earliest = ceil5(now)`, `latest = floor5(now + 7 d)`.
    - `lotDayKey(at: number): string` is `YYYY-MM-DD` in Santo Domingo. `dayChips(now: number): string[]` returns 8 day keys, today through today + 7.
    - `arrivalOptions(day: string, now: number): {hour: number; minutes: number[]}[]` returns lot-local hours with their allowed 5-minute marks inside the bounds. Empty hours are dropped.
    - `lotInstant(day: string, hour: number, minute: number): number`.
    - `toArrivalIso(at: number): string`, for example `'2026-12-01T11:00:00-04:00'`.
    - `suggestNoSpaceArrival(now: number): number` is `ceil5(now) + 20 min` (design §5.6).
  - **Countdown:**
    - `secondsLeft(dueAt: string, now: number): number` is `max(0, ceil((due - now) / 1000))`.
    - `formatCountdown(seconds: number): string` gives `m:ss`.
    - `COUNTDOWN_THRESHOLDS = [300, 60, 0] as const`.
    - `crossedThreshold(prev: number, next: number): 300 | 60 | 0 | null` (M3C-30).
  - **Polling:** `pollDelayMs(retryAfter: string | null): number`. An integer in `^\d+$` is clamped to 1–10 s. A missing or non-integer value gives 2000 (M3C-9).
  - **Cancel and vehicle change:**
    - `cancelOutcome(r: Pick<Reservation, 'status' | 'arrival_at'>, now: number): 'refund' | 'no_refund' | 'no_charge' | 'not_allowed'`:
      - `pending_payment` → `no_charge`;
      - `confirmed` with `now < arrival` → `refund`;
      - `confirmed` otherwise → `no_refund`;
      - anything else → `not_allowed`.
    - `canChangeVehicle(r, now): boolean` is `confirmed && now < arrival` (M3C-23).
  - **Active set:**
    - `orderActive(list: Reservation[]): Reservation[]` puts `checked_in` first, then ascending `arrival_at` (M3C-40).
    - `blocksCreate(r): boolean` is true for `ACTIVE_FOR_CREATE`.
  - **Card helpers** (`pay.ts`):
    - `luhnValid(digits: string): boolean`;
    - `cardBrand(digits): 'visa' | 'mastercard' | 'amex' | 'other'`;
    - `formatCardNumber(digits): string` uses groups of 4, and 4-6-5 for Amex;
    - `parseExpiry('MM/AA'): {exp_month, exp_year} | null` with `exp_year = 2000 + AA`;
    - `newIdempotencyKey(env?: {randomUUID?: () => string; random?: () => number; now?: () => number}): string` (M3C-8);
    - `TEST_CARDS`: `[{number: '4242424242424242', outcome: 'success'}, {number: '4000000000000002', outcome: 'declined'}, {number: '4000000000009995', outcome: 'processing'}]`;
    - `TEST_CARD_FILL = {expiry: '12/30', cvc: '123'}` (M3C-14).
  - **Form schema:** `payFormSchema(now: number)` validates `{card_number, expiry, cvc}` with issue messages `luhn`, `number` (13–19 digits), `card_expiry` (before the current month in Santo Domingo) and `numeric` (CVC 3–4 digits). It outputs a `PayRequest`.
  - **QR phase:** `qrPhase(input: {status: ReservationStatus; entry_valid_from: string; entry_valid_until: string}, now: number): 'before' | 'open' | 'inside' | 'closed' | null`, per design §6.1. `checked_in` is always `inside`.

- [ ] **Step 1: Write the failing tests**

```ts
// m3/rules.test.ts
test('ceil5 keeps a boundary and rounds anything else up')          // 15:00:00.000Z same; 15:00:00.001Z -> 15:05Z; 14:57Z -> 15:00Z
test('arrival rules ignore the machine time zone')                  // process.env.TZ='Europe/Madrid' in-process; lotDayKey(Date.parse('2026-12-01T03:30:00Z')) === '2026-11-30'; toArrivalIso(Date.parse('2026-12-01T15:00:00Z')) === '2026-12-01T11:00:00-04:00'
test('arrivalBounds stops at 7 days')                                // now 2026-11-30T13:02Z -> earliest 13:05Z, latest 2026-12-07T13:00Z
test('dayChips lists today and the next 7 lot days')                 // length 8; first '2026-11-30' at 2026-12-01T02:00Z (22:00 local)
test('arrivalOptions drops past marks today and marks beyond the horizon') // at 09:02 local hour 9 -> [5..55]; last day ends at the latest bound
test('defaultArrival is ceil5(now + 30 min)')                        // 13:02Z -> 13:35Z
test('formatCountdown pads seconds')                                 // 545 '9:05'; 0 '0:00'; 600 '10:00'
test('secondsLeft never goes negative and rounds up')                // due - 1 ms -> 1; after due -> 0
test('crossedThreshold fires once per threshold')                    // (301,300) 300; (300,299) null; (61,59) 60; (1,0) 0
test('pollDelayMs defaults and clamps')                              // null,'soon','-5','1e3','' -> 2000; '0' -> 1000; '2' -> 2000; '120' -> 10000
test('qrPhase at the window edges')                                  // from-1ms before; from open; until-1ms open; until closed; checked_in after until inside; cancelled null
test('cancelOutcome at arrival - 1 ms and at arrival')               // refund / no_refund; pending_payment no_charge; completed not_allowed
test('canChangeVehicle only while confirmed and before arrival')
test('orderActive puts checked_in first')                            // [laterConfirmed, checkedIn] -> [checkedIn, laterConfirmed]
// m3/schemas.test.ts (additions)
test('luhnValid accepts the three test cards and rejects a changed digit') // 4242424242424243 false
test('newIdempotencyKey matches the pattern with and without randomUUID')  // env {random: () => 0.5, now: () => 0} without randomUUID
test('formatCardNumber groups visa by 4 and amex 4-6-5')             // '378282246310005' -> '3782 822463 10005'
test('payFormSchema maps each failure to its rule')                  // bad luhn 'luhn'; 12 digits 'number'; '10/26' at 2026-11-30 'card_expiry'; '11/26' ok; cvc '12' 'numeric'
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w packages/contracts -- src/m3`
Expected: FAIL (`ceil5` is not exported).

- [ ] **Step 3: Implement** with `Intl.DateTimeFormat('en-CA', {timeZone: LOT_TIME_ZONE, ...})` for day keys and hours. Do not do offset arithmetic on the machine zone. `lotInstant` is `Date.parse(`${day}T${hh}:${mm}:00-04:00`)`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w packages/contracts && npm run typecheck -w packages/contracts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/m3
git commit -m "feat(contracts): add m3 arrival, countdown, qr phase, cancel and card rules"
```

---

## Task 3: Contracts — pay flow and Idempotency-Key lifecycle (slice C2 part 2, about 260 lines)

Design §5.2–§5.4, M3C-7, M3C-9, M3C-10, M3C-45; plan decision 1.

**Files:**
- Create: `packages/contracts/src/m3/pay-flow.ts`, `packages/contracts/src/m3/pay-flow.test.ts`.
- Modify: `packages/contracts/src/index.ts`.

**Interfaces:**
- Consumes: `Reservation`, `FailureCode`, `pollDelayMs`, `secondsLeft` (Tasks 1–2).
- Produces:

```ts
export type PayPhase = 'ready' | 'submitting' | 'declined' | 'not_submitted' | 'network' | 'processing'
  | 'still_processing' | 'expired' | 'confirmed';
export type PayNotice = 'key_reused' | 'rate_limited' | null;
export type PayFlow = {
  phase: PayPhase; key: string | null; dirty: boolean; retryAfterMs: number;
  failureCode: FailureCode | null; notice: PayNotice; rateLimitMinutes: number | null;
};
export type PayEvent =
  | { type: 'fields_changed' }
  | { type: 'submit'; newKey: () => string }
  | { type: 'ok' }                                                       // 200
  | { type: 'pending'; retryAfter: string | null }                       // 202
  | { type: 'failed'; code: string; details: Record<string, unknown>; retryAfter: string | null }
  | { type: 'no_answer' }                                                // client.network, client.timeout, BFF 502
  | { type: 'server'; reservation: Reservation; now: number };           // any GET result: poll, refetch, load
export function initialPayFlow(r: Reservation, now: number): PayFlow;
export function payReducer(state: PayFlow, event: PayEvent): PayFlow;
export function canSubmit(state: PayFlow): boolean;   // ready | declined | not_submitted | network
export function isPolling(state: PayFlow): boolean;   // phase === 'processing'
```

- Rules:
  - **`submit`** reuses `state.key` only when `phase === 'network' && !dirty && key !== null`. Otherwise it calls `newKey()`. It then sets `dirty = false` and `phase = 'submitting'`.
  - **`failed`**:
    - `payment.declined` → `declined`, with `failureCode = details.failure_code`;
    - `payment.in_progress` → `processing`;
    - `reservation.payment_expired` → `expired`;
    - `idempotency.key_reused` → `ready`, with `key = null` and `notice = 'key_reused'`;
    - `rate_limit.exceeded` → `ready`, with `notice = 'rate_limited'` and `rateLimitMinutes = ceil(retryAfter / 60)` (default 1);
    - `validation.failed` → `ready` (the form shows the field errors);
    - `reservation.invalid_state` → phase unchanged. The client refetches and dispatches `server`.
  - **`pending`** → `processing`, with `retryAfterMs = pollDelayMs(retryAfter)`.
  - **`server`**:
    - `confirmed` or `checked_in` → `confirmed`;
    - `expired_unpaid` or `cancelled` → `expired`;
    - `pending_payment`, by `latest_payment`:
      - `pending` → `processing` while `now < payment_due_at`, else `still_processing`;
      - `failed`/`not_submitted` → `not_submitted`;
      - `failed` with another code → `declined`;
      - `null` → `ready` while `secondsLeft > 0`, else `expired`.
  - **`initialPayFlow`** equals `payReducer(blank, {type: 'server', ...})`, where `blank` has `retryAfterMs` 2000.

- [ ] **Step 1: Write the failing tests**

```ts
test('a network failure keeps the key for the retry')              // submit(k1) -> no_answer -> submit(newKey=k2) => key k1
test('each new press after a final answer gets a new key')          // after declined, ok, pending, 422: submit => k2
test('a card change after a network failure gets a new key')        // submit k1 -> no_answer -> fields_changed -> submit => k2
test('a 202 polls with the clamped Retry-After')                    // pending '2' -> processing, 2000; pending 'soon' -> 2000
test('a poll result routes per design 5.4')                         // confirmed; notSubmitted -> not_submitted; declined -> declined + card_declined; expiredUnpaid -> expired
test('countdown at zero with a pending payment is still_processing') // server pendingProcessing at now = payment_due_at
test('countdown at zero with no payment is expired')                // server pending at now = payment_due_at
test('key_reused clears the key and asks again')
test('rate limit reports whole minutes')                            // retryAfter '90' -> 2
test('canSubmit is false while submitting, processing, still_processing, expired')
test('the flow state never holds card fields')                      // Object.keys(state) equals the seven PayFlow keys after every event
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w packages/contracts -- src/m3/pay-flow`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement** the reducer as a pure `switch`. It reads no clock or random source of its own: `newKey` and `now` arrive in events.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w packages/contracts && npm run typecheck -w packages/contracts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src
git commit -m "feat(contracts): add the shared pay flow and idempotency key lifecycle"
```

---

## Task 4: Shared copy, part 1 — namespace check, error catalog rewrite, reservations and reserve (about 380 lines)

Design §10, M3C-37, I7. `check:i18n` stays green from here on.

**Files:**
- Modify: `scripts/check-i18n-parity.mjs` (`SHARED_NAMESPACES`), `scripts/check-i18n-parity.test.mjs`.
- Modify: `apps/web/src/i18n/messages/{es-DO,en}.json` and `apps/mobile/src/lib/i18n/locales/{es-DO,en}.json`:
  - the rewrite of `errors.reservation.*`, `errors.payment.*` and `errors.idempotency.*`;
  - the new `reservations` and `reserve` namespaces.
- Modify: `apps/web/src/lib/i18n/translate-error.test.ts`, `apps/mobile/src/lib/i18n/translate-error.test.ts`.

**Interfaces:**
- Consumes: `ERROR_CODES`.
- Produces:
  - `SHARED_NAMESPACES = ['lot', 'availability', 'spaces', 'tariff', 'money', 'reservations', 'reserve', 'pay', 'qr', 'receipts', 'toast']`.
  - Key sets, identical in both apps:
    - `reservations`: `title`, `active`, `history`, `none.title`, `none.cta`, `status.{pending_payment,confirmed,checked_in,completed,cancelled,expired_unpaid,expired_no_show}`, `refund.{pending,succeeded,failed,none_after_arrival}`, `stay.summary`, `window`, `windowUntil`, `arrival`, `vehicle`, `fee`, `changeVehicle`, `changeVehicleNote`, `changeVehicleClosed`, `cancel.{refund,noRefund,noRefundHint,noCharge,noChargeHint,confirm,inProgress}`, `cancel.done.{refund,noRefund,noCharge}`, `blockedUntil`, `blockedReason`, `next`, `notFound`, `offline.banner`, `offline.empty`, `table.{caption,date,arrival,vehicle,status,fee,refund,stay,view}`.
    - `reserve`: `title`, `step1.title`, `date.label`, `date.today`, `date.tomorrow`, `time.label`, `time.hour`, `time.minute`, `vehicle.title`, `vehicle.none`, `vehicle.add`, `quote.loading`, `quote.fee`, `quote.window`, `quote.timeout`, `quote.adjusted`, `continue`, `activeExists`, `resume`, `capacityReached`, `noSpaceNow.text`, `noSpaceNow.action`, `lotClosed`, `arrivalInPast`, `beyondHorizon`.
  - The copy comes from the design §10 examples and the §5.6 texts. Design §10 lists `noSpaceNow.action` only; the text sits beside it as `noSpaceNow.text`, so no key is both a leaf and an object.

- [ ] **Step 1: Write the failing tests**

```js
// scripts/check-i18n-parity.test.mjs
test('SHARED_NAMESPACES includes the m3 namespaces')                 // reservations, reserve, pay, qr, receipts, toast
test('checkSharedNamespaces reports a reserve key missing on mobile') // temp dirs: web has reserve.title, mobile not -> one problem naming reserve.title
```

```ts
// apps/web/src/lib/i18n/translate-error.test.ts (the mobile file: same cases through i18next)
const M3_CODES = ERROR_CODES.filter((c) => /^(reservation|payment|idempotency)\./.test(c)); // 17
test.each(['es-DO', 'en'])('every M3 code has its own %s message', (locale) => {
  for (const code of M3_CODES) expect(translateError(t(locale), apiError(code))).not.toBe(fallbackText(locale));
});
test('M3 error copy uses tú and parqueo', () => {
  for (const code of M3_CODES) {
    const text = translateError(t('es-DO'), apiError(code));
    expect(text).not.toMatch(/\b(Pruebe|Intente|Llegue|Revise|usted)\b|Ya tiene\b/);
    expect(text).not.toMatch(/estacionamiento/i);
  }
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test:scripts && npm test -w apps/web -- src/lib/i18n && npm test -w apps/mobile -- src/lib/i18n`
Expected: FAIL. `reserve` is missing from `SHARED_NAMESPACES`, and the usted forms match ("Pruebe con otra hora").

- [ ] **Step 3: Implement.**
  - Extend `SHARED_NAMESPACES`.
  - Rewrite the 17 messages in all four files, in one commit. es-DO uses "tú"; en stays plain.
  - `errors.reservation.blocked_no_shows` gives no date ("No puedes reservar por ahora porque tuviste varias reservas sin llegar."). The dated copy is `reservations.blockedUntil`.
  - Add the two namespaces to all four files.
  - The `pay`, `qr`, `receipts` and `toast` namespaces arrive in Task 5. An absent namespace counts as equal on both sides.

- [ ] **Step 4: Run the checks and both suites**

Run: `npm run check:i18n && npm run test:scripts && npm test -w apps/web -- src/lib/i18n && npm test -w apps/mobile -- src/lib/i18n`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts apps/web/src/i18n/messages apps/mobile/src/lib/i18n
git commit -m "feat(web,mobile): add shared reservation copy and rewrite m3 error messages in tú"
```

---

## Task 5: Shared copy, part 2 — pay, qr, receipts, toast, upcoming, reservation fee (about 340 lines)

Design §10 rows `pay`, `qr`, `receipts`, `toast`, `availability`, `tariff`; §4.3.

**Files:**
- Modify: `apps/web/src/i18n/messages/{es-DO,en}.json`, `apps/mobile/src/lib/i18n/locales/{es-DO,en}.json`.
- Create: `apps/web/src/i18n/messages.test.ts`.

**Interfaces:**
- Produces, identical in both apps:
  - `pay`: `title`, `held`, `countdown.label`, `countdown.lastMinute`, `announce.{start,min5,min1,zero}`, `card.{number,expiry,expiryHint,cvc}`, `submit`, `submitting`, `processing`, `stillProcessing`, `notSubmitted`, `refresh`, `declined.title`, `declined.{card_declined,card_not_supported}`, `network`, `retry`, `expired`, `reserveAgain`, `rateLimited`, `keyReused`, `inProgress`, `testCards.{title,success,declined,processing,fill}`.
  - `qr`: `label`, `before`, `open`, `openUntil`, `inside`, `closed`, `savedOffline`, `viewSaved`.
  - `receipts`: `title`, `empty`, `loadMore`, `kind.{reservation_fee,parking_fee}`, `method.{card,cash,none}`, `status.{pending,succeeded,failed,refunded}`, `receiptNo`, `refund.{pending,succeeded,failed}`.
  - `toast`: `windowOpen`, `windowOpenAction`, `confirmed`, `dismiss`.
  - `availability.upcoming` (`count`), `tariff.reservationFee`. There are no plural forms: next-intl ICU and i18next `_one`/`_other` keys would break the key parity. Follow the existing single-key count pattern (`availability.outOfService`), with copy such as "Reservas en las próximas 2 h: {count}".
- Placeholders per app:
  - `pay.held` takes `time`;
  - `pay.countdown.label` takes `minutes` and `seconds`;
  - `pay.rateLimited` takes `minutes`;
  - `qr.before` and `qr.openUntil` take `time`.
  The parity check compares placeholder names.

- [ ] **Step 1: Write the failing test**

```ts
// apps/web/src/i18n/messages.test.ts
test('m3 copy examples match design 10', () => {
  expect(es.pay.held).toBe('Espacio apartado · {time}');
  expect(es.qr.savedOffline).toBe('Sin conexión · QR guardado');
  expect(es.toast.windowOpen).toBe('Tu ventana está abierta. Muestra tu QR en la entrada.');
  expect(en.pay.notSubmitted).toBe('The payment was not processed. Please try again.');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm test -w apps/web -- src/i18n/messages`
Expected: FAIL (`es.pay` is undefined).

- [ ] **Step 3: Add the keys** to all four files. Use the design §10 table verbatim, and §4.3 for pills, refund lines and the stay summary.

- [ ] **Step 4: Run**

Run: `npm run check:i18n && npm test -w apps/web -- src/i18n`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/i18n apps/mobile/src/lib/i18n/locales
git commit -m "feat(web,mobile): add shared pay, qr, receipt and toast copy"
```

---

## Task 6: Web transport — `apiFetch` key, timeout, headers, and the reservations API (slice W1 part 1, about 300 lines)

Design §7.1 row `apiFetch`, §7.3, M3C-11, M3C-35, §14 row `AbortSignal.any`.

**Files:**
- Modify: `apps/web/src/lib/api/client.ts`, `apps/web/src/lib/api/client.test.ts`.
- Create: `apps/web/src/features/reservations/{api.ts,keys.ts,api.test.ts}`, `apps/web/src/features/payments/api.ts`.

**Interfaces:**
- Consumes: the Task 1 schemas, `IDEMPOTENCY_KEY_PATTERN`, and `parseEnvelope`/`parseListEnvelope`.
- Produces:
  - **`ApiInit` additions:**
    - `idempotencyKey?: string` sets `Idempotency-Key`. A key that fails `IDEMPOTENCY_KEY_PATTERN` throws `Error('apiFetch: bad idempotency key')` before any fetch.
    - `timeoutMs?: number` is combined with `signal`. Use `AbortSignal.any` when present, else a manual controller. A timeout raises `ApiError('client.timeout')`.
  - **`parse` signature:** `(body: unknown, status?: number, text?: string, headers?: Headers) => T`.
  - **Constants:** `PAY_TIMEOUT_MS = 15_000` (BFF), `PAY_CLIENT_TIMEOUT_MS = 20_000` (browser) in `features/reservations/api.ts`.
  - **`keys.ts`** (M3C-35): `reservationKeys = { all: ['reservations'], active: ['reservations', 'active'], past: ['reservations', 'past'], one: (id) => ['reservation', id], qr: (id) => ['reservation', id, 'qr'], quote: (lotId, arrivalIso, vehicleId) => ['quote', lotId, arrivalIso, vehicleId] }` and `paymentKeys = { all: ['payments'] }`.
  - **`api.ts`** (all through `/api/v1/...`):
    - `quoteReservation(body: QuoteRequest, signal?: AbortSignal): Promise<Quote>`;
    - `createReservation(body): Promise<Reservation>`;
    - `listReservations(scope: 'active' | 'past', opts?: {limit?: number; cursor?: string | null; signal?}): Promise<{items: Reservation[]; page: Page}>`. Active uses limit 5 and past uses 20; `scope` is always sent (I5).
    - `getReservation(id, signal?)`;
    - `changeVehicle(id, vehicleId)`;
    - `cancelReservation(id): Promise<Reservation>`;
    - `getReservationQr(id, signal?): Promise<ReservationQr>`.
    - `payReservation(id: string, body: PayRequest, key: string): Promise<PayAnswer>`, where `type PayAnswer = {kind: 'confirmed'; reservation: Reservation; replayed: boolean} | {kind: 'pending'; reservation: Reservation; retryAfter: string | null; replayed: boolean}`. It is a plain function, not a mutation (M3C-12). An error still throws an `ApiError` carrying `retry_after_header`.
  - **`features/payments/api.ts`:** `listPayments(opts?: {cursor?: string | null; signal?}): Promise<{items: Receipt[]; page: Page}>`, limit 20.

- [ ] **Step 1: Write the failing tests**

```ts
// lib/api/client.test.ts (additions)
test('sends Idempotency-Key when given and rejects a malformed key without fetching') // 'k' throws; fetch not called
test('gives parse the response headers')                    // parse spy receives headers; headers.get('Retry-After') === '2'
test('a timeoutMs that fires raises client.timeout')        // fake timers; fetch never resolves; advance 20_000
test('a caller signal still aborts when timeoutMs is set')
// features/reservations/api.test.ts
test('listReservations always sends scope and limit')       // url '/api/v1/reservations?scope=active&limit=5'
test('payReservation reads 200, 202 with Retry-After and Idempotent-Replayed') // 202 + {Retry-After:'2'} -> {kind:'pending', retryAfter:'2'}; 200 + replayed 'true' -> replayed true
test('payReservation turns a 402 into payment.declined with details')
test('payReservation never puts the card in the URL')       // url has no digits of 4242...
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/web -- src/lib/api src/features/reservations`
Expected: FAIL.

- [ ] **Step 3: Implement** the `client.ts` changes and the two API modules. `withRetryAfter` keeps working, and existing callers ignore the fourth `parse` argument.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/web && npm run typecheck -w apps/web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/api apps/web/src/features/reservations apps/web/src/features/payments
git commit -m "feat(web): pass idempotency keys, timeouts and response headers through apiFetch"
```

---

## Task 7: Web BFF — query and header allow-lists and the M3 routes (slice W1 part 2, about 320 lines, sensitive path)

Design §7.1 rows "BFF allow-list", "BFF handler" and the routes table, §12.1 row "Web, BFF"; plan decision 6. **Sensitive:** needs the security checklist and a risk review.

**Files:**
- Modify: `apps/web/src/lib/bff/allowlist.ts`, `apps/web/src/lib/bff/handler.ts`, `apps/web/src/lib/bff/upstream.ts`.
- Modify: `apps/web/src/lib/bff/allowlist.test.ts`, `apps/web/src/lib/bff/handler.test.ts`.
- Modify: `docs/architecture.md` §12 (BFF typed query and header allow-lists, design §15 row "Architecture §12").

**Interfaces:**
- Consumes: `IDEMPOTENCY_KEY_PATTERN`, `validationBody` shape.
- Produces:
  - `Entry` and `BffRoute` gain `query?: Readonly<Record<string, RegExp>>` and `forwardHeaders?: Readonly<Record<string, RegExp>>`.
  - `PAY_TIMEOUT_MS = 15_000` is exported from `allowlist.ts`.
  - `buildUpstreamQuery(route: BffRoute, params: URLSearchParams): {ok: true; search: string} | {ok: false; field: string; rule: ValidationRule}`. Unknown parameters are dropped. A repeated parameter or a pattern miss fails.
  - `pickForwardHeaders(route: BffRoute, headers: Headers): {ok: true; headers: Record<string, string>} | {ok: false; field: string; rule: ValidationRule}`. Absent is allowed (the server answers 422).
  - `bffValidationError(field: string, rule: string): NextResponse`, status 422, body `validationBody([{field, rule}])`.
  - `PASSTHROUGH_HEADERS` gains `idempotent-replayed`.
  - The nine entries from design §7.1:
    - patterns: `scope` `^(active|past)$`, `limit` `^([1-9]|[1-4][0-9]|50)$`, `cursor` `^[A-Za-z0-9_-]{1,172}$`;
    - pay gets `forwardHeaders: {'Idempotency-Key': IDEMPOTENCY_KEY_PATTERN}` and `timeoutMs: PAY_TIMEOUT_MS`;
    - `payments` takes `limit` and `cursor` only.

- [ ] **Step 1: Write the failing tests**

```ts
// handler.test.ts — update 'covers all 14 mutating allow-list routes' to 19 (quote, create, patch, pay, cancel added)
// and replace 'forwards the body and content type, and never the query string' with the two query tests below.
test('each M3 route reaches the API with the bearer')                     // table of the 9 entries with a UUID
test('allowed query is forwarded; unknown params are dropped')            // ?scope=past&limit=20&x=1 -> upstream '/v1/reservations?scope=past&limit=20'
test('a bad scope, limit or cursor is 422 with field and rule, no upstream') // scope=all -> scope/oneof; limit=51 and limit=0 -> limit/numeric; cursor 'a+b' -> cursor/cursor; scope twice -> scope/oneof
test('Idempotency-Key is forwarded only on pay and only when it matches') // pay 'abcdefgh' forwarded; pay 'bad key!' -> 422 Idempotency-Key/idempotency_key; quote with a key -> not forwarded
test('a pay without a key is forwarded without one')                      // upstream headers lack idempotency-key
test('passes Idempotent-Replayed and Retry-After through')                // upstream 202 with both headers
test('pay uses a 15 s timeout; other M3 routes 5 s')                      // AbortSignal.timeout spy: 15000 / 5000
test('another driver\'s reservation 404 passes through')                  // upstream 404 reservation.not_found -> 404 same body
test('crafted reservation paths are 404 without calling upstream')        // reservations/..%2Fme, reservations/not-a-uuid/pay, reservations/{id}/qr/extra
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/web -- src/lib/bff`
Expected: FAIL.

- [ ] **Step 3: Implement.**
  - In `handleBff`, after the CSRF check, run `buildUpstreamQuery` and `pickForwardHeaders`. Append `?${search}` to `apiUrl(route.upstreamPath)` only when `search` is non-empty.
  - Copy only the allowed headers.
  - The upstream path is still built from segments only.

- [ ] **Step 4: Run tests, typecheck and lint**

Run: `npm test -w apps/web -- src/lib/bff && npm run typecheck -w apps/web && npm run lint -w apps/web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/bff docs/architecture.md
git commit -m "feat(web): allow m3 reservation and payment routes through the bff with typed query and header lists"
```

---

## Task 8: Web shell — nav, toast, date format, reservation pills (slice W2, about 280 lines)

Design §4.1 row "Sidebar", §4.3, §9 rows "Reservation pills" and "Toast", M3C-27, M3C-36, M3C-22 (component only).

**Files:**
- Modify:
  - `apps/web/src/components/shell/nav-items.ts`, `nav-items.test.ts`, `NavIcon.tsx` (two icons);
  - `apps/web/src/i18n/messages/{es-DO,en}.json` (`common.nav.reservations` "Mis reservas", `common.nav.receipts` "Recibos");
  - `apps/web/src/lib/format/time.ts`, `apps/web/src/lib/format/format.test.ts`.
- Create:
  - `apps/web/src/components/ui/Toast.tsx` + `Toast.test.tsx`, `apps/web/src/providers/toast-provider.tsx`;
  - `apps/web/src/features/reservations/components/{ReservationStatusPill,RefundLine,StaySummary}.tsx` + `components.test.tsx`.
- Modify: `apps/web/src/providers/app-providers.tsx` (mount `ToastProvider`).

**Interfaces:**
- Consumes: `formatClock`, `formatMoney`, `Reservation`, `ReservationRefund`.
- Produces:
  - **Nav:**
    - `NavKey` adds `'reservations' | 'receipts'`, and `NavItem['href']` adds `'/reservations' | '/receipts'`;
    - the driver variant is `[HOME, RESERVATIONS, VEHICLE, RECEIPTS, PROFILE]`.
  - **Format:** `formatDate(at: string | number, locale: Locale): string` gives "lun 1 dic" in es-DO and "Mon, Dec 1" in en, in Santo Domingo time.
  - **Toast** (presentational): `Toast({message, action?: {label, onPress}, onDismiss})`.
    - `role="status"`, 8 s auto-hide, paused on hover or focus, a 44 px dismiss button.
    - `brand-navy-deep` with white text, 16 px from the bottom.
  - **Toast context:** `useToast(): {show(t: {id: string; message: string; action?: {label: string; href: string}}): void}`. Showing an `id` twice replaces the toast and does not stack.
  - **Pills and lines:**
    - `ReservationStatusPill({status})` shows icon + text on a tint (design §4.3);
    - `RefundLine({reservation})` covers the refund statuses plus `none_after_arrival`, and renders nothing otherwise;
    - `StaySummary({stay})`.

- [ ] **Step 1: Write the failing tests**

```ts
test('driver nav is Inicio, Mis reservas, Mi Vehículo, Recibos, Perfil')      // keys in order
test('currentHref picks /reservations for /reservations/abc/pay')
test('formatDate ignores the machine time zone')                              // TZ=Europe/Madrid in-process; '2026-12-01T15:00:00Z' -> 'lun 1 dic' (normalized)
test('Toast hides after 8 s, not while focused, and dismisses by button')     // fake timers
test('useToast replaces a toast with the same id')
test('each status pill shows its text and an icon')                           // 7 statuses; svg present; no color-only state
test('RefundLine covers pending, succeeded with date, failed and none_after_arrival')
test('StaySummary prints entry, exit and the amount paid at the pay station')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/web -- src/components src/lib/format src/features/reservations/components`
Expected: FAIL.

- [ ] **Step 3: Implement.** The toast context lives in `providers/toast-provider.tsx`; the state is a single current toast.

- [ ] **Step 4: Run tests, i18n and typecheck**

Run: `npm test -w apps/web && npm run check:i18n && npm run typecheck -w apps/web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): add reservation and receipt nav items, toast and reservation status parts"
```

---

## Task 9: Web reserve, step 1 — picker, quote, create, errors, resume (slice W3, about 400 lines)

Design §4.1 row "Reserve, step 1", §5.1, §5.6, M3C-17, M3C-18, M3C-19, M3C-20; plan decision 3.

**Files:**
- Create:
  - `apps/web/src/app/[locale]/(driver)/reservations/new/page.tsx`;
  - `apps/web/src/features/reservations/reserve/{ReserveForm.tsx,ArrivalPicker.tsx,VehicleChoice.tsx,QuoteSummary.tsx,ReserveBlocked.tsx,useQuote.ts,ReserveForm.test.tsx}`.

**Interfaces:**
- Consumes:
  - Task 2 rules (`dayChips`, `arrivalOptions`, `defaultArrival`, `lotInstant`, `toArrivalIso`, `suggestNoSpaceArrival`, `blocksCreate`);
  - Task 6 API and keys;
  - `fetchVehicles` and `VEHICLES_QUERY_KEY`;
  - `listLots`, `readPublicApiOrigin`.
- Produces:
  - Page: `ReserveForm({lotId, now?: () => number})`.
  - `useQuote(input: {lotId; arrivalIso; vehicleId} | null): {quote: Quote | null; error: ApiError | null; pending: boolean}`.
    - A 400 ms debounce, then a TanStack query on `reservationKeys.quote(...)` with `staleTime` 30 s.
    - The query function forwards TanStack's `signal`, so a newer key aborts the older request.
  - On "Continuar al pago":
    - `createReservation`;
    - `setQueryData(reservationKeys.one(id))` and the active list;
    - `router.push('/reservations/{id}/pay')`.
  - Error → behaviour (design §5.6):
    - `capacity_reached`, `no_space_now` (with a "Llegar a las {time}" button), `lot_closed`, `arrival_in_past` (the picker moves to `earliest`) and `beyond_horizon` show inline, with "Continuar" disabled;
    - `blocked_no_shows` replaces the form with `ReserveBlocked({blockedUntil})`, falling back to the catalog message when the date is missing;
    - `active_exists` refetches active and follows M3C-17;
    - `vehicle.not_found` refetches vehicles;
    - `lot.not_found` runs `router.refresh()` once.

- [ ] **Step 1: Write the failing tests**

```ts
test('quotes 400 ms after a change and aborts the older request')           // two changes 100 ms apart -> one fetch after 400 ms; earlier signal aborted
test('a stale quote answer never replaces a newer one')                    // first answer resolves after the second; screen shows the second fee/window
test('shows fee, window and payment timeout from the quote')               // 'RD$150.00', 'Puedes entrar de 10:45 a. m. a 11:20 a. m.', 'Tendrás 10 min para pagar'
test('the picker shows Santo Domingo hours on a UTC machine')               // TZ=UTC in-process, now 2026-11-30T13:02Z -> first hour option 9
test('an adjusted arrival updates the picker')                              // quote returns 15:05Z for picked 15:02Z -> select shows 11:05
test('Continuar is enabled only with a fresh successful quote')
test('create writes the cache and goes to step 2')                          // router.push('/reservations/<id>/pay'); cache has reservation
test.each([...design 5.6 rows for quote/create...])('%s shows its inline message')   // capacity_reached, no_space_now (+ action), lot_closed, arrival_in_past, beyond_horizon
test('blocked_no_shows replaces the form with the date')                   // blockedNoShowsErrorFixture -> 'No puedes reservar hasta el lun 8 dic.'
test('a pending_payment active reservation resumes step 2')                 // active list [pending] -> router.replace to /pay
test('a confirmed active reservation shows Ya tienes una reserva activa')   // with link to /reservations
test('a checked_in active reservation does not block the form')
test('no vehicles shows Agrega un vehículo para reservar with a link')
test('date chips are a radio group and wrap; selects are labelled')        // role radiogroup; no overflow-x class
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/web -- src/features/reservations/reserve`
Expected: FAIL.

- [ ] **Step 3: Implement.**
  - The page is a server component: `requireDriver`, `listLots()` (first lot), then `<ReserveForm lotId=... />`.
  - With no lot, it renders the M2 lot error panel.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/web -- src/features/reservations && npm run typecheck -w apps/web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): add reserve step 1 with arrival picker, live quote and pending resume"
```

---

## Task 10: Web pay, step 2 — form, countdown, key lifecycle, 202 polling (slice W4, about 400 lines)

Design §4.1 row "Pay, step 2", §5.2–§5.4, §9 row "Countdown card", §11 rows "Countdown", "Time limit", "Pay results" and "Card fields"; M3C-7, M3C-9, M3C-10, M3C-11, M3C-12, M3C-13, M3C-14, M3C-30, M3C-45.

**Files:**
- Create:
  - `apps/web/src/app/[locale]/(driver)/reservations/[id]/pay/page.tsx`;
  - `apps/web/src/features/reservations/pay/{PayForm.tsx,CountdownCard.tsx,TestCardPanel.tsx,usePayFlow.ts,useCountdown.ts,PayForm.test.tsx,usePayFlow.test.tsx}`.

**Interfaces:**
- Consumes: Task 3 (`initialPayFlow`, `payReducer`, `canSubmit`, `isPolling`), Task 2 (`secondsLeft`, `formatCountdown`, `crossedThreshold`, `payFormSchema`, `TEST_CARDS`, `TEST_CARD_FILL`, `newIdempotencyKey`), Task 6 (`payReservation`, `getReservation`), Task 8 (`useToast`), and the M2 `Announcer`.
- Produces:
  - **`useCountdown(dueAt: string, now: () => number): {seconds: number}`** ticks each second with `setInterval`, and stops at 0.
  - **`usePayFlow(reservation: Reservation, deps?: {now?: () => number; newKey?: () => string}): {state: PayFlow; submit(body: PayRequest): Promise<void>; fieldsChanged(): void; refresh(): Promise<void>}`.**
    - **Submit:** `submit` dispatches `submit`, calls `payReservation`, then dispatches `ok`, `pending` (with the 202's `retryAfter`), `failed` or `no_answer`. `client.network`, `client.timeout` and a BFF 502 `internal.unexpected` count as `no_answer`.
    - **Polling:** while `isPolling(state)`, a `useEffect` timer waits `state.retryAfterMs`, calls `getReservation`, and dispatches `server`. Network errors are ignored until the next tick.
    - **Hidden page:** while `document.visibilityState === 'hidden'`, no timer is pending. `visibilitychange` back to visible runs one immediate refetch.
    - **Reaching `payment_due_at`:** dispatches `server` with the cached reservation, which goes to `still_processing` or `expired`.
    - **Card data:** the hook never receives card values except as the `submit` argument, which it passes straight to `payReservation` and drops.
  - **`PayForm`:** react-hook-form with `payFormSchema(now())`.
    - `autocomplete` `cc-number`, `cc-exp` and `cc-csc`; `inputmode="numeric"`; the CVC is not masked.
    - A `watch` subscription calls `fieldsChanged()` on any change after an attempt.
    - The form resets on `confirmed` and on unmount.
    - "Pagar" is disabled unless `canSubmit` and no request is in flight.
    - On `confirmed`:
      - invalidate `['reservations']`, `['reservation', id]` and `['payments']`;
      - show the toast "¡Reserva confirmada!";
      - `router.replace('/reservations')`.
  - **`CountdownCard({seconds})`:**
    - `role="timer"`, `aria-live="off"`, and an `aria-label` with the full sentence;
    - the last minute switches to `status-stale` and the "Último minuto" label.
  - **Announcer:** one polite announcer speaks `pay.announce.start` on mount, then `crossedThreshold` results.
  - **Errors:** a 422 maps fields through `applyApiError`. Banners are `role="alert"`, and focus moves to their heading.
  - **Load:** a reservation that is not `pending_payment` on load → `router.replace('/reservations')`.

- [ ] **Step 1: Write the failing tests**

```ts
// usePayFlow.test.tsx (stubFetch + fake timers + injected now/newKey)
test('a network failure, then Reintentar, sends the same key')          // fetch #1 rejects; #2 header Idempotency-Key equals #1
test('a 402 keeps the countdown and the next press sends a new key')   // payDeclinedErrorFixture; keys differ
test('a card change after a network failure sends a new key')
test('a 202 polls after Retry-After and stops on confirmed')            // 202 {Retry-After:'2'} -> GET at +2000 ms -> confirmed fixture -> state confirmed; no further GET
test('a 202 with Retry-After soon polls after 2 s')
test('polling stops at payment_due_at with still_processing')           // GET keeps returning pendingProcessing; advance to due -> still_processing; no GET after
test('polling pauses while the page is hidden and settles on return after the due time') // visibilityState 'hidden' -> no GET; advance past due; 'visible' -> one GET -> still_processing
test('not_submitted after a 202 asks to retry with a new key')          // poll returns notSubmitted fixture -> not_submitted; next submit key differs
test('409 payment.in_progress goes to processing and polls')
test('409 reservation.invalid_state refetches and follows the server')  // GET confirmed -> confirmed
// PayForm.test.tsx
test('double click sends one request')
test('countdown at zero with a pending payment shows Seguimos procesando tu pago') // never 'Se acabó el tiempo'
test('countdown at zero with no payment shows Se acabó el tiempo para pagar and Reservar de nuevo') // link to /reservations/new
test('the countdown is not a live region and announces at 5 min, 1 min and 0') // aria-live off; announcer text sequence
test('tapping a test card fills number, 12/30 and 123')
test('the card number is absent from the query cache, mutation cache and localStorage after the attempt') // JSON.stringify(queryClient caches) and localStorage have no '4242424242424242'
test('a 429 shows Espera {n} min')                                      // Retry-After '90' -> 2
test('a 200 confirms, toasts and goes to Mis reservas')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/web -- src/features/reservations/pay`
Expected: FAIL.

- [ ] **Step 3: Implement.** The page is a server component that renders `<PayForm id=... />`. The client loads `getReservation` with `reservationKeys.one(id)`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/web -- src/features/reservations && npm run typecheck -w apps/web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): add the pay step with countdown, idempotent retries and 202 polling"
```

---

## Task 11: Web QR panel and active-reservation freshness (slice W5 part 1, about 340 lines)

Design §4.1 (QR side panel), §6.1, §6.4, §9 row "QR tile", M3C-15, M3C-21, M3C-31, M3C-42; plan decision 2; §14 rows "dev-only copy button" and "qrcode matrix".

**Files:**
- Modify:
  - `apps/web/package.json`: add `qrcode` to dependencies and `@types/qrcode` to devDependencies. Pin web to the same `qrcode` major that `react-native-qrcode-svg` uses (see Task 16).
  - `package-lock.json`.
  - `apps/web/src/i18n/messages/{es-DO,en}.json`: `qrDev.copy` "Copiar código QR", `qrDev.copied` "Código copiado".
  - `apps/web/.env.example`, if present: `NEXT_PUBLIC_DEV_QR_COPY=false`.
- Create: `apps/web/src/features/reservations/qr/{QrCode.tsx,QrPanel.tsx,DevCopyButton.tsx,qr.test.tsx}`, `apps/web/src/features/reservations/{useActiveReservations.ts,useActiveReservations.test.tsx}`.

**Interfaces:**
- Consumes: `qrPhase`, `orderActive`, Task 6 API and keys, `useLiveLot(lotId, origin)`, `lotQueryKeys.availability`.
- Produces:
  - **`QrCode({token, size = 240})`:**
    - `QRCode.create(token, {errorCorrectionLevel: 'M'})` drawn as one `<path>` with a 4-module quiet zone on a white tile;
    - `role="img"`, `aria-label` `qr.label`;
    - the token never appears as text or in `dangerouslySetInnerHTML`.
  - **`QrPanel({reservation, now})`:**
    - reads `useQuery({queryKey: reservationKeys.qr(id), queryFn, staleTime: Infinity, gcTime: 0})` only for `confirmed` or `checked_in`;
    - renders the phase per design §6.1 (`before` at 20 % with a lock badge, `open`, `inside`, `closed`);
    - a `409 reservation.invalid_state` removes the qr query and invalidates active.
  - **`DevCopyButton({token})`:**
    - renders only when `process.env.NEXT_PUBLIC_DEV_QR_COPY === 'true' && process.env.NODE_ENV !== 'production'`;
    - copies with `navigator.clipboard.writeText` and shows `qrDev.copied` for 3 s.
  - **`useActiveReservations({lotId?, origin?, now?}): {list: Reservation[]; status; error: ApiError | null; forbidden: boolean}`:**
    - `listReservations('active')`, ordered by `orderActive`;
    - invalidates on window focus (the TanStack default);
    - invalidates on a change of the lot availability cache's `effective_holds` or `available`, throttled to once per 10 s;
    - invalidates at each active reservation's `hold_window.starts_at` and `ends_at` (one timer each);
    - a `403` sets `forbidden: true` and stops retries (M3C-46);
    - without `lotId` or `origin` (the layout mount in Task 15), it skips the SSE trigger and keeps the timers and the focus refetch.

- [ ] **Step 1: Write the failing tests**

```ts
test('QrCode draws one path and never renders the token as text')     // container.textContent has no token; one <path>
test('QrCode matrix size equals qrcode.create for the fixture token')  // module count golden: QRCode.create(token,{errorCorrectionLevel:'M'}).modules.size
test.each(['before', 'open', 'inside', 'closed'])('QrPanel shows the %s phase') // fake now per design 6.1; before -> 'Abre a las 10:45 a. m.'
test('the qr query uses gcTime 0 and is dropped on 409 invalid_state')
test('the dev copy button is absent unless the flag is true')
test('the dev copy button is absent in production even with the flag') // vi.stubEnv('NODE_ENV','production'); flag 'true' -> no button
test('the dev copy button copies and confirms for 3 s')               // clipboard spy called with token; 'Código copiado' gone after 3000 ms
test('useActiveReservations refetches on an availability change at most once per 10 s')
test('useActiveReservations refetches at starts_at and ends_at')      // fake timers -> two GETs
test('useActiveReservations reports forbidden on 403 without retrying')
test('the token never reaches console')                               // spy console.*; render panel; no call contains the token
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/web -- src/features/reservations/qr src/features/reservations/useActive`
Expected: FAIL.

- [ ] **Step 3: Install and implement.** Edit `apps/web/package.json`, then run `npm install` at the root. Implement the components and the hook.

- [ ] **Step 4: Run tests, typecheck, audit**

Run: `npm test -w apps/web -- src/features/reservations && npm run typecheck -w apps/web && npm audit --omit=dev --audit-level=high && npm run check:i18n`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web package-lock.json
git commit -m "feat(web): add the reservation qr panel, dev-only copy button and active reservation refetch rules"
```

---

## Task 12: Web Mis reservas — active block, history table, detail page (slice W5 part 2, about 360 lines)

Design §4.1 rows "Mis reservas" and "Reservation detail", M3C-3, M3C-40, §11 row "History table".

**Files:**
- Create:
  - `apps/web/src/app/[locale]/(driver)/reservations/page.tsx`, `apps/web/src/app/[locale]/(driver)/reservations/[id]/page.tsx`;
  - `apps/web/src/features/reservations/{MyReservations.tsx,ActiveReservationBlock.tsx,HistoryTable.tsx,ReservationDetail.tsx,MyReservations.test.tsx}`.

**Interfaces:**
- Consumes: Task 11 (`useActiveReservations`, `QrPanel`), Task 8 parts, `listReservations('past')` via `useInfiniteQuery` (20, `page.next_cursor`), `cancelOutcome`, `canChangeVehicle`.
- Produces:
  - **`MyReservations({lotId, origin})`:**
    - two columns at ≥ 1100 px, one column below with the QR panel first;
    - the active set comes first, `checked_in` first, each block with its own QR panel (M3C-40);
    - with no active reservation, it shows "Reserva tu espacio" with a link to `/reservations/new`;
    - errors are handled per section.
  - **`ActiveReservationBlock({reservation, now, actions})`:** `actions` is a slot that Task 13 fills with `CancelControl` and the change-vehicle link.
  - **`HistoryTable({items})`:**
    - a `<caption>` and the columns Fecha · Llegada · Vehículo · Estado · Tarifa · Reembolso · Estadía;
    - the row link label is "Ver reserva del {date}";
    - a "Cargar más" button.
  - **`ReservationDetail({id})`:** reuses `ActiveReservationBlock` without actions for any status. `reservation.not_found` shows `reservations.notFound` with a link back.

- [ ] **Step 1: Write the failing tests**

```ts
test('shows the active reservation with its QR panel and the history below')
test('a checked_in reservation and a later one each get a block, checked_in first') // reservationCheckedInFixture + reservationLaterConfirmedFixture
test('no active reservation shows Reserva tu espacio')
test('history rows render each status with pill, fee, refund and stay')            // completed, cancelled refunded, cancelled no refund, no-show, expired unpaid
test('history loads more with the cursor')                                         // second GET url contains cursor=<next_cursor>
test('history empty and history error render in their own section')
test('the row link names the date')                                                // 'Ver reserva del lun 1 dic'
test('detail page shows a past reservation and handles not_found')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/web -- src/features/reservations/MyReservations`
Expected: FAIL.

- [ ] **Step 3: Implement.** The pages are server components that pass `lotId` (from `listLots`) and `origin` (from `readPublicApiOrigin`).

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/web -- src/features/reservations && npm run typecheck -w apps/web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): add mis reservas with active blocks, history table and detail page"
```

---

## Task 13: Web cancel and change vehicle (slice W6 part 1, about 300 lines)

Design §5.5, M3C-23, M3C-24, §4.1 row "Change vehicle".

**Files:**
- Create:
  - `apps/web/src/features/reservations/{CancelControl.tsx,ChangeVehicleForm.tsx,cancel-vehicle.test.tsx}`;
  - `apps/web/src/app/[locale]/(driver)/reservations/[id]/vehicle/page.tsx`.
- Modify: `apps/web/src/features/reservations/MyReservations.tsx` (fill the `actions` slot).

**Interfaces:**
- Consumes: `cancelOutcome`, `canChangeVehicle`, `cancelReservation`, `changeVehicle`, `fetchVehicles`, `formatMoney`.
- Produces:
  - **`CancelControl({reservation, now})`:**
    - the label comes from `cancelOutcome`: `refund` → `reservations.cancel.refund` with the fee, `no_refund` → `cancel.noRefund` plus a hint, `no_charge` → `cancel.noCharge` plus a hint, `not_allowed` → nothing;
    - confirmation is inline: a second button `cancel.confirm` and a "Volver" button;
    - the result banner reads the server answer (`refund.status`, `refund_reason`), not the label;
    - `409 payment.in_progress` → `cancel.inProgress`;
    - `409 invalid_state` → refetch;
    - invalidates `['reservations']`, `['reservation', id]` and `['payments']`.
  - **`ChangeVehicleForm({id})`:**
    - radio rows of the driver's vehicles, the current one checked, and the note `changeVehicleNote`;
    - on success, invalidate and `router.push('/reservations')`;
    - `409 vehicle_change_closed` → `router.push('/reservations?notice=vehicle_change_closed')`, and Mis reservas shows the banner;
    - `vehicle.not_found` → refetch vehicles inline;
    - with `canChangeVehicle` false on load, it goes back with the same banner.

- [ ] **Step 1: Write the failing tests**

```ts
test('the cancel label offers a refund before arrival and none at arrival') // now = arrival - 1 ms -> 'Cancelar y recibir reembolso de RD$150.00'; now = arrival -> 'Cancelar sin reembolso'
test('a pending_payment reservation shows Cancelar reserva with No se ha cobrado nada')
test('the result banner follows the server refund, not the label')          // label says refund; server answers none_after_arrival -> no-refund banner
test('cancel during a pending payment shows the in-progress message')
test('change vehicle saves and returns; vehicle_change_closed shows the banner')
test('change vehicle is not offered after arrival')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/web -- src/features/reservations/cancel-vehicle`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/web -- src/features/reservations && npm run typecheck -w apps/web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): add reservation cancel with refund labels and the change vehicle page"
```

---

## Task 14: Web receipts (slice W6 part 2, about 220 lines)

Design §4.1 row "Receipts", M3C-25.

**Files:**
- Create: `apps/web/src/app/[locale]/(driver)/receipts/page.tsx`, `apps/web/src/features/payments/{ReceiptList.tsx,ReceiptList.test.tsx}`.

**Interfaces:**
- Consumes: `listPayments`, `paymentKeys`, `formatMoney`, `formatDate`, `formatClock`.
- Produces: `ReceiptList()`.
  - It uses `useInfiniteQuery`, newest first, 20 per page, with "Cargar más".
  - Each row shows:
    - the concept (`receipts.kind.*`) and the amount;
    - the date and time;
    - the method: "Visa ···· 4242" from `card_brand` + `card_last4`, "Efectivo" or none;
    - a status pill;
    - `receiptNo` when present;
    - the embedded refund line.

- [ ] **Step 1: Write the failing tests**

```ts
test('lists receipts with method, status, receipt number and refund')  // receiptFixture 'Visa ···· 4242', 'MP-00000123'; receiptRefundedFixture refund line; receiptCashParkingFixture 'Efectivo'
test('a failed attempt has no receipt number')
test('empty shows Aún no tienes pagos; error shows retry')
test('Cargar más fetches the next cursor')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/web -- src/features/payments`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/web -- src/features/payments && npm run typecheck -w apps/web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): add the receipts page"
```

---

## Task 15: Web home — active-reservation card, window toast, upcoming line, reservation fee (slice W7, about 300 lines)

Design §4.1 row "Home card", §6.5, M3C-22, M3C-26, M3C-46; closes M2B-4 and M2B-25.

**Files:**
- Create: `apps/web/src/features/reservations/{ActiveReservationCard.tsx,useWindowToast.ts,home.test.tsx}`.
- Modify:
  - `apps/web/src/features/home/PublicHome.tsx` (the card for a signed-in driver);
  - `apps/web/src/components/shell/AppShell.tsx`: render `<DriverReservationWatch />` when the variant is `driver`. `AppShell` is not a client component, so the hook lives in the new client child `features/reservations/DriverReservationWatch.tsx` (`'use client'`), which calls `useActiveReservations({})` and `useWindowToast`;
  - `apps/web/src/features/lot/components/CountCard.tsx` (`availability.upcoming`);
  - `apps/web/src/features/lot/components/RatesList.tsx` (`tariff.reservationFee`);
  - `apps/web/src/features/lot/components/components.test.tsx`: update "shows the six lines" to seven lines with "Reserva RD$123.45".

**Interfaces:**
- Consumes: `useActiveReservations`, `useCountdown`, `qrPhase`, `useToast`.
- Produces:
  - **`ActiveReservationCard({lotId, origin})`** has these states:
    - none: "Reserva tu espacio" with "Reservar";
    - pending: the countdown with "Pagar";
    - confirmed before the window;
    - window open: "Ver QR";
    - checked in: "Dentro desde {time}", plus "Próxima reserva: {date}" when a later one exists.
    Errors show a card with retry. A `403` renders nothing.
  - **`useWindowToast(active: Reservation[] | undefined, now?: () => number): void`:**
    - one timer per reservation to `hold_window.starts_at`;
    - on mount inside the window, it fires at once;
    - it shows once per reservation id per session (a module-level `Set`), with the action "Ver QR" → `/reservations`, and invalidates active;
    - it is disabled when `forbidden`.
  - `CountCard` shows the upcoming line when `upcoming_reservations_2h > 0`.

- [ ] **Step 1: Write the failing tests**

```ts
test.each(['none', 'pending', 'before', 'open', 'checked_in', 'checked_in + later'])('home card %s')
test('an admin session (403) hides the card and the toast silently')
test('window toast fires at starts_at once per reservation per session') // fake clock; remount -> no second toast
test('window toast fires on mount inside the window')
test('CountCard shows 3 reservas llegan en las próximas 2 h')
test('RatesList shows the reservation fee')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/web -- src/features/reservations/home src/features/lot`
Expected: FAIL.

- [ ] **Step 3: Implement.** `PublicHome` gets `lotId` and `origin` from the existing snapshot props.

- [ ] **Step 4: Run the full web suite, typecheck, lint, build**

Run: `npm test -w apps/web && npm run typecheck -w apps/web && npm run lint -w apps/web && npm run build -w apps/web`
Expected: PASS. The dev-copy guard is proven by the Task 11 test that renders with `NODE_ENV=production` (design §14 fallback). A grep of the build output would also match the message catalog, so it proves nothing.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): add the home active reservation card, window toast, upcoming line and reservation fee"
```

---

## Task 16: Mobile foundations — new packages, transport, connectivity, reservations API (slice M1 part 1, about 340 lines)

Design §7.2, M3C-6, M3C-11, M3C-28, M3C-35, I10, §14 rows 2, 4 and 6.

**Files:**
- Modify:
  - `apps/mobile/package.json`, `package-lock.json`;
  - `apps/mobile/jest.config.js`: add `react-native-svg|react-native-qrcode-svg` to the `transformIgnorePatterns` allow group;
  - `apps/mobile/src/services/httpClient.ts`, `httpClient.test.ts`, `apps/mobile/src/testing/response.ts`.
- Create:
  - `apps/mobile/src/services/connectivity.ts` + `connectivity.test.ts`;
  - `apps/mobile/src/features/reservations/{api.ts,keys.ts,api.test.ts}`, `apps/mobile/src/features/payments/api.ts`;
  - `apps/mobile/src/testing/qr-smoke.test.tsx`.

**Interfaces:**
- Consumes: the Task 1 schemas, `IDEMPOTENCY_KEY_PATTERN`, and `unwrap`.
- Produces:
  - **`HttpRequest` additions:**
    - `headers?: Record<string, string>`. A dev assertion (`if (__DEV__)`) throws for any name but `Idempotency-Key`.
    - `query?: Record<string, string>`, encoded with `URLSearchParams`.
  - **`RequestResult`** gains `replayed: boolean` (`Idempotent-Replayed === 'true'`).
  - **`reply(status, body?, retryAfter = null, replayed = false)`.** Every existing call site still compiles.
  - **Connectivity reporting:** `createHttpClient(baseUrl, fetchImpl, {timeoutMs, connectivity?})` reports `reportSuccess()` on any response and `reportFailure()` on `client.network` or `client.timeout`.
  - **`connectivity.ts`:** `createConnectivityStore(): {get(): 'online' | 'offline'; reportSuccess(): void; reportFailure(): void; subscribe(l): () => void}`, the singleton `connectivity` (wired in `runtime.ts`), and `useConnectivity(): 'online' | 'offline'`.
  - **`PAY_TIMEOUT_MS = 15_000`** in `features/reservations/api.ts`.
  - **`keys.ts`:** the same `reservationKeys` and `paymentKeys` shapes as web Task 6.
  - **`api.ts`:** the same function names and return types as web Task 6:
    - `quoteReservation`, `createReservation`, `listReservations`, `getReservation`, `changeVehicle`, `cancelReservation`, `getReservationQr`;
    - `payReservation(id, body, key): Promise<PayAnswer>`, which sends `headers: {'Idempotency-Key': key}`, `timeoutMs: PAY_TIMEOUT_MS` and `auth: true`.
  - **`features/payments/api.ts`:** `listPayments`.

- [ ] **Step 1: Install the three packages**

Run: `(cd apps/mobile && npx expo install react-native-svg react-native-qrcode-svg expo-brightness)`
If it fails with ERESOLVE, copy the versions it reports into `apps/mobile/package.json` and run root `npm install`.
Then run: `(cd apps/mobile && npx expo install --check) && npm audit --omit=dev --audit-level=high && npm run check:react`
Expected: all clean. Check that `npm ls qrcode` shows the major used by `react-native-qrcode-svg`, and record it for Task 11. If Task 11 already ran, both sides must share that major.

- [ ] **Step 2: Write the failing tests**

```ts
// httpClient.test.ts (additions)
test('sends Idempotency-Key and encodes query')       // fetch url '.../v1/reservations?scope=active&limit=5'; header present
test('reports replayed from Idempotent-Replayed')
test('the dev assertion rejects any other header')     // headers {'X-Other': 'x'} throws in __DEV__
test('reports success and network or timeout failures to connectivity')
// connectivity.test.ts
test('goes offline on a failure and online on the next success')
// api.test.ts
test('payReservation uses a 15 s timeout and the key header')   // fake http.request captures timeoutMs 15000, headers
test('payReservation maps 200, 202 with Retry-After, and 402')
test('listReservations always sends scope')
// testing/qr-smoke.test.tsx
test('react-native-qrcode-svg renders under jest')     // render(<QRCode value={token} />) does not throw
```

- [ ] **Step 3: Run to verify they fail**

Run: `npm test -w apps/mobile -- src/services src/features/reservations src/testing/qr-smoke`
Expected: FAIL. Only the smoke test may pass once Step 1 is done.

- [ ] **Step 4: Implement.**

- [ ] **Step 5: Run the mobile suite and typecheck**

Run: `npm test -w apps/mobile && npm run typecheck -w apps/mobile && (cd apps/mobile && npx expo install --check)`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/mobile package-lock.json
git commit -m "feat(mobile): add qr, svg and brightness packages, idempotency headers, query strings and connectivity"
```

---

## Task 17: Mobile saved QR — secure-store record, sign-out cleanup, proactive save (slice M1 part 2, about 360 lines, sensitive)

Design §6.2, M3C-1, M3C-15, M3C-16, M3C-40, M3C-44; plan decision 5; §14 row "secure-store value size". **Sensitive:** needs the security checklist and a risk review.

**Files:**
- Create:
  - `apps/mobile/src/services/savedQr.ts` + `savedQr.test.ts`;
  - `apps/mobile/src/features/reservations/{useProactiveQrSave.ts,useProactiveQrSave.test.tsx}`.
- Modify:
  - `apps/mobile/src/services/session.ts` (`signOutLocal` also calls `savedQr.clear()`) and `session.test.ts`;
  - `apps/mobile/src/services/runtime.ts`;
  - `apps/mobile/src/app/_layout.tsx` (mount the foreground handler);
  - `apps/mobile/src/features/lot/LotHomeScreen.tsx`: call the hook with a plain `useQuery({queryKey: reservationKeys.active, queryFn: () => listReservations('active')})`, enabled for a signed-in driver. The mobile `useActiveReservations` arrives in Task 21, which switches to it.

**Interfaces:**
- Consumes: `savedQrPayloadSchema`, `TERMINAL_STATUSES`, `getReservationQr`, `listReservations`, `expo-secure-store`.
- Produces:
  - **`SAVED_QR_KEY = 'mypark.saved_qr.v1'`.**
  - **`savedQr`.** All methods never throw; a failure logs only `saved_qr.<op>_failed`, with no token.
    - `read(userId: string, now: number): Promise<SavedQrRecord[]>` deletes the stored value when:
      - it does not parse (JSON or schema);
      - `v ≠ 1`;
      - the `user_id` differs.
      It also drops any `confirmed` record whose `entry_valid_until` is more than 24 h before `now`, writes back if anything changed, and returns `checked_in` first.
    - `write(userId, record: SavedQrRecord): Promise<void>` upserts by `reservation_id` and keeps at most two records: the `checked_in` one and the newest other.
    - `sync(userId, active: Reservation[]): Promise<void>` updates `status` and `plate_display`, and deletes records absent from `active` or in a terminal status.
    - `remove(reservationId): Promise<void>`.
    - `clear(): Promise<void>`.
  - **`useProactiveQrSave(active: Reservation[] | undefined): void`:**
    - for each `confirmed` or `checked_in` reservation not yet fetched in this app session (a module `Set`), it calls `getReservationQr` once and `savedQr.write`;
    - after every successful active fetch it runs `savedQr.sync`;
    - a `409 invalid_state` runs `savedQr.remove`.
  - **`useForegroundQrSave(): void`** is mounted in the tabs layout. On `AppState` `active`, it fetches the active list (`queryClient.fetchQuery(reservationKeys.active)`) and runs the same save.
  - **`resetProactiveQrForTests()`.**

- [ ] **Step 1: Write the failing tests**

```ts
// savedQr.test.ts (jest.mock('expo-secure-store') with an in-memory map)
test('write then read returns the record')                              // savedQrPayloadFixture record
test('read deletes a corrupt, foreign or wrong-version payload')        // 'not json'; {v:2,...}; token 85 chars; user_id 'other' -> [] and deleteItemAsync called
test('read drops a confirmed record 24 h after its window')            // now = until + 24h + 1 ms -> []; checked_in kept
test('write keeps the checked_in record and the newest other, at most two')
test('sync deletes terminal and absent reservations and updates the plate')
test('a write failure keeps working and never logs the token')         // setItemAsync rejects; console spy has no token
test('two records stay under 2048 bytes')                              // JSON length of a two-record payload < 2048
// session.test.ts
test('signOutLocal clears the saved QR')                               // logout, logout-all, delete account, session_ended paths
// useProactiveQrSave.test.tsx
test('saves the QR once per reservation per session on Inicio load')   // two renders -> one GET /qr
test('saves the QR on foreground')                                     // AppState 'change' -> 'active' -> GET active, GET qr, setItemAsync
test('a 409 invalid_state on /qr removes the record')
test('the token never reaches console')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/mobile -- src/services/savedQr src/services/session src/features/reservations/useProactive`
Expected: FAIL.

- [ ] **Step 3: Implement.** `signOutLocal` awaits `savedQr.clear()` in its `finally`, next to `removeStoredToken()`.

- [ ] **Step 4: Run the mobile suite and typecheck**

Run: `npm test -w apps/mobile && npm run typecheck -w apps/mobile`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src
git commit -m "feat(mobile): keep the reservation qr in secure store with session cleanup and proactive save"
```

---

## Task 18: Mobile tabs, reservation stacks and picker parts (slice M2 part 1, about 360 lines)

Design §4.2 rows "Tabs" and "Mis reservas", M3C-27, M3C-43, §11 rows "Arrival picker" and "Targets", I6.

**Files:**
- Modify:
  - `apps/mobile/src/features/session/tabs.ts`, `tabs.test.ts`;
  - `apps/mobile/src/components/ui/TabIcon.tsx` (the `reservations` icon, drawn with Views), `TabIcon.test.tsx`;
  - `apps/mobile/src/lib/i18n/locales/{es-DO,en}.json` (`nav.reservations` "Mis reservas" / "My reservations");
  - `apps/mobile/src/app/(tabs)/home/_layout.tsx` (register `reserve/index`, `reserve/[id]/pay`).
- Create:
  - `apps/mobile/src/app/(tabs)/reservations/{_layout.tsx,index.tsx}`;
  - `apps/mobile/src/features/reservations/MyReservationsScreen.tsx`: the none, loading and error states only; Task 21 fills it;
  - `apps/mobile/src/features/reservations/components/{StatusPill,RefundLine,StaySummary,DateChips,TimeStepper}.tsx` + `components.test.tsx`;
  - `apps/mobile/src/lib/format/time.ts`: `formatDate`.
- Modify: `docs/architecture.md` §13 (four tabs; Reserve as a stack under Inicio).

**Interfaces:**
- Consumes: Task 2 rules, Task 16 API and keys.
- Produces:
  - **`TAB_ORDER = ['home', 'reservations', 'vehicles', 'profile'] as const`.** `TabIcon` `name` adds `'reservations'`.
  - **Mobile `formatDate(at, language)`**, the same output as web.
  - **`DateChips({days: string[]; value; onChange; now})`:** a wrapping row (no horizontal scroll) with `accessibilityRole="radio"` per chip. "Hoy" and "Mañana" are followed by weekday dates.
  - **`TimeStepper({label; values: number[]; value; onChange; format})`:** `accessibilityRole="adjustable"` with `increment` and `decrement` `accessibilityActions`, a spoken value, and two 48 dp buttons.
  - **`StatusPill`, `RefundLine`, `StaySummary`:** the same props as web Task 8.
  - **`MyReservationsScreen()`** (this task): loading; none, with "Reserva tu espacio" and a "Reservar" button → `router.push('/home/reserve')`; error with retry.

- [ ] **Step 1: Write the failing tests**

```ts
test('tabs are Inicio, Mis reservas, Vehículos, Perfil in that order')   // replaces the 3-tab test
test('TabIcon draws the reservations icon')
test('DateChips wraps and marks the selected chip')                      // no horizontal prop; accessibilityState.selected
test('TimeStepper is adjustable and steps through the values')           // fireEvent(..., 'accessibilityAction', {nativeEvent:{actionName:'increment'}})
test('mobile formatDate ignores the machine time zone')
test('Mis reservas with no active reservation offers Reservar')          // press -> router.push('/home/reserve')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/mobile -- src/features/session src/components/ui/TabIcon src/features/reservations/components src/lib/format`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the suite, typecheck, layout and i18n checks**

Run: `npm test -w apps/mobile && npm run typecheck -w apps/mobile && npm run check:layout && npm run check:i18n`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src docs/architecture.md
git commit -m "feat(mobile): add the mis reservas tab, reserve stack and arrival picker parts"
```

---

## Task 19: Mobile reserve, step 1 (slice M2 part 2, about 360 lines)

Design §4.2 row "Reserve, step 1", §5.1, §5.6, M3C-17 to M3C-20.

**Files:**
- Create:
  - `apps/mobile/src/app/(tabs)/home/reserve/index.tsx`;
  - `apps/mobile/src/features/reservations/reserve/{ReserveScreen.tsx,useQuote.ts,ReserveScreen.test.tsx}`.

**Interfaces:**
- Consumes: Task 18 parts, `useLotId()`, `listVehicles`, `VEHICLES_QUERY_KEY`, Task 16 API, and the Task 2 rules.
- Produces:
  - `ReserveScreen({now?})`.
  - `useQuote(input)`, the same contract as web Task 9.
  - Behaviour is the same as web Task 9:
    - errors per design §5.6;
    - pending resume → `router.replace('/home/reserve/{id}/pay')`;
    - confirmed → "Ya tienes una reserva activa" with "Ver mi reserva" → `/reservations`;
    - `lot.not_found` → the `useLotId` refetch.
  - The vehicle choice is radio rows, ≥ 48 dp.

- [ ] **Step 1: Write the failing tests**

```ts
test('quotes 400 ms after a change and aborts the older request')
test('a stale quote answer never replaces a newer one')
test('the picker shows Santo Domingo hours on a UTC machine')
test('create writes the cache and opens step 2')                          // router.push('/home/reserve/<id>/pay')
test.each([...design 5.6 rows...])('%s shows its inline message')
test('blocked_no_shows replaces the form with the date')
test('pending_payment resumes step 2; confirmed shows Ya tienes una reserva activa; checked_in does not block')
test('no vehicles shows Agrega un vehículo para reservar')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/mobile -- src/features/reservations/reserve`
Expected: FAIL.

- [ ] **Step 3: Implement.** `ReserveScreen` sits in `ScreenScroll` with `header="stack"`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/mobile -- src/features/reservations && npm run typecheck -w apps/mobile`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src
git commit -m "feat(mobile): add reserve step 1 with steppers, live quote and pending resume"
```

---

## Task 20: Mobile pay, step 2 (slice M3, about 400 lines)

Design §4.2 row "Pay, step 2", §5.2–§5.4, §11, and the same decisions as Task 10.

**Files:**
- Create:
  - `apps/mobile/src/app/(tabs)/home/reserve/[id]/pay.tsx`;
  - `apps/mobile/src/features/reservations/pay/{PayScreen.tsx,CountdownCard.tsx,TestCardPanel.tsx,usePayFlow.ts,useCountdown.ts,PayScreen.test.tsx,usePayFlow.test.tsx}`;
  - `apps/mobile/src/components/ui/{Toast.tsx,Toast.test.tsx}`, `apps/mobile/src/store/toast.ts`.
- Modify: `apps/mobile/src/app/(tabs)/_layout.tsx` (mount `<Toast />`).

**Interfaces:**
- Consumes: Task 3, Task 2, Task 16 (`payReservation`, `getReservation`), `AccessibilityInfo.announceForAccessibility`.
- Produces:
  - **`useToastStore`** (zustand, `apps/mobile/src/store/toast.ts`): `{current: {id: string; message: string; action?: {label: string; href: string}} | null; show(t): void; dismiss(): void}`. Showing the same `id` again replaces the toast.
  - **`Toast()`** (`apps/mobile/src/components/ui/Toast.tsx`), mounted in `(tabs)/_layout.tsx`:
    - `brand-navy-deep`, 16 dp above the tab bar;
    - 8 s auto-hide and a 48 dp action;
    - `announceForAccessibility` on show.
  - **`usePayFlow`:** the same signature as web Task 10. Pausing uses `AppState` (no timer while not `active`; one refetch on `active`) instead of `visibilitychange`.
    - `client.network` and `client.timeout` count as `no_answer`.
  - **`PayScreen({id})`:**
    - fields with `keyboardType="number-pad"`, `autoComplete` (`cc-number`, `cc-exp`, `cc-csc`) and `textContentType` (`creditCardNumber`, …);
    - the countdown card sits at the top of the scroll content, not overlaid;
    - `CountdownCard` has no `accessibilityLiveRegion`, and its `accessibilityLabel` holds the full sentence;
    - announcements at the thresholds;
    - result banners use `accessibilityRole="alert"` and announce;
    - on `confirmed`: invalidate, `useToastStore.getState().show({id: 'confirmed', message: t('toast.confirmed')})`, then `router.replace('/reservations')`.

- [ ] **Step 1: Write the failing tests**

```ts
// usePayFlow.test.tsx (fake http.request + fake timers + injected now/newKey)
test('a network failure, then Reintentar, sends the same key')
test('a 402 keeps the countdown and the next press sends a new key')
test('a card change after a network failure sends a new key')
test('a 202 polls after Retry-After and stops on confirmed')
test('polling stops at payment_due_at with still_processing')
test('polling pauses in the background and settles on foreground after the due time') // AppState 'background' -> no GET; advance past due; 'active' -> one GET
test('not_submitted after a 202 asks to retry with a new key')
// PayScreen.test.tsx
test('double press sends one request')
test('countdown at zero: pending shows still processing, otherwise expired with Reservar de nuevo')
test('announces at start, 5 min, 1 min and 0, and the card is not a live region')
test('tapping a test card fills number, 12/30 and 123')
test('the card number is absent from the query and mutation caches after the attempt')
test('the card number never reaches console')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/mobile -- src/features/reservations/pay`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/mobile -- src/features/reservations && npm run typecheck -w apps/mobile`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src
git commit -m "feat(mobile): add the pay step with countdown, idempotent retries and 202 polling"
```

---

## Task 21: Mobile Mis reservas, QR and brightness (slice M4 part 1, about 380 lines)

Design §4.2 rows "Mis reservas" and "Detail", §6.1, §6.4, M3C-3, M3C-21, M3C-29, M3C-31, M3C-40, M3C-44; §14 row `expo-brightness`.

**Files:**
- Create:
  - `apps/mobile/src/features/reservations/qr/{QrTile.tsx,QrBlock.tsx,useBrightness.ts,qr.test.tsx}`;
  - `apps/mobile/src/features/reservations/{useActiveReservations.ts,ReservationDetailScreen.tsx,MyReservations.test.tsx}`;
  - `apps/mobile/src/app/(tabs)/reservations/[id]/index.tsx`.
- Modify: `apps/mobile/src/features/reservations/MyReservationsScreen.tsx`.

**Interfaces:**
- Consumes: `qrPhase`, `orderActive`, `useLiveLot`, `useLotId`, `useProactiveQrSave`, `savedQr`, and the Task 18 parts.
- Produces:
  - **`QrTile({token, size})`:** `react-native-qrcode-svg` with `ecl="M"` and `quietZone` of 4 modules on white; `accessible` with label `qr.label`.
    - Size is `min(windowWidth − 2 × SCREEN_GUTTER − card padding, 280)`.
  - **`QrBlock({reservation | record, now})`:** the phases per design §6.1.
  - **`useBrightness(active: boolean): void`:**
    - while `active` and focused, it stores `getBrightnessAsync()` and sets 1;
    - it restores on blur, on `AppState` background and on unmount;
    - it never uses system brightness.
    If design §14's Android check fails, it is a no-op on Android.
  - **`useActiveReservations({lotId})`:** the web Task 11 refetch rules. The focus trigger is `useFocusEffect` plus the root `focusManager`.
  - **`MyReservationsScreen`:**
    - active blocks first (`checked_in` first) with QR, status, arrival, window, plate and fee;
    - past list as infinite cards with "Cargar más", each a focusable group;
    - calls `useProactiveQrSave(list)`.
  - **`ReservationDetailScreen({id})`.**

- [ ] **Step 1: Write the failing tests**

```ts
test.each(['before', 'open', 'inside', 'closed'])('QrBlock shows the %s phase')   // before: opacity 0.2 + lock + 'Abre a las 10:45 a. m.'
test('brightness rises in open and inside and is untouched in before')           // jest.mock('expo-brightness')
test('brightness is restored on blur and on background')
test('the QR fits the inner width at 360 dp')                                     // size <= 360 - 32 - padding
test('a checked_in reservation and a later one each get a block, checked_in first')
test('history renders each status and loads more')
test('refetches at starts_at and ends_at and on an availability change at most every 10 s')
test('the token never reaches console')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/mobile -- src/features/reservations/qr src/features/reservations/MyReservations`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/mobile && npm run typecheck -w apps/mobile && npm run check:layout`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src
git commit -m "feat(mobile): add mis reservas with qr phases, brightness and history"
```

---

## Task 22: Mobile offline QR — offline Mis reservas, saved-QR route, restore-failed link (slice M4 part 2, about 300 lines, sensitive)

Design §6.3, M3C-1, M3C-28; plan decision 4; §14 row "root redirect". **Sensitive:** needs the security checklist and a risk review.

**Files:**
- Create:
  - `apps/mobile/src/features/reservations/{OfflineReservations.tsx,SavedQrScreen.tsx,useOfflineProbe.ts,offline.test.tsx}`;
  - `apps/mobile/src/app/saved-qr.tsx`.
- Modify:
  - `apps/mobile/src/app/_layout.tsx`: `<Stack.Screen name="saved-qr" />` outside every `Stack.Protected`;
  - `apps/mobile/src/features/session/RestoreFailedScreen.tsx`, `RestoreFailedScreen.test.tsx`;
  - `apps/mobile/src/features/reservations/MyReservationsScreen.tsx`;
  - `docs/architecture.md` §13 (saved QR in secure store).

**Interfaces:**
- Consumes: `useConnectivity`, `savedQr.read`, `QrBlock`, `listReservations`.
- Produces:
  - **`useOfflineProbe(): void`:** while `offline` and the app is `active`, it calls `listReservations('active', {limit: 1})` every 15 s. Any success flips to `online`, and the hook then invalidates `['reservations']`.
  - **`OfflineReservations({userId, now})`:**
    - with records: the banner "Sin conexión · QR guardado", each record's `QrBlock` and its summary (arrival, window, plate, status as last seen);
    - no history, change vehicle, cancel or "Reservar";
    - with no records: "Sin conexión" and "Reintentar".
  - **`SavedQrScreen()`:**
    - reads the stored payload with the last signed-in `user_id`;
    - on a cold start, `user_id` comes from the payload, because there is no session yet. Reading with `userId = payload.user_id` is allowed only on this screen, which shows nothing else;
    - with no record, `router.back()`.
  - **`RestoreFailedScreen`:** shows "Ver mi QR guardado" → `/saved-qr` only when a record exists.

- [ ] **Step 1: Write the failing tests**

```ts
test('offline Mis reservas shows the saved QR and hides history and actions')     // connectivity offline; record present
test('offline with no record shows Sin conexión and Reintentar')
test('the probe runs every 15 s while offline and restores online')              // fake timers; 2nd probe succeeds -> online, invalidate
test('RestoreFailedScreen shows Ver mi QR guardado only with a record')
test('SavedQrScreen renders the QR from the record and goes back without one')
test('saved-qr is reachable while the auth status is restoreFailed')             // render the root layout with status restoreFailed, router.push('/saved-qr') -> SavedQrScreen visible
test('the token never reaches console')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/mobile -- src/features/reservations/offline src/features/session/RestoreFailed`
Expected: FAIL.

- [ ] **Step 3: Implement.** If the routing test cannot pass with the root screen, use the design §14 fallback: render `SavedQrScreen` inside `RestoreFailedScreen` behind a local toggle, and record that in the commit body.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/mobile && npm run typecheck -w apps/mobile`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src docs/architecture.md
git commit -m "feat(mobile): show the saved qr offline and from the restore failed screen"
```

---

## Task 23: Mobile cancel and change vehicle (slice M5 part 1, about 280 lines)

Design §5.5, M3C-23, M3C-24.

**Files:**
- Create:
  - `apps/mobile/src/features/reservations/{cancel.ts,ChangeVehicleScreen.tsx,cancel-vehicle.test.tsx}`;
  - `apps/mobile/src/app/(tabs)/reservations/[id]/vehicle.tsx`.
- Modify: `apps/mobile/src/features/reservations/MyReservationsScreen.tsx` (the cancel button and "Cambiar vehículo").

**Interfaces:**
- Consumes: `cancelOutcome`, `canChangeVehicle`, `cancelReservation`, `changeVehicle`, `listVehicles`, `savedQr`.
- Produces:
  - **`confirmCancel(reservation, now, t): Promise<boolean>`** wraps `Alert.alert`, with the title from the `cancelOutcome` label and the buttons "Volver" / `cancel.confirm`.
  - **The cancel flow** has the same labels, result banner and errors as web Task 13. After success, the terminal status is synced to `savedQr`.
  - **`ChangeVehicleScreen({id})`:** radio rows. On success it updates the saved record's `plate_display` (design §5.5) and goes back. `vehicle_change_closed` goes back with the banner.

- [ ] **Step 1: Write the failing tests**

```ts
test('the cancel label offers a refund before arrival and none at arrival')
test('cancel asks through Alert and calls the API only on confirm')    // jest.spyOn(Alert,'alert'); press the confirm button handler
test('the result banner follows the server refund, not the label')
test('cancel removes the saved QR')
test('change vehicle saves, updates the saved plate and returns')
test('vehicle_change_closed returns with the banner')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/mobile -- src/features/reservations/cancel-vehicle`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/mobile -- src/features/reservations && npm run typecheck -w apps/mobile`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src
git commit -m "feat(mobile): add reservation cancel with alert confirmation and the change vehicle screen"
```

---

## Task 24: Mobile receipts under Perfil (slice M5 part 2, about 220 lines)

Design §4.2 row "Receipts", M3C-25.

**Files:**
- Create:
  - `apps/mobile/src/features/payments/{ReceiptsScreen.tsx,ReceiptsScreen.test.tsx}`;
  - `apps/mobile/src/app/(tabs)/profile/receipts.tsx`.
- Modify: `apps/mobile/src/features/profile/ProfileScreen.tsx` (a "Recibos" row → `/profile/receipts`), `apps/mobile/src/app/(tabs)/profile/_layout.tsx`.

**Interfaces:**
- Consumes: `listPayments`, `paymentKeys`, and the formatters.
- Produces: `ReceiptsScreen()`, with the same rows as web Task 14, as cards.

- [ ] **Step 1: Write the failing tests**

```ts
test('lists receipts with method, status, receipt number and refund')
test('a failed attempt has no receipt number')
test('empty and error states')
test('Cargar más fetches the next cursor')
test('Perfil links to Recibos')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/mobile -- src/features/payments src/features/profile`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -w apps/mobile -- src/features && npm run typecheck -w apps/mobile`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src
git commit -m "feat(mobile): add the receipts screen under profile"
```

---

## Task 25: Mobile Inicio — active card, toast, upcoming line, fee, and layout for every new screen (slice M6, about 380 lines)

Design §4.2 row "Inicio card", §6.5, §12.1 row "Mobile, layout", M3C-22, M3C-26, M3C-40, M3C-46, G9.

**Files:**
- Create:
  - `apps/mobile/src/features/reservations/{ActiveReservationCard.tsx,useWindowToast.ts,home.test.tsx}`;
  - `apps/mobile/src/features/reservations/reservations.layout.test.tsx`.
- Modify:
  - `apps/mobile/src/features/lot/LotHomeScreen.tsx` (card under the count card);
  - `apps/mobile/src/app/(tabs)/_layout.tsx` (mount `useWindowToast`, `useForegroundQrSave` and `useOfflineProbe`. `<Toast />` is already mounted by Task 20);
  - `apps/mobile/src/features/lot/components/{CountCard,RatesList}.tsx` and their tests (upcoming line, reservation fee).

**Interfaces:**
- Consumes: `useActiveReservations`, `useCountdown`, `qrPhase`, the `layout.tsx` helpers.
- Produces:
  - **`ActiveReservationCard({lotId})`:** the same states as web Task 15. The checked-in state shows "Próxima reserva: {date}" when a later reservation exists.
  - **`useWindowToast(active, now?)`:** the same rule as web, including the 403 disable.

- [ ] **Step 1: Write the failing tests**

```ts
test.each(['none', 'pending', 'before', 'open', 'checked_in + later'])('Inicio card %s')
test('an admin 403 hides the card and the toast')
test('window toast fires at starts_at once per reservation per session and announces')
test('CountCard shows the upcoming line; RatesList shows the reservation fee')
// reservations.layout.test.tsx — for each of: MyReservationsScreen (active, offline), ReserveScreen, PayScreen,
// ReservationDetailScreen, ChangeVehicleScreen, ReceiptsScreen, SavedQrScreen, LotHomeScreen with the card:
test.each(SCREENS)('%s keeps the gutter and safe areas at 360x640 and 430x932', async (name, ui) => {
  for (const size of ['small', 'large'] as const) {
    await renderAtSize(ui, size);
    expect(scrollPadding().left).toBe(SCREEN_GUTTER);
    expect(scrollPadding().right).toBe(SCREEN_GUTTER);
    expect(countHorizontalScrolls()).toBe(0);
  }
});
test('four tabs fit 360 dp at 48 dp or more each')       // 360 / 4 >= 48 from tabBarStyle
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w apps/mobile -- src/features/reservations/home src/features/reservations/reservations.layout src/features/lot`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the mobile checks**

Run: `npm test -w apps/mobile && npm run typecheck -w apps/mobile && npm run lint -w apps/mobile && npm run check:layout && npm run check:i18n && (cd apps/mobile && npx expo install --check)`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/mobile/src
git commit -m "feat(mobile): add the inicio reservation card, window toast, upcoming line and layout checks"
```

---

## Task 26: Console — reservation scenarios and the QR credential (slice S1, about 200 lines)

Design §4.4, M3C-33, M3C-42; closes M2B-34. The spec gap is noted below.

**Files:**
- Modify:
  - `packages/contracts/src/m2/simulator.ts`;
  - `packages/contracts/src/m2/schemas.test.ts`: flip "startScenarioSchema offers only console scenarios" so it uses a non-scenario such as `'rush_hour'` as the rejected value; `reservation_arrivals` and `no_show` are now accepted;
  - `apps/web/src/features/simulator/{StartForm,InjectForm}.tsx`, `apps/web/src/features/simulator/actions.test.tsx`;
  - `apps/web/src/i18n/messages/{es-DO,en}.json` (`simulator.scenario.reservation_arrivals`, `simulator.scenario.no_show`, `simulator.scenario.noShowHint`, `simulator.inject.reservationQr`, `simulator.inject.qr`). `simulator.inject.credential` is already a leaf (the legend), so design §10's `inject.credential.reservation_qr` would clash; follow the existing option-key pattern (`inject.employeeCard`).

**Interfaces:**
- Consumes: `QR_TOKEN_PATTERN`.
- Produces:
  - `CONSOLE_SCENARIOS` adds `'reservation_arrivals', 'no_show'`.
  - `injectCarSchema`:
    - `credential` accepts `'reservation_qr'`;
    - `qr` is required for it (`required`) and must match `QR_TOKEN_PATTERN` (`pattern`);
    - the output type is `{credential: 'ticket' | 'employee_card' | 'reservation_qr'; card?: string; qr?: string; hold: boolean; dwell_minutes?: number}`, and still `toExtend<Schemas['InjectCarRequest']>`.
  - `InjectForm`: a monospace "Código QR" field with `autocomplete="off"`, cleared after the request.

Spec gap: design §8 says the inject schema "already accepts `reservation_qr`". Only the OpenAPI type does; the zod `injectCarSchema` does not. This task adds it.

- [ ] **Step 1: Write the failing tests**

```ts
test('startScenarioSchema accepts reservation_arrivals and no_show')
test('injectCarSchema requires an 86-character qr for reservation_qr')  // missing -> ['qr','required']; 85 chars -> ['qr','pattern']
test('the scenario picker lists Llegadas con reserva and Reservas sin llegada with the 25-minute hint')
test('the QR field is required, monospace, autocomplete off, and cleared after send')
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w packages/contracts -- src/m2 && npm test -w apps/web -- src/features/simulator`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run**

Run: `npm test -w packages/contracts && npm run typecheck -w packages/contracts && npm test -w apps/web -- src/features/simulator && npm run check:i18n`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/m2 apps/web/src
git commit -m "feat(web): add reservation scenarios and the qr credential to the simulator console"
```

---

## Task 27: Docs sync, status update and the full CI-equivalent run (slice D1, about 200 lines)

Design §13 "Docs to update", §12.3, §15.

**Files:**
- Create: `docs/m3-demo-script.md`, written from design §12.3 in full: the eight steps, the expected results, device checks (TalkBack, NVDA, 360 dp, font scale 1.3, 200 % zoom), and "written, not yet run".
- Modify: `docs/spec.md`:
  - §6: mobile tabs Inicio · Mis reservas · Vehículos · Perfil; Reserve as a stack from Inicio; receipts under Perfil (M3C-43, I6);
  - §8 M3: the UI part of the decline and timeout criterion is ticked only after the demo runs. Until then, add "clients done; demo pending";
  - §10.2: a new item "M3 client calls accepted (M3C-7 to M3C-40, M3C-44 to M3C-47)", plus the seven plan decisions of this plan.
- Modify: `docs/architecture.md`, only if Tasks 7, 18 and 22 left a gap.
- Modify: `CLAUDE.md`:
  - "Where we are": M3 Track B done on `feat/m3-clients`, not merged;
  - "M3 leftovers": the remaining human items (demo run, device checklist, contract-change approval) and the `qrcode` major pin.
- Modify: `docs/superpowers/specs/2026-11-20-m3-clients-reservations-payments-design.md` §15: set each row's Status to the landed slice.

- [ ] **Step 1: Write the docs** listed above.

- [ ] **Step 2: Run every CI-equivalent check (CLAUDE.md "Checks")**

```bash
npm run check:react && npm run check:i18n && npm run check:layout && npm run check:tokens && npm run test:scripts
npm run typecheck -w packages/contracts && npm run typecheck -w apps/web && npm run typecheck -w apps/mobile
npm run lint -w apps/web && npm run lint -w apps/mobile
npm test -w packages/contracts && npm test -w apps/web && npm test -w apps/mobile
npm run build -w apps/web
(cd apps/mobile && npx expo install --check)
npm audit --omit=dev --audit-level=high
```

Expected: every command exits 0. `expo install --check` prints "Dependencies are up to date", and `npm audit` reports no high or critical issue. Go checks are not needed, because `apps/server` is unchanged: `git diff main --stat -- apps/server` is empty.

- [ ] **Step 3: Confirm the slice scope**

Run: `git status --porcelain`
Expected: only the docs above.

- [ ] **Step 4: Commit**

```bash
git add docs CLAUDE.md
git commit -m "docs: add m3 demo script and record the m3 client decisions"
```

---

## Task dependencies

| Task | Design slice | Depends on |
|---|---|---|
| 0 CI fix | X0 | — |
| 1 schemas | C1 | 0 |
| 2 rules | C2 | 1 |
| 3 pay flow | C2 | 2 |
| 4 copy 1 | W2 (copy) | 1 |
| 5 copy 2 | W2 (copy) | 4 |
| 6 apiFetch, API | W1 | 1 |
| 7 BFF | W1 | 6 |
| 8 web shell | W2 | 5 |
| 9 web step 1 | W3 | 2, 7, 8 |
| 10 web pay | W4 | 3, 9 |
| 11 web QR panel | W5 | 7, 8 |
| 12 web Mis reservas | W5 | 10, 11 |
| 13 web cancel, vehicle | W6 | 12 |
| 14 web receipts | W6 | 7, 8 |
| 15 web home | W7 | 11, 10 |
| 16 mobile transport | M1 | 0, 1 |
| 17 saved QR | M1 | 16 |
| 18 tabs, picker parts | M2 | 5, 16 |
| 19 mobile step 1 | M2 | 2, 18 |
| 20 mobile pay | M3 | 3, 19 |
| 21 mobile Mis reservas | M4 | 17, 20 |
| 22 offline QR | M4 | 21 |
| 23 mobile cancel, vehicle | M5 | 21 |
| 24 mobile receipts | M5 | 18 |
| 25 Inicio, layout | M6 | 22, 23, 24 |
| 26 console | S1 | 1, 5 |
| 27 docs, CI | D1 | all |

## Self-review notes

- **Spec coverage:**

  | Design section | Tasks |
  |---|---|
  | §1.2 G1 reserve | 9, 19 |
  | §1.2 G2 pay paths | 3, 10, 20 |
  | §1.2 G3 QR phases | 2, 11, 21 |
  | §1.2 G4 offline QR | 17, 22 |
  | §1.2 G5 Mis reservas, vehicle, cancel | 12, 13, 21, 23 |
  | §1.2 G6 receipts | 14, 24 |
  | §1.2 G7 window toast | 15, 25 |
  | §1.2 G8 copy, secrecy | 4, 5, 10, 11, 17, 20, 22 |
  | §1.2 G9 layout | 18, 25 |
  | §1.4 anti-goals | 3 (keys), 10/20 (`202`, zero, card), 11/17 (token), 9/19 (resume), 13/23 (labels), 10/20 (announcer), 17 (terminal cleanup) |
  | §2.1 M3C-1 to M3C-6, M3C-41 to M3C-43 | 17, 22; 9, 10, 19, 20; 12, 21; 10, 20; all; 16; 0; 11; 18 |
  | §2.2 M3C-7 to M3C-13 | 3, 2, 10, 20, 6, 16 |
  | §2.2 M3C-14 to M3C-20 | 10, 20; 11, 17; 17; 9, 19; 2, 9, 19 |
  | §2.2 M3C-21 to M3C-31 | 11, 21; 15, 25; 13, 23; 14, 24; 15, 25; 8, 18; 16, 22; 21; 10, 20; 11, 21 |
  | §2.2 M3C-33 to M3C-40, M3C-44 to M3C-47 | 26; 1–3; 6, 16; 2, 8, 18; 4; all; 12, 21; 17; 3, 10, 20; 11, 15, 25; 2, 4, 10 |
  | §3.1 constraints | Global Constraints; 0, 6, 7, 16 |
  | §4.1–§4.4 screens | 8–15, 18–26 |
  | §5 reserve and pay | 2, 3, 9, 10, 13, 19, 20, 23 |
  | §6 QR, offline, live | 11, 15, 17, 21, 22, 25 |
  | §7 transport | 6, 7, 16 |
  | §8 contracts | 1, 2, 3, 26 |
  | §9 design system | 8, 10, 11, 18, 20, 21, 25 |
  | §10 i18n | 4, 5, 8, 11, 18, 26 |
  | §11 accessibility | 8–15, 18–25; each task's pass |
  | §12.1 automated tests | the owning tasks (table below) |
  | §12.3 demo | 27 |
  | §13 docs table | 0 (CLAUDE.md), 7, 18, 22 (architecture), 27 |
  | §14 builder checks | 0, 11, 16, 17, 21, 22, 15 (copy button) |
  | §15 spec changes | 27 |

- **Mandated tests → tasks:**

  | Required test | Web | Mobile | Shared |
  |---|---|---|---|
  | Idempotency-Key reused on a network retry | 10 | 20 | 3 |
  | New key per press and per card change | 10 | 20 | 3 |
  | `202` polling honouring `Retry-After`, clamped, stopping at `payment_due_at` | 10 | 20 | 2, 3 |
  | Countdown at zero, pending versus expired | 10 | 20 | 3 |
  | Saved QR save, load and every cleanup trigger | — | 17, 22, 23 | 1 |
  | Proactive save on Inicio load and on foreground | — | 17 | — |
  | Layout at 360×640 and 430×932 for every new screen | — | 25 | — |
  | i18n parity (shared namespaces, placeholders) | 4, 5 | 4, 5 | `test:scripts` in 4 |
  | Error code → copy for all 17 M3 codes | 4 | 4 | — |
  | Card number absent from caches and storage | 10 | 20 | — |
  | Token never in console | 11 | 17, 21, 22 | — |
  | Dev copy button absent in production | 11 | — | — |

- **Design §16 inconsistencies → tasks:**

  | # | Task |
  |---|---|
  | I1 timeout 10 min (both fixtures) | 1 |
  | I2 `MP-` receipt number | 1 |
  | I3 pending latest payment in `202` | 1 |
  | I4 polling stops at `payment_due_at` | 3, 10, 20 |
  | I5 always send `scope` | 6, 16 |
  | I6 four tabs and spec §6 | 18, 27 |
  | I7 "tú" and "parqueo" catalog, `blockedUntil` | 4 |
  | I8 `BOOKING_HORIZON_DAYS` | 2 |
  | I9 fixtures header without MSW | 1 |
  | I10 `npx expo install` then root `npm install` | Global Constraints, 16 |
  | I11 dev-only copy button | 11 |

- **Fixes made during review:**
  1. The `qr.copyDev` keys moved to `qrDev.*` (plan decision 2).
  2. The `reserve.noSpaceNow` leaf-and-object clash became `noSpaceNow.text` and `noSpaceNow.action`.
  3. `reservations.history` (leaf) and the table headers were split into `history` and `table.*`.
  4. Nav keys moved out of the copy tasks into the tasks that register them (8, 18).
  5. Two existing tests are updated in the tasks that change their subject:
     - "covers all 14 mutating routes" in Task 7;
     - "startScenarioSchema offers only console scenarios" in Task 26.
     `reply()` gains `replayed` in Task 16.
  6. The `injectCarSchema` gap became Task 26 work.
  7. The mobile toast moved into Task 20, the first task that uses it.
  8. The web window toast mounts through the client child `DriverReservationWatch`, because `AppShell` is a server component.
  9. The console credential key became `simulator.inject.reservationQr`, so no key is both a leaf and an object.
  10. The "tú" test no longer rejects valid impersonal copy such as "No se puede reservar".
- **Type consistency.** These names are used unchanged from their defining task onward:
  - From Task 1: `Reservation`, `ReservationStatus`, `FailureCode`, `SavedQrRecord`, `QR_TOKEN_PATTERN`.
  - From Task 2: `ceil5`, `dayChips`, `arrivalOptions`, `lotInstant`, `toArrivalIso`, `secondsLeft`, `formatCountdown`, `crossedThreshold`, `pollDelayMs`, `qrPhase`, `cancelOutcome`, `canChangeVehicle`, `orderActive`, `newIdempotencyKey`, `payFormSchema`, `TEST_CARDS`.
  - From Task 3: `PayFlow`, `PayEvent`, `payReducer`, `initialPayFlow`, `canSubmit`, `isPolling`.
  - From Tasks 6 and 16: `reservationKeys`, `paymentKeys`, `PayAnswer`, `payReservation`, `PAY_TIMEOUT_MS`.
  - From Task 11 (web) and 21 (mobile): `useActiveReservations`.
  - From Task 16: `connectivity`, `useConnectivity`.
  - From Task 17: `savedQr`, `useProactiveQrSave`, `useForegroundQrSave`.
  - From Task 20: `useToastStore`, mobile `Toast`.
- **Review Focus.** Each item has its test in the owning task: 1 → Tasks 2, 9, 19; 2 → Tasks 10, 20; 3 → Tasks 2, 10; 4 → Task 17; 5 → Tasks 9, 19.
- **Proportion.** The plan is about 2,140 lines against the design's 626 (about 3.4×). By words it is about 15.8k against 11.4k (about 1.4×). The extra lines come from one-item-per-line formatting and the 28 task skeletons. There are no function bodies: only signatures, values from the design, and test names with their assertions. The one exception is the pay-flow rule list, which the design spreads over three tables.
- **Step scan.** No TBD or "handle edge cases" remains. Every code step names its file and signature, and every run step names its command and expected result.
