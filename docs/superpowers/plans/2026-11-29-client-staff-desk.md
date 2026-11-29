# Client Changes Slice 3: Staff Desk Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build slice 3 of the client-changes design on `feat/client-staff-desk`, as one branch with one merge at the end (user choice, 2026-11-29). The slice adds:
- arrival exceptions: an admin excuses a late arrival, and the same reservation and QR work again for a short window;
- the staff desk ("Mostrador"): admit a walk-in with a ticket (by email or print), or send a driver to an overflow place with a QR pass;
- overflow check-in: a new `attendant` role, bound to one place, scans the pass to record the arrival and the exit.

Exit criterion (design §11, row 3):
- A late driver is excused and admitted with the same QR.
- A walk-in is admitted at the desk and pays with the emailed ticket.
- A pass is checked in and out at an overflow place.
- One scenario test drives all three through the real endpoints (Task 13).

**Architecture:**
- **Contract first.** `openapi.yaml` gains:
  - the slice 3 operations of design §8, plus pass void, the per-place passes list and the attendants endpoints (D21);
  - `ArrivalException`, `DeskTicketResult`, `OverflowPass`, `DeskEntry` and `AttendantMe`;
  - `arrival_exception` and `reopenable_until` on `AdminReservationDetail`;
  - `inside` and `issued_today` on `OverflowPlace`;
  - nine error codes.

  The new operations carry `x-mypark-pending: client-staff-desk` until served.
- **Go.**
  - **Migration 00016 (forward-only).** The users role check gains `attendant`, with `users.attendant_place_id`. `reservations.reopened_at` comes with a widened window check. It adds the `arrival_exceptions` table and, on `stays`, the columns `issued_channel`, `issued_by` and `plate_display`. It adds the `overflow_passes` table and four outbox templates.
  - **Reopen.** `reservations.Service.ReopenArrival` rewrites the stored `hold_window` (D3). Everything that reads the window then works unchanged: the gate QR, effective holds, the no-show job, the slot loads, the space chooser and the guard.
  - **Desk ticket.** `gate.Admin.AdmitAtDesk` inserts a ticket stay that is already `active`, under the dispenser's `lot_occupancy` lock and `refusal` rule.
  - **Passes.** `overflow.Passes` issues, voids, lists, scans, checks in and checks out, under a place row lock.
  - **Attendants.** They get their own JWT audience, the `/v1/attendant/` route prefix and `AttendantOnly` policies, and are invited through the place.
  - **Desk package.** A small `desk` package serves the desk endpoints and the desk history.
- **Clients.**
  - Web admin gets:
    - the "Registrar excepción de llegada" action on the reservation detail;
    - Monitoreo → "Excepciones de llegada" and "Mostrador", with print views;
    - the place detail under "Lugares alternos": passes, counts and attendants.
  - Web attendant gets its own BFF, guard and login, and a phone-first check-in screen with camera scanning and manual entry.
  - **Mobile:** only the new `errors.*` keys (parity), and the server refuses an attendant login from mobile (D14). No mobile screen changes.

**Tech Stack:**
- Server: Go 1.27, pgx/v5, sqlc, goose, PostgreSQL 18.
- Web: Next.js 16.4, React 19.3, next-intl 4, TanStack Query 5.106, Tailwind 4, vitest 5, `qrcode` 1.5.4 (already a web dependency).
- Mobile: Expo SDK 58 (locale files only).
- Contracts: zod 4.6.7.
- No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-28-client-changes-spaces-assignment-desk-design.md`, cited as "design §N". Slice 3 is the third row of design §11. It covers §6.3 (passes), §6.4, §6.5, §7.5, §7.6, §7.7, the slice 3 line of §8, §9, §10, §12, developer calls 3, 5, 6, 7, 8, 10 and 11, and U-6, U-7 and U-10 to U-13 and U-16.
- **Also binding:**
  - `CLAUDE.md` (rules, checks, Windows notes);
  - `docs/spec.md`: FR-RES-10 and FR-RES-17, FR-GATE-2, §5.2 (the hold window), and §10.2 items 45 to 51;
  - the M4 rule M4-7 in `docs/superpowers/specs/2026-11-24-m4-admin-analytics-tariffs-design.md` (a reason of 3 to 500 characters, trimmed, and one audit row in the same transaction);
  - `docs/architecture.md` §5, §6, §7 (the lock order and its addendum) and §15;
  - `docs/policies.md` §1.8 (privacy, a 90-day outbox) and §2.4 (forward-only migrations).
- **Format model:** `docs/superpowers/plans/2026-11-28-client-assigned-space.md`, cited as "slice 2 Dn".
- **Precondition:** slice 2 is merged to `main` (`0e89abd`, docs `7af6183`). This plan uses:
  - `reservations.Service.pick`, `PickInput`, `Assignment` and `addSpaceData`;
  - `OpenSpaceUnassignedAlert`, `ResolveSpaceUnassignedAlert` and `BumpLot`;
  - the `assigned_space_guard` job;
  - `gate.Service.refusal`, `NewTicketCode` and `HashTicketCode`, and `gate.Admin`;
  - `overflow.Admin` and `LockOverflowPlace`;
  - `admin.ParseReason` and `admin.Require`;
  - `vehicles.NormalizePlate`;
  - `OnceSecretDialog`, `ReasonDialog` and the shared `DataTable`.

## Open questions for the user

One question, with a recommendation. Everything else is decided below.

- **Q1. The driver's "pass page."** Design §7.3 says the driver sees the place on "the pass email and the pass page." A walk-in has no account, so a public pass page would put the pass code (a credential) in a URL.
  - **Recommended:** no public page. The driver gets the pass by email (with the QR attached and the code in text), or as the staff's printed sheet (the print view of Task 17). The "pass page" is that print view.
  - **Alternative:** a public `/{locale}/pass/{token}` page. It adds a public route, a rate limit, and a token that sits in browser history.
  - If the alternative is chosen, add a task after Task 15: a public read `GET /v1/passes/{code}` and a web page. Nothing else changes.

## Plan decisions (gaps resolved while planning)

| # | Decision | Why |
|---|---|---|
| D1 | **Arrival exception eligibility.** `POST /v1/admin/reservations/{id}/arrival-exceptions {reason, reopen_minutes?}` is allowed only when every one of these holds:<br>- `status = 'expired_no_show'`, or `status = 'confirmed'` with `upper(hold_window) <= now` (the no-show job has not run yet);<br>- `now <= arrival_at + 2h` (`reopenMaxDelay`);<br>- the reservation has no `arrival_exceptions` row;<br>- the driver's account is `active`.<br>Failures: `409 arrival_exception.not_eligible` with `details.reason` one of `status`, `window_open`, `too_late` or `account`, and `409 arrival_exception.exists`. Codes are named `arrival_exception.*`, not `reservation.*`, so the "18 M3 codes" translate-error tests (web and mobile filter `^(reservation\|payment\|idempotency)\.`) stay true | Design §7.5 and developer calls 3 and 10. The prefix choice is a lesson from slice 2's exhaustive lists |
| D2 | **Reopen minutes:** default 15, at least 5 and at most 30, multiples of 5 (`422 validation.failed`, field `reopen_minutes`, rule `oneof` with `5 10 15 20 25 30`) | Design §7.5 says 5 to 30. Slot loads are 5-minute rows (`reservation_slot_loads_aligned_check`), so the window must be aligned |
| D3 | **The reopened window** is `[floor5(now), Ceil5(now + reopen_minutes))`: it starts on the current 5-minute slot and gives the driver at least `reopen_minutes`. It is stored in `reservations.hold_window` and `reservations.reopened_at = now`. The original window, `expired_at` and `status` go to the `arrival_exceptions` row. `expired_at` is cleared and `status` is set to `confirmed`. The QR nonce is unchanged, so the same QR works (U-11). The email copy pattern is "Tu reserva fue reabierta hasta las {time}", where `{time}` is the stored upper bound in lot time (for example 10:45, aligned). | `reservations_window_check` requires `lower < arrival_at < upper`, and the reopened window lies after the arrival. Migration 00016 widens the check to accept it when `reopened_at is not null` (D16). Rewriting the window keeps every window-based rule correct with no other code change, and it yields design §9 ("the no-show job skips reopened reservations until their new window closes") for free, because `ListDueNoShows` filters `upper(hold_window) <= now` |
| D4 | **Reopen effects, in one transaction:**<br>- From `confirmed` (window closed, not expired): `DecSlots(old window)`.<br>- From `expired_no_show`: nothing to release (the job released it).<br>- Then `EnsureAndLockSlots(new)`. A full slot answers `409 reservation.capacity_reached` (the existing error, "capacity is checked like a new hold"). Then `IncSlots(new)`.<br>- `ClosureOverlaps(new)` answers `409 reservation.facility_closed`, and `lot.Closed` answers `409 reservation.lot_closed`.<br>- Another live reservation of the driver answers `409 reservation.active_exists`, checked before the status update, so `reservations_user_active_key` never raises 23505.<br>- A space through `pick` with `FreeNow: true` and `ExcludeSpaceID: 0`, with `space_assigned_at = now`. With no space, `space_waiting_since = now` and the `space_unassigned` alert (slice 2 D4). An open `space_unassigned` alert of this reservation is resolved when a space is set, with note `space_assigned` (the slice 2 carry-over).<br>- The no-show block undo (D5).<br>- The `arrival_exceptions` row, one audit row (D20) and the `reservation_reopened` email, with the space keys from `addSpaceData`.<br>- `BumpLot`, because the window contains now, which also sends the full frame (slice 2 D11).<br>The fee stays paid and nothing is refunded | Design §7.5 and developer call 3 |
| D5 | **No-show block undo** (when reopening from `expired_no_show`). After the status change, recount `CountNoShows(user, now, policy.NoShowWindowDays)`, with the policy captured at booking. If the count is below `NoShowThreshold` and `users.reservation_blocked_until = previous_expired_at + NoShowBlockDays days` exactly, set it to null. The exception row keeps `previous_blocked_until`, and the audit `after` records `block_lifted: true\|false` | Design §7.5 says the no-show does not count toward the block. `BlockUserReservations` computes the block as `greatest(coalesce(prev, now), now + days)`, so an exact match proves this expiry set it. An earlier, shorter block that it superseded is not restored (known limit; it needs six no-shows in 30 days) |
| D6 | **Reopen lock order:**<br>`lots` (`LockLotForBooking`, FOR SHARE) → the driver's `users` row (FOR NO KEY UPDATE, new query `LockUserForReopen`) → `lot_occupancy` (`LockLot`) → `reservations` (`LockInLot`, re-read after the lock) → `reservation_slot_loads` (ascending) → the space advisory lock (`pick`) → `spaces` (read) → `reconciliation_alerts` → `arrival_exceptions` → `audit_log` → `outbox_messages`.<br>The user row comes early because the reopen may write it (D5), and a concurrent `Create` for the same driver holds it FOR SHARE and then waits on the reopened row in `reservations_user_active_key`. Taking it last would deadlock with that create | Architecture §7 addendum style. Accepted risk: a suspend of the same driver at the same instant takes `lot_occupancy` before `users`, so the two can deadlock. Postgres aborts one with 40P01, and the admin retries. Two admin actions on one driver in the same milliseconds |
| D7 | **Re-expiry.** A reopened reservation that is missed again is expired by the existing no-show job, which counts it once toward the block (it is one row, developer call 10). `LockDueNoShow` also returns `reopened_at`. When that is set, the job sends `reservation_no_show` through `send` with the dedupe key `reservation_no_show:<public_id>:reopened`. `enqueue`'s `template:public_id` key would otherwise drop the second email | Developer call 10. This is the outbox dedupe lesson from slice 2 |
| D8 | **Admin detail fields.** `AdminReservationDetail` gains:<br>- `arrival_exception: ArrivalException \| null`;<br>- `reopenable_until: date-time \| null`: `arrival_at + 2h` when D1's status, timing and no-exception rules hold at read time, else null.<br>The web shows the action while `now < reopenable_until`. The account rule is checked only on POST | One rule, on the server. The client never recomputes eligibility |
| D9 | **Desk admit** (`POST /v1/admin/desk/tickets {plate, email?, locale?, delivery: email\|print, reason}`). `gate.Admin.AdmitAtDesk`:<br>- `vehicles.NormalizePlate`, `tariffAt(now)`;<br>- `LockLotOccupancy`, then `s.refusal` (the dispenser's `CanAdmitDriveUp` with pending entries and holds; developer call 8). A refusal answers `409 gate.lot_full` or `409 gate.lot_closed`;<br>- `InsertStay` with `credential_kind 'ticket'`, `status 'active'`, `entered_at = accepted_at = now`, `issued_channel 'desk'`, `issued_by` and `plate_display`. `NewStay` gains `Status`, `EnteredAt`, `IssuedChannel`, `IssuedBy` and `PlateDisplay`; the zero values keep today's inserts;<br>- `BumpOccupancy(+1)`, then `NotifyLotChanged`;<br>- audit `stay.desk_admitted`;<br>- with `delivery = email`, the `desk_ticket` email.<br>The answer is `201 {stay: AdminStayDetail, ticket_code}`, and the code is returned once (as `LostTicketResult` does). With `print`, any `email` is ignored: never stored, never sent | Design §6.5 and §7.6, and U-12, U-13 and U-16. The stay is created already inside, so the pay station and the exit work with no change |
| D10 | **The ticket code** is the existing 16-character Crockford code (`NewTicketCode`), shown in groups of four (`ABCD-EFGH-JKMN-PQRS`). Copy: "Tu ticket: {code} — paga en la estación de pago antes de salir" | The pay station's `NormalizeTicketCode` accepts exactly 16 characters, and only `HashTicketCode` is stored. An 8-digit code, as in design §7.6's "4827-1930", could not be paid and could be brute-forced. The example in the design is illustrative |
| D11 | **Overflow pass** (`POST /v1/admin/desk/overflow-passes {place_id, plate, email?, locale?, delivery, reason}`). `overflow.Passes.Issue`:<br>- `LockOverflowPlace` (FOR UPDATE). A place that is retired or not `active` answers `409 overflow_pass.place_unavailable`;<br>- count the place's passes with `status = 'inside'`, plus `status = 'issued'` with `expires_at > now`. When the count reaches `capacity`, the answer is `409 overflow_pass.place_full {capacity}`;<br>- insert the pass with a new 16-character Crockford code (`gate.NewTicketCode`), stored only as `sha256` in `code_hash`, and `expires_at = ` the next lot-local midnight after `now` (America/Santo_Domingo, UTC−4, no DST);<br>- audit `overflow_pass.issued`;<br>- with `email`, the `overflow_pass` email.<br>The answer is `201 {pass: OverflowPass, pass_code, place: OverflowPlace}` | Design §6.3, §7.6 and §10, and developer call 5. Read plainly, "today's issued and inside": issued passes live only until midnight, and a car still inside from yesterday still takes a space |
| D12 | **The pass QR** encodes `MPPASS:` followed by the 16 characters, and the manual code is the same 16 characters grouped by four. `overflow.ParsePassCode(raw string) (string, bool)` strips an optional `MPPASS:` prefix and then applies `gate.NormalizeTicketCode`. A reservation QR (86 characters) or any other text gives the scan outcome `unknown` | One secret, both typeable and scannable. 80 random bits make guessing pointless, and the scan is rate-limited (D15) |
| D13 | **Pass lifecycle:**<br>- `issued → inside` (check-in) only while `now < expires_at`; after that, `409 overflow_pass.expired`;<br>- `inside → exited` (check-out) at any time, including after midnight, so the inside count never sticks;<br>- `issued \| inside → void` (admin, with a reason);<br>- any other transition answers `409 overflow_pass.invalid_state {status}`.<br>Each transition locks the pass row FOR UPDATE and re-reads `status` | Design §7.7 and §10 ("expire at end of day" applies to the token, that is, admission) |
| D14 | **Attendant identity:**<br>- `users.role` gains `attendant`; `authz.RoleAttendant` and `ParseRole` know it;<br>- `users.attendant_place_id` is not null exactly for attendants;<br>- `router.AttendantOnly = []authz.Role{authz.RoleAttendant}` is valid only under `/v1/attendant/`, and that prefix requires it (mirrors the admin rule);<br>- `router.AnySession = driver, admin, attendant` is used only by `POST /v1/auth/logout` and `logout-all`;<br>- `/v1/me` stays `AnyRole`, so an attendant gets 403 there and uses `GET /v1/attendant/me`;<br>- the legal gate does not apply to attendants (like admins);<br>- `Login` refuses an attendant with `client_kind = mobile` (`403 auth.forbidden`); the mobile app has no attendant screen;<br>- every `/v1/attendant/*` request re-reads the place: retired or inactive gives `403 attendant.place_unavailable` | Design §7.7, §10 and developer call 6. The per-request place check ends access when a place is retired, with no session sweep |
| D15 | **Own session audience.**<br>- `jwt.AttendantAudience = "mypark-attendant"`; `jwt.AudienceFor(role authz.Role) string` returns it for attendants, else `jwt.Audience`.<br>- `Signer.Sign` sets `aud` from the role. `Verifier.Verify` accepts exactly one of the two audiences and returns it in `Claims.Audience`.<br>- `Authenticator.Authenticate` refuses (`401 auth.session_revoked`) when `claims.Audience != jwt.AudienceFor(row.Role)`.<br>- Rate limits: `ratelimit.AttendantScanUser` is 30 per minute, KeyUser, prefix `att_scan:`, not fail-open. `AttendantWriteUser` is 60 per minute, KeyUser, prefix `att_w:`, not fail-open.<br>- TTLs are unchanged | Design §10. A token minted for one audience is useless on the other surface, even if a role set were misconfigured |
| D16 | **Migration 00016 (`00016_staff_desk.sql`), forward-only, no Down:**<br>- the `users_role_check` swap and `attendant_place_id bigint references overflow_places (id)`, with the check `(role = 'attendant') = (attendant_place_id is not null)` and a partial index;<br>- `reservations.reopened_at timestamptz`, and the `reservations_window_check` swap to `lower_inc(hold_window) and not upper_inc(hold_window) and (reopened_at is not null or (lower(hold_window) < arrival_at and arrival_at < upper(hold_window)))`;<br>- the `arrival_exceptions` table (D17);<br>- `stays.issued_channel text not null default 'device' check in ('device','desk')`, `issued_by bigint references users (id)` and `plate_display text check (char_length between 2 and 15)`, with `stays_desk_check ((issued_channel = 'desk') = (issued_by is not null and plate_display is not null))`, `stays_desk_ticket_check (issued_channel <> 'desk' or credential_kind = 'ticket')` and the index `stays_desk_idx (lot_id, accepted_at desc, id desc) where issued_channel = 'desk'`;<br>- the `overflow_passes` table (D18);<br>- the `outbox_messages_template_check` swap: the 00015 list plus `reservation_reopened`, `desk_ticket`, `overflow_pass` and `attendant_invite`.<br>`revoke delete, truncate` on the two new tables; `revoke update` on `arrival_exceptions` | `device` and not `dispenser`: card and reservation stays enter at the gate too. Safe for the old code (the deploy is worker first): every new column is nullable or defaulted, and every swapped check is looser |
| D17 | **`arrival_exceptions`** columns:<br>- `id`, `public_id uuid default uuidv7() unique`, `lot_id`, and `reservation_id bigint not null unique references reservations`;<br>- `reason text check (char_length between 3 and 500)`;<br>- `reopen_minutes int check (between 5 and 30 and % 5 = 0)`;<br>- `previous_status text check in ('confirmed','expired_no_show')`, `previous_window tstzrange not null`, `previous_expired_at timestamptz`, `previous_blocked_until timestamptz`, and `reopened_window tstzrange not null`;<br>- `created_by bigint not null references users`, `created_at timestamptz not null` (business time, from `@now`);<br>- index `(lot_id, created_at desc, id desc)` | Design §6.4, plus the window history D3 needs. One row per reservation (developer call 10) |
| D18 | **`overflow_passes`** columns:<br>- `id`, `public_id`, `place_id`, `lot_id`, `plate_display` (2 to 15 characters), `code_hash bytea not null unique` (32 bytes), `delivery in ('email','print')`, `status in ('issued','inside','exited','void')`;<br>- `issued_by`, `issued_at`, `expires_at`, `checked_in_at` and `checked_in_by`, `checked_out_at` and `checked_out_by`, `voided_at` and `voided_by`, `updated_at`;<br>- the checks: `inside` and `exited` need `checked_in_*`, `exited` needs `checked_out_*`, and `void` needs `voided_*`;<br>- indexes `(place_id, status) where status in ('issued','inside')`, `(place_id, issued_at desc, id desc)` and `(lot_id, issued_at desc, id desc)`.<br>**There is no email column** | Design §6.3 lists `email`, but §10 says desk emails are kept only in the outbox (90 days). §10 wins, so the email travels only in the outbox row |
| D19 | **Emails** (new templates; `allNames`; the four constants in `notifications.go`). Walk-in emails have `UserID` nil and the locale from the request (default `es-DO`; the web form sends the UI locale).<br>- `reservation_reopened`: data `reservation_id`, `window_end` (lot time HH:MM), `window`, and the space keys. Subject "Tu reserva fue reabierta hasta las {{.window_end}}".<br>- `desk_ticket`: data `code` (scrubbed after send), `plate_display`, `entered_at`. Subject "Tu ticket de MyPark".<br>- `overflow_pass`: data `code` (grouped, scrubbed), `qr_token` (`MPPASS:…`, scrubbed), `place_name`, `place_address`, `place_map_url`, `plate_display`, `expires_at`. The dispatcher attaches the inline QR for `TplOverflowPass` as it does for `TplReservationConfirmed`.<br>- `attendant_invite`: data `code`, `first_name`, `place_name`.<br>The place link uses the key `place_map_url`, because the dispatcher deletes `map_url` from every payload (slice 2 F4). The secrets use only the scrubbed keys `code` and `qr_token`, so `outbox.sql` and `ScrubPendingForUser` stay unchanged | Design §6.5, §7.5, §7.6 and §10 |
| D20 | **Audit actions** (constants in `internal/features/audit/audit.go`). Before and after hold ids, statuses, windows and channels only, never a plate or an email (00004 "non-PII metadata only"):<br>- `reservation.arrival_exception` (entity `reservation`, with `before {status, window, expired_at}` and `after {status, window, space, block_lifted, exception_id}`);<br>- `stay.desk_admitted` (entity `stay`, `after {channel: desk, delivery}`);<br>- `overflow_pass.issued`, `.voided`, `.checked_in`, `.checked_out` and `.scanned` (entity `overflow_pass`; `scanned` has `after {outcome}`);<br>- `attendant.invited`, `.invitation_reissued`, `.invitation_accepted` and `.revoked` (entity `user`).<br>Admin actions take a reason (M4-7: arrival exception, desk admit, overflow send, pass void, attendant invite and revoke). Attendant actions use `actor_kind 'user'` with the attendant's `actor_user_id` and no reason | Design §3 anti-goals and §10. The `actor_kind` check stays unchanged |
| D21 | **Endpoints** (all `{data, meta}`; admin under `AdminOnly`; writes use `AdminWriteUser`):<br>- `POST /v1/admin/reservations/{id}/arrival-exceptions` returns `201 AdminReservationDetail`; `GET /v1/admin/arrival-exceptions?from&to&limit&cursor` returns `ArrivalException[]`;<br>- `POST /v1/admin/desk/tickets` and `POST /v1/admin/desk/overflow-passes`; `GET /v1/admin/desk/history?kind=ticket\|pass&limit&cursor` returns `DeskEntry[]`;<br>- `GET /v1/admin/overflow-places/{id}/passes?status&limit&cursor` returns `OverflowPass[]`; `POST /v1/admin/overflow-passes/{id}/void {reason}`;<br>- `GET /v1/admin/overflow-places/{id}/attendants`; `POST /v1/admin/overflow-places/{id}/attendants {email, first_name, last_name, locale?, reason}` (201 new, 200 reissued); `POST /v1/admin/attendants/{id}/revoke {reason}` (sets `status 'suspended'`; the per-request session check then refuses);<br>- `GET /v1/attendant/me`; `POST /v1/attendant/passes/scan {code}` (`AttendantScanUser`); `POST /v1/attendant/passes/{id}/check-in` and `/check-out` (`AttendantWriteUser`) | Design §8, plus the actions §7.7 and §10 need: pass void, the per-place passes list, attendant invite and revoke. Shapes are the builder's call (§14) |
| D22 | **The scan answers 200 with an outcome**, `{outcome: ok\|unknown\|wrong_place\|void\|exited\|expired, pass: AttendantPass \| null, next_action: check_in\|check_out\|null}`. `pass` (plate, status, times) is filled only when the outcome is `ok`, `void`, `exited` or `expired` and the pass belongs to the attendant's place. Every outcome writes `overflow_pass.scanned` in the same transaction. For `unknown` and `wrong_place`, `entity_id` is null and the hash is never stored | Design §10 says "every scan audited". An error answer would roll the audit row back. A wrong place never learns the plate |
| D23 | **Attendant invitation.**<br>- `auth.Accounts.CreateInvitedAttendant(ctx, actor, placeID int64, in InviteInput) (InviteResult, error)` mirrors `CreateInvitedAdmin`. It reuses the `admin_invite` code purpose and 48 h TTL, and the template is `attendant_invite`.<br>- A pending attendant of the same place is re-issued. Any other existing account (a driver, an admin, an attendant of another place) answers `409 user.email_taken`.<br>- `AcceptInvitation` accepts pending admin **or** attendant rows: `LockPendingAdminByEmail` becomes `LockPendingInviteeByEmail`, and `ActivateInvitedAdmin` becomes `ActivateInvitee` (role in `admin`, `attendant`).<br>- `overflow` reaches `auth` through a port, `overflow.AttendantInviter`, wired in `cmd/api/main.go` | Design §7.7 ("invitation email like admins"). The existing accept page and endpoint serve both roles |
| D24 | **Desk history** (`desk.History`) is one keyset query (`queries/desk.sql`, `ListDeskHistory`): a `union all` of desk stays and passes, ordered by `at desc, id desc`. Each row has `{kind: ticket\|pass, id, at, plate_display, delivery, status, place: {id, name} \| null, issued_by: {id, name}}`. `kind` filters. The admin stays list now shows desk plates: `AdminStay.plate_display` reads `coalesce(vehicle plate, stays.plate_display)`, which changes the value, not the shape | Design §7.6 "desk history DataTable" |
| D25 | **`OverflowPlace` gains `inside` and `issued_today`** (D11's two counts, read with the list, one `left join lateral`). They are required fields | Design §7.3 and §7.7 ("inside count"). Slice 1 left the inside count to this slice |
| D26 | **Web attendant surface.**<br>- Routes: `/{locale}/attendant/login` (public, `LoginForm heading="attendant" next="/attendant"`) and `/{locale}/attendant` (guarded by `requireAttendant`).<br>- The BFF is `app/api/attendant/v1/[...path]` with its own allow-list and `requireAttendantSession` (`GET /v1/attendant/me`), built from the same helpers as `handleAdminBff`. The `proxy.ts` matcher gains `/api/attendant/:path*`.<br>- `identify` in `lib/auth/guards.ts` redirects a `403 auth.forbidden` from `/v1/me` to `/{locale}/attendant`, so an attendant who signs in on the driver or admin login lands on the right page | Design §7.7. This mirrors the admin BFF, M4-8 |
| D27 | **Scanning.** `useBarcodeScanner` uses `BarcodeDetector` (formats `qr_code`) on a `getUserMedia({video: {facingMode: 'environment'}})` stream, sampling every 250 ms. It feature-detects and stops the tracks on unmount and after the first hit. The manual code field is always visible ("Escribir el código"). `lib/security-headers.ts` sets no `Permissions-Policy` today, and a test asserts the camera stays allowed | Design §7.7 and R3 |
| D28 | **Print views** (`TicketPrint`, `PassPrint`) render only inside the once-dialog's state, never from a URL or the query cache, and print through `window.print()` with `@media print` hiding the rest of the page.<br>- Ticket: the lot name, the grouped code in large monospace, "Paga en la estación de pago antes de salir", and the entry time.<br>- Pass: the QR (`qrcode` 1.5.4, `MPPASS:` payload), the grouped code, the place name and address, the map link as text, the plate, and "Válido hasta las 23:59 de hoy".<br>The mutation result is cleared (`mutation.reset()`) when the dialog closes | Design §14 (print layout is the builder's call) and the P5 secret rule of `OnceSecretDialog` |

## Global Constraints

- **Skills.**
  - Go: `golang-patterns`, `golang-pro`, `C:\Users\benja\.claude\skills\go-testing\SKILL.md`.
  - SQL: `supabase-postgres-best-practices`.
  - Web: `accessibility`, `react-best-practices`, `next-best-practices`, `tailwind-css-patterns`.
  - Every task: `superpowers:test-driven-development`. The repo docs win over any skill.
- **Contract first.**
  - Edit `apps/server/api/openapi.yaml`, run `npm run gen:contracts`, and commit `packages/contracts/src/openapi.d.ts`.
  - Errcodes: edit `errcodes.go` (the constant and the `catalog`, which `All()` sorts), then run `gox go generate ./internal/domain/errcodes/`.
  - Each new operation carries `x-mypark-pending: client-staff-desk` (and `pendingSliceID` in `cmd/api/openapi_test.go` gains `client-staff-desk`). The task that serves an operation removes its marker. `TestOpenAPI_NoPendingOperations` passes in Task 20.
- **Copy.**
  - UI copy goes through i18n only, with es-DO as the source.
  - Every new `errors.<code>` goes into all **four** locale files (web and mobile), with no mobile screen. Admin (`admin.*`, `nav.*`) and attendant (`attendant.*`) keys are web-only. No shared namespace (`SHARED_NAMESPACES` in `scripts/check-i18n-parity.mjs`) changes in this slice.
  - es-DO copy (exact):
    - "Registrar excepción de llegada"
    - "Tu reserva fue reabierta hasta las {time}"
    - "Tu ticket: {code} — paga en la estación de pago antes de salir"
    - "Admitir aquí"
    - "Enviar a un lugar alterno"
    - "Registrar entrada"
    - "Registrar salida"
    - "Excepciones de llegada"
    - "Mostrador"
    - "Lugares alternos"
    - "Encargados" (attendants), "Invitar encargado", "Pases", "Adentro", "Emitidos hoy", "Anular pase"
    - "Escribir el código", "Escanear pase"
  - English, proposed: "Log an arrival exception", "Your reservation was reopened until {time}", "Your ticket: {code} — pay at the pay station before you leave", "Admit here", "Send to an alternate place", "Check in", "Check out", "Arrival exceptions", "Desk", "Alternate places", "Attendants", "Invite attendant", "Passes", "Inside", "Issued today", "Void pass", "Type the code", "Scan pass".
- **Styling.** Tokens only (`check:tokens`), and no new token. No horizontal scroll at 360 px (`check:layout`). The attendant screen is phone-first and must work at 360 px.
- **Business time** comes from `clock.Clock` (`@now`), never SQL `now()`.
- **Migrations are forward-only** (`docs/policies.md` §2.4): no Down section and no Down test.
- **Post-commit side effects run after commit.** Emails go through the outbox in the transaction. Hooks and logs that claim a committed fact run after commit (`LogCommitted` pattern).
- **Concurrency tests overlap for real.**
  - Hold the contended lock from a test connection.
  - Poll `pg_stat_activity` and `pg_locks` through `db.Super` until every contender waits.
  - Release, then assert.
  - Each such test is shown to fail with the lock removed: the implementer reports the failing run in the task review.
- **Go commands** run from `apps/server` with `gox` and the test DB from the format model.
  - sqlc: `gox go tool sqlc generate -f internal/infrastructure/database/sqlc.yaml`.
- **Test scope (user rule).** Each task runs only its new tests and the tests of the code it changes. Full suites run only in Task 20. `expo install --check` drift is deferred to M5: report it, don't fix it.
- **Commits.**
  - Conventional commits with the scopes `server|contracts|web|mobile|docs`.
  - **No Co-Authored-By and no AI attribution**, even if a tool reminder asks for one.
  - One work-unit commit per task, about 400 hand-written lines at most (generated files don't count).
  - Never push or merge without the user's OK.
- **Deploy order** (Task 19 writes it down):
  1. Migrate job (00016).
  2. Worker. It knows the four new templates before the API enqueues them; an old worker would mark them dead as unknown.
  3. API.
  4. Web, right after the API.
  5. The review APK needs no rebuild (only error copy changed).

  The migration is safe for the old code (D16).

  `AdminReservationDetail` (`arrival_exception`, `reopenable_until`) and `OverflowPlace` (`inside`, `issued_today`) are strict zod objects, so an old admin bundle fails on the reservation detail and on Lugares alternos until the web is deployed.
- **Opus review:**
  - Task 3: migration and constraints.
  - Task 5: attendant role, audience and router.
  - Task 6: invitation and accept.
  - Task 7: reopen, with locks and money state.
  - Task 9: desk admit, with the occupancy lock.
  - Task 10: pass issue and void, with the capacity lock.
  - Task 12: attendant check-in, with the transition race and the audit.
  - Task 14: web attendant BFF and guards.

## Review Focus

1. **The reopen races the no-show job, or the driver books again at the same moment.**
   - Expected: exactly one outcome per race. Slot loads still match the holding reservations (`AssertSlotInvariant`), and there is no 23505 or 40P01.
   - Tests: Task 7 `TestReopen_RaceWithNoShowJob` and `TestReopen_RaceWithCreateSameDriver`.
2. **A reopened reservation is missed again.**
   - Expected: it is expired at the new window's end, not before. It counts once toward the block, and the second no-show email is sent (not deduped away).
   - Tests: Task 8 `TestNoShow_SkipsReopenedUntilNewWindowCloses` and `TestNoShow_ReopenedSendsSecondEmail`.
3. **The block undo.**
   - Input: the third no-show blocked the driver, and the admin then excuses it.
   - Expected: the block is lifted, the driver can book again, and a block set by a later no-show is kept.
   - Test: Task 7 `TestReopen_LiftsBlockOnlyWhenThisExpirySetIt`.
4. **An inside pass at midnight.**
   - Input: a car checked in at 23:50 leaves at 00:20.
   - Expected: check-out works, and the inside count goes back to 0. An issued pass scanned after midnight answers `expired`.
   - Test: Task 12 `TestCheckOut_AfterMidnight`.
5. **The last space at the desk and the dispenser at once.**
   - Expected: one admission, the other refused with `gate.lot_full`, and occupancy never above effective capacity.
   - Test: Task 9 `TestDeskAdmit_RaceWithDispenserForLastSpace`.

---

## File Structure

```
apps/server/
├─ api/openapi.yaml                                                       # T1 (markers removed T7–T12)
├─ cmd/api/{openapi_test.go (pendingSliceID), main.go (wiring)}           # T1, T5–T12
├─ cmd/api/{arrival_exception_test.go,arrival_exception_race_test.go,desk_test.go,desk_race_test.go,
│   overflow_passes_test.go,attendant_test.go,attendant_auth_test.go,scenario_staff_desk_test.go,authz_matrix_test.go}
├─ internal/domain/{errcodes/errcodes.go, authz/authz.go (RoleAttendant)}  # T1, T5
├─ internal/infrastructure/jwt/jwt.go (AttendantAudience, AudienceFor)   # T5
├─ internal/infrastructure/ratelimit/rules.go (Attendant* rules)          # T5
├─ internal/transport/http/router/router.go (AttendantOnly, AnySession)   # T5
├─ internal/infrastructure/database/
│  ├─ migrations/00016_staff_desk.sql, staff_desk_schema_test.go          # T3
│  └─ queries/{auth.sql,users.sql,reservations.sql,gate.sql,overflow.sql,desk.sql,audit.sql}, dbgen/  # T5–T12
├─ internal/features/auth/{authenticator.go,service_login.go,service_invite.go,ports.go,postgres/repo.go}  # T5, T6
├─ internal/features/notifications/{notifications.go,templates.go,dispatcher.go,templates/**}  # T4
├─ internal/features/reservations/{reopen.go,reopen_test.go,jobs.go,admin_read.go,admin_http.go,arrival_list.go,ports.go,postgres/repo.go}  # T7, T8
├─ internal/features/gate/{desk.go,desk_test.go,ports.go,admin.go,postgres/*}  # T9, T11
├─ internal/features/overflow/{passes.go,passes_test.go,passcode.go,attendants.go,attendant_http.go,http.go,admin.go}  # T6, T10, T12
├─ internal/features/desk/{history.go,http.go,http_test.go}               # T9–T11 (new package)
└─ internal/features/audit/audit.go                                       # T6–T12
packages/contracts/src/
├─ openapi.d.ts, error-codes.ts (generated)                               # T1
├─ m4/{admin.ts,monitoring.ts,config.ts}, desk/{desk.ts,attendant.ts,desk.test.ts} (new), fixtures/{m4.ts,desk.ts}, index.ts  # T2
apps/web/src/
├─ lib/attendant-bff/{allowlist.ts,handler.ts,require-attendant.ts,*.test.ts}, app/api/attendant/v1/[...path]/route.ts, proxy.ts  # T14
├─ lib/auth/guards.ts, lib/api/server.ts, app/[locale]/(public)/attendant/login/page.tsx, app/[locale]/(attendant)/attendant/{layout,page}.tsx  # T14
├─ features/attendant/{CheckInScreen.tsx,useBarcodeScanner.ts,ManualCodeForm.tsx,api.ts,*.test.tsx}  # T15
├─ features/admin/reservations/{ArrivalExceptionAction.tsx,ReservationDetail.tsx}, features/admin/arrival-exceptions/*, app/[locale]/(admin)/admin/arrival-exceptions/page.tsx  # T16
├─ features/admin/desk/{DeskPage.tsx,AdmitForm.tsx,SendForm.tsx,TicketPrint.tsx,PassPrint.tsx,DeskHistory.tsx,*.test.tsx}, app/[locale]/(admin)/admin/desk/page.tsx  # T17, T18
├─ features/admin/places/{PlaceDetail.tsx,PlacePasses.tsx,PlaceAttendants.tsx}, app/[locale]/(admin)/admin/settings/places/[id]/page.tsx  # T18
├─ components/shell/{nav-items.ts,NavIcon.tsx,Sidebar.test.tsx}, lib/admin-bff/{allowlist.ts,allowlist.test.ts}  # T16–T18
└─ i18n/messages/{en,es-DO}.json                                          # T1, T14–T18
apps/mobile/src/lib/i18n/locales/{en,es-DO}.json                          # T1 (errors.* only)
docs/{spec.md,architecture.md,policies.md,client-changes-demo-script.md}, CLAUDE.md  # T19
```

---

## Task 1: Contract: openapi, error codes and error copy

D1, D8, D11 to D13, D21, D22 and D25. About 400 lines of yaml.

**Files:**
- Modify: `apps/server/api/openapi.yaml`, `internal/domain/errcodes/errcodes.go`, `cmd/api/openapi_test.go` (`pendingSliceID`), `packages/contracts/src/{openapi.d.ts,error-codes.ts}` (generated), `packages/contracts/src/m4.types.test.ts`, the four locale files.

**Interfaces:**
- **Schemas** (all `additionalProperties: false`):
  - `ArrivalException {id, created_at, reservation_id, arrival_at, plate_display, driver_name, reason, reopen_minutes, reopened_window: {start, end}, previous_status: confirmed|expired_no_show, created_by: {id, name}, reservation_status}`.
  - `AdminReservationDetail` gains `arrival_exception` (`oneOf [ArrivalException, null]`) and `reopenable_until` (date-time or null), both required.
  - `ArrivalExceptionRequest {reason (3–500), reopen_minutes (enum 5, 10, 15, 20, 25, 30; optional, default 15)}`.
  - `DeskTicketRequest {plate, email?, locale? (es-DO|en), delivery: email|print, reason}`; `DeskTicketResult {stay: AdminStayDetail, ticket_code}`.
  - `OverflowPassRequest {place_id, plate, email?, locale?, delivery, reason}`; `OverflowPass {id, place_id, plate_display, delivery, status: issued|inside|exited|void, issued_at, expires_at, checked_in_at, checked_out_at, voided_at, issued_by: {id, name}}`; `OverflowPassResult {pass, pass_code, place: OverflowPlace}`.
  - `OverflowPlace` gains required `inside` and `issued_today` (integers ≥ 0).
  - `DeskEntry` per D24.
  - `Attendant {id, email, first_name, last_name, status: pending_verification|active|suspended, created_at}`; `AttendantInviteRequest {email, first_name, last_name, locale?, reason}`.
  - `AttendantMe {user: {id, first_name, last_name}, place: {id, name, address, map_url, capacity, inside, issued_today}}`.
  - `PassScanRequest {code (1–40 characters)}`; `PassScanResult` per D22; `AttendantPass {id, plate_display, status, issued_at, expires_at, checked_in_at, checked_out_at}`.
- The operations of D21, each marked `x-mypark-pending: client-staff-desk`, documenting their 4xx codes. Attendant paths are tagged `attendant`, and their security is bearer with the description "audience mypark-attendant".
- **Errcodes (9):**
  - `ArrivalExceptionNotEligible "arrival_exception.not_eligible"` and `ArrivalExceptionExists "arrival_exception.exists"`;
  - `OverflowPassNotFound "overflow_pass.not_found"`, `OverflowPassPlaceFull "overflow_pass.place_full"`, `OverflowPassPlaceUnavailable "overflow_pass.place_unavailable"`, `OverflowPassInvalidState "overflow_pass.invalid_state"` and `OverflowPassExpired "overflow_pass.expired"`;
  - `AttendantNotFound "attendant.not_found"` and `AttendantPlaceUnavailable "attendant.place_unavailable"`.
- **Error copy** (es-DO; en proposed):
  - `arrival_exception.not_eligible`: "Esta reserva no se puede reabrir." The web picks a detail by `details.reason`: `too_late` "Pasaron más de 2 horas desde la llegada.", `window_open` "La ventana de llegada sigue abierta.", `status` "La reserva ya no está pendiente de llegada.", `account` "La cuenta del conductor no está activa."
  - `arrival_exception.exists`: "Esta reserva ya tuvo una excepción de llegada."
  - `overflow_pass.place_full`: "El lugar alterno está lleno ({capacity} espacios)."
  - `overflow_pass.place_unavailable`: "Ese lugar alterno no está disponible."
  - `overflow_pass.invalid_state`: "El pase no permite esa acción."
  - `overflow_pass.expired`: "Este pase venció a medianoche."
  - `overflow_pass.not_found` and `attendant.not_found`: "No encontramos ese pase." and "No encontramos ese encargado."
  - `attendant.place_unavailable`: "Tu lugar alterno ya no está activo. Habla con el parqueo."

- [ ] **Step 1: Write the failing tests**

```ts
// m4.types.test.ts
expectTypeOf<Schemas['AdminReservationDetail']['arrival_exception']>().toEqualTypeOf<Schemas['ArrivalException'] | null>()
expectTypeOf<Schemas['OverflowPlace']['inside']>().toEqualTypeOf<number>()
expectTypeOf<Schemas['PassScanResult']['outcome']>().toEqualTypeOf<'ok' | 'unknown' | 'wrong_place' | 'void' | 'exited' | 'expired'>()
expectTypeOf<Schemas['DeskTicketRequest']['delivery']>().toEqualTypeOf<'email' | 'print'>()
```

- [ ] **Step 2: Run** `npm run typecheck -w packages/contracts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Edit the yaml and run `npm run gen:contracts`. Add the errcodes and run go generate. Add the copy to the four locale files.
- [ ] **Step 4: Run** `npm run typecheck -w packages/contracts && npm run check:i18n && gox go test ./internal/domain/errcodes/ ./cmd/api/ -run 'OpenAPI|Errcodes'`. Expected: PASS. The pending markers keep `TestOpenAPI_CoversRegisteredRoutes` green, and the web and mobile translate-error tests still count 18 M3 codes.
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): publish the staff desk contract"`

---

## Task 2: Contracts: zod schemas, fixtures and audit lists

D20, D21, D22, D24 and D25. About 300 lines.

**Files:**
- Create: `packages/contracts/src/desk/{desk.ts,attendant.ts,desk.test.ts}` (a feature folder, like `spaces/`), `fixtures/desk.ts`.
- Modify: `m4/admin.ts` (`adminReservationDetailSchema`), `m4/config.ts` (`overflowPlaceSchema`), `m4/monitoring.ts` (`AUDIT_ENTITY_TYPES` gains `overflow_pass`; `AUDIT_ACTION_PREFIXES` gains `attendant.` and `overflow_pass.`, staying sorted), `m4/monitoring.test.ts` (prefix count 18 → 20), `fixtures/{m4.ts,index.ts}`, `index.ts`.
- Modify (compile fixes only): web tests that build `OverflowPlace` or `AdminReservationDetail` literals now use the fixtures.

**Interfaces:**

```ts
// desk/desk.ts
export const DESK_DELIVERIES = ['email', 'print'] as const;
export const PASS_STATUSES = ['issued', 'inside', 'exited', 'void'] as const;
export const REOPEN_MINUTES = [5, 10, 15, 20, 25, 30] as const;
export const arrivalExceptionSchema, arrivalExceptionRequestSchema   // reason via reasonField (3–500, trimmed)
export const deskTicketRequestSchema    // {plate: plateField, delivery, email: optional email (required when delivery 'email', via superRefine → field 'email' rule 'required'), locale?, reason}
export const deskTicketResultSchema, overflowPassSchema, overflowPassRequestSchema, overflowPassResultSchema, deskEntrySchema
/** `ABCD-EFGH-JKMN-PQRS`: the grouped form of a 16-character code; any other input is returned unchanged. */
export function groupCode(code: string): string;
/** The QR payload of a pass. */
export function passQrPayload(code: string): string;   // 'MPPASS:' + code without dashes
// desk/attendant.ts
export const SCAN_OUTCOMES = ['ok', 'unknown', 'wrong_place', 'void', 'exited', 'expired'] as const;
export const attendantMeSchema, attendantPassSchema, passScanResultSchema, attendantSchema, attendantInviteRequestSchema
// m4/admin.ts: adminReservationDetailSchema += { arrival_exception: arrivalExceptionSchema.nullable(), reopenable_until: z.string().nullable() }
// m4/config.ts: overflowPlaceSchema += { inside: z.number().int().min(0), issued_today: z.number().int().min(0) }
```
- **Fixtures:**
  - `arrivalExceptionFixture` (reopened 10:30 to 10:45, reason "Fila en la entrada");
  - `adminReservationDetailFixture` gains `arrival_exception: null` and `reopenable_until: null`, plus a `reopenableReservationDetailFixture` (`expired_no_show`, `reopenable_until` set);
  - `overflowPassFixture`, `deskTicketResultFixture` (code `ABCDEFGHJKMNPQRS`), `overflowPassResultFixture` and `deskEntryFixtures` (one of each kind);
  - `attendantMeFixture` (place "Parqueo Plaza Colonial", inside 3, capacity 20) and `passScanOkFixture`.

- [ ] **Step 1: Write the failing tests**

```ts
test('groupCode groups 16 characters by four and leaves other input alone')
test('passQrPayload strips dashes and prefixes MPPASS:')
test('deskTicketRequestSchema requires email when delivery is email, not when print')
test('deskTicketRequestSchema refuses a 16-character plate and a 2-character reason')
test('arrivalExceptionRequestSchema accepts 5..30 by 5 and refuses 7')
test('adminReservationDetailSchema refuses a missing reopenable_until; overflowPlaceSchema refuses a missing inside')
test('passScanResultSchema accepts pass null for unknown')
test('AUDIT_ACTION_PREFIXES has 20 sorted entries including attendant. and overflow_pass.')
```

- [ ] **Step 2: Run** `npm test -w packages/contracts`. Expected: FAIL.
- [ ] **Step 3: Implement** the schemas, helpers and fixtures. Export them from `index.ts`.
- [ ] **Step 4: Run** `npm test -w packages/contracts && npm run typecheck -w packages/contracts -w apps/web -w apps/mobile`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): add the staff desk schemas, helpers and fixtures"`

---

## Task 3: Go: migration 00016

**Opus review.** D16 to D18. About 200 lines.

**Files:**
- Create: `internal/infrastructure/database/migrations/00016_staff_desk.sql`, `internal/infrastructure/database/staff_desk_schema_test.go`.

**Interfaces:** the migration is exactly D16, D17 and D18. The header comment states why it is safe for the running old code (D16) and that it is forward-only. Copy the template list from 00015 and append the four new names.

- [ ] **Step 1: Write the failing tests**

```go
func TestMigration_StaffDeskOldInsertsStillWork(t *testing.T) // an old-style stays insert (no new columns) → issued_channel 'device'; old reservation insert → reopened_at null; old user insert → role driver ok
func TestUsers_AttendantNeedsPlace(t *testing.T)               // role attendant with attendant_place_id null → 23514; driver with a place → 23514; attendant with a place → ok
func TestReservations_ReopenedWindowCheck(t *testing.T)         // window after arrival with reopened_at null → 23514; same with reopened_at set → ok; '(]' bounds → 23514 either way
func TestArrivalExceptions_OnePerReservation(t *testing.T)     // second row same reservation → 23505; reopen_minutes 7 → 23514; reason "ab" → 23514; update as mypark_app → permission denied
func TestStays_DeskColumns(t *testing.T)                      // desk without issued_by → 23514; desk with credential_kind employee_card → 23514; device with plate_display → 23514
func TestOverflowPasses_StatusChecks(t *testing.T)            // inside without checked_in_at → 23514; void without voided_by → 23514; duplicate code_hash → 23505; delete as mypark_app → permission denied
func TestOutbox_StaffDeskTemplatesAllowed(t *testing.T)       // the four new names and every 00015 name insert ok; 'nope' → 23514
```

- [ ] **Step 2: Run** `gox go test ./internal/infrastructure/database/ -run 'StaffDesk|Attendant|Reopened|ArrivalExceptions|DeskColumns|OverflowPasses|StaffDeskTemplates'`. Expected: FAIL.
- [ ] **Step 3: Implement** the migration.
- [ ] **Step 4: Run** the step-2 command, then `gox go test ./internal/infrastructure/database/...`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the staff desk schema (attendants, arrival exceptions, desk stays, overflow passes)"`

---

## Task 4: Go: the four email templates and the pass QR attachment

D19. About 250 lines, most of it template copy.

**Files:**
- Create: `internal/features/notifications/templates/{es-DO,en}/{reservation_reopened,desk_ticket,overflow_pass,attendant_invite}.{subject.txt,txt,html}`.
- Modify: `notifications.go` (`TplReservationReopened`, `TplDeskTicket`, `TplOverflowPass`, `TplAttendantInvite`), `templates.go` (`allNames`), `dispatcher.go` (the inline QR also for `TplOverflowPass`), `templates_test.go`, `dispatcher_test.go`.

**Interfaces** (es-DO copy, exact):
- `reservation_reopened`:
  - subject "Tu reserva fue reabierta hasta las {{.window_end}}";
  - body "Registramos una excepción de llegada para tu reserva. Tu código QR vuelve a funcionar en la entrada hasta las {{.window_end}}." followed by the slice 2 space lines (`space_code` or `space_pending`).
- `desk_ticket`:
  - subject "Tu ticket de MyPark";
  - body "Tu ticket: {{.code}} — paga en la estación de pago antes de salir." and "Placa: {{.plate_display}} · Entrada: {{.entered_at}}".
- `overflow_pass`:
  - subject "Tu pase para {{.place_name}}";
  - body "Te enviamos a {{.place_name}}, {{.place_address}}. Muestra este código QR al llegar y al salir. Código: {{.code}}. Válido hasta las 23:59 de hoy.", plus "Abrir en mapas: {{.place_map_url}}" when it is set;
  - the HTML shows the inline QR (`cid:qr`).
- `attendant_invite`:
  - subject "Te invitaron como encargado de {{.place_name}}";
  - body "Te invitaron como encargado de {{.place_name}} en MyPark. Usa este código para activar tu cuenta y definir tu contraseña. Vence en 48 horas." followed by "Tu código es:" and `{{.code}}`.
- English, proposed: "Your reservation was reopened until {{.window_end}}", "Your MyPark ticket", "Your pass for {{.place_name}}", "You were invited as the attendant of {{.place_name}}", with matching bodies.

- [ ] **Step 1: Write the failing tests**

```go
func TestTemplates_Reopened(t *testing.T)        // es-DO subject "Tu reserva fue reabierta hasta las 10:45"; space line present with space_code, pending line with space_pending
func TestTemplates_DeskTicket(t *testing.T)      // body contains "Tu ticket: ABCD-EFGH-JKMN-PQRS — paga en la estación de pago antes de salir"
func TestTemplates_OverflowPass(t *testing.T)    // html escapes a crafted place_name; "Abrir en mapas" only with place_map_url
func TestTemplates_AttendantInvite(t *testing.T)
func TestDispatcher_OverflowPassAttachesQR(t *testing.T)  // inline qr part present, built from qr_token; place_map_url survives (map_url deletion does not touch it)
```
`TestTemplates_ParityAndRender` covers the new names once they are in `allNames`.

- [ ] **Step 2: Run** `gox go test ./internal/features/notifications/... -run 'Templates|Dispatcher'`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command, then `gox go test ./cmd/worker/`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the reopen, desk ticket, overflow pass and attendant invite emails"`

---

## Task 5: Go: the attendant role, its audience and its routes

**Opus review.** D14 and D15. About 300 lines.

**Files:**
- Modify: `internal/domain/authz/authz.go`, `internal/infrastructure/jwt/jwt.go` (+ test), `internal/transport/http/router/router.go` (+ test), `internal/infrastructure/ratelimit/rules.go`, `internal/features/auth/{authenticator.go,service_login.go,http.go}` (+ tests), `cmd/api/authz_matrix_test.go`.
- Create: `cmd/api/attendant_auth_test.go`.

**Interfaces:**

```go
// authz
const RoleAttendant Role = "attendant"
// jwt
const AttendantAudience = "mypark-attendant"
func AudienceFor(role authz.Role) string
type Claims struct { /* … */ Audience string }
// router
var AttendantOnly = []authz.Role{authz.RoleAttendant}
var AnySession   = []authz.Role{authz.RoleDriver, authz.RoleAdmin, authz.RoleAttendant}
const attendantPrefix = "/v1/attendant/"
// validate: under attendantPrefix the Roles must equal AttendantOnly; AttendantOnly anywhere else panics;
// AnySession is allowed only on "POST /v1/auth/logout" and "POST /v1/auth/logout-all".
// ratelimit
var AttendantScanUser  = Rule{Name: "attendant_scan_user", Limit: 30, Window: time.Minute, Key: KeyUser, Prefix: "att_scan:"}
var AttendantWriteUser = Rule{Name: "attendant_write_user", Limit: 60, Window: time.Minute, Key: KeyUser, Prefix: "att_w:"}
```
- `Login`: a user with role `attendant` and `ClientKind` mobile answers `403 auth.forbidden` after the password check. That keeps the timing equal, and the failed-login audit is not written.

- [ ] **Step 1: Write the failing tests**

```go
func TestSign_AudienceFollowsRole(t *testing.T)                  // driver/admin → "mypark"; attendant → "mypark-attendant"; Verify returns it
func TestVerify_RefusesUnknownAudience(t *testing.T)             // token with aud "other" → ErrInvalid
func TestRouter_AttendantPrefixRules(t *testing.T)               // /v1/attendant/x with AnyRole → panic; /v1/me with AttendantOnly → panic; AnySession on /v1/me → panic
func TestAuthenticate_AudienceMustMatchRole(t *testing.T)        // attendant row + token signed with aud "mypark" → 401 auth.session_revoked; driver row + attendant aud → 401
func TestAttendantAuth_CannotReachDriverOrAdmin(t *testing.T)    // attendant token: GET /v1/me → 403; GET /v1/admin/dashboard → 403; POST /v1/auth/logout → 204
func TestLogin_AttendantOnMobileForbidden(t *testing.T)          // client_kind mobile → 403 auth.forbidden; web → 200 with aud mypark-attendant
func TestLegal_AttendantExempt(t *testing.T)                     // attendant with no legal acceptance reaches an /v1/attendant/ route (Task 12 route; here a test-only route on a fresh router)
```
`TestAuthzMatrix_*` gains the attendant column: every route answers 403 to an attendant token, except the `AttendantOnly` and `AnySession` routes.

- [ ] **Step 2: Run** `gox go test ./internal/infrastructure/jwt/ ./internal/transport/http/router/ ./internal/features/auth/ ./cmd/api/ -run 'Audience|Attendant|Router_|Authz'`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command, then `gox go test ./internal/features/auth/... ./cmd/api/ -run 'Login|Logout|Refresh|Me|Authz'`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the attendant role with its own token audience and route prefix"`

---

## Task 6: Go: attendant invitation, accept, list and revoke

**Opus review.** D14, D20, D21 and D23. About 350 lines.

**Files:**
- Modify: `internal/features/auth/{service_invite.go,ports.go,postgres/repo.go}`, `queries/{auth.sql,users.sql}`, `dbgen/*`, `internal/features/audit/audit.go` (the `attendant.*` actions).
- Create: `internal/features/overflow/{attendants.go,attendant_http.go}`.
- Modify: `overflow/http.go` (register), `cmd/api/main.go` (wire the `overflow.AttendantInviter` port).
- Test: `internal/features/auth/accounts_test.go`, `cmd/api/attendant_test.go`.

**Interfaces:**

```go
// auth
func (a accounts) CreateInvitedAttendant(ctx context.Context, actor authz.Principal, placeID int64, in InviteInput) (InviteResult, error)
// Repo: InsertInvitedAttendant(ctx, a NewAdmin, placeID int64) (UserRow, error)
//       LockPendingInviteeByEmail(ctx, email string) (UserRow, bool, error)   // replaces LockPendingAdminByEmail; role in (admin, attendant)
//       ActivateInvitee(ctx, id int64, hash string, now time.Time) (bool, error) // replaces ActivateInvitedAdmin
// UserRow gains AttendantPlaceID int64 (0 for none)
// overflow
type AttendantInviter interface {
	CreateInvitedAttendant(ctx context.Context, actor authz.Principal, placeID int64, in auth.InviteInput) (auth.InviteResult, error)
}
type Attendant struct{ ID uuid.UUID; Email, FirstName, LastName, Status string; CreatedAt time.Time }
func (a *Admin) ListAttendants(ctx context.Context, p authz.Principal, placeID uuid.UUID) ([]Attendant, error)
func (a *Admin) InviteAttendant(ctx context.Context, p authz.Principal, placeID uuid.UUID, in AttendantInviteInput) (Attendant, bool, error) // created flag → 201 or 200
func (a *Admin) RevokeAttendant(ctx context.Context, p authz.Principal, userID uuid.UUID, rawReason string) (Attendant, error)
```
- The invite rules:
  - It needs a live, active place; otherwise `409 overflow_pass.place_unavailable`. The invite runs in one transaction with the place lock (`LockOverflowPlace`), so a concurrent retire cannot leave a pending invitee on a retired place.
  - The audit is `attendant.invited` or `attendant.invitation_reissued`, with `after {place_id}` and the reason.
- Accepting writes `attendant.invitation_accepted` for an attendant (and `admin.invitation_accepted` for an admin, unchanged).
- Revoke sets `status = 'suspended'` (from `pending_verification` or `active`) and writes `attendant.revoked` with the reason. A non-attendant id answers `404 attendant.not_found`.

- [ ] **Step 1: Write the failing tests**

```go
func TestInviteAttendant_CreatesPendingBoundToPlace(t *testing.T) // 201; outbox attendant_invite with place_name; audit attendant.invited with reason; user role attendant, place set
func TestInviteAttendant_ReissueAndConflicts(t *testing.T)        // same place pending → 200 reissued, old code dead; other place → 409 user.email_taken; active driver email → 409
func TestInviteAttendant_RetiredOrInactivePlace(t *testing.T)     // → 409 overflow_pass.place_unavailable
func TestAcceptInvitation_Attendant(t *testing.T)                 // accept → active; login web → aud mypark-attendant; admin accept unchanged
func TestRevokeAttendant(t *testing.T)                             // → suspended; the attendant's next POST /v1/auth/logout → 403 auth.account_suspended; driver id → 404 attendant.not_found; reason "ab" → 422 admin.reason_required
func TestListAttendants_OnlyThatPlace(t *testing.T)
```

- [ ] **Step 2: Run** `gox go test ./internal/features/auth/ ./cmd/api/ -run 'Attendant|AcceptInvitation'`. Expected: FAIL.
- [ ] **Step 3: Implement.** Remove the pending markers of the three attendants operations.
- [ ] **Step 4: Run** the step-2 command, then `gox go test ./internal/features/auth/... ./cmd/api/ -run 'Invite|Admins|OpenAPI'`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): invite, list and revoke overflow place attendants"`

---

## Task 7: Go: reopen a reservation with an arrival exception

**Opus review.** D1 to D6, D20; Review Focus 1 and 3. About 400 lines.

**Files:**
- Create: `internal/features/reservations/{reopen.go,reopen_test.go}`, `cmd/api/{arrival_exception_test.go,arrival_exception_race_test.go}`.
- Modify: `admin_http.go` (the route), `ports.go`, `postgres/repo.go`, `queries/reservations.sql`, `dbgen/*`, `internal/features/audit/audit.go` (`ReservationArrivalException = "reservation.arrival_exception"`).

**Interfaces:**

```go
const (
	reopenMaxDelay       = 2 * time.Hour
	defaultReopenMinutes = 15
)
type ReopenInput struct{ Reason string; ReopenMinutes int } // 0 → default
// ReopenWindow is D3: [floor5(now), Ceil5(now + minutes)).
func ReopenWindow(now time.Time, minutes int) Window
func (s *Service) ReopenArrival(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, in ReopenInput) (AdminReservationDetail, error)
// Repo additions
LockUserForReopen(ctx context.Context, userID int64) (status string, blockedUntil *time.Time, err error)     // FOR NO KEY UPDATE
HasOtherActive(ctx context.Context, userID, reservationID int64) (bool, error)
Reopen(ctx context.Context, id int64, w Window, space *int64, waitingSince *time.Time, now time.Time) error   // status confirmed, expired_at null, reopened_at now, hold_window w, space_assigned_at
InsertArrivalException(ctx context.Context, e NewArrivalException) (uuid.UUID, error)
ArrivalExceptionExists(ctx context.Context, reservationID int64) (bool, error)
LiftBlockIfSetAt(ctx context.Context, userID int64, until time.Time) (bool, error) // set null where reservation_blocked_until = @until
```
- The order of operations and the locks are exactly D6. The eligibility checks of D1 run after the reservation lock, on the re-read row, in this order: exists, status, window, too late, account.
- `HasOtherActive` runs after the user lock. The capacity, closure, space, block, row, audit and email steps follow D4 and D5.

- [ ] **Step 1: Write the failing tests**

```go
func TestReopenWindow_Aligned(t *testing.T)                    // 10:31:20 +15 → [10:30, 10:50); 10:30:00 +15 → [10:30, 10:45); +5 at 10:44:59 → [10:40, 10:50)
func TestReopen_FromNoShow(t *testing.T)                       // expired_no_show at 10:20 (arrival 10:00), reopen at 10:31 → 201; status confirmed, window [10:30,10:50), expired_at null, space E001, slots +1, outbox reservation_reopened window_end "10:50", audit with reason; QR (same token) at the entry gate → check-in
func TestReopen_FromConfirmedClosedWindow(t *testing.T)       // job not run yet: old slots released (−1) and new held (+1); AssertSlotInvariant
func TestReopen_Eligibility(t *testing.T)                      // arrival 2h01m ago → not_eligible too_late; window open → window_open; completed → status; suspended driver → account; second reopen → arrival_exception.exists; reopen_minutes 7 → 422; reason "ab" → 422 admin.reason_required
func TestReopen_CapacityAndClosure(t *testing.T)               // cap full in the new window → 409 reservation.capacity_reached, nothing written; closure overlapping → 409 reservation.facility_closed
func TestReopen_DriverBookedAgain(t *testing.T)               // another pending reservation → 409 reservation.active_exists (no 23505)
func TestReopen_NoFreeSpaceWaits(t *testing.T)                 // every standard space occupied → confirmed, space null, waiting_since now, one open space_unassigned; email space_pending "1"
func TestReopen_LiftsBlockOnlyWhenThisExpirySetIt(t *testing.T) // third no-show set the block → reopen lifts it, create then 201; a later no-show's block (later until) → kept, block_lifted false
func TestReopen_SendsFullFrame(t *testing.T)                   // SSE spaces subscriber gets a full frame with the space reserved
```
```go
// cmd/api/arrival_exception_race_test.go: each test holds the lock from a test connection, polls pg_locks through db.Super, then releases.
func TestReopen_RaceWithNoShowJob(t *testing.T)     // confirmed with closed window; the test conn locks the reservation row and, inside it, applies the job's expire (status, expired_at, DecSlots); reopen waits; commit → reopen sees expired_no_show and takes that path; slots match (no double −1)
func TestReopen_RaceWithCreateSameDriver(t *testing.T) // test conn holds the user row FOR NO KEY UPDATE; reopen and a new create start; release → exactly one 201, the other 409 (active_exists); no 40P01
func TestReopen_TwoAdminsAtOnce(t *testing.T)         // → one 201, one 409 arrival_exception.exists
```

- [ ] **Step 2: Run** `gox go test ./internal/features/reservations/ ./cmd/api/ -run 'ReopenWindow|Reopen_'`. Expected: FAIL.
- [ ] **Step 3: Implement.** Remove the pending marker of the POST operation.
- [ ] **Step 4: Run** the step-2 command with `-race`, then `gox go test -race ./cmd/api/ -run 'NoShow|Cancel|AssignedSpace|Gate'`. Expected: PASS. Then remove the user lock (and, separately, the re-read after the reservation lock). Show that `TestReopen_RaceWithCreateSameDriver` (40P01) and `TestReopen_RaceWithNoShowJob` fail, and report both runs.
- [ ] **Step 5: Commit** `git commit -m "feat(server): reopen a missed reservation with an arrival exception"`

---

## Task 8: Go: re-expiry, the exceptions list and the admin detail fields

D7, D8 and D21; Review Focus 2. About 250 lines.

**Files:**
- Create: `internal/features/reservations/arrival_list.go`.
- Modify: `jobs.go` (`expireNoShowOne`), `admin_read.go`, `admin_http.go`, `postgres/repo.go`, `queries/reservations.sql` (`LockDueNoShow` returns `reopened_at`; `ListArrivalExceptions`; the detail read joins `arrival_exceptions`), `dbgen/*`.
- Test: `internal/features/reservations/jobs_test.go`, `cmd/api/arrival_exception_test.go`.

**Interfaces:**
- `DueNoShow` gains `ReopenedAt *time.Time`. The email goes through `send` with `reservation_no_show:<public_id>:reopened` when it is set, else through `enqueue` as today.
- `AdminReservationDetail` gains `ArrivalException *ArrivalExceptionView` and `ReopenableUntil *time.Time`, computed by `reopenableUntil(row, hasException bool, now time.Time) *time.Time` (D8).
- `ListArrivalExceptions(ctx, p, lotID int64, f ArrivalExceptionFilter) ([]ArrivalExceptionView, string, error)`: the keyset is `(created_at desc, id desc)`, with `from` and `to` as lot-local days, as in the reservations list (`parseDay`).

- [ ] **Step 1: Write the failing tests**

```go
func TestNoShow_SkipsReopenedUntilNewWindowCloses(t *testing.T) // reopened [10:30,10:50): job at 10:49 → untouched; at 10:50 → expired_no_show
func TestNoShow_ReopenedSendsSecondEmail(t *testing.T)          // two reservation_no_show outbox rows (keys …:<id> and …:<id>:reopened); CountNoShows counts the reservation once
func TestNoShow_ReopenedCountsOnceTowardBlock(t *testing.T)     // two earlier no-shows + this one missed twice → blocked exactly once at the threshold
func TestAdminDetail_ReopenableUntil(t *testing.T)              // expired_no_show 1h after arrival → arrival+2h; after the exception → null and arrival_exception filled; checked_in → null
func TestListArrivalExceptions(t *testing.T)                    // newest first, driver_name and created_by name, ?from/to by lot day, paging
```

- [ ] **Step 2: Run** `gox go test ./internal/features/reservations/ ./cmd/api/ -run 'NoShow_|ReopenableUntil|ListArrivalExceptions'`. Expected: FAIL.
- [ ] **Step 3: Implement.** Remove the pending marker of the list operation.
- [ ] **Step 4: Run** the step-2 command, then `gox go test ./cmd/api/ -run 'AdminReservation|NoShow|OpenAPI'`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): list arrival exceptions and expire a reopened reservation once more"`

---

## Task 9: Go: admit a walk-in at the desk

**Opus review.** D9, D10, D19 and D20; Review Focus 5. About 350 lines.

**Files:**
- Create: `internal/features/gate/{desk.go,desk_test.go}`, `internal/features/desk/{http.go,http_test.go}` (new package; the tickets route here, the rest in Tasks 10 and 11), `cmd/api/{desk_test.go,desk_race_test.go}`.
- Modify: `gate/ports.go` (`NewStay` fields), `gate/postgres/*` (the `InsertStay` arguments), `gate/admin.go` (`NewAdmin` takes a `notifications.Notifier`), `queries/gate.sql` (`InsertStay` writes `issued_channel`, `issued_by` and `plate_display`), `dbgen/*`, `internal/features/audit/audit.go` (`StayDeskAdmitted = "stay.desk_admitted"`), `cmd/api/main.go`.

**Interfaces:**

```go
// gate
type DeskAdmitInput struct {
	Plate, Email, Locale string
	Delivery             string // "email" | "print"
	Reason               string
}
type DeskAdmitResult struct {
	Stay       AdminStayDetail `json:"stay"`
	TicketCode string          `json:"ticket_code"` // returned once, never stored or logged
}
func (a *Admin) AdmitAtDesk(ctx context.Context, p authz.Principal, lotID int64, in DeskAdmitInput) (DeskAdmitResult, error)
// NewStay += Status Status (zero → StatusEntryPending), EnteredAt time.Time, IssuedChannel string (zero → "device"), IssuedBy int64, PlateDisplay string
// desk
type Handler struct{ /* gate *gate.Admin; passes *overflow.Passes; history *History; pilot; v; log */ }
func (h *Handler) Register(r *router.Router) // POST /v1/admin/desk/tickets (AdminWriteUser) here
```
- The validation order: reason (`admin.ParseReason`), plate (`vehicles.NormalizePlate`, 422 `plate`), delivery (`oneof`), then email (`required` and `email` when delivery is `email`) and locale (`oneof es-DO en`, default `es-DO`).
- The transaction: `admin.SetTxLimits`, `tariffAt`, `LockLotOccupancy`, `refusal`, `InsertStay`, `BumpOccupancy`, `NotifyLotChanged`, audit, then the email. The `desk_ticket` email data `code` is the grouped code, and the dedupe key is `desk_ticket:<stay public_id>`.

- [ ] **Step 1: Write the failing tests**

```go
func TestDeskAdmit_EmailDelivery(t *testing.T)      // 201; ticket_code 16 Crockford chars; stay active, issued_channel desk, entered_at now, plate_display "A123456"; lot occupied +1; outbox desk_ticket to the email, code grouped; audit stay.desk_admitted with reason, no plate or email in before/after
func TestDeskAdmit_PrintIgnoresEmail(t *testing.T)  // delivery print + email → no outbox row
func TestDeskAdmit_PaysAndExitsAtPayStation(t *testing.T) // pay-station scan with the code → priced from entered_at; cash → exit credential → exited
func TestDeskAdmit_LotFullAndClosed(t *testing.T)    // → 409 gate.lot_full; closed lot → 409 gate.lot_closed; nothing inserted
func TestDeskAdmit_Validation(t *testing.T)          // email delivery without email → 422 email required; bad plate → 422 plate; reason missing → 422 admin.reason_required
func TestAdminStays_ShowsDeskPlate(t *testing.T)     // the stays list row has plate_display for the desk stay
```
```go
// desk_race_test.go
func TestDeskAdmit_RaceWithDispenserForLastSpace(t *testing.T) // one space left; test conn holds lot_occupancy FOR UPDATE; a desk admit and a dispenser ticket request wait (pg_locks); release → exactly one admitted, the other 409 gate.lot_full / deny lot_full; occupied never above effective capacity
```

- [ ] **Step 2: Run** `gox go test ./internal/features/gate/ ./internal/features/desk/ ./cmd/api/ -run 'DeskAdmit|ShowsDeskPlate'`. Expected: FAIL.
- [ ] **Step 3: Implement.** `AdminStay.PlateDisplay` reads `coalesce(v.plate_display, s.plate_display)` in the admin stay queries. Remove the pending marker of the tickets operation.
- [ ] **Step 4: Run** the step-2 command with `-race`, then `gox go test ./internal/features/gate/... ./cmd/api/ -run 'Entry|Paystation|Exit|AdminStays'`. Expected: PASS. Show that the race test fails with the `LockLotOccupancy` call removed, and report it.
- [ ] **Step 5: Commit** `git commit -m "feat(server): admit a walk-in at the desk with an emailed or printed ticket"`

---

## Task 10: Go: issue, void and list overflow passes, and the place counts

**Opus review.** D11 to D13, D18, D20, D21 and D25. About 400 lines.

**Files:**
- Create: `internal/features/overflow/{passes.go,passes_test.go,passcode.go}`, `cmd/api/overflow_passes_test.go`.
- Modify: `overflow/{admin.go (Place counts),http.go}`, `desk/http.go` (the overflow-passes route), `queries/overflow.sql`, `dbgen/*`, `internal/features/audit/audit.go` (`overflow_pass.*`), `cmd/api/main.go`.

**Interfaces:**

```go
// passcode.go
const passQRPrefix = "MPPASS:"
func ParsePassCode(raw string) (string, bool)          // D12
func HashPassCode(code string) []byte                   // sha256 of the normalized code
func endOfLotDay(t time.Time) time.Time                 // next 00:00 in UTC−4 after t
// passes.go
type Pass struct { ID, PlaceID uuid.UUID; PlateDisplay, Delivery, Status string; IssuedAt, ExpiresAt time.Time; CheckedInAt, CheckedOutAt, VoidedAt *time.Time; IssuedBy NameRef }
type IssueInput struct{ PlaceID uuid.UUID; Plate, Email, Locale, Delivery, Reason string }
type IssueResult struct{ Pass Pass; PassCode string; Place Place }   // PassCode grouped, returned once
type Passes struct{ /* tx, pool, audit, notify, clk, rand */ }
func NewPasses(tx database.TxRunnerPort, pool *pgxpool.Pool, rec audit.Recorder, n notifications.Notifier, clk clock.Clock, r io.Reader) *Passes
func (s *Passes) Issue(ctx context.Context, p authz.Principal, in IssueInput) (IssueResult, error)
func (s *Passes) Void(ctx context.Context, p authz.Principal, id uuid.UUID, rawReason string) (Pass, error)
func (s *Passes) ListForPlace(ctx context.Context, p authz.Principal, placeID uuid.UUID, f PassFilter) ([]Pass, string, error)
// Place += Inside, IssuedToday int (json inside, issued_today)
```
- The place counts come from the same predicate in one SQL fragment (`PlaceCounts`), which `Issue` reads after the place lock and `List` reads with the places.
- The `overflow_pass` email data: `code` (grouped), `qr_token` (`passQRPrefix` plus the code), `place_name`, `place_address`, `place_map_url` (`Place.MapURL`), `plate_display` and `expires_at` (lot time). The dedupe key is `overflow_pass:<pass public_id>`.

- [ ] **Step 1: Write the failing tests**

```go
func TestParsePassCode(t *testing.T)                  // "MPPASS:abcd-efgh-jkmn-pqrs" → ABCDEFGHJKMNPQRS; 86-char reservation QR → false; "MPPASS:" alone → false
func TestEndOfLotDay(t *testing.T)                     // 2026-12-14T23:59-04:00 → 12-15T00:00-04:00; 00:00 exactly → next midnight
func TestIssuePass_EmailAndPrint(t *testing.T)         // 201; code 16 chars; only code_hash stored; expires_at next lot midnight; outbox overflow_pass with qr_token MPPASS:… and place_map_url; print → no outbox; audit overflow_pass.issued, no plate in before/after
func TestIssuePass_CapacityCountsInsideAndTodaysIssued(t *testing.T) // capacity 2: one inside since yesterday + one issued today → 409 overflow_pass.place_full {capacity: 2}; yesterday's issued (expired) does not count
func TestIssuePass_PlaceUnavailable(t *testing.T)      // inactive → 409; retired → 409 overflow_pass.place_unavailable
func TestVoidPass(t *testing.T)                        // issued → void with reason; inside → void; exited → 409 invalid_state {status: exited}
func TestPlaces_ListShowsCounts(t *testing.T)          // inside and issued_today on GET /v1/admin/overflow-places
func TestPlacePasses_List(t *testing.T)                // ?status=inside filter, newest first, paging
```
```go
func TestIssuePass_RaceForLastSlot(t *testing.T) // capacity 1; test conn holds the place row FOR UPDATE; two issues wait (pg_locks); release → one 201, one 409 place_full
```

- [ ] **Step 2: Run** `gox go test ./internal/features/overflow/ ./cmd/api/ -run 'PassCode|EndOfLotDay|IssuePass|VoidPass|ListShowsCounts|PlacePasses'`. Expected: FAIL.
- [ ] **Step 3: Implement.** Remove the pending markers of the overflow-passes, void and passes-list operations.
- [ ] **Step 4: Run** the step-2 command with `-race`, then `gox go test ./cmd/api/ -run 'AdminOverflow|OpenAPI'`. Expected: PASS. Show that the race test fails with the place lock removed, and report it.
- [ ] **Step 5: Commit** `git commit -m "feat(server): issue and void overflow passes with place capacity and counts"`

---

## Task 11: Go: the desk history

D24. About 150 lines.

**Files:**
- Create: `internal/features/desk/history.go`, `queries/desk.sql`.
- Modify: `internal/infrastructure/database/sqlc.yaml` (if query files are listed), `dbgen/*`, `desk/{http.go,http_test.go}`.

**Interfaces:**

```go
type Entry struct {
	Kind         string     `json:"kind"` // ticket | pass
	ID           uuid.UUID  `json:"id"`
	At           time.Time  `json:"at"`
	PlateDisplay string     `json:"plate_display"`
	Delivery     string     `json:"delivery"` // a pass: its column; a ticket: the desk_admitted audit row's after.delivery
	Status       string     `json:"status"`
	Place        *NameRef   `json:"place"`
	IssuedBy     NameRef    `json:"issued_by"`
}
func (h *History) List(ctx context.Context, p authz.Principal, lotID int64, kind string, limit int, cursor string) ([]Entry, string, error)
```
- The ticket `delivery` comes from the `stay.desk_admitted` audit `after.delivery` through a lateral join on `audit_log (entity_type 'stay', entity_id)`. The keyset is `(at, kind, id)`.

- [ ] **Step 1: Write the failing tests**

```go
func TestDeskHistory_MergesTicketsAndPasses(t *testing.T) // one ticket and two passes → newest first; kind=pass → two; issued_by names; ticket delivery from the audit row
func TestDeskHistory_Paging(t *testing.T)                 // limit 2 → cursor; equal "at" values page stably
```

- [ ] **Step 2: Run** `gox go test ./internal/features/desk/ ./cmd/api/ -run 'DeskHistory'`. Expected: FAIL.
- [ ] **Step 3: Implement.** Remove the pending marker of the history operation.
- [ ] **Step 4: Run** the step-2 command, then `gox go test ./cmd/api/ -run OpenAPI`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): list the desk history of tickets and passes"`

---

## Task 12: Go: attendant me, scan, check-in and check-out

**Opus review.** D13, D14, D20 and D22; Review Focus 4. About 350 lines.

**Files:**
- Modify: `internal/features/overflow/{passes.go,attendant_http.go}`, `queries/{overflow.sql,users.sql}` (`AttendantPlace`), `dbgen/*`.
- Test: `cmd/api/attendant_test.go`.

**Interfaces:**

```go
type AttendantMe struct{ User NameRef; Place PlaceSummary } // PlaceSummary {ID, Name, Address, MapURL, Capacity, Inside, IssuedToday}
type ScanResult struct{ Outcome string; Pass *AttendantPass; NextAction *string }
func (s *Passes) Me(ctx context.Context, p authz.Principal) (AttendantMe, error)
func (s *Passes) Scan(ctx context.Context, p authz.Principal, raw string) (ScanResult, error)
func (s *Passes) CheckIn(ctx context.Context, p authz.Principal, id uuid.UUID) (AttendantPass, error)
func (s *Passes) CheckOut(ctx context.Context, p authz.Principal, id uuid.UUID) (AttendantPass, error)
// attendantPlace(ctx, userID) → the live, active place or 403 attendant.place_unavailable (D14), first in every call
```
- The routes (`AttendantOnly`, LegalExempt not needed):
  - `GET /v1/attendant/me`;
  - `POST /v1/attendant/passes/scan` (`AttendantScanUser`);
  - `POST /v1/attendant/passes/{id}/check-in` and `/check-out` (`AttendantWriteUser`).
- A pass of another place answers `404 overflow_pass.not_found` on check-in or check-out.
- Each successful transition writes its audit row in the transaction, with `actor_kind user`. The scan writes `overflow_pass.scanned` for every outcome (D22).

- [ ] **Step 1: Write the failing tests**

```go
func TestAttendantMe(t *testing.T)                          // place name, capacity, inside, issued_today
func TestScan_Outcomes(t *testing.T)                        // own issued pass → ok, next check_in, plate shown; inside → ok, next check_out; void → void; exited → exited; other place → wrong_place, pass null; garbage and a reservation QR → unknown; after midnight issued → expired; one overflow_pass.scanned row per call with the outcome
func TestCheckInOut(t *testing.T)                           // check-in → inside, checked_in_by the attendant; place inside +1; check-out → exited, inside −1; check-in twice → 409 invalid_state {status: inside}; other place → 404
func TestCheckOut_AfterMidnight(t *testing.T)               // inside at 23:50, check-out at 00:20 → exited; inside back to 0
func TestCheckIn_ExpiredPass(t *testing.T)                  // issued yesterday → 409 overflow_pass.expired
func TestAttendant_PlaceRetiredLosesAccess(t *testing.T)    // admin retires the place → /v1/attendant/me → 403 attendant.place_unavailable
func TestScan_RateLimited(t *testing.T)                     // 31st scan in a minute → 429
```
```go
func TestCheckIn_DoubleScanRace(t *testing.T) // test conn holds the pass row FOR UPDATE; two check-ins wait (pg_locks); release → one 200, one 409 invalid_state; inside count +1 only
```

- [ ] **Step 2: Run** `gox go test ./cmd/api/ -run 'AttendantMe|Scan_|CheckInOut|CheckOut_|CheckIn_|PlaceRetiredLosesAccess'`. Expected: FAIL.
- [ ] **Step 3: Implement.** Remove the last pending markers.
- [ ] **Step 4: Run** the step-2 command with `-race`, then `gox go test ./cmd/api/ -run 'Authz|OpenAPI|Attendant'`. Expected: PASS. Show that the race test fails without the row lock, and report it.
- [ ] **Step 5: Commit** `git commit -m "feat(server): let attendants scan, check in and check out overflow passes"`

---

## Task 13: Go: the exit-criterion scenario

Design §11, row 3. About 200 lines.

**Files:**
- Create: `cmd/api/scenario_staff_desk_test.go`.

- [ ] **Step 1: Write the test**

```go
func TestScenario_StaffDesk(t *testing.T)
// Part A — a late driver is excused and admitted with the same QR.
// 1. driver books arrival 10:00, pays; the QR token is read from the reservation_confirmed outbox payload
// 2. clock → 10:21; worker-built Jobs.ExpireNoShows → expired_no_show; outbox reservation_no_show
// 3. clock → 10:31; admin POST arrival-exceptions {reason: "Fila en la entrada"} → 201, reopenable_until null, arrival_exception set
// 4. GET /v1/reservations/{id} as the driver → confirmed, hold_window [10:30,10:50), space set
// 5. entry gate presents the same QR token → open (check-in); outbox reservation_reopened window_end "10:50"
// Part B — a walk-in is admitted at the desk and pays with the emailed ticket.
// 6. admin POST /v1/admin/desk/tickets {plate "A123456", email, delivery email, reason "Kiosco fuera de servicio"} → 201; outbox desk_ticket code equals ticket_code (grouped)
// 7. pay station scans the code from the email payload → priced; cash pays; exit credential → open; stay exited
// Part C — a pass is checked in and out at an overflow place.
// 8. admin creates a place (capacity 5), invites an attendant, the attendant accepts (code from the outbox) and logs in (web)
// 9. admin POST /v1/admin/desk/overflow-passes {place_id, plate, email, delivery email, reason} → 201
// 10. attendant scans "MPPASS:" + code → ok, next check_in; check-in → inside; GET /v1/attendant/me inside 1
// 11. check-out → exited; inside 0; GET /v1/admin/desk/history lists the ticket and the pass; the audit has one row per step
```

- [ ] **Step 2: Run** `gox go test ./cmd/api/ -run Scenario_StaffDesk -race`. Expected: PASS. A failure is fixed in the task that owns the code.
- [ ] **Step 3: Commit** `git commit -m "test(server): add the staff desk scenario"`

---

## Task 14: Web: attendant session, BFF, guards and login

**Opus review.** D14, D15 and D26. About 300 lines.

**Files:**
- Create: `apps/web/src/lib/attendant-bff/{allowlist.ts,handler.ts,require-attendant.ts,allowlist.test.ts,handler.test.ts}`, `app/api/attendant/v1/[...path]/route.ts`, `app/[locale]/(public)/attendant/login/page.tsx`, `app/[locale]/(attendant)/attendant/layout.tsx`.
- Modify: `src/proxy.ts` (matcher), `lib/auth/guards.ts` (`requireAttendant`, the `identify` redirect), `lib/api/server.ts` (`getAttendantMe`), `features/auth/LoginForm.tsx` (`heading: 'attendant'`), `lib/security-headers.test.ts`, web locale files (`attendant.login.*`).

**Interfaces:**

```ts
export const ATTENDANT_BFF_ENTRIES: readonly AdminEntry[]; // GET me; POST passes/scan; POST passes/:id/check-in; POST passes/:id/check-out
export function matchAttendantRoute(method: string, segments: string[]): AdminRoute | null;
export async function requireAttendantSession(request: NextRequest, timeoutMs: number):
  Promise<{ ok: true; access: string } | { ok: false; response: NextResponse }>; // asks Go GET /v1/attendant/me on every request
export async function handleAttendantBff(request: NextRequest, segments: string[]): Promise<NextResponse>; // Origin + CSRF on POST, 16 KiB body cap, same upstream helpers as handleAdminBff
export async function requireAttendant(locale: Locale): Promise<{ state: 'ready'; me: AttendantMe } | { state: 'suspended' } | { state: 'unavailable' }>;
```
- In `identify`, a `403 auth.forbidden` from `getMe()` redirects to `/{locale}/attendant`.
- The attendant layout has no navigation: the brand line, the place name and the sign-out button (`LogoutButtons scope="this"`).
- Copy: "Ingreso de encargados" (heading), plus the LoginForm keys under `auth.login.attendant.*`.

- [ ] **Step 1: Write the failing tests**

```ts
test('attendant BFF forwards only the four entries; unknown path → 404; admin path → 404')
test('POST without the CSRF header → 403; with it → forwarded with the bearer')
test('requireAttendantSession denies when /v1/attendant/me answers 403 (an admin or driver token)')
test('proxy matcher refreshes /api/attendant paths')
test('requireDriver redirects a 403 auth.forbidden from /v1/me to /es-DO/attendant')
test('requireAttendant redirects a signed-out visitor to /es-DO/attendant/login?next=…')
test('security headers do not forbid the camera')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/lib/attendant-bff src/lib/auth src/lib/security-headers src/proxy`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command, then `npm run typecheck -w apps/web && npm run check:i18n`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the attendant session, BFF and guards"`

---

## Task 15: Web: the attendant check-in screen

D22, D27; design §7.7. About 350 lines.

**Files:**
- Create: `apps/web/src/features/attendant/{CheckInScreen.tsx,useBarcodeScanner.ts,ManualCodeForm.tsx,api.ts,attendant.test.tsx,useBarcodeScanner.test.ts}`, `app/[locale]/(attendant)/attendant/page.tsx`.
- Modify: web locale files (`attendant.*`).

**Interfaces:**
- `useBarcodeScanner({ onCode, enabled }): { state: 'unsupported' | 'idle' | 'starting' | 'scanning' | 'denied' | 'error'; start(): void; stop(): void; videoRef }`.
- `CheckInScreen({ me }: { me: AttendantMe })`:
  - the top shows "{place} · Adentro: {inside} de {capacity}";
  - then "Escanear pase" (the camera) and "Escribir el código" (`ManualCodeForm`, which accepts the grouped or ungrouped code);
  - after a scan, a result card with the plate, the status and one action: "Registrar entrada" (`next_action check_in`) or "Registrar salida" (`check_out`);
  - a refusal message per outcome; the counts refresh from `GET me` after each action.
- es-DO outcome copy:
  - `unknown`: "Ese código no es un pase de MyPark."
  - `wrong_place`: "Este pase es de otro lugar alterno."
  - `void`: "Este pase fue anulado."
  - `exited`: "Este pase ya registró su salida."
  - `expired`: "Este pase venció a medianoche."
  - successes: "Entrada registrada: {plate}" and "Salida registrada: {plate}".
- The result is announced through an `aria-live="polite"` region, and focus moves to the action button.

- [ ] **Step 1: Write the failing tests**

```ts
test('shows the place, inside and capacity')
test('manual code ABCD-EFGH-JKMN-PQRS posts scan and shows plate and Registrar entrada')
test('Registrar entrada calls check-in, announces "Entrada registrada: A123456" and refreshes the count')
test('each refusal outcome shows its message and no action')
test('without BarcodeDetector the camera button is hidden and the manual form stays')
test('scanner stops the camera tracks after the first code and on unmount')
test('camera permission denied shows the manual-entry hint')
test('the screen fits 360 px: no element wider than the viewport class set')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/attendant`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command, then `npm run typecheck -w apps/web && npm run check:i18n && npm run check:layout`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the attendant check-in screen with camera and manual entry"`

---

## Task 16: Web admin: the arrival exception action and list

D1, D2 and D8; design §7.5. About 300 lines.

**Files:**
- Create: `apps/web/src/features/admin/reservations/ArrivalExceptionAction.tsx`, `features/admin/arrival-exceptions/{ArrivalExceptionsList.tsx,arrival-exceptions.test.tsx}`, `app/[locale]/(admin)/admin/arrival-exceptions/page.tsx`.
- Modify: `features/admin/reservations/{ReservationDetail.tsx,reservations.test.tsx}`, `features/admin/{api.ts,keys.ts}`, `lib/admin-bff/{allowlist.ts,allowlist.test.ts}` (POST `reservations/:id/arrival-exceptions`; GET `arrival-exceptions` with `from`, `to` and PAGE), `components/shell/{nav-items.ts (NavKey 'arrivalExceptions', NavHref '/admin/arrival-exceptions', under monitoring),NavIcon.tsx,Sidebar.test.tsx}`, web locale files (`admin.arrivalExceptions.*`, `nav.arrivalExceptions`).

**Interfaces:**
- `ArrivalExceptionAction({ reservation })` renders only while `Date.now() < Date.parse(reopenable_until)`.
  - The button is "Registrar excepción de llegada".
  - `ReasonDialog` with the title "Registrar excepción de llegada" and the consequence "La reserva vuelve a confirmarse y su código QR funciona por {minutes} minutos. La tarifa no se reembolsa." It has a "Minutos" select with `REOPEN_MINUTES` (default 15).
  - `arrival_exception.not_eligible` shows the `details.reason` line (Task 1).
- The detail shows an "Excepción de llegada" section when `arrival_exception` is set: the date, the admin, the reason, and "Reabierta hasta las HH:MM".
- `ArrivalExceptionsList`: a `DataTable` with the columns Fecha, Reserva (link), Conductor, Placa, Motivo, Admin and Estado, and a date range filter.

- [ ] **Step 1: Write the failing tests**

```ts
test('the action shows only before reopenable_until and posts reason and reopen_minutes')
test('after success the detail shows the exception section and hides the action')
test('not_eligible too_late shows "Pasaron más de 2 horas desde la llegada."')
test('the list renders rows, links to the reservation and pages')
test('the sidebar lists Excepciones de llegada under Monitoreo')
test('allow-list forwards the two new paths and refuses reopen_minutes in the query')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/reservations src/features/admin/arrival-exceptions src/components/shell src/lib/admin-bff`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command, then `npm run typecheck -w apps/web && npm run check:i18n && npm run check:layout`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): log arrival exceptions from the reservation detail and list them"`

---

## Task 17: Web admin: the Mostrador actions and the print views

D9 to D12 and D28; design §7.6. About 400 lines.

**Files:**
- Create: `apps/web/src/features/admin/desk/{DeskPage.tsx,AdmitForm.tsx,SendForm.tsx,DeskResultDialog.tsx,TicketPrint.tsx,PassPrint.tsx,desk.test.tsx}`, `app/[locale]/(admin)/admin/desk/page.tsx`.
- Modify: `features/admin/{api.ts,keys.ts}`, `lib/admin-bff/{allowlist.ts,allowlist.test.ts}` (POST `desk/tickets` and `desk/overflow-passes`), `components/shell/{nav-items.ts (NavKey 'desk', NavHref '/admin/desk', under monitoring),NavIcon.tsx,Sidebar.test.tsx}`, `app/globals.css` (`@media print` utility `print-only`, `print-hidden`), web locale files (`admin.desk.*`, `nav.desk`).

**Interfaces:**
- `DeskPage` has two sections, "Admitir aquí" and "Enviar a un lugar alterno", with the history under them (Task 18).
- `AdmitForm` fields:
  - Placa;
  - Entrega: "Por correo" or "Imprimir" (radio);
  - Correo (shown only for email);
  - Motivo.
- `SendForm` adds Lugar (a select of live, active places with "{name} · {inside + issued_today} de {capacity}"; a full place is disabled with "Lleno").
- Both forms send `locale` (the UI locale).
- `DeskResultDialog` (`OnceSecretDialog` pattern): "Ticket emitido", the grouped code, "Imprimir" (renders `TicketPrint`, then `window.print()`), and "Listo". On close it calls `mutation.reset()`. The pass result shows the QR (`qrcode` `toDataURL(passQrPayload(code))`), the code, the place, and "Imprimir".
- Errors: `gate.lot_full` shows "El parqueo está lleno. Envía al conductor a un lugar alterno." with a button that switches to the send form, prefilled with the plate. `overflow_pass.place_full` names the capacity.

- [ ] **Step 1: Write the failing tests**

```ts
test('Admitir aquí by email posts plate, email, delivery email, locale and reason; shows the grouped code once')
test('choosing Imprimir hides the email field and prints the ticket view')
test('closing the result dialog drops the code (not in the query cache, not in the DOM)')
test('lot_full offers Enviar a un lugar alterno with the plate prefilled')
test('the send form lists active places with counts and disables a full one')
test('pass result renders a QR for MPPASS:ABCDEFGHJKMNPQRS and the place address')
test('the sidebar lists Mostrador under Monitoreo; the desk page fits 360 px')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/desk src/components/shell src/lib/admin-bff`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command, then `npm run typecheck -w apps/web && npm run check:i18n && npm run check:layout && npm run check:tokens`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the Mostrador desk with tickets, passes and print views"`

---

## Task 18: Web admin: the desk history and the place detail (passes, counts, attendants)

D21, D24 and D25; design §7.3 and §7.7. About 350 lines.

**Files:**
- Create: `apps/web/src/features/admin/desk/DeskHistory.tsx`, `features/admin/places/{PlaceDetail.tsx,PlacePasses.tsx,PlaceAttendants.tsx}`, `app/[locale]/(admin)/admin/settings/places/[id]/page.tsx`.
- Modify: `features/admin/places/{PlacesPage.tsx (Adentro and Emitidos hoy columns, a name link to the detail),places.test.tsx}`, `features/admin/{api.ts,keys.ts}`, `lib/admin-bff/{allowlist.ts,allowlist.test.ts}` (GET `desk/history` with `kind`; GET `overflow-places/:id/passes` with `status`; POST `overflow-passes/:id/void`; GET and POST `overflow-places/:id/attendants`; POST `attendants/:id/revoke`), web locale files.

**Interfaces:**
- `DeskHistory`: a `DataTable` with the columns Hora, Tipo (Ticket or Pase), Placa, Lugar, Entrega, Admin and Estado, and a kind filter.
- `PlaceDetail`:
  - the header "{name} · Adentro {inside} · Emitidos hoy {issued_today} de {capacity}";
  - `PlacePasses`: a `DataTable` with a status filter and "Anular pase" (`ReasonDialog`, consequence "El pase deja de servir para entrar.") on `issued` and `inside` rows;
  - `PlaceAttendants`: a list with status and "Invitar encargado" (a form with correo, nombre, apellidos and motivo), and "Revocar acceso" (`ReasonDialog`, consequence "La persona no podrá registrar entradas ni salidas.").
- The attendant check-in link to share is `/{locale}/attendant/login`, shown as text with a copy button.

- [ ] **Step 1: Write the failing tests**

```ts
test('desk history lists tickets and passes and filters by kind')
test('places list shows Adentro and Emitidos hoy and links to the detail')
test('place detail voids an inside pass with a reason and refreshes the counts')
test('invite attendant posts the form; a reissue shows "Se envió un código nuevo"')
test('revoke access asks a reason and shows Suspendido')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/desk src/features/admin/places src/lib/admin-bff`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command, then `npm run typecheck -w apps/web && npm run check:i18n && npm run check:layout`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): show the desk history and each place's passes and attendants"`

---

## Task 19: Docs: spec, architecture, policies, demo and CLAUDE.md

About 250 lines of prose.

**Files:**
- Modify: `docs/spec.md`, `docs/architecture.md`, `docs/policies.md`, `docs/client-changes-demo-script.md`, `CLAUDE.md`.

**Content:**
- **`spec.md`:**
  - §2 actors gain "Attendant (partner staff, one overflow place)".
  - New §10.2 **item 52**, "Client changes slice 3 (Staff desk)", with sub-items:
    1. Developer calls 3, 5 to 8, 10 and 11, as built.
    2. D1 to D28, one line each.
    3. Q1 and the user's answer.
    4. The contract additions, pending the second developer's approval:
       - the operations of D21;
       - the schemas;
       - the nine errcodes;
       - `AdminReservationDetail.arrival_exception` and `reopenable_until`;
       - `OverflowPlace.inside` and `issued_today`;
       - the four templates;
       - the audit prefixes `attendant.` and `overflow_pass.` and the entity `overflow_pass`;
       - the role `attendant` and the audience `mypark-attendant`.
    5. Known limits:
       - the D5 superseded block is not restored;
       - the D6 suspend-versus-reopen deadlock (40P01, retry);
       - the email time is aligned to 5 minutes;
       - a reopened card still shows the original arrival time;
       - an attendant revoke suspends the account, so the address cannot be re-invited;
       - camera scanning depends on `BarcodeDetector` (Chrome and Android; Safari uses manual entry);
       - the ticket delivery in the history comes from the audit row.
    6. Deploy notes (Global Constraints).
- **`architecture.md`:**
  - §5: the attendant row (role, audience, route prefix, per-request place check, no mobile login).
  - §7 addendum rows:
    - "Arrival exception reopen" (D6, with the accepted suspend deadlock);
    - "Desk admit" (`lot_occupancy` → `stays` → `audit_log` → `outbox`, the dispenser order);
    - "Pass issue, void and transition" (`overflow_places` FOR UPDATE → `overflow_passes` → `audit_log` → `outbox`; transitions lock only the pass row).
  - §7 invariants: one exception per reservation; the reopened window check.
  - §10: the no-show job and reopened rows (D3, D7).
  - §11.1: the new tables and columns.
  - §15: the deploy order.
- **`policies.md` §1.8:** walk-in emails live only in the outbox (90 days); desk plates are kept with the stay and the pass (5 years, financial and access record).
- **`client-changes-demo-script.md`,** section "Slice 3 - Staff desk" (written, not yet run), steps:
  1. A driver books 10:00 and is a no-show at 10:20 (use the `no_show` scenario or the clock).
  2. As admin, open the reservation, "Registrar excepción de llegada" with "Fila en la entrada", 15 minutes. The email "Tu reserva fue reabierta hasta las …" arrives, and the same QR opens the gate.
  3. In "Mostrador", "Admitir aquí", plate A123456, by email. The email shows "Tu ticket: …". At the pay station in the simulator console, pay with that code and exit.
  4. "Enviar a un lugar alterno" to "Parqueo Plaza Colonial", by print. Print the pass.
  5. On a phone, sign in at `/attendant/login` as the invited attendant. Scan the printed QR, then "Registrar entrada", then "Registrar salida". "Lugares alternos" shows the counts.

  Device checklist: camera scanning on Android Chrome, manual entry on iOS Safari, the print dialog, NVDA on the desk forms, and 360 px on the check-in screen.
- **`CLAUDE.md`:** the client-changes row gains slice 3 on `feat/client-staff-desk`, not merged, with the deploy order, and "Next: M5".

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Check** that every D-number, errcode, template and audit action named in item 52 exists in this plan and in the code (`grep`).
- [ ] **Step 3: Commit** `git commit -m "docs: record the staff desk slice decisions, deploy order and demo"`

---

## Task 20: CI-equivalent run (full suites)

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
gox go test ./cmd/api/ -run TestOpenAPI_NoPendingOperations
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
  | §6.3 `overflow_passes`, capacity (call 5) | T3, T10 (D11, D18) |
  | §6.4 `arrival_exceptions`, one per reservation (call 10), counted once | T3, T7, T8 (D7, D17) |
  | §6.5 desk stays `issued_channel`, `issued_by`, already inside (U-16) | T3, T9 (D9, D16) |
  | §7.5 eligibility, 2 h, 15 (5–30) min, reopen effects, email, list | T7, T8, T16 (D1–D5, D8) |
  | §7.6 Admitir aquí (call 8), Enviar a un lugar alterno, email or print (U-12, U-13), history | T9–T11, T17, T18 |
  | §7.7 attendant role (call 6), invitation, check-in screen, camera and manual entry, counts | T5, T6, T12, T14, T15, T18 |
  | §8 slice 3 endpoints | T1, T6–T12 (D21) |
  | §9 no-show job skips reopened | T8 `TestNoShow_SkipsReopenedUntilNewWindowCloses` (D3) |
  | §10 own role and audience, rate limits, audited scans, hashed tokens expiring end of day, reasons (M4-7), emails only in the outbox | T5, T10, T12 (D13–D15, D18–D20, D22) |
  | §11 row 3 exit criterion | T13, T19 demo |
  | §12 scenario and concurrency tests | T7, T9, T10, T12 races; T13 |
  | Calls 7 and 11 | No charge at the place (no money path in T10 or T12); `arrival_exception.*` naming (D1) |

- **Type consistency:**
  - `ReopenWindow` and `ReopenInput` (T7) are used by T8's detail.
  - `DeskAdmitResult` (T9) matches `DeskTicketResult` (T1, T2).
  - `IssueResult.PassCode` (T10) matches `pass_code`.
  - `ParsePassCode` (T10) is used by T12.
  - `passQrPayload` and `groupCode` (T2) are used by T15 and T17.
  - `AttendantInviter` (T6) is implemented by the `auth` accounts.
  - `router.AttendantOnly` (T5) is used by T12.
  - `requireAttendant` (T14) is used by T15.
- **Proportion:** the plan holds decisions, signatures, test names and exact copy. The bodies are left to the implementers.
