# M3 Track B — Web and Mobile Clients: Reservations, Payments, QR, Receipts: Design

**Status:** draft for review · **Date:** 2026-11-20 · **Milestone:** M3 · **Track:** B (`apps/web`, `apps/mobile`, `packages/contracts`) · **Visual reference:** [`2026-11-20-m3-clients-mockup.html`](./2026-11-20-m3-clients-mockup.html). It extends the approved M2 mockup [`2026-11-15-m2-clients-mockup.html`](./2026-11-15-m2-clients-mockup.html) and reuses its tokens and shell unchanged (M2B-46 to M2B-52).

This document designs the client side of M3: reserving a space (arrival, vehicle, fee), paying the fee with a card on the simulated gateway (including the `402` decline and `202` processing paths), the reservation QR (offline on mobile), the "Mis reservas" screen with history, vehicle change, cancellation with or without refund, receipts, the active-reservation card on the home screens, and the "your window is open" toast. The backend is merged and frozen (M3 backend design, merge `43384e8`).

**The four decisions that shape everything else:**

1. **Reserving is two steps.** Step 1 quotes and creates a `pending_payment` reservation. Step 2 pays it under a visible countdown from `payment_due_at`. A decline or a `202` keeps the driver on step 2 (§4, §5).
2. **A pay attempt is one `Idempotency-Key`.** A new key per press of "Pagar" or per card change; the same key only for a network retry of the same attempt; after a `202` the client polls and never posts again (§5.3).
3. **The mobile QR works offline.** Once loaded, the token and a short summary live in `expo-secure-store`, and the QR is drawn on the device. Offline, only the QR works (§6).
4. **Web and mobile transports gain three missing capabilities:** a request header (`Idempotency-Key`), query strings through the BFF (`scope`, `limit`, `cursor`), and response headers on success (`Retry-After`, `Idempotent-Replayed`). They are added as typed allow-lists, not as a generic pass-through (§7).

> **How to read this.** §1–§3 explain why, and what is fixed. §4 lists the screens and their states. §5–§7 cover the mechanics: reserve and pay, the QR and offline mode, and transport. §8–§11 cover shared code, design, i18n and accessibility. §12–§14 cover testing, build order and the builder's checks. §15 lists changes against the spec, §16 inconsistencies, §17 risks and §18 open questions (none open). Decisions are numbered **M3C-n**. The backend uses M3B-n, and in M2 "B" meant the clients track. In M3 the backend took "B", so the clients use "C". User decisions are M3C-1 to M3C-6 and M3C-41 to M3C-43 (binding, §2.1). The rest are **(our call)** with a one-line reason (§2.2). M1 (CC-n) and M2 (M2B-n) client calls still apply unless an M3C decision says otherwise.
>
> **Sources:** `docs/spec.md` (§3.3 FR-AVAIL-6, §3.4 FR-RES, §3.5 FR-PAY, §3.10 FR-I18N, FR-NOTIF-3, §5.3, §6, §8 M3), the M3 backend design (§7 endpoints and error codes, §9 pay semantics, §11.2 QR codec, M3B-19, M3B-46, M3B-50), `apps/server/api/openapi.yaml` (M3 paths), `packages/contracts` (including `src/fixtures/m3.ts`), the M1 and M2 client designs, `CLAUDE.md`, and the current client code (`apps/web/src/lib/api/client.ts`, `apps/web/src/lib/bff/*`, `apps/web/src/components/shell/nav-items.ts`, `apps/mobile/src/services/{httpClient,session,tokenStorage}.ts`, `apps/mobile/src/features/session/tabs.ts`).

---

## 1. Intent

### 1.1 Why

The backend can quote, reserve, charge, refund and admit a car by QR, but no driver can do any of it. The M3 demo is "reserve on mobile → pay → show QR → the simulator presents it → the barrier opens → the stay is billed at exit". Spec §8 M3 marks "decline (`402`) and timeout (`202`) visible in the UI" as *clients track, pending*. M3 also sets the money-handling pattern that M4 (admin refunds) and Phase 2 (a real gateway with tokenization) will build on.

### 1.2 Goals

| # | Goal | Verified by |
|---|---|---|
| G1 | A verified driver reserves on web and mobile: picks an arrival from now to 7 days ahead in 5-minute steps, picks a vehicle, sees the fee and window, and continues to payment (FR-RES-1) | Screen tests, demo |
| G2 | Paying succeeds, declines (`402`, retry allowed, countdown keeps running) or goes to processing (`202`, polled, then confirmed). The same attempt is never charged twice from the client side (FR-PAY-2, FR-PAY-4, M3B-3) | Pay tests with fake timers (§12) |
| G3 | The confirmed driver sees the QR, faded before the window, full and bright inside it, and still shown after check-in for the pay station and the exit (FR-RES-7, M3B-21, the `ReservationQr` contract) | QR phase tests |
| G4 | On mobile the QR shows with no network, including after a cold start with no signal (FR-RES-7 "available offline once loaded") | Saved-QR tests, device check |
| G5 | Drivers see active and past reservations with status, fee, refund status and stay summary; they can change the vehicle before arrival and cancel with a clear refund or no-refund label (FR-RES-11, FR-RES-12, FR-RES-16) | Screen tests |
| G6 | Drivers see receipts: amount, date, method, status, refund (FR-PAY-8) | Screen tests |
| G7 | "Tu ventana está abierta" appears in-app while the app is open (FR-NOTIF-3) | Fake-timer test |
| G8 | Every new string exists in es-DO and en, every error code maps to a translated message, no card data or QR token is stored outside the places named here or logged | `check:i18n`, secrecy tests (§12.1) |
| G9 | Every new mobile screen keeps the 16 dp gutter and no horizontal overflow at 360 dp (M2B-52) | Layout tests, `check:layout`, device check |

### 1.3 Non-goals (M3)

- Lot closure screens (FR-RES-15), admin refund or cancel views, the reconciliation views: M4.
- Push notifications (Phase 2). Email content is backend work and already merged.
- A full offline cache (persisted TanStack Query), `netinfo`, background sync. Offline mobile shows only the saved QR (M3C-1).
- Offline mode on web (M3C-3).
- Real card tokenization (Phase 2 contract change, M3B-6).
- Playwright and device e2e (M5).

### 1.4 Anti-goals (failure even if it "works")

| Anti-goal | Guard |
|---|---|
| A double tap or a network retry charges twice | One key per attempt, reused on retry; "Pagar" disabled while a request is in flight or a payment is `pending` (M3C-7) |
| A `202` is treated as a failure and the driver pays again with a new key | `202` moves to the processing state; polling only; no re-post (M3C-4, M3C-9) |
| The card number sits in memory, a cache, a URL, a log or storage after the attempt | Card fields live only in the form; never in query keys, mutation variables, logs, the URL or any store (M3C-12) |
| The QR token leaks to logs, analytics, the URL, AsyncStorage or the web's browser storage | Token only in the query cache (web, `gcTime: 0`) and `expo-secure-store` (mobile); never in a URL or log (M3C-15) |
| The countdown reads 0:00 and the screen says "expired" while the payment is still processing | A `pending` payment shows "Seguimos procesando tu pago", never "expired" (M3C-10) |
| An abandoned step 2 leaves the driver stuck with `reservation.active_exists` | Reserve entry resumes the pending reservation on step 2 (M3C-17) |
| The cancel button promises a refund the server does not give | The label comes from the device clock against `arrival_at`; the result screen shows the server's `refund` field, not the label (M3C-24) |
| A screen reader hears the countdown every second | The countdown is not a live region; one announcer speaks at set thresholds only (M3C-30) |
| The offline QR keeps showing a cancelled or finished reservation | The saved copy is deleted when the client sees a terminal status, on logout, and after its entry window when it was never checked in (M3C-16) |
| Hardcoded strings or color-only status | Keys in both locales; every status pill has an icon and text (§9, §11) |

---

## 2. Decisions

Columns: **By** is `user` for decisions made by the user on 2026-11-20, `ours` for the rest. **Cost if wrong** is what a reversal would cost later.

### 2.1 Made by the user (2026-11-20, binding)

| # | By | Decision | Why | Cost if wrong | § |
|---|---|---|---|---|---|
| M3C-1 | user | **Offline QR on mobile, option A.** Once loaded, the QR token and a short summary of the active reservation (arrival, window, plate, status) are kept in `expo-secure-store`, and the QR is drawn on the device. Offline, only the QR screen works ("Sin conexión · QR guardado"); everything else shows an offline state. No persisted query cache | FR-RES-7: "The QR is available offline once loaded". A parking garage often has no signal at the barrier | Low. A full offline cache later would replace the store module, not the screen | §6 |
| M3C-2 | user | **Reserve flow in two steps.** Step 1: arrival, vehicle and fee (quote); "Continuar al pago" creates the reservation (`pending_payment`). Step 2: the pay screen with a visible countdown from `payment_due_at` ("Espacio apartado · m:ss"), card fields, "Pagar" and "Cancelar reserva". A `402` decline or a `202` keeps the driver on step 2 with the countdown running. Web mirrors it | The fee and any blocker show before the hold starts; the hold makes the countdown honest | Medium. A one-step flow would merge two screens and their tests | §4, §5 |
| M3C-3 | user | **Mis reservas** shows the active reservation with its QR on top and history below. States: before the window, the QR is faded with "abre a las HH:MM"; in the window, the full QR, screen brightness up, "Muéstralo en la barrera de entrada"; offline, the saved QR and summary, with history and actions hidden. Change vehicle and Cancel buttons; the cancel label states refund or no refund relative to the arrival time. **Web:** the same content on one page, the QR in a side panel next to a history table; no offline mode on web | One place to find the QR; the driver sees what the barrier will do | Low | §4 |
| M3C-4 | user | **After a `202`** the app polls `GET /v1/reservations/{id}`, honouring `Retry-After` (about 2 s), and stops at `payment_due_at`. Elsewhere the active reservation is refetched when the lot SSE reports a change. The "Tu ventana está abierta" in-app toast (FR-NOTIF-3) is driven by the device clock against the window start. No new backend endpoint | Uses only the frozen contract; the SSE stream is already open on the screens that matter | Low. See §16 I4 for the late-confirm case | §5.4, §6.5 |
| M3C-5 | user | **One branch `feat/m3-clients`** (web and mobile), subagent-driven task by task as in M2. Shared contracts, zod schemas and fixtures come first | Same rhythm as M2; both clients build on one definition | Low | §13 |
| M3C-6 | user | **New mobile dependencies only:** `react-native-qrcode-svg`, `react-native-svg`, `expo-brightness`, versions chosen by `npx expo install` | QR drawing needs SVG; brightness is part of M3C-3 | Low. Each is a well-known Expo-compatible package | §6, §14 |
| M3C-41 | user | **CI fix is in scope and is the first slice (X0).** Bump `expo` to ~58.0.26, `expo-router` to ~58.0.32 and `jest-expo` to ~58.0.15 as `npx expo install --check` asks; then re-run `npm audit --omit=dev --audit-level=high` and resolve GHSA-fc5q-39xc-vjpf (picomatch ReDoS through the jest chain) **without** `--force` downgrades, using an `overrides` entry in the root `package.json` for the patched transitive `picomatch` (or an upstream version that already carries it). The three new mobile packages (M3C-6) install on top of that. The PR must be green on CI | The branch must merge green; the two failures are pre-existing and would otherwise block the M3 PR | Low. An override is one line and is removed when upstream catches up | §3.1, §13, §14 |
| M3C-42 | user | **Dev-only "Copiar código QR" button on web** for the console demo (M3B-46, one device). It renders in the web QR side panel only when `NEXT_PUBLIC_DEV_QR_COPY=true`; the default is `false`, and the component also requires `process.env.NODE_ENV !== 'production'`, so a production build never renders it whatever the flag says. It copies the token with `navigator.clipboard.writeText` and shows "Código copiado" for 3 s. Mobile has no copy button. **Reverses M3C-32** | The demo presents the driver's own QR from the console on the same machine; the double gate keeps a long-lived secret off production clipboards | Low. Removing the button is one component | §4.1, §4.4, §6.1 |
| M3C-43 | user | **Four mobile tabs confirmed: Inicio · Mis reservas · Vehículos · Perfil.** Reserve (steps 1 and 2) opens as a stack screen from Inicio; "Reservar" on Mis reservas navigates to that Inicio stack. Spec §6's tab list is updated (§15) | Reserving starts from the availability the driver is looking at | Low | §4.2, §15 |

### 2.2 Our calls (review these)

| # | Decision | Why (one line) | Cost if wrong | § |
|---|---|---|---|---|
| M3C-7 | **Idempotency-Key lifecycle.** A new key is generated when "Pagar" is pressed with card fields that differ from the last attempt's, or after any final answer (`200`, `402`, `409`, `422`). The same key is reused only when the previous request got no answer (`client.network`, `client.timeout`, a BFF `502`) and the fields are unchanged. The key lives in component memory | Matches M3B-7: replays are safe, and a decline needs a new key | Low | §5.3 |
| M3C-8 | **Key format:** `crypto.randomUUID()` when present; otherwise `Date.now().toString(36)` + 16 base-36 characters from `Math.random`, in `newIdempotencyKey(random?)` in contracts. Matches `^[A-Za-z0-9_-]{8,64}$` | Keys are scoped to one reservation and are not secrets, so uniqueness is enough; no `expo-crypto` (M3C-6) | Low | §8 |
| M3C-9 | **`202` polling:** first poll after `Retry-After` seconds (default 2, clamped to 1–10); each poll response's `Retry-After` is not available on `GET`, so later polls use the last value. Stop when `status ≠ pending_payment`, when `latest_payment.status ≠ pending`, or at `payment_due_at` (M3C-4). Polling pauses while the page or app is hidden and resumes on return | Follows `Retry-After` as decided; pausing saves battery | Low | §5.4 |
| M3C-10 | **Countdown at zero.** If `latest_payment` is `pending`, the screen shows "Seguimos procesando tu pago" with "Actualizar" and stays; otherwise it shows "Se acabó el tiempo para pagar" with "Reservar de nuevo" (step 1 prefilled). "Pagar" is disabled at zero either way | The expiry job skips reservations with a pending payment (M3B-10), and a late success can still confirm | Low | §5.2 |
| M3C-11 | **Pay timeout 15 s on both clients** (`PAY_TIMEOUT_MS`): the BFF entry for pay and the mobile request for pay; the browser's `apiFetch` call for pay waits 20 s so the BFF's own answer (`502` on its timeout) always arrives first. Everything else keeps its M1 timeout | The server charge deadline is 5 s plus transactions; at 5 s (BFF) or 3 s (mobile) the `202` path would surface as `502` or `client.timeout` | Low | §7 |
| M3C-12 | **Card data never leaves the form.** react-hook-form state only; the pay call is a plain function, not `useMutation` with the card as `variables` (its cache keeps them); the form resets on success and on unmount; no logging; `autocomplete="cc-number"`, `cc-exp`, `cc-csc` on web and `autoComplete` plus `textContentType` on mobile; the CVC is not masked | FR-PAY-9, spec §1.5; TanStack keeps mutation variables in memory and devtools | Low | §5.3 |
| M3C-13 | **Card input formatting.** The number is shown in groups of 4 (Amex 4-6-5), digits only on input, and sent without spaces. Expiry is one `MM/AA` field (`exp_year = 2000 + AA`). Client checks before sending: Luhn, 13–19 digits, expiry not before the current month in `America/Santo_Domingo`, CVC 3–4 digits. Server rules map through `validation.<rule>` (`luhn`, `card_expiry`, `number`) | Mirrors the server rules (M3B-6) so most mistakes never cost a request against the 10-per-10-min limit (M3B-38) | Low | §5.3 |
| M3C-14 | **Test cards are shown on the pay screen** in a "Pago simulado · tarjetas de prueba" panel with the three numbers and their outcomes; tapping one fills the number, expiry 12/30 and CVC 123 | M3B-11 asks for the hint; the demo needs all three paths | Low. Hiding it later is one flag | §4 |
| M3C-15 | **QR token handling.** Web: TanStack Query `['reservation', id, 'qr']` with `staleTime: Infinity`, `gcTime: 0`, never in a URL, never in browser storage. Mobile: the same query plus the saved copy (M3C-1). Neither client logs it. A `409 reservation.invalid_state` on `/qr` drops the cache and the saved copy | `Cache-Control: no-store` and "Secret. Never log or share it" in the contract | Low | §6 |
| M3C-16 | **Saved-QR lifecycle (mobile).** Up to two records (M3C-40) under `mypark.saved_qr.v1`: `{v: 1, user_id, records: [{reservation_id, token, entry_valid_from, entry_valid_until, arrival_at, plate_display, status, saved_at}]}`, keyed by `reservation_id`. A record is written after every successful `/qr` fetch and updated when its reservation changes (status, plate). Each record is deleted on its own when: a terminal status is seen (`completed`, `cancelled`, `expired_unpaid`, `expired_no_show`); logout, logout-all, account delete or session end (`signOutLocal`); the stored `user_id` differs from the signed-in user; it is `confirmed` and the device clock is 24 h past `entry_valid_until` | One small record fits secure-store limits; terminal and session events cover every way the QR stops being valid | Low | §6.2 |
| M3C-17 | **Resuming a pending reservation.** Opening Reserve while `['reservations', 'active']` holds a `pending_payment` reservation goes straight to its step 2; while it holds a `confirmed` one, step 1 is replaced by "Ya tienes una reserva activa" with "Ver mi reserva". A `checked_in` reservation does not block (FR-RES-3 counts only `pending_payment` and `confirmed`) | Prevents the `active_exists` dead end after an abandoned payment | Low | §4 |
| M3C-18 | **Arrival picker.** Times in 5-minute steps in `America/Santo_Domingo`; the earliest is `ceil5(now)`, the latest `now + 7 days`; the default is `ceil5(now + 30 min)`. Date: chips "Hoy", "Mañana", then weekday dates, wrapped (no horizontal scroll). Time: web uses two selects (hour, minutes 00–55); mobile uses hour and minute steppers (`accessibilityRole="adjustable"`). The 7-day horizon is a client constant `BOOKING_HORIZON_DAYS = 7`; the quote is authoritative and the screen always shows the arrival it returns | FR-RES-1; no policy endpoint exposes the horizon (§16 I8); no date-picker dependency | Low | §5.1 |
| M3C-19 | **Quote on change.** Step 1 quotes 400 ms after the arrival or vehicle changes (one request in flight; the older one is aborted). It shows the fee, the window ("Puedes entrar de 10:45 a. m. a 11:20 a. m."), "Tendrás {n} min para pagar" from `payment_timeout_min`, and any refusal inline. "Continuar al pago" is enabled only with a fresh successful quote | FR-RES-1 "sees the flat fee before confirming"; M3B-35 makes the quote run every create check | Low | §5.1 |
| M3C-20 | **Error → screen mapping** per §5.6. `capacity_reached` and `no_space_now` keep the driver on step 1 with a suggestion; `blocked_no_shows` replaces step 1 with a panel that shows `details.blocked_until`; `active_exists` follows M3C-17; `payment_expired` is the M3C-10 expired state | Each code has one predictable place | Low | §5.6 |
| M3C-21 | **Refetching the active reservation:** on focus or foreground; on an SSE `availability` frame whose `effective_holds` or `available` changed, throttled to once per 10 s; at `hold_window.starts_at` and `hold_window.ends_at` (device timers); and after any mutation. Mis reservas and the home card subscribe to the lot stream for this (M2B-20 ref-counting keeps one connection) | Check-in and gate cancels bump the version, but a no-show sends no NOTIFY (backend I10), so the timer at `ends_at` covers it | Low | §6.4 |
| M3C-22 | **Window toast (FR-NOTIF-3)** on web and mobile: "Tu ventana está abierta. Muestra tu QR en la entrada." with "Ver QR". It fires at `hold_window.starts_at` by the device clock, or on app open if inside the window and not yet shown in this app session. Shown once per reservation per session (in memory). Toasts are a small in-app component on each client (no dependency): web `role="status"`, mobile `announceForAccessibility` | Same experience on both clients; no new package | Low | §6.5 |
| M3C-23 | **Change vehicle** is a separate page and screen (`…/[id]/vehicle`) listing the driver's vehicles as radio rows; offered only while `confirmed` and the device clock is before `arrival_at`. A note says "Tu QR sigue siendo el mismo". `409 vehicle_change_closed` returns to Mis reservas with a banner | CC-22: forms are full pages, no modals | Low | §4 |
| M3C-24 | **Cancel labels and confirmation.** Before `arrival_at`: "Cancelar y recibir reembolso de RD$150.00". At or after it: "Cancelar sin reembolso" with "Ya pasó la hora de llegada". For `pending_payment`: "Cancelar reserva" with "No se ha cobrado nada". Confirmation is inline on web and a native `Alert` on mobile (CC-22). After the call, the result banner reads the server's answer (`refund.status`, `refund_reason`) | The label helps, the server decides | Low | §4 |
| M3C-25 | **Receipts** are their own page on web (`/receipts`, sidebar "Recibos") and a screen under Perfil on mobile ("Recibos"). A list, newest first, "Cargar más" with the keyset cursor (20 per page). Each row: concept, amount, date and time, method ("Visa ···· 4242", "Efectivo"), status pill, receipt number when present, and an embedded refund line. No detail screen; `GET /v1/payments/{id}` is not used in M3 | FR-PAY-8; the list item already holds every field | Low | §4 |
| M3C-26 | **Home active-reservation card** on the web home (signed-in driver) and mobile Inicio: pending (countdown and "Pagar"), confirmed before the window, window open ("Ver QR"), checked in ("Dentro desde 11:02 a. m."). With no active reservation: "Reserva tu espacio" with a "Reservar" button. With two active reservations, the `checked_in` one is shown (M3C-40). The upcoming-reservations line (FR-AVAIL-6, deferred by M2B-4) and the reservation fee in the rates list (M2B-25) are now shown | Spec §6 "Dashboard (availability + active reservation)"; the backend now fills `upcoming_reservations_2h` | Low | §4 |
| M3C-27 | **Navigation.** Web driver sidebar: Inicio · Mis reservas · Mi Vehículo · Recibos · Perfil · Cerrar sesión; `NavKey` gains `reservations` and `receipts`. Mobile tabs: **Inicio · Mis reservas · Vehículos · Perfil** (`TAB_ORDER` gains `reservations`); "Reservar" is a button on Inicio and Mis reservas, not a tab (confirmed by the user, M3C-43) | Four tabs fit 360 dp at ≥ 48 dp each; a separate Reserve tab would duplicate the button | Low. Adding a tab is one line | §4 |
| M3C-28 | **Offline detection without netinfo (mobile).** A connectivity store goes `offline` when a request fails with `client.network` or `client.timeout` and `online` on any successful response. While offline, a probe (`GET /v1/reservations?scope=active&limit=1`) runs every 15 s in the foreground. Cold start with no network still lands on `RestoreFailedScreen` (CC-17), which gains "Ver mi QR guardado" when a saved record exists | No new dependency; reuses the error codes the client already produces | Medium. A false "offline" after one slow request is possible; one success clears it | §6.3 |
| M3C-29 | **Brightness (mobile).** `expo-brightness` raises the current screen's brightness to 1 while the full QR is shown (in the window or checked in), and restores the previous value on blur, app background or unmount. Faded and offline-closed states do not change it. Only the activity or app brightness is used, never system brightness (no permission) | M3C-3; scanners read a bright screen better | Low | §6.1 |
| M3C-30 | **Countdown accessibility.** The visual `m:ss` updates each second and is not a live region (`aria-live="off"`, `role="timer"` on web; no `accessibilityLiveRegion` on mobile). One polite announcer speaks "Tienes 10 minutos para pagar" on arrival, then at 5 min, 1 min and 0. The full text is in the element's label ("Espacio apartado, quedan 7 minutos 42 segundos") for anyone who focuses it | WCAG 2.2.1 and 4.1.3 without per-second chatter | Low | §11 |
| M3C-31 | **QR rendering.** Mobile: `react-native-qrcode-svg`. Web: the `qrcode` package (`QRCode.create(token, {errorCorrectionLevel: 'M'})`) drawn as one SVG `<path>` by our `QrCode` component; no `dangerouslySetInnerHTML`. Both use level M and a 4-module quiet zone on a white tile. Size: `min(width − 2 × gutter − card padding, 280)` on mobile, 240 px on web | `qrcode` is the encoder `react-native-qrcode-svg` already uses, so both clients draw the same matrix; a component keeps the token out of HTML strings | Low. Swapping the web library is one component | §6.1 |
| M3C-32 | **Superseded by M3C-42 (user).** ~~No "copy code" on web or mobile. The M3B-46 demo copies the token from the reservation page; instead the console gains a "QR de reserva" inject option (M3C-33) and the operator pastes the text read from the QR with any QR reader app (the phone screen or the confirmation email in Mailpit); the demo script documents it.~~ | Replaced by the dev-only button | — | §4.4 |
| M3C-33 | **Console catches up with M3** (web, admin): the scenario picker offers `reservation_arrivals` and `no_show` (M2B-34 hid them); "Inyectar auto" gains the credential "QR de reserva" with a required `qr` field (86 characters, `^[A-Za-z0-9_-]{86}$`). The log already shows `credential_ref` | The M3 demo runs from the console | Low | §4.4 |
| M3C-34 | **Contracts gain an `m3/` folder** with strict zod schemas checked against `openapi.d.ts` (as CC-8, M2B-8), pure rules (`ceil5`, arrival options, countdown, QR phase, cancel outcome, poll delay), the saved-QR record schema, and fixtures parsed by their schemas. Fixture fixes in §16 | One definition for both clients; drift fails at compile time | Low | §8 |
| M3C-35 | **Query keys:** `['reservations', 'active']` (list `scope=active`, limit 5), `['reservations', 'past']` (infinite, 20), `['reservation', id]`, `['reservation', id, 'qr']`, `['quote', lotId, arrivalIso, vehicleId]` (staleTime 30 s), `['payments']` (infinite, 20). Mutations invalidate `['reservations']`, `['reservation', id]` and `['payments']` as relevant | Matches M2B-19 style; one place to invalidate | Low | §7.3 |
| M3C-36 | **Time display.** Times in `America/Santo_Domingo` with the active locale ("11:00 a. m."); dates as "lun 1 dic"; the window end is shown as "hasta las 11:20 a. m." from the exclusive `ends_at` | FR-I18N-4; one instant of difference does not matter to a driver (M3B-18) | Low | §10 |
| M3C-37 | **Copy register: "tú"** for all new M3 strings, matching the M1 and M2 UI copy. The `errors.reservation.*`, `errors.payment.*` and `errors.idempotency.*` messages are rewritten from "usted" to "tú" in both apps in C1, and use "parqueo" instead of "estacionamiento" | The UI copy already uses "tú"; mixed register on one screen reads as two products | Low. Copy only | §10 |
| M3C-38 | **Tests at the fetch boundary with typed fixtures, no MSW** (CC-14, M2B-41). Countdown, polling, timers and toasts use fake timers and an injected clock; mobile secure-store and brightness are module mocks | Same reasons as M1 and M2 | Low | §12 |
| M3C-40 | **Two active reservations can coexist.** A `checked_in` reservation does not block a new create (FR-RES-3), so `scope=active` can return a `checked_in` one (today, in the lot) and a `pending_payment` or `confirmed` one (later). Clients order the active set `checked_in` first. Mis reservas shows the `checked_in` reservation and its QR first and the other below it, with its own QR block; the home card shows the `checked_in` one with a line "Próxima reserva: {date}". The saved store holds both records (M3C-16), each pruned on its own terminal status | Overwriting today's QR with tomorrow's would strand the driver at the pay station or the exit while offline | Low | §4, §6.2 |
| M3C-44 | **Proactive offline QR (mobile).** Whenever the client sees an active reservation in `confirmed` or `checked_in` (the Inicio card load and the app foreground handler, as well as Mis reservas), it fetches `GET /qr` once per reservation per app session and saves the record (M3C-16). The security-review scope for the token is therefore Mis reservas, the Inicio card refresh and the foreground handler | A driver who paid on web must still have the QR offline at the barrier (M3C-1 intent) | Low. One extra request per reservation per session | §6.2 |
| M3C-45 | **`not_submitted` is not a decline.** After a `202`, a `latest_payment` of `failed` with `failure_code = not_submitted` shows "No se procesó el pago, inténtalo de nuevo" (`pay.notSubmitted`), with the fields kept and a new key on the next press | The gateway never saw the card (M3B-10 rule 4); the decline copy would wrongly blame the card | Low | §5.2, §5.4, §10 |
| M3C-46 | **Admin sessions see no reservation UI.** When `GET /v1/reservations` answers `403` (an admin on the public home with the same cookie), the home active-reservation card and the window toast are hidden, silently | Reservations are driver-only (`Roles: driver`); a 403 is expected there, not an error | Low | §4.1, §6.5 |
| M3C-47 | **Closed open questions, as our calls:** polling stops at `payment_due_at` (M3C-4, I4); the existing M3 error messages are rewritten to "tú" (M3C-37); the test-card panel is always shown in Phase 1 (M3C-14); the default arrival is `ceil5(now + 30 min)` (M3C-18) | The defaults proposed in the first draft; nothing argued against them | Low | §18 |
| M3C-39 | **Slices ≤ 400 changed lines** on `feat/m3-clients`, contracts first, then web, mobile, console and docs (§13). Slices touching `lib/bff` or the saved-QR store get the security checklist and an automated risk review | Policies §2.1, §2.2 | Low | §13 |

**Decision count:** 47 (9 user: M3C-1 to M3C-6 and M3C-41 to M3C-43; 38 our calls). M3C-40 and M3C-44 to M3C-47 are listed before M3C-39 because they qualify earlier rows. M3C-32 is superseded by M3C-42; M3C-27 is confirmed by M3C-43.

---

## 3. Constraints

### 3.1 Constraints

| Area | Constraint (source) |
|---|---|
| Contract | Frozen after handoff; changes need both developers' approval (policies §2.2). Track B adds no endpoint and changes no schema |
| Pay | `Idempotency-Key` required, `^[A-Za-z0-9_-]{8,64}$`; `200` confirmed, `202` + `Retry-After: 2` pending, `402 payment.declined` with `details {payment_id, failure_code}`, `409 payment.in_progress` / `reservation.invalid_state` / `reservation.payment_expired` / `idempotency.key_reused`, `422 validation.failed`; replays carry `Idempotent-Replayed: true`; rate limit 10 per 10 min per user, fail closed (M3B-3, M3B-7, M3B-38) |
| QR | 86-character base64url token; `Cache-Control: no-store`; `entry_valid_*` bound entry only; the same token works at the pay station and exit while `checked_in` (M3B-21, `ReservationQr`) |
| Times | `arrival_at` normalized up to 5 min; window `[arrival − 15, arrival + 20)`; `payment_due_at = created_at + 10 min`; cancel refund iff `now < arrival_at`; vehicle change iff `confirmed` and `now < arrival_at` (spec §5.3, M3B-17 to M3B-19) |
| Web | BFF allow-list is deny-by-default; the upstream URL is built from path segments only; request headers are rebuilt (only `X-Forwarded-For` is forwarded); response pass-through is `content-type`, `retry-after`, `x-request-id`; default timeout 5 s. `apiFetch` sends no custom headers and gives `parse` no response headers (current code) |
| Mobile | `httpClient` default timeout 3 s; `HttpRequest` has no `headers`; `RequestResult` has `retryAfter`. Session restore with no network goes to `restoreFailed` (CC-17). Tokens in `expo-secure-store` (CC-18). No netinfo, no offline storage, no SVG or QR library before M3C-6 |
| Dependencies | Mobile: exactly the three of M3C-6, after the M3C-41 version bumps. Web: `qrcode` (M3C-31) and its types if needed. Root: one `overrides` entry for `picomatch` (M3C-41). Nothing else |
| Layout | `ScreenScroll` with the 16 dp gutter; no horizontal overflow at 360 dp; `check:layout` fails fixed widths above 328 dp (M2B-52) |
| Process | ≤ 400 changed lines per slice, conventional commits, no AI attribution, docs in the same PR; `lib/bff` is a sensitive path (policies §2.1, §2.2, §2.10) |
| Known CI failures | `npx expo install --check` and `npm audit` fail on `main` today (CLAUDE.md M3 leftovers). Slice X0 fixes both first (M3C-41); every later slice keeps them green |

---

## 4. Screens

States legend: **L** loading, **E** empty, **Err** error, **Off** offline (mobile only).

### 4.1 Web (`apps/web/src/app/[locale]/(driver)/…`)

| Screen | Route file | Data | States |
|---|---|---|---|
| Home card | `(public)/page.tsx` → `features/reservations/ActiveReservationCard` (signed-in driver only; hidden on a `403`, M3C-46) | `['reservations', 'active']` | None, pending (countdown + "Pagar"), confirmed before window, window open, checked in; **Err** card with retry (the live block still renders) |
| Reserve, step 1 | `reservations/new/page.tsx` → `features/reservations/reserve/ReserveForm` | vehicles, quote | **L**; no vehicles ("Agrega un vehículo para reservar" + link); quote refusals inline (§5.6); `active_exists` / pending resume (M3C-17); blocked panel |
| Pay, step 2 | `reservations/[id]/pay/page.tsx` → `features/reservations/pay/PayForm` | `['reservation', id]` | Ready; submitting; declined (`402`); processing (`202`, polling); still processing (zero with pending); expired; confirmed (→ Mis reservas with the QR); not `pending_payment` on load → Mis reservas |
| Mis reservas | `reservations/page.tsx` → `features/reservations/MyReservations` | active, past, qr | Active + QR side panel + history table; no active → "Reserva tu espacio"; history **E**; **Err** per section |
| Reservation detail | `reservations/[id]/page.tsx` | `['reservation', id]` | The same detail component as the active block, for any reservation (opened from a history row) |
| Change vehicle | `reservations/[id]/vehicle/page.tsx` | reservation, vehicles | Radio list; saving; `vehicle_change_closed`; not allowed → back with banner |
| Receipts | `receipts/page.tsx` → `features/payments/ReceiptList` | `['payments']` | **L**, **E** ("Aún no tienes pagos"), **Err**, "Cargar más" |
| Sidebar | `components/shell/nav-items.ts` | — | Driver: Inicio · Mis reservas · Mi Vehículo · Recibos · Perfil (M3C-27) |

Web Mis reservas layout (M3C-3): two columns on wide screens. Left: the active reservation card (status pill, arrival, window, plate, fee, "Cambiar vehículo", cancel button with its label) and below it the history table (Fecha, Llegada, Vehículo, Estado, Tarifa, Reembolso, Estadía, link "Ver"). Right: the **QR side panel** (sticky), with the QR, the phase text and the window, plus the dev-only "Copiar código QR" button when M3C-42 allows it. One column under 1100 px: QR panel first.

### 4.2 Mobile (`apps/mobile/src/app/…`)

| Screen | Route file | Data | States |
|---|---|---|---|
| Inicio card | `(tabs)/home` (existing) + `features/reservations/ActiveReservationCard` | active, qr (proactive save, M3C-44) | As web, under the count card |
| Mis reservas | `(tabs)/reservations/index.tsx` (new tab, own Stack) | active, past, qr, saved records | Before window, window open, checked in, checked in plus a later reservation (M3C-40, the `checked_in` one first), no active, **Off** (saved QR only), **Err** |
| Reserve, step 1 | `(tabs)/home/reserve/index.tsx` (Inicio stack, M3C-43) | vehicles, quote | As web |
| Pay, step 2 | `(tabs)/home/reserve/[id]/pay.tsx` (Inicio stack) | reservation | As web |
| Detail | `(tabs)/reservations/[id]/index.tsx` | reservation | Past reservation detail |
| Change vehicle | `(tabs)/reservations/[id]/vehicle.tsx` | reservation, vehicles | As web |
| Receipts | `(tabs)/profile/receipts.tsx`, a row "Recibos" on Perfil | payments | As web |
| Saved QR (cold start) | `saved-qr.tsx` at the root, outside the session guard; reached from `RestoreFailedScreen` | secure store only | QR + summary + "Sin conexión · QR guardado"; no record → back |
| Tabs | `(tabs)/_layout.tsx`, `features/session/tabs.ts` | — | Inicio · Mis reservas · Vehículos · Perfil (M3C-43) |

Every screen sits in `ScreenScroll` (16 dp gutter, safe areas). The pay screen keeps the countdown card at the top of the scroll content, not as a fixed overlay, so nothing covers the fields at font scale 1.3.

### 4.3 Shared content

| Part | Content |
|---|---|
| Status pills | `pending_payment` "Pago pendiente" (clock), `confirmed` "Confirmada" (check), `checked_in` "En el parqueo" (car), `completed` "Completada" (flag), `cancelled` "Cancelada" (ban), `expired_unpaid` "No pagada" (clock-x), `expired_no_show` "No llegaste" (ban). Icon + text on a tint (M2B-40) |
| Refund line | `pending` "Reembolso en proceso", `succeeded` "Reembolsado el {date}", `failed` "Reembolso con problema; lo estamos revisando"; `refund_reason none_after_arrival` "Sin reembolso (cancelada después de la llegada)" |
| Stay summary | "Entraste {time} · Saliste {time} · Pagaste {amount} en caja" (FR-RES-12) |
| Money | `formatMoney` (M2B-26) |

### 4.4 Console additions (web, admin, M3C-33)

| Panel | Change |
|---|---|
| Start | Scenario picker adds "Llegadas con reserva" (`reservation_arrivals`) and "Reservas sin llegada" (`no_show`); a hint says `no_show` takes up to 25 real minutes in live compose (M3B-45) |
| Inject car | Credential gains "QR de reserva"; a required "Código QR" field (86 characters, monospace, `autocomplete="off"`); the field clears after the request. In the dev demo the admin pastes the token copied with the dev-only button (M3C-42) on the same machine |

---

## 5. Reserve and pay

### 5.1 Step 1

```
Reserve entry ─► active query ─┬─ pending_payment → step 2 (M3C-17)
                               ├─ confirmed → "Ya tienes una reserva activa"
                               └─ none / checked_in → form
form: date chips + time (5-min) + vehicle radio ─(400 ms)─► POST /v1/reservations/quote
quote 200 → fee, window, "Tendrás 10 min para pagar"; quote error → inline (§5.6)
"Continuar al pago" ─► POST /v1/reservations {lot_id, vehicle_id, arrival_at (normalized)} ─► 201 → step 2
```

- `lot_id` comes from `useLotId()` (M2B-7). `arrival_at` is sent as an ISO string with `-04:00`; the server normalizes.
- If the quote's `arrival_at` differs from the picked time (rounding), the screen shows the returned time and updates the picker.
- A `201` writes `['reservation', id]` and `['reservations', 'active']` from the response before navigating, so step 2 renders at once.

### 5.2 Step 2 state machine

| State | Shown | "Pagar" | "Cancelar reserva" | Leaves when |
|---|---|---|---|---|
| `ready` | Countdown card, card fields, test-card panel | Enabled when the fields pass M3C-13 | Enabled | Submit |
| `submitting` | Button spinner "Procesando…" | Disabled | Disabled | Answer or failure |
| `declined` | Banner "Tu tarjeta fue rechazada" + reason by `failure_code`; fields kept | Enabled (new key) | Enabled | Submit |
| `not_submitted` | Banner "No se procesó el pago, inténtalo de nuevo" (M3C-45); fields kept | Enabled (new key) | Enabled | Submit |
| `network` | Banner "No pudimos confirmar el pago. Reintentar" | "Reintentar" (same key, M3C-7) | Enabled | Submit |
| `processing` | "Procesando tu pago…" card, countdown running, fields read-only | Disabled | Disabled (`payment.in_progress`) | Poll result or `payment_due_at` |
| `still_processing` | "Seguimos procesando tu pago. Te avisaremos aquí y en Mis reservas." + "Actualizar" | Disabled | Disabled | Refetch shows a final state |
| `expired` | "Se acabó el tiempo para pagar" + "Reservar de nuevo" | Hidden | Hidden | Navigation |
| `confirmed` | Navigates to Mis reservas; toast "¡Reserva confirmada!" | — | — | — |

On load: a reservation that is not `pending_payment` sends the driver to Mis reservas; one with `latest_payment.status = pending` starts in `processing` and polls.

### 5.3 Pay request

| Step | Rule |
|---|---|
| Fields | `card_number` (digits only), `exp_month`, `exp_year`, `cvc` (M3C-13) |
| Key | M3C-7 and M3C-8 |
| Web | `apiFetch('/api/v1/reservations/{id}/pay', parsePayAnswer, {method: 'POST', body, idempotencyKey, timeoutMs})` (§7.1) |
| Mobile | `http.request({method: 'POST', path, body, auth: true, headers: {'Idempotency-Key': key}, timeoutMs: PAY_TIMEOUT_MS})` (§7.2) |
| `200` | Write the reservation into the cache, then `confirmed` |
| `202` | Parse `PayPending`, write `reservation`, read `Retry-After`, go `processing` |
| `402` | `declined`; message by `details.failure_code`: `card_declined` "La tarjeta fue rechazada", `card_not_supported` "Esta tarjeta no se acepta en el pago simulado" |
| `409 payment.in_progress` | `processing` and poll (another attempt, for example from another device) |
| `409 reservation.invalid_state` | Refetch; `confirmed` → Mis reservas, otherwise the matching state |
| `409 reservation.payment_expired` | `expired` |
| `409 idempotency.key_reused` | New key, banner "Vuelve a intentar el pago" (should not happen with M3C-7) |
| `422` | Field errors through `validation.<rule>` |
| `429` | Banner with `Retry-After` minutes ("Demasiados intentos. Espera {n} min") |

### 5.4 Polling after `202` (M3C-4, M3C-9)

```
202 ─► wait Retry-After (2 s) ─► GET /v1/reservations/{id}
         ├─ confirmed                     → confirmed
         ├─ failed, not_submitted         → not_submitted (M3C-45)
         ├─ failed, other failure_code    → declined (failure_code)
         ├─ expired_unpaid / cancelled    → expired (refund line if any)
         ├─ still pending, now < due      → wait the same delay, repeat
         └─ now ≥ payment_due_at          → still_processing (stop)
```

Network errors during polling are ignored until the next tick. The loop is a `useEffect` timer owned by the pay screen, not TanStack `refetchInterval`, so it can stop on `payment_due_at` exactly.

### 5.5 Cancel and change vehicle

- **Cancel** (`POST …/cancel`, no body): label per M3C-24; on `200` invalidate and show a result banner from the answer. `409 payment.in_progress` → "Hay un pago en proceso; espera a que termine". `409 invalid_state` → refetch.
- **Change vehicle** (`PATCH …`, `{vehicle_id}`): M3C-23. On success the mobile saved record's `plate_display` is updated.

### 5.6 Error → behavior

| Code | Where | Behavior |
|---|---|---|
| `reservation.capacity_reached` | Quote, create | Step 1 inline: "No quedan espacios para reservar a esa hora. Prueba otra hora." "Continuar" disabled |
| `reservation.no_space_now` | Quote, create | "No hay espacios libres para llegar tan pronto." + quick action "Llegar a las {time}" with `ceil5(now) + 20 min` |
| `reservation.active_exists` | Create | M3C-17 panel; refetch active |
| `reservation.blocked_no_shows` | Quote, create | Step 1 replaced: "No puedes reservar hasta el {date}" + "Tuviste varias reservas sin llegar en poco tiempo." (no counts: the threshold is policy and not in the error details) (`details.blocked_until`, parsed by zod; a missing date falls back to the catalog message) |
| `reservation.lot_closed` | Quote, create | "El parqueo está cerrado. No se puede reservar por ahora." |
| `reservation.arrival_in_past` | Quote, create | Picker moves to the earliest time; inline note |
| `reservation.beyond_horizon` | Quote, create | Inline "Puedes reservar hasta 7 días antes." |
| `reservation.payment_expired` | Pay | `expired` state |
| `reservation.invalid_state` | Pay, PATCH, cancel, QR | Refetch and re-render from the server state |
| `reservation.vehicle_change_closed` | PATCH | Back to Mis reservas with banner |
| `reservation.not_found` | Any | "No encontramos esa reserva" + link to Mis reservas |
| `vehicle.not_found` | Create, PATCH | Refetch vehicles; inline |
| `payment.*`, `idempotency.key_reused` | Pay, cancel | §5.3 |
| `lot.not_found` | Quote, create | Re-discover the lot once (M2B-7) |
| `legal.acceptance_required`, session codes | Any | M1 handling (CC-6) |

---

## 6. QR, offline and live updates

### 6.1 QR phase

`qrPhase(reservation | savedRecord, now)` in contracts:

| Phase | Condition | Mobile | Web |
|---|---|---|---|
| `before` | `confirmed`, `now < entry_valid_from` | QR at 20 % opacity under a lock badge, "Abre a las {time}"; brightness unchanged | Same, in the side panel |
| `open` | `confirmed`, inside the window | Full QR, brightness up (M3C-29), "Muéstralo en la barrera de entrada", "Válido hasta las {time}" | Full QR, same text |
| `inside` | `checked_in` | Full QR, brightness up, "Estás en el parqueo. Usa este QR en la caja y en la salida" | Same |
| `closed` | `confirmed`, `now ≥ entry_valid_until` | QR hidden, "Tu ventana terminó" (the no-show job will expire it) | Same |
| none | other statuses | No QR | No QR |

The QR has `accessibilityLabel` / `aria-label` "Código QR de tu reserva"; the token is never read aloud or shown as text.

### 6.2 Saved record (mobile, M3C-1, M3C-16)

| Event | Action |
|---|---|
| Active `confirmed` / `checked_in` reservation seen (Inicio card load, app foreground, Mis reservas) | Fetch `/qr` once per reservation per app session (M3C-44) |
| `/qr` 200 | Write or replace the record for that reservation (token + summary); at most two records, a `checked_in` one and a later one (M3C-40) |
| Active reservation refetched | Update `status`, `plate_display`; delete on a terminal status |
| `/qr` 409 `invalid_state` | Delete |
| `signOutLocal` (logout, logout-all, delete account, session end) | Delete, next to `tokenStorage.remove()` and `queryClient.clear()` |
| Read with another `user_id` signed in | Delete, do not show |
| Read, `confirmed`, now > `entry_valid_until + 24 h` | Delete |
| Write fails | Keep working online; log the failure code only (no token) |

The module is `services/savedQr.ts` with `read()`, `write(record)`, `clear()`; the record parses through `savedQrRecordSchema` and a parse failure deletes it.

### 6.3 Offline (mobile, M3C-28)

| Situation | Shown |
|---|---|
| In session, connectivity `offline`, record present | Mis reservas: banner "Sin conexión · QR guardado", the QR in its phase from the record and the device clock, and the summary (arrival, window, plate, status as last seen). History, change vehicle, cancel and "Reservar" are hidden |
| In session, offline, no record | Mis reservas: "Sin conexión" empty state with "Reintentar" |
| Other tabs offline | Their existing error states; Inicio shows the M2 stale label |
| Cold start offline (`restoreFailed`) | `RestoreFailedScreen` gains "Ver mi QR guardado" when a record exists → `saved-qr.tsx` |
| Back online | Probe succeeds → refetch active, QR and history; the banner disappears |

### 6.4 Keeping the active reservation fresh (M3C-21)

```
lot SSE availability frame ─(effective_holds or available changed, ≤ 1 per 10 s)─┐
focus / foreground ──────────────────────────────────────────────────────────────┤
timer at hold_window.starts_at and ends_at ──────────────────────────────────────┼─► invalidate ['reservations','active']
any reservation mutation ────────────────────────────────────────────────────────┘
```

### 6.5 Window toast (M3C-22)

A `useWindowToast(activeReservation)` hook on each client, mounted in `AppShell` when the variant is `driver` (web, so it also runs on the `(public)` home) and in the tabs layout (mobile), schedules one timer to `hold_window.starts_at`; on fire, or on mount inside the window, it shows the toast once per reservation id per session and invalidates the active query. A `403` from `GET /v1/reservations` (admin session) disables the hook (M3C-46).

---

## 7. Transport changes

### 7.1 Web

| Change | Detail |
|---|---|
| `apiFetch` | `ApiInit` gains `idempotencyKey?: string` (sets `Idempotency-Key`, validated by the contract pattern; throws on a bad key) and `timeoutMs?: number` (an `AbortSignal.timeout` combined with `signal`). `parse` gains a fourth argument `headers: Headers` so a `202` can read `Retry-After` and a replay can read `Idempotent-Replayed` |
| BFF allow-list | Entries gain optional `query: Record<string, RegExp>` and `forwardHeaders: Record<string, RegExp>`. Unknown query params are dropped; a param or header failing its pattern → `422 validation.failed` from the BFF (field name and rule only) |
| BFF handler | Appends the allowed query to `upstreamPath`; copies allowed request headers; adds `idempotent-replayed` to the response pass-through list |
| New entries | Below |

| Method | Path | Auth | Extra |
|---|---|---|---|
| POST | `reservations/quote` | bearer | — |
| POST | `reservations` | bearer | — |
| GET | `reservations` | bearer | query `scope` `^(active\|past)$`, `limit` `^([1-9]\|[1-4][0-9]\|50)$`, `cursor` `^[A-Za-z0-9_-]{1,172}$` (the server encodes cursors as unpadded base64url, decoded ≤ 128 bytes) |
| GET | `reservations/:id` | bearer | — |
| PATCH | `reservations/:id` | bearer | — |
| POST | `reservations/:id/pay` | bearer | `timeoutMs: 15_000`; header `Idempotency-Key` `^[A-Za-z0-9_-]{8,64}$` |
| GET | `reservations/:id/qr` | bearer | — |
| POST | `reservations/:id/cancel` | bearer | — |
| GET | `payments` | bearer | query `limit`, `cursor` |

### 7.2 Mobile

| Change | Detail |
|---|---|
| `HttpRequest` | Gains `headers?: Record<string, string>` (allow-listed to `Idempotency-Key` in a dev assertion) and `query?: Record<string, string>` |
| `RequestResult` | Gains `replayed: boolean` from `Idempotent-Replayed` (keeps `retryAfter`) |
| Connectivity | `httpClient` reports success and `client.network` / `client.timeout` to the connectivity store (M3C-28) |
| `PAY_TIMEOUT_MS` | 15 000 (M3C-11) |

### 7.3 Cache and invalidation (M3C-35)

| Mutation | Invalidates |
|---|---|
| Create | `['reservations']` |
| Pay (200), poll result | `['reservations']`, `['reservation', id]`, `['payments']` (availability needs nothing: the SSE stream carries it) |
| Cancel, PATCH | `['reservations']`, `['reservation', id]`, `['payments']` (cancel) |

---

## 8. Shared code (`packages/contracts`)

| Adds | Contents |
|---|---|
| `src/m3/reservation.ts` | `reservationSchema` and parts (`reservationVehicleSchema`, `holdWindowSchema`, `latestPaymentSchema`, `reservationRefundSchema`, `reservationStaySchema`), `reservationListSchema`, `RESERVATION_STATUSES`, `ACTIVE_FOR_CREATE` |
| `src/m3/quote.ts` | `quoteRequestSchema`, `quoteSchema`, `createReservationRequestSchema`, `changeVehicleRequestSchema` |
| `src/m3/pay.ts` | `payRequestSchema`, `payFormSchema` (client: Luhn, expiry, CVC per M3C-13), `payPendingSchema`, `payDeclinedDetailsSchema`, `IDEMPOTENCY_KEY_PATTERN`, `newIdempotencyKey(random?)`, `cardBrand(number)`, `formatCardNumber(digits)`, `luhnValid(digits)` |
| `src/m3/qr.ts` | `reservationQrSchema`, `savedQrRecordSchema` (v1), `qrPhase(input, now)` |
| `src/m3/receipt.ts` | `receiptSchema`, `receiptListSchema` |
| `src/m3/errors.ts` | `blockedUntilDetailsSchema`, `invalidStateDetailsSchema` |
| `src/m3/rules.ts` | `ceil5(date)`, `arrivalBounds(now, BOOKING_HORIZON_DAYS)`, `arrivalOptions(day, now)`, `defaultArrival(now)`, `secondsLeft(dueAt, now)`, `formatCountdown(seconds)`, `cancelOutcome(reservation, now)` → `refund` / `no_refund` / `no_charge` / `not_allowed`, `canChangeVehicle(reservation, now)`, `pollDelayMs(retryAfter)`, `countdownAnnouncements` thresholds |
| `src/fixtures/m3.ts` | Fixes (§16 I1–I3, I9) plus `reservationPendingProcessingFixture` (`latest_payment.status = pending`), `reservationDeclinedFixture` (`failed`, `card_declined`), `reservationExpiredUnpaidFixture`, `reservationNoShowFixture`, `reservationCompletedFixture` (with stay), `reservationCancelledNoRefundFixture`, `reservationCancelledRefundedFixture`, receipts for cash `parking_fee`, refunded fee and failed attempt, `blockedNoShowsErrorFixture`. Each fixture parses through its zod schema in a test |
| `src/m3.schemas.types.test.ts` | `expectTypeOf` per schema against `components['schemas']` |

`VALIDATION_RULES` already has `luhn`, `number`, `card_expiry`, `cursor`, `numeric`, `idempotency_key`; nothing to add. `SimulatorEvent` and the inject request schema already accept `reservation_qr`; `CONSOLE_SCENARIOS` gains the two scenarios (M3C-33).

---

## 9. Design system

Same rules as M2 §9: tokens unchanged, navy primary buttons, orange decorative only, icon + text for every state, no modals (CC-22), motion only for state.

| Element | Rule |
|---|---|
| Countdown card | `brand-navy` background, white text, `m:ss` in Barlow 800 tabular figures (about 2 rem web, 32 sp mobile); under 1 minute the card switches to `status-stale-tint` with `status-stale` text and a clock icon (not color alone: the label changes to "Último minuto") |
| QR tile | White tile, 4-module quiet zone, `r-card` radius, no shadow inside the code; `before` phase at 20 % opacity plus a lock badge and text |
| Reservation pills | Reuse the status tokens: confirmed/completed `status-open`, pending `status-stale`, checked in `brand-navy` on `brand-sky-strong`, cancelled/expired `status-closed`, refund failed `status-full` |
| Test-card panel | `brand-sky` panel, dashed `control-line` border, monospace numbers, each row a 48 px button |
| Toast | `brand-navy-deep` background, white text, 16 px from the bottom (above the tab bar on mobile), auto-hide 8 s, pause on focus or hover, dismiss button 44 px |

No new tokens. Every pair used is already in `check:tokens`.

---

## 10. Internationalization

| Namespace | App | Example keys |
|---|---|---|
| `reservations` | both | `title`, `active`, `history`, `none.title`, `none.cta`, `status.*` (7), `refund.*`, `stay.summary`, `window`, `arrival`, `vehicle`, `fee`, `changeVehicle`, `cancel.refund`, `cancel.noRefund`, `cancel.noCharge`, `cancel.confirm`, `cancel.done.*`, `blockedUntil`, `offline.banner`, `offline.empty` |
| `reserve` | both | `step1.title`, `date.today`, `date.tomorrow`, `time.hour`, `time.minute`, `vehicle.title`, `vehicle.none`, `quote.fee`, `quote.window`, `quote.timeout`, `quote.adjusted`, `continue`, `activeExists`, `resume`, `noSpaceNow.action` |
| `pay` | both | `title`, `held`, `countdown.label`, `countdown.lastMinute`, `announce.start`, `announce.min5`, `announce.min1`, `announce.zero`, `card.number`, `card.expiry`, `card.cvc`, `submit`, `processing`, `stillProcessing`, `notSubmitted`, `refresh`, `declined.*`, `network`, `retry`, `expired`, `reserveAgain`, `rateLimited`, `testCards.*` |
| `qr` | both | `label`, `before`, `open`, `openUntil`, `inside`, `closed`, `savedOffline` |
| `receipts` | both | `title`, `empty`, `loadMore`, `kind.reservation_fee`, `kind.parking_fee`, `method.*`, `status.*`, `receiptNo`, `refund.*` |
| `toast` | both | `windowOpen`, `windowOpenAction`, `confirmed`, `dismiss` |
| `qr` (web) | web | `copyDev` ("Copiar código QR"), `copiedDev` ("Código copiado"), dev-only (M3C-42) |
| `common.nav` | web | `reservations` (Mis reservas), `receipts` (Recibos) |
| `nav` | mobile | `reservations` (Mis reservas) |
| `availability` | both | `upcoming` ("{count} reservas llegan en las próximas 2 h") |
| `tariff` | both | `reservationFee` |
| `simulator` | web | `scenario.reservation_arrivals`, `scenario.no_show`, `inject.credential.reservation_qr`, `inject.qr` |

Copy examples (M3C-37, "tú"):

| Key | es-DO | en |
|---|---|---|
| `pay.held` | Espacio apartado · {time} | Space held · {time} |
| `qr.before` | Abre a las {time} | Opens at {time} |
| `qr.open` | Muéstralo en la barrera de entrada | Show it at the entry barrier |
| `qr.savedOffline` | Sin conexión · QR guardado | Offline · saved QR |
| `reservations.cancel.refund` | Cancelar y recibir reembolso de {amount} | Cancel and get a {amount} refund |
| `reservations.cancel.noRefund` | Cancelar sin reembolso | Cancel without refund |
| `reservations.blockedUntil` | No puedes reservar hasta el {date}. | You can't reserve until {date}. |
| `pay.notSubmitted` | No se procesó el pago, inténtalo de nuevo. | The payment was not processed. Please try again. |
| `toast.windowOpen` | Tu ventana está abierta. Muestra tu QR en la entrada. | Your window is open. Show your QR at the entry. |

`errors.reservation.*`, `errors.payment.*` and `errors.idempotency.*` exist in both apps and are rewritten to "tú" and "parqueo" (M3C-37). Parity is checked by `check:i18n`.

---

## 11. Accessibility

| Requirement | Web (WCAG 2.2 AA) | Mobile |
|---|---|---|
| Countdown | `role="timer"`, `aria-live="off"`; full sentence in `aria-label`; announcer at start, 5 min, 1 min, 0 (M3C-30) | No live region; `accessibilityLabel` with the full sentence; `announceForAccessibility` at the same thresholds |
| Time limit (2.2.1) | 10 minutes is the server's rule; the driver is told at the start and warned at 1 min; "Reservar de nuevo" restores the inputs | Same |
| Pay results | Decline and network banners `role="alert"`; focus moves to the banner heading | `accessibilityRole="alert"` + announce |
| QR | `role="img"` + label; never the token as text | `accessible` + label |
| Arrival picker | Date chips are a radio group; selects have labels | Steppers are `adjustable` with increment and decrement actions and a spoken value |
| Card fields | Labels, `autocomplete`, `inputmode="numeric"`, error text tied with `aria-describedby` | `keyboardType="number-pad"`, labels, error text |
| Toast | `role="status"`, not stealing focus; "Ver QR" reachable by keyboard; stays while focused | Announced; 48 dp action |
| History table | `<caption>`, column headers, the row link names the date ("Ver reserva del 1 dic") | A list of cards, each one focusable group |
| Targets | ≥ 44 px | ≥ 48 dp; four tabs at 360 dp are 82 dp wide each |
| Layout | 320 px reflow, 200 % zoom | 360 dp, font scale 1.3, safe areas (M2B-52) |
| Screen-reader pass | NVDA on reserve, pay, Mis reservas | TalkBack on reserve, pay, Mis reservas, offline QR |

---

## 12. Testing

### 12.1 Automated

| Layer | Tooling | Required tests |
|---|---|---|
| Contracts | vitest | `expectTypeOf` per schema; every fixture parses; `ceil5` at boundaries and UTC−4; `arrivalBounds` 7-day edge; `qrPhase` at `from − 1 ms`, `from`, `until − 1 ms`, `until`, `checked_in` after `until`; `cancelOutcome` at `arrival − 1 ms` and `arrival`; `luhnValid` with the three test cards and a bad digit; `newIdempotencyKey` matches the pattern with and without `crypto.randomUUID`; `formatCountdown`; `pollDelayMs` clamps |
| Web, BFF | vitest on handlers | Each new entry allowed; unknown query dropped; bad `scope`/`limit`/`cursor` → 422; `Idempotency-Key` forwarded only on pay and only when it matches; missing key forwarded as absent (server answers 422); `Idempotent-Replayed` and `Retry-After` passed through; pay uses 15 s; another driver's 404 passes through |
| Web, pay | Testing Library + fetch stub + fake timers | `200` → Mis reservas; `402` keeps the countdown and asks for a new key on the next press; network failure → "Reintentar" sends the **same** key; card change → new key; `202` → polls at 2 s, stops on `confirmed`, stops at `payment_due_at` → `still_processing`; zero with no pending → `expired`; "Pagar" disabled while in flight (double click sends one request); the card number is absent from the query cache, mutation cache and `localStorage` after the attempt |
| Web, screens | Testing Library + fixtures | Step 1 quote debounce and abort; each §5.6 code; pending resume; QR side panel phases; history table rows for each status; cancel labels before and after arrival; change vehicle; receipts pagination; home card states; window toast with a fake clock; nav items |
| Mobile, pay and screens | jest-expo + RN Testing Library | Same scenarios as web; `Alert` confirm for cancel; steppers |
| Mobile, saved QR | jest-expo, secure-store mock | Written after `/qr`; deleted on terminal status, `signOutLocal`, other user, 24 h after the window; `RestoreFailedScreen` shows "Ver mi QR guardado" only with a record; offline Mis reservas hides history and actions; the token never reaches `console` (spy) |
| Mobile, brightness | `expo-brightness` mock | Raised in `open` and `inside`, restored on blur and background, untouched in `before` |
| Mobile, layout | As M2B-52 | Each new screen at 360 × 640 and 430 × 932 with insets; QR size ≤ inner width; four tabs fit; `check:layout` passes |
| Console | Testing Library | New scenarios listed; QR credential requires 86 characters; field cleared after send |
| Scripts | `node --test` | `check:i18n` new keys and rewritten catalog |

### 12.2 Exit criteria (spec §8 M3, clients part)

| Criterion | Evidence |
|---|---|
| Decline (`402`) and timeout (`202`) visible in the UI | Pay tests on both clients, demo steps 3–4 |
| Reserve on mobile → pay → QR → barrier opens → billed at exit | Demo steps 2–7 |

### 12.3 Demo script (outline; written in full as `docs/m3-demo-script.md` in D1)

| # | Step | Expect |
|---|---|---|
| 1 | Web home signed in, phone Inicio | "Reserva tu espacio" card; upcoming count line; reservation fee in rates |
| 2 | Phone: reserve for `ceil5(now)` + 5 min | Step 1 shows fee RD$150.00 and the window |
| 3 | Pay with `4000 0000 0000 0002` | Decline banner; countdown keeps running |
| 4 | Pay with `4000 0000 0000 9995` | "Procesando tu pago…", then confirmed within about 30 s |
| 5 | Mis reservas | Full QR, brightness up; web shows the same in the side panel; toast when the window opens |
| 6 | Airplane mode, kill and reopen the app | "Ver mi QR guardado" shows the QR |
| 7 | Web (dev flag on): "Copiar código QR"; console: inject "QR de reserva" with the pasted token (M3C-42) | Barrier opens; status `checked_in`; QR stays for the exit |
| 8 | Reserve again tomorrow, cancel | "Cancelar y recibir reembolso"; receipts show the refund |

---

## 13. Build order

Branch `feat/m3-clients`. Each slice ≤ 400 changed lines (excluding lockfiles and generated files), fresh-context review after each, a final whole-branch review.

| # | Slice | Contents | Approx. lines | Depends on |
|---|---|---|---|---|
| X0 | CI fix (M3C-41) | Bump `expo` ~58.0.26, `expo-router` ~58.0.32, `jest-expo` ~58.0.15; `overrides` for the patched `picomatch`; lockfile; `npx expo install --check` and `npm audit --omit=dev --audit-level=high` green | 60 + lockfile | — |
| C1 | Contracts: schemas | `m3/` schemas, fixture fixes and additions, type tests, catalog copy rewrite (M3C-37) | 380 | — |
| C2 | Contracts: rules | `m3/rules.ts`, `qr.ts` phase, `pay.ts` helpers, tests | 300 | C1 |
| W1 | Web transport | `apiFetch` key, timeout, headers; BFF query and header allow-lists, pass-through, entries; tests (sensitive path) | 380 | C1 |
| W2 | Web shell and i18n | Nav items, i18n keys (shared namespaces in both apps), toast component, `formatTime`/`formatDate` | 350 | C1 |
| W3 | Web reserve step 1 | Picker, quote, create, error mapping, pending resume | 400 | W1, W2, C2 |
| W4 | Web pay step 2 | Form, countdown, key lifecycle, `202` polling, states, tests | 400 | W3 |
| W5 | Web Mis reservas | Active block, QR side panel (`qrcode`), history table, detail page, refetch rules | 400 | W4 |
| W6 | Web cancel, vehicle, receipts | Inline cancel, change-vehicle page, receipts page | 380 | W5 |
| W7 | Web home | Active card, window toast, upcoming line, reservation fee in rates | 300 | W5 |
| M1 | Mobile foundations | `npx expo install` of the three packages on top of X0, proactive QR save on Inicio and foreground (M3C-44), `httpClient` headers/query/replayed, connectivity store, `savedQr` service, `signOutLocal` hook, tests | 380 | X0, C1 |
| M2 | Mobile tabs and step 1 | Four tabs (Inicio · Mis reservas · Vehículos · Perfil), Mis reservas stack, reserve stack under Inicio, picker with steppers, quote, create | 400 | M1, C2, W2 |
| M3 | Mobile pay step 2 | As W4 | 400 | M2 |
| M4 | Mobile Mis reservas and QR | QR phases, brightness, offline mode, `saved-qr.tsx`, `RestoreFailedScreen` link | 400 | M3 |
| M5 | Mobile cancel, vehicle, receipts | `Alert` cancel, change-vehicle screen, receipts screen under Perfil | 380 | M4 |
| M6 | Mobile Inicio and layout | Active card, toast, upcoming line, layout tests for every new screen | 350 | M5 |
| S1 | Console | Scenarios, QR credential, tests | 200 | C1 |
| D1 | Docs and demo | Items below; `docs/m3-demo-script.md` | 200 | all |

### Docs to update (policies §2.10)

| Document | Change | Slice |
|---|---|---|
| `architecture.md` §12, §13 | BFF query and header allow-lists; mobile tabs (four); saved QR in secure store | W1, M2, M4 |
| `spec.md` §6 | Mobile tabs Inicio · Mis reservas · Vehículos · Perfil; Reserve as a stack from Inicio; receipts under Perfil (M3C-43) | D1 |
| `CLAUDE.md` M3 leftovers | Remove the two CI failures after X0 | X0 |
| `spec.md` §8 M3 | Tick the UI part of the decline/timeout criterion after the demo | D1 |
| `spec.md` §10.2 | "M3 client calls accepted (M3C-7 to M3C-40, M3C-44 to M3C-47)" | D1 |
| `docs/m3-demo-script.md` | New | D1 |

---

## 14. Left to the builder (verify, with fallbacks)

| Check | Fallback |
|---|---|
| X0: the `picomatch` override resolves GHSA-fc5q-39xc-vjpf with jest still passing on web, mobile and contracts | Pin the override to the lowest patched version that the jest chain accepts; never `npm audit fix --force` (M3C-41) |
| `npx expo install react-native-qrcode-svg react-native-svg expo-brightness` picks SDK 58 versions and keeps `expo install --check` and `npm audit` green after X0 | Fix in the M1 slice before merging it |
| The dev-only copy button is absent from a `next build` output with the flag set to `true` (M3C-42) | A test that renders the panel with `NODE_ENV=production` and asserts no button |
| `react-native-qrcode-svg` depends on `qrcode`, and its matrix equals the web `qrcode` output for the same token and level | Pin web to the same `qrcode` major; a golden test compares module counts |
| `expo-brightness` `setBrightnessAsync` changes only the app window on Android without `WRITE_SETTINGS` | Skip brightness on that platform and keep the text hint |
| `crypto.randomUUID` exists on Hermes in RN 0.88 | The `Math.random` fallback in `newIdempotencyKey` (M3C-8) |
| `expo-secure-store` value size for two records (about 800 bytes; the iOS warning starts above 2048) | Drop the summary fields except `arrival_at` and `status` |
| The root `index.tsx` redirect and the `(tabs)` guard do not catch `saved-qr.tsx` while the auth status is `restoreFailed` | Render the saved QR inside `RestoreFailedScreen` instead of a route |
| `apiFetch` signal combination with `AbortSignal.any` in the browsers targeted | Manual controller that aborts on either signal |
| Device clock skew against the server on the test phones | Accepted (M3C-4); the server is authoritative for every rule |
| Exact component props, file splits, wording beyond the examples | Within the conventions above |

---

## 15. Changes against the spec and architecture

| Source | Says | This design | Status |
|---|---|---|---|
| Spec §6 mobile | Tabs: Availability · Reserve · My reservations · Vehicles · Profile | Four tabs: Inicio · Mis reservas · Vehículos · Perfil; Reserve is a stack screen from Inicio; receipts under Perfil (M3C-25, M3C-43, user decision) | Spec §6 updated (D1, 2026-11-22) |
| M3B-46 demo | Copy the token from the driver's web page | Dev-only copy button behind a flag, never in production (M3C-42, user decision) | Landed in W5 (QR panel, Task 11); guard tested |
| Spec §6 web | "Payments/receipts" page | `/receipts`, sidebar "Recibos" | Landed in W6 (receipts) |
| FR-RES-7 | QR offline "once loaded" | Mobile only; web has no offline mode (M3C-3) | Landed in M4 (saved QR, offline Mis reservas), mobile only |
| FR-NOTIF-3 | Toasts for live events | Window toast driven by the device clock (M3C-4, M3C-22); confirmation toast | Landed in W4, W7, M3 and M6 (confirmation and window toasts) |
| Architecture §12 | BFF passes requests through an allow-list | Adds typed query and header allow-lists (M3C-11, §7.1) | Landed: architecture §12 updated in W1 (Task 7) |
| M2B-4, M2B-25, M2B-34 | Upcoming count, reservation fee, reservation scenarios hidden until M3 | Shown now (M3C-26, M3C-33) | Landed in W7, M6 (home) and S1 (scenarios) |

---

## 16. Inconsistencies found

| # | Where | Conflict | This design |
|---|---|---|---|
| I1 | `fixtures/m3.ts` vs spec §5.3, M3B-19 | `quoteFixture.payment_timeout_min = 15` and `payment_due_at` 15 min after `created_at`; the rule is 10 min | Fixed in C1: `10` and `13:10:00Z` |
| I2 | `fixtures/m3.ts` vs M3B-37 | `receipt_no: 'R-2026-000123'`; the format is `MP-` + 8 digits | Fixed in C1: `MP-00000123` |
| I3 | `fixtures/m3.ts` vs §7.6 of the backend design | `payPendingFixture.reservation.latest_payment` is `null`; a `202` reservation has a `pending` latest payment | Fixed in C1 |
| I4 | User decision M3C-4 vs M3B-50 and M3B-10 (closed, M3C-47) | M3B-50: poll every 2 s for up to 60 s. M3C-4: stop at `payment_due_at`. A late success can still confirm after `payment_due_at` while inside the hold window | Binding decision kept; `still_processing` with "Actualizar" plus the M3C-21 refetches catch a late confirm (§18 Q1) |
| I5 | OpenAPI vs M3B-36 | `listReservations` `scope` default `active` in OpenAPI, "both" in the backend design | Clients always send `scope` |
| I6 | Spec §6 vs current code and M3C-27 | Spec: five mobile tabs; code: three; design: four | **Closed** by the user (M3C-43); spec §6 updated in D1 |
| I7 | i18n catalogs | `errors.reservation.*` use "usted" and "estacionamiento" while UI copy uses "tú" and "parqueo"; `blocked_no_shows` has no date | M3C-37 rewrite; `reservations.blockedUntil` with `{date}` |
| I8 | Contract | The booking horizon, early-arrival and grace minutes are not exposed to clients | Client constant `BOOKING_HORIZON_DAYS = 7` for the picker only; the window always comes from quote or reservation |
| I9 | `fixtures/m3.ts` header vs CC-14, M2B-41 | "for client tests and MSW handlers" | Reworded in C1 |
| I10 | CLAUDE.md vs M3C-6 | "Add deps by editing `package.json`, then `npm install`" vs "versions via `npx expo install`" | `npx expo install` picks the versions and writes `package.json`; then `npm install` at the root for the workspace lockfile (§14) |
| I11 | M3B-46 | The demo "copies the token from the driver's web reservation page" | **Closed** by the user: dev-only copy button (M3C-42) |

---

## 17. Risks

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | Device clock skew | Countdown, QR phase and cancel label off by the skew | Server decides every rule; labels are hints; results come from the server (M3C-24) |
| R2 | False "offline" after one slow request | Driver briefly sees the offline view | Any success clears it; the probe runs every 15 s (M3C-28) |
| R3 | `202` confirms after polling stopped | Driver sees "still processing" while confirmed | M3C-21 refetches on SSE and focus; "Actualizar" button |
| R4 | Secure-store write fails | No offline QR | The online QR still works; the failure is visible only in logs (no token) |
| R5 | The X0 bumps or the `picomatch` override break a test or a build | X0 cannot merge green | X0 runs the full CI-equivalent checks; fix forward, never `--force` (M3C-41) |
| R9 | The dev-only copy button leaks into a production build | A long-lived secret one click from the clipboard | Double gate (flag and `NODE_ENV`) and the §14 test (M3C-42) |
| R6 | Pay rate limit (10 per 10 min) during the demo | Demo blocked for 10 minutes | Client-side card checks (M3C-13); the demo uses each test card once |
| R7 | A live `no_show` takes 25 real minutes (M3B-45) | Long demo | Demo starts it first or uses CI evidence (CLAUDE.md M3 leftovers) |
| R8 | The QR is visible on screen to bystanders | Someone photographs it | Same as any parking QR; it works only for this reservation's window and stay |

---

## 18. Open questions

None open. Closed on 2026-11-20: Q1 polling stops at `payment_due_at` (M3C-47), Q2 error messages in "tú" (M3C-47), Q3 dev-only copy button (user, M3C-42), Q4 four tabs (user, M3C-43), Q5 test cards always shown (M3C-47), Q6 default arrival `ceil5(now + 30 min)` (M3C-47).
