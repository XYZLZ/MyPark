# M5 Slice 1: Demo-Ready Base Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the final demo reliable and repeatable on branch `feat/m5-demo-base`. The branch has one merge at the end, and the user decides when to merge and push. It delivers:
- the `main` CI fixes: the 8 mobile clock tests and the high and critical `npm audit` advisories;
- a demo reset with pre-staged states: one command per venue, refused in production, and the same state on every run;
- the smallest simulator change, so the console can pay an existing ticket;
- `docs/final-demo-script.md` (about 20 minutes, parts 1 to 3), with the accounts and devices list;
- the first full run, as a human checklist.

Exit criterion (design §5 slice 1, spec §8 M5): the final demo script runs from a fresh reset on review and on local compose, with no manual DB edits and no step that waits on a timer. The user runs it (Task 11).

**Architecture:**
- **Reset in the seed binary.** `cmd/seed` gains `SEED_DEMO_RESET=true`. It connects as the table owner (`MIGRATOR_DATABASE_URL`) and runs one `TRUNCATE … RESTART IDENTITY CASCADE` over every table except `goose_db_version`. Then it runs the base seed, the history (`SEED_HISTORY_WEEKS`) and the demo states (`SEED_DEMO_STATES=true`), all on one injected clock. Compose and Railway run the same image, so a rehearsal matches the venue (D1 to D3).
- **Demo states** (`internal/demo`):
  - the seeded accounts (a fallback driver, a no-show driver, an event driver and an accepted attendant);
  - the overflow place "Parqueo Plaza Colonial";
  - an `expired_no_show` reservation that can still be excused;
  - a ticket stay that entered 16 hours before the reset, so it owes a flat RD$400.00 (D4 to D7).
  
  The reservation that part 2's closure cancels and refunds is booked through the real API after the reset (D8).
- **Simulator.** `POST /control/cars` gains an optional `ticket_code`. A ticket car with a code starts inside and held. On Leave it pays at the pay station and exits. This also pays the desk walk-in ticket in part 3 (D9).
- **Clients.**
  - Mobile: `savedQr` reads one injectable clock (D11).
  - Web: the console gains the ticket code field.
  - The dev "Copiar código QR" button is gated by its build flag only, per Q1's recommendation (D15).
- **Tooling.** `npm run demo:reset -- local|review` stops or restarts the services around the seed run and then books the event reservation (D13, D14).

**Tech Stack:**
- Server: Go 1.27, pgx/v5, sqlc, PostgreSQL 18.
- Web: Next.js 16.4, React 19.3, next-intl 4, vitest 5.
- Mobile: Expo SDK 58, jest.
- Contracts: zod 4.6.7.
- Scripts: Node ≥ 22 (`node --test`).
- No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-02-m5-hardening-demo-design.md`, cited as "design §N". Slice 1 is design §5 "Slice 1 — Demo-ready base". The §2 anti-goals and §3 constraints apply.
- **Also binding:**
  - `CLAUDE.md` (rules, checks, Windows notes, the review environment);
  - `docs/spec.md` §8 M5 and FR-GATE-6 (the 10-minute exit grace);
  - `docs/architecture.md` §15 (deploy order);
  - `docs/policies.md` §2 (security).
- **Format model:** `docs/superpowers/plans/2026-11-29-client-staff-desk.md`.
- **Precondition:** local `main` at `4b6c65d` (slices 1 to 3 of the client changes, M4, and the design commit).

## Open questions for the user

Two questions, each with a recommendation. Everything else is decided below.

- **Q1. How the live driver's QR reaches the console — answered A by the user (2026-12-02): Task 7 runs.**
  - `DevCopyButton` (M3C-42, a user decision) renders only when `NEXT_PUBLIC_DEV_QR_COPY=true` **and** `NODE_ENV !== 'production'`. Vercel builds and the compose web image both run `next build`, which forces `production`. So neither venue can copy the token today, and the console cannot open the gate with the driver's QR.
  - **Recommended (A):** gate the button on the build flag alone. The flag is set only on the review Vercel build and the local demo build of the web image. The production build never sets it, and slice 5's VPS readiness checklist asserts that. Task 7.
  - **B:** no code change. A second phone reads the QR with any reader app and sends the text to the laptop (M3C-32). It is slow and fragile on stage. Task 7 is dropped and the script uses this path.
  - **C:** the console scans the QR with the laptop camera. `BarcodeDetector` does not exist in desktop Chrome on Windows, so this needs a JavaScript decoder, which is a new dependency. It is not planned.
- **Q2. The reset on Railway — settled (controller's call, 2026-12-02).** The 2026-12-02 deploy established that the review Postgres has **no public TCP proxy** (and `railway ssh` needs an account SSH key). Enabling a proxy would expose the database to the internet, so it is not used.
  - **Chosen:** the path the 2026-12-02 deploy used, automated by `npm run demo:reset -- review` with the Railway CLI:
    1. set temporary variables on the `simulator` service with `railway variables --set` and no redeploy (`CMD=seed`, `SEED_DEMO_RESET=true`, `SEED_DEMO_STATES=true`, `MIGRATOR_DATABASE_URL`, `SEED_HISTORY_WEEKS=8`, `SEED_DEMO_PASSWORD`; values from the git-ignored `deploy/review/.env.demo`);
    2. `railway up` the seed image on that service and wait for `demo reset applied` in its logs;
    3. restore exactly the original variable list (snapshot it first, then delete the temporary ones and set `CMD=simulator`);
    4. redeploy `simulator`, `worker` and `api`.
  - The simulator is down for a few minutes during a reset, which is accepted (resets run before a rehearsal, not during one). D13's "review" mode follows this path instead of a local `docker run` against a public URL. Task 8's tests assert these CLI commands, and Task 10 documents them.

**Human actions** (not tasks; only the user can do these):
- Move Railway `mypark-review` from Trial to Hobby **before the first rehearsal** (design §3).
- Verify a new Brevo sender and set it as `SMTP_FROM` on the review worker (design §3).
- Turn on two-factor authentication on Vercel (design §3).
- If Q1 is A, set `NEXT_PUBLIC_DEV_QR_COPY=true` as a **build** variable on the review Vercel deploy only.
- Fill `deploy/review/.env.demo` from `deploy/review/demo.env.example`. It needs the Railway public DB URLs, the review admin's seed variables, the review fleet secrets, and the demo password.
- Before the first run (Task 11), deploy the review simulator and then the web from this branch, and rebuild the review APK from it. The current APK was built from `feat/pooled-hold-visibility`, and old clients reject the slice 2 reservation shape.
- Run Task 11, the first full run.

## Plan decisions (gaps resolved while planning)

| # | Decision | Why |
|---|---|---|
| D1 | **The reset is a full truncate in the seed binary.** With `SEED_DEMO_RESET=true`, `cmd/seed` opens a pool on `MIGRATOR_DATABASE_URL` and calls `demo.Reset`. In one transaction, `demo.Reset` runs one `TRUNCATE <every table in schema public except goose_db_version> RESTART IDENTITY CASCADE`, with the table list read from `pg_tables`. The same run then applies the base seed, the history and the demo states. Compose and Railway run this one binary | `mypark_app` has no DELETE on `stays`, `payments`, `reservations`, `refunds`, `sim_gateway_charges`, `reconciliation_alerts`, `lot_closures`, `overflow_passes` or `arrival_exceptions`, and no UPDATE or DELETE on `audit_log` (migrations 00004 to 00016). A seed-only reset could not remove the last run's stays, closures or registered drivers. The migrate job's role owns the tables, so it can truncate them |
| D2 | **Reset guards**, all checked in `config.LoadSeedDemo` before any connection is opened:<br>- `APP_ENV` must be set **explicitly** to `development`. Unset, `production` or any other value is refused. `config.DefaultEnv` is `development`, so a destructive command must not trust the default;<br>- `MIGRATOR_DATABASE_URL` must be a valid URL;<br>- `SEED_ADMIN_EMAIL` must be set, because the truncate deletes every admin and the seed must recreate one;<br>- `SEED_SIMULATOR_FLEET=true`, with valid fleet secrets, because the truncate deletes `devices` and `employee_cards`, and the simulator could not authenticate without them.<br>`SEED_DEMO_STATES=true` is also refused in production. Every error names the variable, never its value | Design §5 item 3 ("refuses `APP_ENV=production`"). The rest is defense in depth for the one command that deletes everything |
| D3 | **"Same state"** means the same rows and the same serial ids (`RESTART IDENTITY`), with every pre-staged time at the same offset from the reset time T. Random values differ on each run: public ids, password hashes, QR nonces and session tokens. Every session dies, so everyone signs in again after a reset | Design §5 item 3 ("Running it twice gives the same state"). T is the injected clock's `Now()` at the start of the run |
| D4 | **Demo states** (`SEED_DEMO_STATES=true`) are written in their own transaction after the history. Their marker is the account `luis.demo@mypark.test`: if it exists, the whole step is skipped and logs `demo states skipped`. The accounts (domain `mypark.test`, all `active`, email verified, the initial legal versions accepted):<br>- **Ana Demo** `ana.demo@mypark.test`, driver, vehicle `A100001` (Toyota Corolla Gris). Part 1's fallback. She has no reservation;<br>- **Luis Demo** `luis.demo@mypark.test`, driver, vehicle `A100002`. He owns the no-show (D6);<br>- **Carla Demo** `carla.demo@mypark.test`, driver, vehicle `A100003`. Her reservation is booked after the reset (D8);<br>- **Pedro Encargado** `encargado.demo@mypark.test`, attendant, already accepted, bound to the place below.<br>**Place:** "Parqueo Plaza Colonial", address "Calle Isabel la Católica 10, Zona Colonial, Santo Domingo", capacity 2, `active` | Each part gets its own account, so no part can hit `reservation.active_exists`. If Ana is the fallback and books in part 1, Luis's reopen in part 3 still works. The slice 3 demo had to create the place by hand |
| D5 | **The demo password** comes from `SEED_DEMO_PASSWORD`. It is required with `SEED_DEMO_STATES=true` and must have at least 12 characters. Compose sets the dev-only default `mypark-demo-2026`. Review keeps its value in the git-ignored `.env.demo`. Only the argon2id hash is stored, and the password is never logged | The review deploy is on a public URL, so its demo password must not be in the repository |
| D6 | **The no-show reservation** (Luis, `A100002`):<br>- `arrival_at = floor5(T) − 30 min`;<br>- `hold_window = [arrival − 15 min, arrival + 20 min)` (the policy's early-arrival and grace);<br>- `status = 'expired_no_show'` and `expired_at = arrival + 20 min`;<br>- `created_at = confirmed_at = arrival − 3 h` and `payment_due_at = created_at + 10 min`;<br>- `fee_cents = 15000`, and the tariff and policy versions in force;<br>- a random 16-byte `qr_nonce`, no space, and no slot loads (the job releases them at expiry);<br>- one succeeded fee payment, `gateway_sim`, idempotency key `demo:fee:noshow`.<br>It is inserted with the existing `InsertHistoryReservations` and payment batch queries, with one row each. The arrival exception stays eligible until `arrival + 2 h`, about 90 minutes after the reset | Design §5 item 3. No step waits for the 20-minute window. Luis has one no-show, below the threshold of 3, so he is not blocked |
| D7 | **The pre-staged ticket stay:**<br>- `credential_kind 'ticket'`, `status 'active'`, `issued_channel 'device'`;<br>- `entered_at = accepted_at = T − 16 h`, with the tariff version in force at that time;<br>- `ticket_code_hash = gate.HashTicketCode(demo.TicketCode)`, where `demo.TicketCode = "DEM0PA1DEX1T0001"` (shown as `DEM0-PA1D-EX1T-0001`). It is a dev-only constant, as `DevSeedAdminPassword` is.<br>It is inserted through the gate repository: `LockLotOccupancy`, `InsertStay` (`NewStay.Status`/`EnteredAt`, the slice 3 D9 path) and `BumpOccupancy(+1)`, so the counter matches. No space is marked occupied. Under the default tariff, any duration between 14 h and 24 h hits the daily cap. The amount is therefore **RD$400.00 from T to T + 8 h**. At T + 8 h the stay reaches `OverrunActive = 24 h` | The script can name one amount that holds whenever the reset ran that day. A 2-hour offset would stay flat for only 60 minutes. The sensor gap of 1 is below `DriftThreshold = 3` |
| D8 | **The event reservation** that part 2's closure cancels is booked **through the API** after the reset, by `scripts/demo/prestage.mjs`. It signs in as Carla (`client_kind: mobile`), reserves `A100003` for tomorrow at 10:00 lot time, and pays with `4242 4242 4242 4242`. If she already has an active reservation, it does nothing | A seeded payment has no simulated-gateway charge, so the closure refund would fail (m4 monitoring step 7, `hist:` payments). The real path creates the charge, the slot loads and the space |
| D9 | **Simulator `ticket_code`.** `POST /control/cars` accepts an optional `ticket_code`, only with `credential: ticket`:<br>- the simulator trims it, drops `-` and spaces, upper-cases it, and checks `^[0-9A-Z]{16}$` (the server's `NormalizeTicketCode` also maps I and L to 1, and O to 0);<br>- a car with a code skips the podium, dispenser and entry. It starts inside, with no space, held until Leave;<br>- `space` and `dwell_minutes` are refused with it (`422`, rule `excluded_with`, param `ticket_code`), and `hold` is ignored;<br>- on Leave, `settle` scans with the code, takes `StayID` from the `paystation.scan` reply, pays the amount in cash and exits;<br>- the code is never logged. The event log shows `sha256:<12 hex>`, as for QR tokens.<br>**Contract addition**, for the second developer's approval: `InjectCarRequest.ticket_code` (`type: string`, `pattern: '^[0-9A-Z]{16}$'`) | One change pays the pre-staged car (part 1) and the desk walk-in ticket (part 3). Until now the console could not pay a typed code (`docs/client-changes-demo-script.md` step 3) |
| D10 | **Console speed.** Before the demo, start the `idle` scenario at speed 120. The simulator's walk to the exit (1 to 10 virtual minutes) then takes at most 5 seconds, and so do the entry and parking delays. Business time is the server's wall clock, so speed does not change any amount. Checked against the rate limit: the idle run sends one heartbeat per device per virtual minute (`heartbeatEvery`). At 120× that is 2 per second per device, and the per-device limit is 100 per second (`DefaultDeviceRateLimitPerS`). No code change | Anti-goal: no step waits on a timer. An implicit idle session runs at speed 1, so the walk would take up to 10 real minutes |
| D11 | **The mobile clock.** `apps/mobile/src/services/clock.ts` exports `clock = { now: (): number => Date.now() }`. In `savedQr.ts`, `recordsOf` and `remove` use `clock.now()`. In `useProactiveQrSave.ts`, `saved_at` comes from `clock.now()`. The tests pin it with `jest.spyOn(clock, 'now').mockReturnValue(FIXED_NOW)`, where `FIXED_NOW = Date.parse('2026-11-30T14:05:00Z')`. The fixture dates do not move | Design §5 item 1 and design §7. `write`, `sync` and `remove` reached `Date.now()` even though `read` already takes `now` |
| D12 | **`npm audit`** (run on 2026-12-02): `cross-spawn` 7.0.6 is critical (fixed in 7.1.0), and `ws` 7.5.13 and 8.22.1 are high (fixed in 7.5.14 and 8.23.0). All three are `fixAvailable: true` and not majors. The fix is plain `npm audit fix`, **without `--force`**, followed by `npm ls cross-spawn ws`. Only if a copy is still vulnerable, add root `overrides`: `"cross-spawn": "^7.1.0"`, `"ws@^7": "^7.5.14"` and `"ws@^8": "^8.23.0"`. The lockfile diff must not change the versions of `expo`, `react-native`, `react`, `react-dom` or `jest`. Accepted, because their only fixes are majors: 21 moderate (`minimatch`, `glob`, the jest 30.5 chain, `@expo/fingerprint`, `terser` if it stays) and 1 low (`node-forge` if it stays) | Design §5 item 1. The gate is `--audit-level=high` |
| D13 | **Reset tooling** in `scripts/demo/` (Node, tested with `node --test`). `npm run demo:reset -- local\|review` runs `reset.mjs`.<br>- **local:**<br>&nbsp;&nbsp;1. `docker compose -f deploy/compose/docker-compose.yml stop api worker simulator web`;<br>&nbsp;&nbsp;2. `docker compose … run --build --rm -e SEED_DEMO_RESET=true -e SEED_DEMO_STATES=true -e SEED_HISTORY_WEEKS=8 -e MIGRATOR_DATABASE_URL=postgres://mypark_migrator:${MYPARK_MIGRATOR_PASSWORD:-dev_migrator}@postgres:5432/${POSTGRES_DB:-mypark}?sslmode=disable seed`;<br>&nbsp;&nbsp;3. `docker compose … up -d --wait`;<br>&nbsp;&nbsp;4. `prestage.mjs --api http://localhost:${API_PORT:-8080}`.<br>- **review** (see Q2, settled):<br>&nbsp;&nbsp;1. snapshot the `simulator` variables, set the temporary seed variables with `railway variables --set` (no redeploy), `railway up` the seed image on `simulator`, wait for `demo reset applied` in its logs, then restore the snapshot exactly;<br>&nbsp;&nbsp;2. `railway redeploy --service <simulator\|worker\|api> --yes`;<br>&nbsp;&nbsp;3. poll `${REVIEW_API_URL}/readyz` until 200 (at most 5 minutes);<br>&nbsp;&nbsp;4. `prestage.mjs --api ${REVIEW_API_URL}`.<br>In both modes the seed step fails unless its stdout has `demo reset applied`, `simulator fleet seeded`, and either `demo states seeded` or `demo states skipped`. A stale image would ignore `SEED_DEMO_RESET`, exit 0, and pass without this check. Every external command goes through an injected `exec`, so the tests assert the exact commands. The environment passes through (`POSTGRES_PORT=5433` on this machine) | Design §5 item 3 ("one reset command per environment") and §6 (the builder picks the Railway mechanism, see Q2) |
| D14 | **After a reset:** restart `api`, `worker` and `simulator`. Then reload every client (web tabs, the console, and the APK, killed and reopened) and sign in again. The live stream drops a frame whose `version` is not above the last one seen (`packages/contracts/src/m2/live.ts:46`), and the reset restarts `lot_occupancy.version`. The simulator also holds cars that no longer exist. On review, the services keep running during the truncate. Their writes in those few seconds can fail (FK) and are retried on the next tick. The restart clears any leftover state | The advisor flagged it. It is a script step, written in Task 9 |
| D15 | **(Q1 = A) Dev copy gate.** `DevCopyButton` renders when `process.env.NEXT_PUBLIC_DEV_QR_COPY === 'true'`. The `NODE_ENV` check is removed. `apps/web/Dockerfile` gains `ARG NEXT_PUBLIC_DEV_QR_COPY=false` with a matching `ENV` before `next build`. The compose `web.build.args` passes `${NEXT_PUBLIC_DEV_QR_COPY:-false}`. The local demo builds with `NEXT_PUBLIC_DEV_QR_COPY=true`. The flag is inlined at build time, so a build without it can never render the button. Spec §10.2 records the M3C-42 change | Q1. The button still never appears unless a build is made on purpose for the demo |
| D16 | **The old demo scripts** (`docs/m1`…`m4-demo-script.md`, `docs/client-changes-demo-script.md`) stay as milestone records. Each gains one line under its title: "For the final presentation, use `docs/final-demo-script.md`." | One script for the presentation, without losing the milestone evidence |
| D17 | **Live registration conventions.** The presenter registers with a fresh address at their own inbox (`<name>+demo<N>@…`) and adds the plate `A200001`. On review, emails to `@mypark.test` accounts bounce at Brevo. The script shows the admin views (Reservas, refunds) instead of those mailboxes. Locally, Mailpit catches everything | Design §5 part 1 (live registration, user's choice). The code is never shown on the projector |

## Global Constraints

- **Skills.**
  - Go: `golang-patterns`, `golang-pro`, `C:\Users\benja\.claude\skills\go-testing\SKILL.md`.
  - SQL: `supabase-postgres-best-practices`.
  - Web: `react-best-practices`, `next-best-practices`, `accessibility`, `zod`.
  - Mobile: `building-native-ui` (only for the clock seam).
  - Every task: `superpowers:test-driven-development`. The repo docs win over any skill.
- **Go.**
  - Go 1.27, module `github.com/XYZLZ/MyPark/apps/server`, modern idioms (`errors.AsType`, `t.Context()`). No new module.
  - Business time comes from an injected `clock.Clock`, never SQL `now()`.
  - Secrets (passwords, ticket codes, QR tokens) never reach a log line or an error message.
  - Commands run from `apps/server` through `gox`, with the test DB on `host.docker.internal:55432`:
    ```bash
    gox() { MSYS_NO_PATHCONV=1 docker run --rm -v "$(cd ../.. && pwd -W)":/repo -w /repo/apps/server \
      -v mypark-gomod:/go/pkg/mod -v mypark-gocache:/root/.cache/go-build \
      -e TEST_DATABASE_URL='postgres://postgres:test@host.docker.internal:55432/postgres?sslmode=disable' \
      golang:1.27 "$@"; }
    ```
  - sqlc: `gox go tool sqlc generate -f internal/infrastructure/database/sqlc.yaml`.
- **Contract first** (Task 5): edit `apps/server/api/openapi.yaml`, run `npm run gen:contracts`, and commit `packages/contracts/src/openapi.d.ts`. The `ticket_code` addition goes into spec §10.2 item 53 for the second developer's approval (design §3).
- **Copy.** UI copy goes through i18n only, with es-DO as the source. The console keys are web-only (`simulator.*`), and no shared namespace changes.
  - es-DO, exact: "Código del ticket (opcional)", and the hint "Con un código, el carro ya está adentro y espera «Salir» para pagar y salir."
  - English: "Ticket code (optional)", and "With a code, the car is already inside and waits for Leave to pay and exit."
- **Styling.** Tokens only (`check:tokens`), and no new token.
- **Test scope (user rule).** Each task runs only its new tests and the tests of the code it changes. Full suites run only in Task 12. The `expo install --check` drift stays deferred to slice 5: report it, don't fix it (design §5 item 1).
- **Commits.**
  - Conventional commits with the scopes `server|contracts|web|mobile|deps|scripts|docs`.
  - **No Co-Authored-By and no AI attribution**, even if a tool reminder asks for one.
  - One work-unit commit per task, about 400 hand-written lines at most (generated files don't count).
  - Never push or merge without the user's OK. The untracked root `app.json` is not part of this work: never `git add -A`.
- **Deploy order** (Task 10 writes it down):
  1. Simulator (it accepts `ticket_code`).
  2. Web (it sends it). An old simulator answers 422 to the new field, and an old web never sends it.
  3. Rebuild the review APK from `main`.
  
  No migration. The seed image is used only by the reset.
- **Opus review:**
  - Task 3: the reset, which is destructive and has the production guards.
  - Task 4: the demo states, with their money, occupancy and reservation invariants.
  - Task 5: the simulator credential handling.

## Review Focus

1. **The reset runs against the wrong database.**
   - Input: `APP_ENV=production`, `APP_ENV` unset, or no `SEED_ADMIN_EMAIL`.
   - Expected: a refusal before any connection; a sentinel row survives.
   - Tests: Task 3 `TestSeedRun_ResetRefusedInProductionWritesNothing`, `TestSeedRun_ResetRefusedWithUnsetAppEnv` and `TestSeedRun_ResetRequiresAdminEnv`.
2. **A reset after a real demo run**, with a registered driver, a closure, refunds, alerts, audit rows, outbox messages and sessions.
   - Expected: the same state as a reset on a fresh database.
   - Tests: Task 3 `TestSeedRun_ResetAfterDemoActivityGivesSameState`, then Task 4 extends the fingerprint with the demo rows.
3. **The paid exit happens hours after the reset** (a morning rehearsal, an afternoon presentation).
   - Expected: RD$400.00 at T + 1 min and at T + 7 h 59 min, then a paid exit.
   - Test: Task 4 `TestDemoStates_PrestagedTicketOwes400AndExits`.
4. **The presenter types the ticket code loosely:** lower case, grouped, or with the letter O for zero.
   - Expected: the same car pays and exits.
   - Tests: Task 5 `TestControl_InjectTicketCodeNormalizes`, Task 6 `injectCarSchema normalizes a grouped lower-case ticket code`, and Task 4 `TestDemoStates_TicketCodeWithLetterOPays`.
5. **The ticket code leaks**, into the simulator event log or into the console form after submit.
   - Expected: only `sha256:` refs, and an empty field.
   - Tests: Task 5 `TestControl_InjectTicketCodeNeverLogged`, Task 6 `clears the ticket code after the request`.

---

## File Structure

```
apps/mobile/src/
├─ services/{clock.ts (new), savedQr.ts, savedQr.test.ts}                          # T1
└─ features/reservations/{useProactiveQrSave.ts, useProactiveQrSave.test.tsx}      # T1
package.json, package-lock.json                                                    # T2 (+ T8 npm script)
apps/server/
├─ internal/config/{seed.go, config_seed_test.go}            (LoadSeedDemo)        # T3
├─ cmd/seed/{main.go, main_test.go}                          (reset, states, clock)  # T3, T4
├─ internal/demo/{demo.go, reset.go, reset_test.go, states.go, states_test.go} (new) # T3, T4
├─ internal/features/auth/{seed_attendant.go, seed_attendant_test.go} (new)        # T4
├─ internal/infrastructure/database/queries/users.sql, dbgen/  (InsertSeedAttendant) # T4
├─ cmd/api/demo_states_test.go (new)                                               # T4
├─ api/openapi.yaml                                          (InjectCarRequest.ticket_code)  # T5
├─ internal/simulator/{control.go, runner.go, car.go, *_test.go}                   # T5
└─ cmd/simulator/openapi_test.go                                                   # T5
packages/contracts/src/{openapi.d.ts (generated), m2/simulator.ts, m2/schemas.test.ts}  # T5, T6
apps/web/
├─ src/features/simulator/{InjectForm.tsx, actions.test.tsx}                       # T6
├─ src/i18n/messages/{es-DO,en}.json                                               # T6
├─ src/features/reservations/qr/{DevCopyButton.tsx, qr.test.tsx}                   # T7 (Q1 = A)
└─ Dockerfile                                                                      # T7
deploy/compose/docker-compose.yml                            (SEED_DEMO_*, web build arg)  # T4, T7
deploy/review/demo.env.example (new)                                               # T8
scripts/demo/{reset.mjs, reset.test.mjs, prestage.mjs, prestage.test.mjs} (new)   # T8
docs/final-demo-script.md (new)                                                    # T9
docs/{spec.md, architecture.md, m1..m4-demo-script.md, client-changes-demo-script.md}, CLAUDE.md  # T10
```

---

## Task 1: Mobile: inject the clock into the saved QR store

**Files:**
- Create: `apps/mobile/src/services/clock.ts`
- Modify: `apps/mobile/src/services/savedQr.ts` (`recordsOf`, `remove`), `apps/mobile/src/features/reservations/useProactiveQrSave.ts` (`saved_at`)
- Test: `apps/mobile/src/services/savedQr.test.ts`, `apps/mobile/src/features/reservations/useProactiveQrSave.test.tsx`

**Interfaces:**
- Produces: `export const clock: { now(): number }` (default `Date.now()`), mockable with `jest.spyOn(clock, 'now')`.

- [ ] **Step 1: Confirm the failure.** Run `cd apps/mobile && npx jest src/services/savedQr.test.ts src/features/reservations/useProactiveQrSave.test.tsx`. Expected: 8 failures (5 and 3) on 2026-12-02 or later.
- [ ] **Step 2: Write the failing test** in `savedQr.test.ts`:

```ts
test('write and sync prune against the injected clock, not the wall clock', async () => {
  jest.spyOn(clock, 'now').mockReturnValue(Date.parse('2026-11-30T14:05:00Z'));
  await savedQr.write(USER, confirmedRecord);            // entry_valid_until 2026-12-01T15:20Z
  expect(await savedQr.read(USER, clock.now())).toHaveLength(1);
  jest.spyOn(clock, 'now').mockReturnValue(Date.parse('2026-12-05T00:00:00Z'));
  await savedQr.sync(USER, [activeReservation]);         // past the 24 h grace: pruned
  expect(await savedQr.read(USER, clock.now())).toEqual([]);
});
```

  In both files, add `beforeEach(() => jest.spyOn(clock, 'now').mockReturnValue(FIXED_NOW))` with `FIXED_NOW = Date.parse('2026-11-30T14:05:00Z')`, and `afterEach(() => jest.restoreAllMocks())`. Where a test passes `now` to `read` or `readForColdStart`, use `FIXED_NOW`.
- [ ] **Step 3: Run** the step 1 command. Expected: the new test fails, because `clock` does not exist.
- [ ] **Step 4: Implement** `clock.ts` and the three call sites (D11).
- [ ] **Step 5: Run** the step 1 command. Expected: 47 pass, 0 fail. Then run `npm run typecheck -w apps/mobile && npm run lint -w apps/mobile`. Expected: clean.
- [ ] **Step 6: Commit** `git commit -m "fix(mobile): read the saved QR clock through one injectable seam"`

---

## Task 2: Dependencies: clear the high and critical audit advisories

**Files:**
- Modify: `package-lock.json`, and `package.json` only if the overrides fallback is needed (D12)

- [ ] **Step 1: Record the baseline.** Run `npm audit --omit=dev --audit-level=high`. Expected: exit 1, listing `cross-spawn` (critical) and `ws` (high).
- [ ] **Step 2: Fix.** Run `npm audit fix`. Never use `--force`.
- [ ] **Step 3: Verify the versions.** Run `npm ls cross-spawn ws --all`. Expected: every `cross-spawn` ≥ 7.1.0, every `ws@7` ≥ 7.5.14, every `ws@8` ≥ 8.23.0. If any copy is older, add the D12 overrides to the root `package.json`, then run `npm install` and repeat this step.
- [ ] **Step 4: Check that nothing major moved.** Run `git diff package-lock.json | grep -E '"node_modules/(expo|react-native|react|react-dom|jest)"' -A2`. Expected: no version line changes. Then run `npm run check:react`. Expected: PASS.
- [ ] **Step 5: Run** `npm audit --omit=dev --audit-level=high`. Expected: exit 0. Save the remaining moderate and low list for spec item 53.
- [ ] **Step 6: Smoke test.** Run `npm test -w apps/mobile -- src/services` and `npm run build -w apps/web`. Expected: PASS. Metro and the web build still resolve their dependencies. Report `(cd apps/mobile && npx expo install --check)`: it must be no worse than before.
- [ ] **Step 7: Commit** `git commit -m "fix(deps): update cross-spawn and ws past the high and critical advisories"`

---

## Task 3: Go: the reset guards and the truncate

**Files:**
- Modify: `apps/server/internal/config/seed.go`, `apps/server/cmd/seed/main.go`
- Create: `apps/server/internal/demo/demo.go`, `apps/server/internal/demo/reset.go`
- Test: `apps/server/internal/config/config_seed_test.go`, `apps/server/internal/demo/reset_test.go`, `apps/server/cmd/seed/main_test.go`

**Interfaces:**
- Produces:
  - `config.EnvSeedDemoReset = "SEED_DEMO_RESET"`, `config.EnvSeedDemoStates = "SEED_DEMO_STATES"` and `config.EnvSeedDemoPassword = "SEED_DEMO_PASSWORD"`.
  - `type config.SeedDemo` with `Reset() bool`, `States() bool`, `Password() secret.String`, `MigratorURL() string`, and the redacting `String`, `GoString` and `LogValue`.
  - `func config.LoadSeedDemo(getenv func(string) string) (config.SeedDemo, error)`: the D2 rules, plus the D5 password rule when `States()` is true.
  - `func demo.Reset(ctx context.Context, owner *pgxpool.Pool) (tables int, err error)`: one transaction, one `TRUNCATE … RESTART IDENTITY CASCADE`.
  - `cmd/seed`: `run(ctx context.Context, getenv func(string) string, stdout io.Writer, clk clock.Clock) error`. `main` passes `clock.System{}`. History uses `clk.Now()`.
  - Test helper `seedFingerprint(t, db) map[string]any`: the row count of every table, plus, per pre-staged row, the status and the offset from T. Task 4 extends it.

- [ ] **Step 1: Write the failing tests.**

```go
// config_seed_test.go
func TestLoadSeedDemo_ResetNeedsExplicitDevelopment(t *testing.T)  // APP_ENV "" and "production" and "staging": error naming APP_ENV
func TestLoadSeedDemo_ResetNeedsMigratorURLAndAdminEmail(t *testing.T) // each missing: error naming the variable
func TestLoadSeedDemo_ResetRequiresFleet(t *testing.T)            // SEED_SIMULATOR_FLEET unset or false: error naming it
func TestLoadSeedDemo_StatesRefusedInProduction(t *testing.T)
func TestLoadSeedDemo_StatesNeedPasswordOf12(t *testing.T)        // 11 chars: error; the value never appears in err.Error()
func TestSeedDemo_StringRedacts(t *testing.T)                     // fmt %v, %#v and slog never print the password or the URL

// demo/reset_test.go
func TestReset_TruncatesEveryTableButGoose(t *testing.T)          // after Reset: count(*) = 0 for every table; goose_db_version unchanged
func TestReset_RestartsIdentity(t *testing.T)                     // lots.Seed after Reset returns lot id 1
func TestReset_AsAppRoleFails(t *testing.T)                       // with db.App: error, and the rows survive

// cmd/seed/main_test.go
func TestSeedRun_ResetRefusedInProductionWritesNothing(t *testing.T) // sentinel user survives; no "seed applied" log
func TestSeedRun_ResetRefusedWithUnsetAppEnv(t *testing.T)
func TestSeedRun_ResetRequiresAdminEnv(t *testing.T)
func TestSeedRun_ResetTwiceGivesSameState(t *testing.T)            // fixed clock T; two runs; equal fingerprints; admin id 1, lot id 1
func TestSeedRun_ResetAfterDemoActivityGivesSameState(t *testing.T) // between runs insert a driver, a lot_closure, an audit row, an outbox row, an auth_session; equal fingerprints
func TestSeedRun_ResetNeverLogsSecrets(t *testing.T)              // stdout has none of the admin password, demo password, or migrator URL password
```

  The tests set `MIGRATOR_DATABASE_URL` to the test DB's migrator URL. If `TestDB` exposes no migrator URL, add `MigratorURL string` to `testsupport.TestDB`, built the way `AppURL` is.
- [ ] **Step 2: Run** `gox go test ./internal/config/ ./internal/demo/ ./cmd/seed/ -run 'SeedDemo|Reset|ResetRefused|ResetTwice|ResetAfter|ResetRequires|ResetNever'`. Expected: FAIL (undefined).
- [ ] **Step 3: Implement.**
  - `LoadSeedDemo` follows the `LoadSeedHistory` style.
  - `demo.Reset` reads `select format('%I', tablename) from pg_tables where schemaname = 'public' and tablename <> 'goose_db_version' order by 1`, then runs one `truncate table … restart identity cascade` in one transaction.
  - `run` loads every config first. With `Reset()`, it opens a 1-connection owner pool, calls `demo.Reset`, closes the pool, and logs `demo reset applied` with `tables`. Then it runs today's seed path on `clk`.
- [ ] **Step 4: Run** the step 2 command, then `gox go test ./cmd/seed/ ./internal/config/`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): add the guarded demo reset to the seed"`

---

## Task 4: Go: the pre-staged demo states

**Files:**
- Create: `apps/server/internal/demo/states.go`, `apps/server/internal/features/auth/seed_attendant.go`, `apps/server/cmd/api/demo_states_test.go`
- Modify: `apps/server/internal/demo/demo.go`, `apps/server/cmd/seed/main.go`, `apps/server/internal/infrastructure/database/queries/users.sql` (+ `dbgen/`), `deploy/compose/docker-compose.yml` (seed env)
- Test: `apps/server/internal/demo/states_test.go`, `apps/server/internal/features/auth/seed_attendant_test.go`, `apps/server/cmd/seed/main_test.go`

**Interfaces:**
- Consumes:
  - `auth.SeedDriver`, `auth.SeedDriverID` and `vehicles.SeedVehicle`;
  - `dbgen.CreateOverflowPlace`;
  - `dbgen.InsertHistoryReservations` and the history payment insert;
  - the gate repository's `LockLotOccupancy`, `InsertStay` (`gate.NewStay` with `Status`, `EnteredAt`, `IssuedChannel`) and `BumpOccupancy`;
  - `gate.HashTicketCode`;
  - `config.SeedDemo` (Task 3).
- Produces:
  - In `demo.go`:
    - `type demo.Account struct{ Email, FirstName, LastName, Plate string }`;
    - `demo.Driver`, `demo.NoShowDriver`, `demo.EventDriver` and `demo.Attendant` (D4);
    - `demo.TicketCode = "DEM0PA1DEX1T0001"`;
    - `demo.TicketEnteredBefore = 16 * time.Hour`;
    - `demo.NoShowArrivalBefore = 30 * time.Minute`;
    - `demo.PlaceName = "Parqueo Plaza Colonial"`;
    - `demo.PlaceAddress`, `demo.PlaceCapacity = 2`.
  - `func demo.SeedStates(ctx context.Context, d demo.StatesDeps, lotID int64, now time.Time, password secret.String) (demo.StatesResult, error)`.
  - `type demo.StatesDeps struct{ Tx database.TxRunnerPort; Seed auth.SeedDeps }`.
  - `type demo.StatesResult struct{ Skipped bool; NoShowID, TicketStayID uuid.UUID }`.
  - `type auth.SeedAttendantInput struct{ Email, FirstName, LastName string; Password secret.String; PlaceID int64 }`.
  - `func auth.SeedAttendant(ctx context.Context, d auth.SeedDeps, in auth.SeedAttendantInput) (created bool, err error)`: active, email verified, `role 'attendant'`, `attendant_place_id`. It is idempotent on the email.

- [ ] **Step 1: Write the failing tests.**

```go
// demo/states_test.go (fixed clock T = 2026-12-18T13:07:00Z, i.e. 09:07 lot time)
func TestSeedStates_CreatesAccountsPlaceAndAttendant(t *testing.T) // 3 drivers with plates A100001..3; attendant bound to "Parqueo Plaza Colonial", capacity 2, active
func TestSeedStates_NoShowTimes(t *testing.T)     // arrival 12:35Z, window [12:20Z,12:55Z), expired_at 12:55Z, status expired_no_show, one succeeded fee payment 15000
func TestSeedStates_TicketStay(t *testing.T)      // status active, entered_at T-16h, lot_occupancy.occupied +1 versus before
func TestSeedStates_SecondRunSkips(t *testing.T)  // Skipped true; counts unchanged
func TestSeedStates_SlotInvariant(t *testing.T)   // testsupport.AssertSlotInvariant holds
func TestSeedAttendant_IdempotentOnEmail(t *testing.T)

// cmd/api/demo_states_test.go (real routes, fake clock)
func TestDemoStates_NoShowReopenedByAdmin(t *testing.T)           // at T+10m: POST /v1/admin/reservations/{id}/arrival-exceptions -> 201, status confirmed
func TestDemoStates_NoShowTooLateAfterTwoHours(t *testing.T)      // at arrival+2h+1s: 409 arrival_exception.not_eligible, reason too_late
func TestDemoStates_PrestagedTicketOwes400AndExits(t *testing.T)  // paystation.scan at T+1m and T+7h59m: amount_cents 40000; cash_paid 40000; exit open; barrier.passed exit ack
func TestDemoStates_TicketCodeWithLetterOPays(t *testing.T)       // scan with "dem0-pa1d-ex1t-OOO1" finds the same stay
func TestDemoStates_AccountsSignIn(t *testing.T)                  // driver login (web) for Ana, Luis, Carla, and attendant web login for Pedro, with the demo password

// cmd/seed/main_test.go
func TestSeedRun_StatesRefusedInProduction(t *testing.T)
// extend TestSeedRun_ResetTwiceGivesSameState and ...AfterDemoActivity... with SEED_DEMO_STATES=true:
// the fingerprint adds the no-show (status, arrival-T, expired_at-T), the ticket stay (status, entered_at-T), the place and the four accounts
```

- [ ] **Step 2: Run** `gox go test ./internal/demo/ ./internal/features/auth/ ./cmd/seed/ ./cmd/api/ -run 'SeedStates|SeedAttendant|DemoStates|StatesRefused|ResetTwice|ResetAfter'`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - First add the `InsertSeedAttendant` query, then regenerate sqlc.
  - `SeedStates` runs in one transaction on `d.Tx`. Its order: marker check, then the accounts and vehicles, the place and the attendant, the no-show and its payment, and the ticket stay. The times come from D6 and D7.
  - `run` calls it after the history when `States()` is true, and logs `demo states seeded` (ids only).
  - Compose seed env: `SEED_DEMO_STATES: ${SEED_DEMO_STATES:-false} # dev only` and `SEED_DEMO_PASSWORD: ${SEED_DEMO_PASSWORD:-mypark-demo-2026} # dev only`.
- [ ] **Step 4: Run** the step 2 command, then `gox go test ./cmd/seed/ ./internal/features/auth/... ./cmd/api/ -run 'Seed|Reopen|Paystation|Exit|Login'`, and `gox go tool sqlc diff -f internal/infrastructure/database/sqlc.yaml`. Expected: PASS, and no diff.
- [ ] **Step 5: Commit** `git commit -m "feat(server): seed the pre-staged demo states"`

---

## Task 5: Simulator: pay an existing ticket from the console

**Files:**
- Modify: `apps/server/api/openapi.yaml` (`InjectCarRequest.ticket_code`), `apps/server/internal/simulator/control.go`, `runner.go` (`InjectParams.TicketCode`, `Inject`), `car.go` (`FleetSim.ArriveInside`, `settle` takes `StayID`)
- Generated: `packages/contracts/src/openapi.d.ts`
- Test: `apps/server/internal/simulator/control_test.go`, `car_test.go`, `runner_test.go`, `apps/server/cmd/simulator/openapi_test.go`

**Interfaces:**
- Produces:
  - `InjectParams.TicketCode string` (already normalized);
  - `func (f *FleetSim) ArriveInside(car *Car)`: it registers the car `Inside`, `inPlace` and `Hold`, with no space, and increments `inside`;
  - `func simulator.TicketCodePattern() string` returns `^[0-9A-Z]{16}$`;
  - the wire field `ticket_code` (D9).

- [ ] **Step 1: Write the failing tests.**

```go
func TestControl_InjectTicketCodeNormalizes(t *testing.T)    // " dem0-pa1d-ex1t-0001 " -> InjectParams.TicketCode "DEM0PA1DEX1T0001"; 202 {car_id}
func TestControl_InjectTicketCodeRules(t *testing.T)         // with employee_card: 422 excluded_unless; with space or dwell_minutes: 422 excluded_with ticket_code; 15 chars: 422 pattern
func TestControl_InjectTicketCodeNeverLogged(t *testing.T)   // the event log and slog output hold no "DEM0PA1DEX1T0001", only "sha256:"
func TestFleet_ArriveInsideWaitsForLeave(t *testing.T)       // no podium/dispenser/entry events; Inside() counts it; nothing is sent until Leave
func TestFleet_InsideTicketPaysAndExitsOnLeave(t *testing.T) // fake device server: scan replies stay_id + 40000 -> cash_paid {stay_id, 40000} -> exit.credential_presented -> barrier.passed {stay_id}
func TestFleet_InsideTicketFreeExitSkipsCash(t *testing.T)   // scan replies 0 -> no cash_paid; exits
func TestOpenAPI_InjectCarTicketCodePattern(t *testing.T)    // cmd/simulator: schema pattern == simulator.TicketCodePattern()
```

- [ ] **Step 2: Run** `gox go test ./internal/simulator/ ./cmd/simulator/ -run 'TicketCode|ArriveInside|InsideTicket|OpenAPI'`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The OpenAPI property comes first. Then run `npm run gen:contracts`.
  - Then the control validation (D9), then `Inject`, which calls `session.admitInside` → `ArriveInside` when `TicketCode != ""`.
  - Then `settle`: after the scan, `if r.car.StayID == "" { r.car.StayID = rep.StayID }`, under `f.mu`.
- [ ] **Step 4: Run** the step 2 command, then `gox go test -race ./internal/simulator/... ./cmd/simulator/`, then `npm run typecheck -w packages/contracts`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): let the simulator pay an existing ticket at the pay station"`

---

## Task 6: Contracts and web console: the ticket code field

**Files:**
- Modify: `packages/contracts/src/m2/simulator.ts` (`injectCarSchema`), `apps/web/src/features/simulator/InjectForm.tsx`, `apps/web/src/i18n/messages/{es-DO,en}.json`
- Test: `packages/contracts/src/m2/schemas.test.ts`, `packages/contracts/src/m2.types.test.ts`, `apps/web/src/features/simulator/actions.test.tsx`

**Interfaces:**
- Consumes: the wire field `ticket_code` (Task 5).
- Produces: `InjectCarValues.ticket_code?: string`, normalized to 16 upper-case characters with no separators.

- [ ] **Step 1: Write the failing tests.**

```ts
test('injectCarSchema normalizes a grouped lower-case ticket code', () => {
  const ok = injectCarSchema.safeParse({ credential: 'ticket', ticket_code: ' dem0-pa1d ex1t-0001 ' });
  expect(ok.data).toEqual({ credential: 'ticket', ticket_code: 'DEM0PA1DEX1T0001', hold: false });
});
test('injectCarSchema refuses ticket_code with another credential or with space or dwell', () => {
  expect(messages(injectCarSchema.safeParse({ credential: 'employee_card', card: 'EMP-001', ticket_code: 'DEM0PA1DEX1T0001' }))).toEqual([['ticket_code', 'excluded_unless']]);
  expect(messages(injectCarSchema.safeParse({ credential: 'ticket', ticket_code: 'DEM0PA1DEX1T0001', space: 'E001' }))).toEqual([['space', 'excluded_with']]);
  expect(messages(injectCarSchema.safeParse({ credential: 'ticket', ticket_code: 'ABC' }))).toEqual([['ticket_code', 'pattern']]);
});
// m2.types.test.ts: InjectCarValues stays assignable to the openapi InjectCarRequest
// actions.test.tsx
test('a ticket code injects a held car and lists it under held cars', ...)  // POST body has ticket_code, the held list shows the car with "Salir"
test('clears the ticket code after the request', ...)                       // the input is empty after success and after a 422
test('the ticket code field shows only for the ticket credential', ...)
```

- [ ] **Step 2: Run** `npm test -w packages/contracts -- m2` and `npm test -w apps/web -- simulator`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The schema field: trim, drop `-` and spaces, upper-case, then the regex `^[0-9A-Z]{16}$`. Add the two refine rules, and extend the transform's output type.
  - In `InjectForm`, add a `type="password"` field with `autoComplete="off"`, shown only when the credential is `ticket`, with the hint below it. Clear it in `finally`, as `qr` is cleared. When `values.ticket_code` is set, `addHeld(id)`.
  - The copy is in Global Constraints.
- [ ] **Step 4: Run** the step 2 commands, then `npm run check:i18n && npm run typecheck -w apps/web && npm run lint -w apps/web`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): pay an existing ticket from the simulator console"`

---

## Task 7: Web: gate the dev QR copy on its build flag (Q1 = A only)

Skip this task if the user picks Q1 B.

**Files:**
- Modify: `apps/web/src/features/reservations/qr/DevCopyButton.tsx`, `apps/web/Dockerfile`, `deploy/compose/docker-compose.yml` (`web.build.args`)
- Test: `apps/web/src/features/reservations/qr/qr.test.tsx`

- [ ] **Step 1: Write the failing test.**

```ts
test('renders with the flag on in a production build', () => {
  vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('NEXT_PUBLIC_DEV_QR_COPY', 'true');
  render(<DevCopyButton token={TOKEN} />);
  expect(screen.getByRole('button', { name: /copiar código qr/i })).toBeVisible();
});
test('never renders when the flag is unset or not exactly "true"', ...) // undefined, 'false', 'TRUE', '1' -> null
```

- [ ] **Step 2: Run** `npm test -w apps/web -- qr`. Expected: the first test FAILS.
- [ ] **Step 3: Implement D15.**
  - Update the component's doc comment, so it says that only a build made on purpose for the demo shows the button.
  - In the Dockerfile, add `ARG NEXT_PUBLIC_DEV_QR_COPY=false` and `ENV NEXT_PUBLIC_DEV_QR_COPY=$NEXT_PUBLIC_DEV_QR_COPY` before `next build`.
  - In compose, under `web.build.args`, add `NEXT_PUBLIC_DEV_QR_COPY: ${NEXT_PUBLIC_DEV_QR_COPY:-false} # demo builds only`.
- [ ] **Step 4: Run** the step 2 command, then `npm run build -w apps/web`. Expected: PASS. Run `grep -r "Copiar código QR" apps/web/.next/static`. Expected: present only in the build made with the flag on. Check it once with the flag on and once with it off.
- [ ] **Step 5: Commit** `git commit -m "feat(web): gate the demo QR copy button on its build flag only"`

---

## Task 8: Scripts: the reset command and the event reservation

**Files:**
- Create: `scripts/demo/reset.mjs`, `scripts/demo/prestage.mjs`, `scripts/demo/reset.test.mjs`, `scripts/demo/prestage.test.mjs`, `deploy/review/demo.env.example`
- Modify: `package.json` (`"demo:reset": "node scripts/demo/reset.mjs"`)

**Interfaces:**
- Consumes: the seed variables (Tasks 3 and 4) and the demo accounts (D4).
- Produces:
  - `export async function reset({ venue, env, exec, fetch, log }): Promise<void>`, where `venue` is `'local' | 'review'`;
  - `export async function prestage({ api, password, fetch, now, log }): Promise<{ skipped: boolean; reservationId?: string }>`;
  - `export function tomorrowAt10Lot(now: Date): string`, which returns the UTC ISO time of 10:00 America/Santo_Domingo (UTC−4) on the next lot day.

- [ ] **Step 1: Write the failing tests** (`node:test`, with a fake `exec` and `fetch`):

```js
test('local runs stop, the seed with reset vars, up --wait, then prestage, in order', ...) // exact argv arrays; MIGRATOR_DATABASE_URL uses MYPARK_MIGRATOR_PASSWORD or dev_migrator
test('review refuses without deploy/review/.env.demo and names the missing file', ...)
test('review runs docker with --env-file, redeploys api worker simulator, polls /readyz, then prestages', ...)
test('review without the railway CLI prints the three restarts and waits for Enter', ...)
test('a failing step stops the run and exits non-zero without running prestage', ...)
test('a seed run whose stdout lacks the reset, fleet or states lines fails and skips prestage', ...) // the stale-image case
test('no log line contains the demo password or a database URL password', ...)
test('tomorrowAt10Lot: 2026-12-18T03:30Z (23:30 lot, Dec 17) -> 2026-12-18T14:00:00.000Z', ...)
test('prestage signs in as carla, reserves A100003 for tomorrow 10:00 and pays with 4242', ...) // Idempotency-Key headers present
test('prestage skips when carla already has an active reservation', ...)
test('prestage fails loudly on a non-2xx and never prints the card number', ...)
```

- [ ] **Step 2: Run** `node --test scripts/demo/`. Expected: FAIL.
- [ ] **Step 3: Implement D8 and D13.**
  - `prestage` follows `apps/server/api/openapi.yaml`: login, list vehicles, create the reservation, then pay. It uses the test card `4242 4242 4242 4242`, an expiry next year, CVC `123`, and holder "Carla Demo".
  - `demo.env.example` lists every variable with a placeholder and a one-line comment. It pins `APP_ENV=development`, `SEED_SIMULATOR_FLEET=true` and `SEED_HISTORY_WEEKS=8`. The fleet secrets must be the review's own values. Secrets are never filled in. `deploy/review/.env.demo` is already ignored by `.env.*`, so `git check-ignore deploy/review/.env.demo` must succeed.
- [ ] **Step 4: Run** `node --test scripts/demo/` and `npm run test:scripts`. Expected: PASS.
- [ ] **Step 5: Run one real local reset**, if the compose stack is available: `POSTGRES_PORT=5433 npm run demo:reset -- local`. Expected: it ends with `prestage: reserved …`, and a second run ends the same way. Report what happened, or why it could not run.
- [ ] **Step 6: Commit** `git commit -m "feat(scripts): add the one-command demo reset for compose and review"`

---

## Task 9: Docs: the final demo script

About 250 lines of prose. **File:** create `docs/final-demo-script.md`.

**Content** (tables in the style of the milestone scripts: `# | Where | Do | Expect | If it fails`):
- **Status line:** "written, not yet run". Task 11 records the runs.
- **Timing rules:**
  - reset no more than 60 minutes before the presentation;
  - part 3's arrival exception works until about 90 minutes after the reset (D6);
  - the pre-staged car owes RD$400.00 until 8 hours after the reset (D7).
- **Accounts and devices:**
  - a table of every account, with role, email, password source, plate and the part that uses it: admin, Ana, Luis, Carla, Pedro, and the live driver;
  - local admin `admin@mypark.local` / `mypark-dev-admin-2026`; review admin from the presenter's password manager;
  - the demo password: `mypark-demo-2026` locally, `.env.demo` on review;
  - the pre-staged ticket `DEM0-PA1D-EX1T-0001`;
  - devices: the projector laptop (admin web), the second screen (the simulator console), the Android phone with the review APK, a phone for the attendant, and the presenter's inbox on the laptop screen that is **not** projected;
  - URLs for both venues.
- **Pre-flight** (D10, D14):
  1. `npm run demo:reset -- review` (or `local`).
  2. Reload every web tab and the console; kill and reopen the APK.
  3. Sign in as admin on the laptop. The APK stays signed out.
  4. In the console, start `idle` at speed 120.
  5. Open the inbox off-screen. Keep the phone hotspot ready.
- **Part 1, driver, about 10 minutes:**
  1. Availability with no account, on the APK and the web.
  2. Register on the APK. The code arrives in the off-screen inbox. If it takes more than 60 seconds, sign in as Ana and skip step 3.
  3. Add the vehicle `A200001`.
  4. Reserve the next arrival slot about 10 minutes ahead and pay with `4242 4242 4242 4242`. The fee is RD$150.00, then the QR and the assigned space show on the map.
  5. On the web, as the same driver, use "Copiar código QR" (Q1). In the console, "Agregar carro" with "QR de reserva", paste the token, set the space to the assigned space, and check "Mantener". The barrier opens, the status reads `checked_in`, the space turns occupied, and the count rises.
  6. Press "Salir" on that car. It exits for RD$0.00 inside the 10-minute grace (FR-GATE-6). Say so out loud.
  7. "Agregar carro", Ticket, code `DEM0-PA1D-EX1T-0001`, then "Salir". It owes RD$400.00 (the daily cap; it entered 16 hours before the reset), pays at the pay station, and exits. "Estadías" shows it.
- **Part 2, admin, about 7 minutes:**
  1. The dashboard reacting (during part 1, or inject one ticket car now).
  2. Parqueo, "Programar un cierre" tomorrow 09:00 to 12:00, reason "Evento". Carla's 10:00 reservation is cancelled with a full RD$150.00 refund, visible in Reservas. On review her email bounces (D17).
  3. Reportes, "8 semanas": the heatmap, peaks, reservations and revenue, and "Descargar CSV". Lines marked **"after slice 2"**: the weekday chips, the reservation status filter, and the filtered CSV whose rows match the screen.
  4. Auditoría: the closure, the refund and `analytics.exported`.
- **Part 3, staff desk, optional, about 5 minutes:**
  1. Reservas, Luis's no-show: "Registrar excepción de llegada", reason "Fila en la entrada", 15 minutes. As Luis on the web, "Copiar código QR", then inject it in the console. The gate opens with the same QR.
  2. Mostrador, "Admitir aquí": plate `A300001`, "Imprimir". The code shows once. In the console, "Agregar carro" with Ticket and that code, then "Salir": RD$0.00 (grace), and it exits.
  3. "Enviar a un lugar alterno": "Parqueo Plaza Colonial", plate `A300002`, "Imprimir".
  4. On the phone, `/es-DO/attendant/login` as Pedro. "Escribir el código", then "Registrar entrada". The place reads "Adentro: 1 de 2".
- **"If it fails" lines** (one per step), including:
  - Brevo is slow: use Ana;
  - the token paste fails: inject it again;
  - the APK can't reach the API: run part 1 on the web;
  - the review deploy is down: switch to local compose. Only the URLs change; on the phone use Expo Go on the hotspot LAN, or the web;
  - the venue network fails: the phone hotspot;
  - the reset ran too early: run it again (2 minutes).
- **Security notes:** the code and the QR token are never on the projector. The copy button exists only in a demo build.

- [ ] **Step 1: Write the script.**
- [ ] **Step 2: Check** that every account, plate, code, amount, label and route it names exists in the code or in this plan. `grep` the es-DO messages for each quoted label.
- [ ] **Step 3: Commit** `git commit -m "docs: add the final demo script"`

---

## Task 10: Docs: spec, architecture, the old scripts and CLAUDE.md

**Files:**
- Modify: `docs/spec.md`, `docs/architecture.md`, `docs/m1-demo-script.md` … `docs/m4-demo-script.md`, `docs/client-changes-demo-script.md`, `CLAUDE.md`

**Content:**
- **`spec.md` §10.2, new item 53, "M5 slice 1 (Demo-ready base)".** Sub-items:
  1. D1 to D17, one line each.
  2. Q1 and Q2, with the user's answers.
  3. The contract addition `InjectCarRequest.ticket_code`, pending the second developer's approval. With Q1 A, also the change to the M3C-42 copy gate.
  4. The accepted audit advisories (Task 2 list).
  5. Known limits:
     - a reset ends every session, and the clients must reload;
     - the review truncate can fail a few writes for seconds;
     - the time windows: 90 minutes for the no-show, 8 hours for the ticket;
     - Brevo bounces to `@mypark.test`;
     - the pre-staged car occupies no space.
  6. Deploy notes (Global Constraints).
  7. Demo: "written, not yet run".
- **`architecture.md` §15,** a new "Demo reset" block:
  - what the reset truncates and why it needs the owner role;
  - the guards;
  - both venues' commands, and the Railway fallback (Q2);
  - the post-reset restarts (D14).
- **The old scripts:** the D16 pointer line.
- **`CLAUDE.md`:** the M5 row reads "Slice 1 (demo-ready base) on `feat/m5-demo-base`, not merged", with the plan path, and "Next: the first full run (human), then slice 2".

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Check** that every D number, env variable and file path named in item 53 exists in this plan and in the code (`grep`).
- [ ] **Step 3: Commit** `git commit -m "docs: record the m5 demo-ready base decisions and reset"`

---

## Task 11: First full run (HUMAN, the user runs it)

No subagent can do this task. The implementer stops here and hands the checklist to the user. Fixes come back as a follow-up in this slice (design §5 item 4), and any fix too big for it goes on a slice-specific list in spec item 53.

- [ ] The human actions in "Open questions" are done: Railway Hobby, the Brevo sender and `SMTP_FROM`, Vercel 2FA, the review build flag (Q1 A), and `.env.demo`.
- [ ] The review deploy is updated from the branch: the simulator, then the web, and an APK built from it.
- [ ] **Review run:** `npm run demo:reset -- review`, then `docs/final-demo-script.md` parts 1, 2 and 3, start to finish, with a timer. Note every step that failed, needed a retry, or took more than its share of the 20 minutes.
- [ ] **Local run:** `POSTGRES_PORT=5433 npm run demo:reset -- local`, then the same script on compose (Mailpit, Expo Go or the web for part 1).
- [ ] **Reset twice:** run the reset again on one venue and check that the accounts, the no-show and the RD$400.00 car are back, with no manual DB edits.
- [ ] Report the findings to the session: each failure with its step number, what was seen, and the venue.

---

## Task 12: CI-equivalent run (full suites)

- [ ] **Step 1: JS.** Run every command in `CLAUDE.md` "Checks", in order:

```bash
npm run check:react && npm run check:i18n && npm run check:layout && npm run check:tokens && npm run test:scripts
npm run typecheck -w packages/contracts && npm run typecheck -w apps/web && npm run typecheck -w apps/mobile
npm run lint -w apps/web && npm run lint -w apps/mobile
npm test -w packages/contracts && npm test -w apps/web && npm test -w apps/mobile
npm run build -w apps/web
(cd apps/mobile && npx expo install --check)    # known drift, deferred to slice 5: report, do not fix
npm audit --omit=dev --audit-level=high         # must pass now (Task 2)
```

- [ ] **Step 2: Go.**

```bash
gox go vet ./...
gox go test -race -timeout 20m ./...          # TestReconcile_RaceWithPayTx2 is a known M3 flake (slice 5): rerun once, report
gox go test ./cmd/api/ -run TestOpenAPI_NoPendingOperations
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
  - that `npm test -w apps/mobile` is green (the 8 clock tests).
  
  Ask the user before merge or push.

---

## Self-review

- **Spec coverage:**

  | Design item (§5 slice 1) | Tasks |
  |---|---|
  | 1. CI green: the 8 mobile clock tests (inject time, keep the fixtures) | T1 (D11) |
  | 1. `npm audit` high and critical, no major Expo or React Native upgrade | T2 (D12) |
  | 1. The Expo drift stays in slice 5 | T12 (reported only) |
  | 2. The final demo script: parts 1 to 3, accounts, plates, values, "if X fails", second-screen console | T9 |
  | 2. Free live exit under the grace; the pre-staged paid exit; no clock offset | T4 (D7), T5 (D9), T9 |
  | 2. Live registration through Brevo with a seeded fallback; the code never on screen | T4 (Ana), T9, human actions |
  | 2. Part 2's analytics written against today's screen, filter lines marked "after slice 2" | T9 |
  | 3. Resettable seed: history, no-show, place and attendant, verified driver, pre-staged car | T3, T4 (D1 to D7) |
  | 3. One reset command per venue; refuses production; idempotent | T3 (D2, D3), T8 (D13) |
  | 3. No step waits on a timer | D6, D7, D8, D10 |
  | 4. First full run on review and on compose | T11 (human) |
  | 5. Accounts and devices list, network plan (hotspot) | T9 |
  | §3 human actions | Open questions / human actions |
  | §3 contract additions go to spec §10.2 | T5, T10 (item 53) |

- **Additions beyond the design text, and why:**
  - D8, the event reservation: part 2's closure needs something to cancel and refund.
  - D9, the console pays a typed code: the pre-staged car needs it.
  - D15 (Q1): the live QR needs a way to reach the gate.
- **Type consistency:**
  - `demo.TicketCode` (T4) is the `DEM0-PA1D-EX1T-0001` the script and the T5 and T6 tests use.
  - `config.SeedDemo` (T3) is consumed by T4.
  - `run(…, clk)` (T3) is used by T4's tests.
  - `InjectParams.TicketCode` (T5) matches the wire `ticket_code` (T5 OpenAPI, T6 zod).
  - `prestage` (T8) uses `demo.EventDriver`'s email and plate exactly.
- **Proportion:** the plan holds decisions, signatures, test names and exact copy. The bodies are left to the implementers.
