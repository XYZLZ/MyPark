# MyPark — session start

Real-time parking availability and reservations for the Banreservas Zona Colonial lot (Santo Domingo).
Monorepo: Go API + worker + simulator (`apps/server`), Next.js web (`apps/web`), Expo mobile
(`apps/mobile`), shared contracts (`packages/contracts`), compose in `deploy/compose`.

## Where we are (2026-12-03)

| Milestone | Theme | Status |
|---|---|---|
| M0 | Foundations | Done |
| M1 | Auth + vehicles (backend + clients) | Done, on `main` |
| M2 | Live availability, gates, simulator, console | Done, on `main` (`3db159e`) |
| M3 | Reservations + payments | Track A (backend) merged to `main` (`43384e8`, pushed). Track B (clients: web, mobile, console) done on `feat/m3-clients` (2026-11-22), **not merged**. The user decides on merge and push. Design: `docs/superpowers/specs/2026-11-16-m3-backend-reservations-payments-design.md` and `docs/superpowers/specs/2026-11-20-m3-clients-reservations-payments-design.md`; plans in `docs/superpowers/plans/` |
| M4 | Admin + analytics + tariff config | Design approved: `docs/superpowers/specs/2026-11-24-m4-admin-analytics-tariffs-design.md` (M4-1..39; built as 4 vertical slices: Ops → Config → Analytics → Monitoring). Slice 1 (Ops) merged to local `main` (`e7e87e2..2aa9af1`, not pushed). Slice 2 (Config: tariffs/policies, devices, employee cards, users suspend, admins, deletion block) merged to local `main` (2026-11-26, `a58df1b`, not pushed), final review clean. Decisions and carry-overs: `docs/spec.md` §10.2 items 45 (slice 1) and 46 (slice 2). Slice 3 (Analytics: occupancy history, heatmap, peaks, reservation/revenue metrics, audited CSV, `SEED_HISTORY_WEEKS` seed) merged to local `main` (2026-11-27, `b39db45`, not pushed), final review fixes applied; decisions in §10.2 item 47. Deploy the worker before the API (migration 00013). Demo: `docs/m4-demo-script.md` Ops + Config + Analytics (written, not yet run). Slice 4 (Monitoring: alerts list/detail/resolve, admin refund settling late-charge and `max_attempts` alerts, global audit log) merged to local `main` (2026-11-27, `5e9b548`, not pushed), final review fixes applied; decisions, known limits and carried minors in §10.2 item 48 (U9 contract additions await the second developer). Open: `expo install --check` patch drift (expo 58.1, expo-router, jest-expo…) fails the mobile CI job — deferred to M5 by the user; `ci-server` on `main` red since 2026-11-20 (`TestReconcile_RaceWithPayTx2` M3 flake). Demo: `docs/m4-demo-script.md` (all four slices, written, not yet run). Client changes after the M4 review (7 items): items 1–2 (collapsible admin menu, shared paged `DataTable` for every admin list, paged spaces endpoint) merged to local `main` (2026-11-28, `7a17279`, not pushed); decisions in §10.2 item 49 (U2 spaces contract awaits the second developer; deploy the API, then the web immediately). Items 3–7 designed in `docs/superpowers/specs/2026-11-28-client-changes-spaces-assignment-desk-design.md` (approved; 3 slices: spaces and places → assigned space → staff desk; needed for the M5 demo); slice 1 (spaces and places: levels/blocks as data, admin CRUD for levels, blocks, spaces and overflow places, the leveled map on web + mobile, simulator follows live spaces; migration 00014) merged to local `main` (2026-11-28, `e738de2`, not pushed), final review fixes applied; decisions, known limits and deploy notes in §10.2 item 50; demo `docs/client-changes-demo-script.md` (written, not yet run). Deploy: run the 00014 pre-check, worker then API, then web immediately; rebuild the review APK (old clients reject the new spaces shape); roll forward after a retire. Slice 2 (assigned space: a space chosen at confirmation under a per-lot advisory lock with an exclusion-constraint backstop, the accessible request, the 30 s reassignment guard plus post-commit sensor/admin hooks, space-changed and waiting emails with a map link from `WEB_PUBLIC_URL`, the reserved state and the driver's own space on the web and mobile maps, the admin space history and the `space_unassigned` alert; migration 00015) merged to local `main` (2026-11-29, `0e89abd`, not pushed), final review fixes applied; decisions, known limits, contract additions awaiting the second developer and deploy notes in §10.2 item 51; demo `docs/client-changes-demo-script.md` slice 2 (written, not yet run). Deploy: migrate 00015, worker, API, simulator, web right after the API, then rebuild the review APK (old clients reject the new reservation shape); set `WEB_PUBLIC_URL` on the Railway worker. Slice 3 (staff desk: arrival exceptions that reopen a missed reservation, the Mostrador desk that admits a walk-in with a ticket or sends a driver to an overflow place with a pass, and the phone-first attendant role that checks passes in and out; migration 00016) merged to local `main` (2026-12-02, `5174302`, not pushed); full CI-equivalent run green except pre-existing failures (8 mobile `savedQr`/`useProactiveQrSave` tests whose fixture expired 2026-12-01 because `savedQr.ts` reads the real clock; new high/critical `npm audit` advisories such as `cross-spawn` and `ws`; the expo drift); decisions, known limits, contract additions awaiting the second developer and deploy notes in §10.2 item 52; demo `docs/client-changes-demo-script.md` slice 3 (written, not yet run). Deploy: migrate 00016 at low traffic, worker, API, web right after the API; no APK rebuild needed. Next: M5 |
| M5 | Hardening + demo | Slice 1 (demo-ready base: `npm run demo:reset -- local` or `-- review`, the pre-staged demo states, the simulator paying a typed ticket code and freeing stale sensors, the QR copy gated on its build flag, the audit fix, the mobile clock seam, `docs/final-demo-script.md`) is merged to local `main` (2026-12-02, `7405f20`, not pushed; the user decides on push). Design: `docs/superpowers/specs/2026-12-02-m5-hardening-demo-design.md`; plan: `docs/superpowers/plans/2026-12-02-m5-demo-ready-base.md`; decisions, known limits, deploy notes and human actions in `docs/spec.md` §10.2 item 53; the reset in `docs/architecture.md` §15. CI-equivalent run green (2026-12-02; only the known expo drift fails) and the final whole-branch review is clean after its fix wave (`5e79305..457eef0`). Slice 2 (analytics filters: optional filters per Reportes item, applied on the server, each CSV carrying its view's filters; no migration; the API must be live before the web) is merged to `main` (2026-12-03, `17f6b7f`) and pushed; deployed to review on 2026-12-03 together with slice 1 (simulator, API, web with `NEXT_PUBLIC_DEV_QR_COPY=true` on Vercel Production; review APK rebuilt from `main` on EAS; no migration; the worker was not redeployed because its code did not change; `npm run demo:reset -- review` not yet run); plan: `docs/superpowers/plans/2026-12-02-m5-analytics-filters.md`; decisions, contract additions, CSV header changes and known limits in `docs/spec.md` §10.2 item 54; demo `docs/final-demo-script.md` step 3b (written, not yet run). Next: the first full run of slice 1 (human, Task 11, on review and local; the dry-run checklist is in item 53 sub-item 7), then slice 3 (Playwright e2e). The final presentation is 2026-12-18 |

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
- Final-review follow-ups (not fixed): the reminder job re-reads a deleted owner's reservation every tick for 30 minutes; a transient `apply_failed` alert stays open after a later success; a gateway *failed* outcome whose apply keeps failing is not moved to the back of the reconcile batch; no index on alerts `details->>'payment_id'`.
- Live `no_show` takes up to 25 real minutes (design R1); the demo uses a CI run or starts it first.
- M4 hooks: lot closure (FR-RES-15, `facility_closed`), the reconciliation job and views, admin refund and cancel override. The admin refund also settles late-charge alerts (`refund_failed`, `details.reason` `duplicate_charge`, `orphan_charge`, `gateway_inconsistent`). The admin tariff and policy forms must validate `max_active_per_user = 1`, `slot_min = 5` and a reservation fee above zero (M3B-48, M3B-49).
- Accepted, not fixed (spec §10.2 #43 and #44): the no-show block is read unlocked in create; the pay key fingerprint excludes the full card number; NFR-TEST-1 is measured as statement coverage (at least 90%); the client limits listed in #44 item 10.
- Track B deferred minors (small, not blocking): the web and mobile "keep-last vs keep-first" comments in the history dedupe; `errors.lot.*` copy still says "estacionamiento"; a few untested error branches (change-vehicle `invalid_state`, create-path past-arrival); `ReserveSteps` step 1 "done" is not announced to screen readers; focus falls to the body after Dismiss on the cancel notice.
- Dependencies: `qrcode` is pinned to 1.5.4 on web and mobile (the major `react-native-qrcode-svg` uses; a golden test asserts the fixture token encodes to 37 modules on both clients; real 86-character tokens encode to 41, and both clients size the drawing from the matrix). 20 moderate `minimatch` advisories remain, below the `--audit-level=high` gate; the only fix is a major downgrade. Revisit in M5.
- Deploy: worker before API (an old worker voids reservation stays without restoring the hold). Railway Trial/Hobby block SMTP; the review worker uses `EMAIL_TRANSPORT=brevo` (`BREVO_API_KEY`, `SMTP_FROM` a Brevo-verified sender). `SEED_SIMULATOR_DRIVERS` must be `false` in production. Go rate limiting must trust `X-Forwarded-For` only from the BFF network (the BFF forwards it unchanged).
- Phase 2: a real gateway adapter must guarantee one refund per charge across refund keys, and needs a timeout-to-alert rule for payments stuck `pending`. The pay step on mobile is not screenshot-protected (app-switcher thumbnails can show the card number); add screen-capture protection with the real gateway.

### Review environment and open branches (2026-11-22)

**Local branches (2026-12-03):** only `main` and `feat/pooled-hold-visibility` remain; `main` is pushed (`17f6b7f`, 2026-12-03). `origin/feat/client-staff-desk` exists on the remote at `4581802` (behind; the local branch was merged and deleted).
- `feat/email-https-transport` was merged to local `main` on 2026-11-27 (`c7f73d3`): `EMAIL_TRANSPORT=smtp|brevo` (default `smtp`), a Brevo HTTPS sender, the QR-attached confirmation copy in Brevo mode, and the bounded dead-outbox requeue SQL in `docs/architecture.md`. The Railway worker can now be deployed from `main` (`EMAIL_TRANSPORT=brevo` stays set there). SMTP stays the provider-neutral production path; Brevo is only for testing.
- `fix/mobile-tabs-and-contrast` was merged to local `main` on 2026-12-02 (`26c8696`): the `AppText`/`TextField` default color and size no longer beat a caller's class (uniwind resolves conflicts by generated-CSS order, not className order), and the tab bar uses Ionicons (`@expo/vector-icons`) with single-line labels. Rebuild the review APK to ship it.
- `feat/pooled-hold-visibility`: its plural fixes were cherry-picked to `main` on 2026-12-02 (`1c18d1b`, `e5b6672`; spec §10.2 #44.11). Its two remaining commits (`6ab1974` the held count under the map, `ff68438` "estaciona en cualquier espacio libre") are **not merged** because they contradict slice 2's assigned space; drop the branch unless that copy is reworked.
- `docs/production-deploy-paths` was merged to local `main` on 2026-12-02 (`e05e6af`): `docs/superpowers/specs/2026-11-22-production-deploy-{railway,vps}-design.md`. Still to do: record the user's scope choice (**infrastructure only**; revisit when M4/M5 are built); note that SMTP stays provider-neutral and Railway Trial/Hobby block SMTP (Pro or the HTTPS transport); answer the builder-check questions (what runs at the facility for the real barriers, and whether MyPark replaces or runs alongside the current system); get the user's approval; then `superpowers:writing-plans`.
- M5 slice 1 (demo-ready base) was merged to local `main` on 2026-12-02 (`7405f20`), not pushed. Review deploy order when it ships: simulator, then web (set `NEXT_PUBLIC_DEV_QR_COPY=true` on the review Vercel build only), rebuild the review APK, then run `npm run demo:reset -- review` once (it clears the 11 phantom sensors from the 2026-12-02 incident). Human actions: Railway Hobby, a verified Brevo sender, Vercel 2FA, revoke the investigation's admin session. See `docs/spec.md` §10.2 item 53.

**Review deployment** (test data only):
- Railway project `mypark-review` (Trial: $5 for 30 days from 2026-11-22): `postgres:18`, `worker`, `api` (https://api-production-ac3df15b.up.railway.app), `simulator` (public because Vercel can't reach the private network), and `mailpit`. Every service has `APP_ENV=development`, because the seed refuses demo data in production. Not connected to GitHub: deploy with `railway up`. Migrations and seed need a temporary job service. `apps/server/Dockerfile.railway` exists because Railway rejects BuildKit cache mounts. Web users share Vercel's IP bucket for rate limiting.
- Vercel `ucsd2/mypark-web`: production https://mypark-web.vercel.app (`main` at `c7a20a2`) and the preview alias https://mypark-web-preview.vercel.app (branch `feat/pooled-hold-visibility` at `a62d6b8`, behind Vercel login). Production env vars are set only for Production; the preview got them per deployment (`vercel deploy -e …`). Not connected to GitHub: deploy from a clean clone. The API's `CORS_ALLOWED_ORIGINS` lists both URLs. The user should enable 2FA on Vercel.
- Email: the worker sends through Brevo (`EMAIL_TRANSPORT=brevo`, `BREVO_API_KEY`). `SMTP_FROM` is the user's own school address, so Gmail files mail sent to that same address under All Mail. Verify a different Brevo sender. The SMTP_* settings that point at Brevo port 587 are blocked on the Railway trial and are unused under `brevo`.
- EAS: project `c6df1e2b-…` (owner `xyzlz`), package and bundle id `dev.xyzlz.mypark` (review id; production id is an open question), and the `preview` profile builds a standalone APK against the Railway API. The latest APK was built from `feat/pooled-hold-visibility`. EAS Simulator is not enabled on the account (`simulator:availability` returned false), so iOS has not been run.
- Device checks after the `AppText` fix: some text is now larger (plates, the count card, the pay timer), and the English tab label "My reservations" may truncate.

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
