# MyPark — session start

Real-time parking availability and reservations for the Banreservas Zona Colonial lot (Santo Domingo).
Monorepo: Go API + worker + simulator (`apps/server`), Next.js web (`apps/web`), Expo mobile
(`apps/mobile`), shared contracts (`packages/contracts`), compose in `deploy/compose`.

## Where we are (2026-11-22)

| Milestone | Theme | Status |
|---|---|---|
| M0 | Foundations | Done |
| M1 | Auth + vehicles (backend + clients) | Done, on `main` |
| M2 | Live availability, gates, simulator, console | Done, on `main` (`3db159e`) |
| M3 | Reservations + payments | Track A (backend) merged to `main` (`43384e8`, pushed). Track B (clients: web, mobile, console) done on `feat/m3-clients` (2026-11-22), **not merged**. The user decides on merge and push. Design: `docs/superpowers/specs/2026-11-16-m3-backend-reservations-payments-design.md` and `docs/superpowers/specs/2026-11-20-m3-clients-reservations-payments-design.md`; plans in `docs/superpowers/plans/` |
| M4 | Admin + analytics + tariff config | Not started |
| M5 | Hardening + demo | Not started |

Dates and scope per milestone: `docs/spec.md` §8.

### M2 leftovers (human or follow-up)

- Run the demo: `docs/m2-demo-script.md` (marked "written, not yet run"). Afterwards tick spec §8 weekday box
  and replace the Demo line.
- Re-run Go `TestAvailability_PassToSSELatency` (needs a fresh postgres:18 container).
- Device/browser checklist in `docs/m2-demo-script.md` (TalkBack, NVDA, iPhone notch, font scale 1.3,
  360 dp, 200% zoom, Hermes `expo/fetch` streaming).
- Known limits and deferred minors: `docs/spec.md` §10.2 item 41.
- Compose changed the API CORS default (Track A block) — mention it to the backend owner.

### M3 leftovers (human or follow-up)

- Run the demo: `docs/m3-demo-script.md` (marked "written, not yet run"). Afterwards tick spec §8 M3 (the UI part of the decline/timeout criterion) and replace the demo line.
- Device and browser checklist: bottom of `docs/m3-demo-script.md` (TalkBack, NVDA, 360 dp, font scale 1.3, 200% zoom, Hermes `Intl`, Android keyboard over the card fields, toast above the tab bar, iOS double announce at 0:00, confirm on another tab, brightness, reanimated 4.8.0 / worklets 0.14.0 native smoke).
- Both developers approve the contract changes made after the S1 handoff (spec §10.2 #44 item 8): `SimulatorEvent` `credential` and `credential_ref`; `VALIDATION_RULES` `luhn`, `number`, `card_expiry`, `cursor`, `numeric`, `idempotency_key`; and from Track B: `CONSOLE_SCENARIOS` + `reservation_arrivals` and `no_show`, `injectCarSchema` + `reservation_qr` credential with an optional `qr` body field, the M3 schemas, rules and pay flow exported from `@mypark/contracts`, and the fixture fixes (timeout 10 min, `MP-00000123`, pending latest payment).
- Product decision: account deletion has no guard for active reservations, pending fees or queued refunds. M3 only skips the emails of a deleted account so money changes still commit. Decide whether deletion is blocked or cancels and refunds first.
- Final-review follow-ups (not fixed): the reminder job re-reads a deleted owner's reservation every tick for 30 minutes; a transient `apply_failed` alert stays open after a later success; a gateway *failed* outcome whose apply keeps failing is not moved to the back of the reconcile batch; no index on alerts `details->>'payment_id'`.
- Live `no_show` takes up to 25 real minutes (design R1); the demo uses a CI run or starts it first.
- M4 hooks: lot closure (FR-RES-15, `facility_closed`), the reconciliation job and views, admin refund and cancel override. The admin refund also settles late-charge alerts (`refund_failed`, `details.reason` `duplicate_charge`, `orphan_charge`, `gateway_inconsistent`). The admin tariff and policy forms must validate `max_active_per_user = 1`, `slot_min = 5` and a reservation fee above zero (M3B-48, M3B-49).
- Accepted, not fixed (spec §10.2 #43 and #44): the no-show block is read unlocked in create; the pay key fingerprint excludes the full card number; NFR-TEST-1 is measured as statement coverage (at least 90%); the client limits listed in #44 item 10.
- Track B deferred minors (small, not blocking): the web and mobile "keep-last vs keep-first" comments in the history dedupe; `errors.lot.*` copy still says "estacionamiento"; a few untested error branches (change-vehicle `invalid_state`, create-path past-arrival); `ReserveSteps` step 1 "done" is not announced to screen readers; focus falls to the body after Dismiss on the cancel notice.
- Dependencies: `qrcode` is pinned to 1.5.4 on web and mobile (the major `react-native-qrcode-svg` uses; a golden test asserts the fixture token encodes to 37 modules on both clients; real 86-character tokens encode to 41, and both clients size the drawing from the matrix). 20 moderate `minimatch` advisories remain, below the `--audit-level=high` gate; the only fix is a major downgrade. Revisit in M5.
- Deploy: worker before API (an old worker voids reservation stays without restoring the hold). Railway Trial/Hobby block SMTP; the review worker uses `EMAIL_TRANSPORT=brevo` (`BREVO_API_KEY`, `SMTP_FROM` a Brevo-verified sender). `SEED_SIMULATOR_DRIVERS` must be `false` in production. Go rate limiting must trust `X-Forwarded-For` only from the BFF network (the BFF forwards it unchanged).
- Phase 2: a real gateway adapter must guarantee one refund per charge across refund keys, and needs a timeout-to-alert rule for payments stuck `pending`. The pay step on mobile is not screenshot-protected (app-switcher thumbnails can show the card number); add screen-capture protection with the real gateway.

## Key docs (read before designing)

- `docs/spec.md` — requirements, business rules, milestones, decision register (§10).
- `docs/architecture.md` — system design. `docs/policies.md` — review, security, commit policy.
- `docs/superpowers/specs/*-design.md` — per-milestone designs (+ HTML mockups).
- `docs/superpowers/plans/*.md` — per-milestone implementation plans.

## How we work

1. **Design** a milestone slice with `superpowers:brainstorming` → spec in `docs/superpowers/specs/`
   (+ an HTML mockup for UI; user approves the visual direction).
2. **Plan** with `superpowers:writing-plans` → `docs/superpowers/plans/`.
3. **Execute** with `superpowers:subagent-driven-development` on a `feat/<milestone>-<area>` branch:
   one implementer per task, a task-scoped review after each (opus for security/concurrency),
   fix rounds, then a final whole-branch review and one fix wave. Workspace in `.superpowers/sdd/`
   (git-ignored, deleted when done).
4. **Finish**: run the CI-equivalent checks below, then ask the user before merge/push.

Contract-first: backend publishes endpoints in `apps/server/api/openapi.yaml`, regenerate with
`npm run gen:contracts`, clients build against `packages/contracts`.

Skills per area: Supabase/Postgres skills for DB, Go skills for the server, frontend/Expo/uniwind
skills for UI.

## Rules

- Conventional commits. **No Co-Authored-By or AI attribution** of any kind.
- Never push, merge or force-push without the user's explicit OK.
- Mobile screens go through `ScreenScroll` (gutter + safe areas); no horizontal overflow at 360 dp
  (`check:layout` enforces it).
- UI copy only via i18n (es-DO default, en); web/mobile shared keys must stay in parity.
- Big integers from the simulator (seeds) stay as raw text, never `Number`.
- npm workspaces only; add deps by editing `package.json`, then `npm install`.

## Checks (CI-equivalent)

```bash
npm run check:react && npm run check:i18n && npm run check:layout && npm run check:tokens && npm run test:scripts
npm run typecheck -w packages/contracts && npm run typecheck -w apps/web && npm run typecheck -w apps/mobile
npm run lint -w apps/web && npm run lint -w apps/mobile
npm test -w packages/contracts && npm test -w apps/web && npm test -w apps/mobile
npm run build -w apps/web
(cd apps/mobile && npx expo install --check)
npm audit --omit=dev --audit-level=high
```

Go (when `apps/server` changes): `go vet ./...`, `go test -race ./...` (run in Docker `golang:1.27`,
DB at `host.docker.internal:55432`), sqlc diff, govulncheck, and golangci-lint v2.15.0:

```bash
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W)/apps/server":/src -w /src golangci/golangci-lint:v2.15.0 golangci-lint run ./...
```

## Environment notes (Windows + Git Bash)

- Compose locally needs `POSTGRES_PORT=5433`. Stack: `docker compose -f deploy/compose/docker-compose.yml up -d --build`.
- `TZ=` prefixes don't survive Git Bash/npm; tests set the time zone in-process.
- LSP diagnostics are often stale — trust typecheck/build.
- CI runs only on pushes to `main` and on PRs.
