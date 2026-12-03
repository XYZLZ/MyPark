# MyPark — Architecture

MyPark has three apps: a **Go API**, a **Next.js web** app and an **Expo mobile** app. They sit on **one PostgreSQL database**, with a Go **worker** for background jobs and a Go **device simulator**. The core design goals:

- the gate count is the single source of truth for occupancy;
- the reservation cap is enforced atomically in the database;
- devices and the payment gateway sit behind ports, so simulated adapters can be swapped for real ones without touching domain code.

> Requirements live in [`spec.md`](./spec.md) (FR-/NFR- IDs referenced below). Rules for contributors live in [`policies.md`](./policies.md). Decisions not made explicitly by the product owner are tagged **(our call)**.

---

## 1. Decisions at a glance

| Area | Decision |
|---|---|
| Repo | Monorepo `github.com/XYZLZ/MyPark`. npm workspaces for JS (`apps/web`, `apps/mobile`, `packages/contracts`). Go module `github.com/XYZLZ/MyPark/apps/server` (not part of the workspaces) |
| Branding | Banreservas name, logo and colors (deep blue + orange accent), shown as "MyPark · Banreservas Zona Colonial". Brand tokens are placeholders (`TODO(brand)`) until official assets arrive |
| Backend | Go 1.27, stdlib `net/http` ServeMux routing, `pgx/v5` pool, `sqlc`, `goose` migrations, `slog` |
| Backend style | Feature-sliced hexagonal: `internal/features/<feature>` owns domain + ports + use cases. Adapters live in `postgres/` subpackages and `internal/infrastructure` |
| Database | PostgreSQL 18 (built-in `uuidv7()`), plain Postgres, no Supabase services **(our call: version)** |
| Auth | Go-owned. argon2id passwords, 15-min JWT access tokens, rotating opaque refresh tokens with reuse detection |
| Web sessions | Next.js **BFF**: route handlers hold tokens in httpOnly cookies, and the browser never sees a token **(our call)** |
| Mobile sessions | Bearer access token in memory + refresh token in `expo-secure-store` |
| Real time | SSE from Go, fanned out across instances with Postgres `LISTEN/NOTIFY` **(our call)** |
| Background jobs | `cmd/worker`: scheduled scans with `FOR UPDATE SKIP LOCKED` plus a transactional outbox |
| Devices | Device API with per-device HMAC-SHA256 signatures, idempotency by event id, and a replay window |
| Payments | `PaymentGateway` port (Charge/Refund, idempotent). Phase 1 uses a `simulated` adapter |
| Web | Next.js 16.4 + React 19.3.0 + Tailwind 4.3, next-intl, TanStack Query, zustand, zod, vitest, Playwright |
| Mobile | Expo SDK 58 (RN 0.88.1, React 19.3.0), expo-router, Uniwind 1.13, i18next + expo-localization, TanStack Query, zustand, zod, jest-expo |
| JS toolchain | TypeScript 6.0.3 (Expo SDK 58 pin) and eslint 9.39.5 in every workspace. A scoped root override `{"openapi-typescript":{"typescript":"6.0.3"}}` satisfies openapi-typescript's peer range. `npm install <pkg>` fails with ERESOLVE, so add a dependency by editing `package.json`, then run `npm install` |
| Contracts | OpenAPI 3.1 written in `apps/server/api/openapi.yaml`, TS types generated into `packages/contracts` **(our call)** |
| Deploy | Docker Compose locally. VPS-ready: same images + Caddy TLS edge (Phase 2) |

---

## 2. System context

```mermaid
flowchart LR
  driverW[Driver - browser] -->|HTTPS| web[Next.js web + BFF]
  admin[Admin - browser] -->|HTTPS| web
  driverM[Driver - Expo app] -->|HTTPS bearer + SSE| api
  web -->|HTTP bearer| api[Go API]
  web -->|SSE proxy| api
  sim[Device simulator] -->|Device API, HMAC| api
  web -->|BFF -> control API| sim
  api <--> pg[(PostgreSQL 18)]
  worker[Go worker] <--> pg
  worker -->|SMTP or Brevo HTTPS| mail[Mailpit / SMTP / Brevo]
  api -. PaymentGateway port .-> pay[Simulated gateway]
  worker -. refunds .-> pay
```

### 2.1 Containers

| Container | Image / runtime | Responsibility | Port (dev) |
|---|---|---|---|
| `api` | `apps/server` → `cmd/api` | REST `/v1`, SSE, device API, auth | 8080 |
| `worker` | `apps/server` → `cmd/worker` | Expiries, snapshots, outbox email, refunds, reconciliation | — (health 8091; 8081 is Metro's) |
| `simulator` | `apps/server` → `cmd/simulator` | Simulated devices + control API | 8090 (published on 127.0.0.1 for dev) |
| `web` | `apps/web` | Public, driver and admin UIs; BFF route handlers | 3000 |
| `postgres` | `postgres:18` | System of record + LISTEN/NOTIFY | 5432 |
| `mailpit` | `axllent/mailpit` | Dev SMTP sink + UI | 1025 / 8025 |
| mobile | Expo on the host machine | Driver app (dev client / Expo Go, EAS preview APK) | — |

`cmd/migrate` and `cmd/seed` are one-shot compose services that run on every `up`, with no profile. Start order: `postgres` → `migrate` → `seed` → `api` / `worker` → `web`.

Every published port binds to `127.0.0.1` except the `api`, which listens on all interfaces so Expo on a LAN device can reach it.

---

## 3. Repository layout

```
MyPark/
├─ apps/
│  ├─ server/                     # Go module: github.com/XYZLZ/MyPark/apps/server
│  │  ├─ api/openapi.yaml         # Source of truth for HTTP contract
│  │  ├─ cmd/{api,worker,migrate,simulator,seed}/
│  │  ├─ internal/
│  │  │  ├─ config/               # env → typed config, validated at boot
│  │  │  ├─ domain/               # shared kernel: Money, Clock, IDs, errors
│  │  │  ├─ features/
│  │  │  │  ├─ auth/  {.., postgres/}
│  │  │  │  ├─ users/ {.., postgres/}
│  │  │  │  ├─ vehicles/ {.., postgres/}
│  │  │  │  ├─ lots/ {.., postgres/}          # lot, spaces, settings
│  │  │  │  ├─ availability/ {.., postgres/}  # counter, SSE feed
│  │  │  │  ├─ reservations/ {.., postgres/}
│  │  │  │  ├─ payments/ {.., postgres/}
│  │  │  │  ├─ tariffs/ {.., postgres/}       # versioned tariffs + policies
│  │  │  │  ├─ gate/ {.., postgres/}          # device events, stays, tickets
│  │  │  │  ├─ devices/ {.., postgres/}
│  │  │  │  ├─ employeecards/ {.., postgres/}
│  │  │  │  ├─ analytics/ {.., postgres/}
│  │  │  │  ├─ reconciliation/ {.., postgres/}
│  │  │  │  ├─ notifications/ {.., postgres/} # outbox
│  │  │  │  ├─ audit/ {.., postgres/}
│  │  │  │  └─ health/
│  │  │  ├─ infrastructure/
│  │  │  │  ├─ database/{migrations/,queries/,sqlc.yaml}
│  │  │  │  ├─ validation/        # go-playground/validator wrapper
│  │  │  │  ├─ jwt/  hashing/  secretbox/  email/  ratelimit/
│  │  │  │  ├─ payment/{simulated/}
│  │  │  │  ├─ pubsub/            # LISTEN/NOTIFY hub
│  │  │  │  └─ clock/
│  │  │  ├─ simulator/            # scenario engine (used by cmd/simulator)
│  │  │  ├─ transport/http/{healthprobe/,httpserver/,middleware/,response/,sse/,devicesig/}
│  │  │  └─ testsupport/          # pg test DB, fixtures, fake clock
│  │  ├─ Dockerfile  go.mod  go.sum
│  ├─ web/                        # Next.js (layout mirrors cognifield apps/client)
│  │  └─ src/{app,components,design,features,hooks,lib,i18n,testing}
│  └─ mobile/                     # Expo (layout mirrors nexVial-app)
│     └─ src/{app,components,constants,design,features,hooks,lib,services,store,types}
├─ packages/contracts/            # generated API types + error-code catalog
├─ deploy/{compose/{docker-compose.yml,postgres/init/01-roles.sh}, edge/Caddyfile (Phase 2)}
├─ docs/{spec.md,architecture.md,policies.md}
├─ scripts/{check-single-react.mjs,check-i18n-parity.mjs}
├─ .github/workflows/{ci-server.yml (job server), ci-js.yml (jobs contracts, web, mobile)}
└─ package.json                   # npm workspaces, root scripts
```

---

## 4. Backend architecture (Go)

### 4.1 Layers inside a feature

```
transport/http handler ──► use case (service) ──► port (interface)
                                 │                     ▲
                              domain types          adapter (postgres/, payment/simulated, ...)
```

| Layer | Contains | May import |
|---|---|---|
| Domain (`features/x/*.go`) | Entities, value objects, state machines, pure rules (fee calculation, availability formula) | `internal/domain` only. No `pgx`, no `net/http` |
| Use cases (`features/x/service.go`) | Orchestration, transactions via a `TxRunner` port, authorization checks | domain, ports |
| Ports (`features/x/ports.go`) | `Repository`, `PaymentGateway`, `Notifier`, `Clock`, `Publisher` interfaces | domain |
| Adapters (`features/x/postgres`, `infrastructure/*`) | sqlc queries, SMTP, gateway, pubsub | anything |
| Transport (`transport/http`, feature `http.go`) | Decode/validate → call use case → encode envelope | use cases |

Rules: dependencies point inward; composition happens only in `cmd/*/main.go`; features call each other through **exported use-case interfaces**, never through another feature's repository; time comes from `Clock` so tests can control it.

### 4.2 HTTP

- Go 1.22+ `ServeMux` method+path patterns (`POST /v1/reservations`) **(our call: no third-party router)**.
- Global middleware chain (every route, OC-2): recover → request ID → slog access log → secure headers → CORS (exact-match allow-list from `CORS_ALLOWED_ORIGINS`, answers preflights itself) → JSON 404/405 router. Recover drops stale response headers and re-applies `X-Request-Id` and the security headers before writing the 500 envelope. The access log runs in a `defer` (so panicked requests are logged with `panicked=true`) and adds `user_id` when a handler sets it.
- Per-route wrappers, added where a route needs them: client IP (`middleware.ClientIP`, trusts `X-Forwarded-For` only from trusted proxy CIDRs and reads the rightmost untrusted hop), rate limit, auth (bearer), handler.
- Connection parameters (values in the URL win):
  - App pool: `statement_timeout=5s`, `application_name=mypark`.
  - Migrator: `lock_timeout=10s`, `application_name=mypark-migrate`, no `statement_timeout`.
- The request context sets the deadline.

### 4.3 Error envelope (stable codes for i18n)

Every response uses one baseline envelope (decided 2026-11-07, see the M1 backend design §6.0). Success is `{ "data": …, "meta": { "request_id" } }`, lists add `meta.page` `{limit, next_cursor}`, and `204` has no body. Errors look like this:

```json
{ "error": { "code": "reservation.capacity_reached", "message": "debug-only english text",
             "details": { "field": "arrival_at" } },
  "meta":  { "request_id": "01J..." } }
```

- `code` is `<domain>.<reason>` in snake_case and is the **contract**. Clients translate the code and never show `message` to end users.
- The code catalog lives in `apps/server/internal/domain/errcodes/errcodes.go`. It is exported to `packages/contracts/src/error-codes.ts` by `go generate`, and CI fails on drift.
- Input validation failures return `validation.failed` (422) with `details.fields[{field, rule, param}]`.
- Unknown routes and wrong methods return JSON envelopes too: `http.not_found` (404) and `http.method_not_allowed` (405).
- HTTP status mapping: validation 422, auth 401, payment declined 402 (`payment.declined`, M3B-32), forbidden 403, not found 404, conflict/state 409, rate limit 429.

### 4.4 API surface (v1 overview)

| Group | Endpoints (abridged) | Auth |
|---|---|---|
| Auth | `POST /v1/auth/register`, `/verify`, `/verify/resend`, `/login`, `/refresh`, `/logout`, `/logout-all`, `/password/forgot`, `/password/reset`, `/invitations/accept` | public / bearer |
| Legal | `GET /v1/legal/current` (current terms + privacy versions); `register` requires `accepted_terms_version` + `accepted_privacy_version`; `POST /v1/me/legal-acceptance` re-accepts after a version bump | public / driver |
| Me | `GET/PATCH /v1/me`, `DELETE /v1/me` (password re-check, rate limited 5 per 15 min per user) | driver (`GET` also admin) |
| Vehicles | `GET/POST /v1/vehicles`, `GET/PATCH/DELETE /v1/vehicles/{id}` | driver |
| Lot (public) | `GET /v1/lots`, `GET /v1/lots/{id}`, `GET /v1/lots/{id}/availability`, `GET /v1/lots/{id}/spaces`, `GET /v1/lots/{id}/availability/stream` (SSE), `GET /v1/lots/{id}/tariff` | public |
| Reservations | `POST /v1/reservations/quote`, `POST /v1/reservations`, `GET /v1/reservations`, `GET /v1/reservations/{id}`, `PATCH /v1/reservations/{id}` (change vehicle until arrival), `POST /v1/reservations/{id}/pay`, `POST /v1/reservations/{id}/cancel`, `GET /v1/reservations/{id}/qr` | driver |
| Payments | `GET /v1/payments`, `GET /v1/payments/{id}` | driver |
| Device API | `POST /v1/devices/events` (single endpoint, typed events; `heartbeat` is an event type, there is no separate heartbeat endpoint, M2C-15) | device HMAC |
| Admin | `/v1/admin/{dashboard,stream,reservations,stays,tariffs,policies,lot,spaces,devices,employee-cards,users,admins,analytics/*,reconciliation,payments/{id}/refund,audit,arrival-exceptions,desk,overflow-places,overflow-passes,attendants}`. **Built in M4 slice 1** (pilot lot only; every write takes a written `reason` and is audited): `GET /v1/admin/dashboard`, `GET /v1/admin/stream` (SSE); `GET /v1/admin/reservations`, `GET /v1/admin/reservations/{id}`, `POST /v1/admin/reservations/{id}/cancel` (refund decision with override); `GET /v1/admin/stays`, `GET /v1/admin/stays/{id}`, `POST /v1/admin/stays/{id}/lost-ticket`, `POST /v1/admin/stays/{id}/force-close`; `GET` and `PATCH /v1/admin/lot` (weekly opening hours); `GET` and `POST /v1/admin/lot/closures`, `POST /v1/admin/lot/closures/{id}/end` and `/cancel`; `GET /v1/admin/spaces?status&q&limit&cursor` (keyset by `code`, default 50, `status` free, occupied or out_of_service, `q` a code prefix; the admin map reads the stream, not this list), `POST /v1/admin/spaces/{code}/out-of-service` and `/in-service`. **Built in M4 slice 2** (same rules): `GET` and `POST /v1/admin/tariffs` and `/policies` (new versions with a computed `state`); `GET` and `POST /v1/admin/devices`, `POST /v1/admin/devices/{id}/rotate-key` and `/disable` (the secret is shown once); `GET` and `POST /v1/admin/employee-cards`, `POST /v1/admin/employee-cards/{id}/revoke`, `GET /v1/admin/employee-cards/{id}/stays`; `GET /v1/admin/users`, `GET /v1/admin/users/{id}`, `POST /v1/admin/users/{id}/suspend` and `/reactivate`; `GET` and `POST /v1/admin/admins` (the M1 invite, with no `reason`). `DELETE /v1/me` now answers `409 account.deletion_blocked`. Closures replace the earlier `lot/close` and `lot/open` idea: scheduling one cancels and refunds every overlapping reservation (`facility_closed`). **Built in M4 slice 3** (same rules, all `GET`, query parameters only): `/v1/admin/analytics/{occupancy,heatmap,peaks,reservations,revenue}` and a `.csv` twin of each. `from` and `to` are optional lot-local dates (default: the last 56 days), at most 366 days, else `422 analytics.range_invalid`. Occupancy picks `5m`, `1h` or `1d` buckets by range length. Peaks take `n` (1 to 20). A CSV answers `text/csv` with a UTF-8 BOM, CRLF and a formula guard on text cells, and writes one `analytics.exported` audit row in the same transaction as its read (a JSON view writes none). One rate limit, `analytics_read_user` (30 per minute per user), covers all ten. **Built in M4 slice 4:** `GET /v1/admin/reconciliation` (`state` open or resolved, optional `kind`, keyset cursor), `GET /v1/admin/reconciliation/{id}` (the alert, its `details`, the resolver, and the refund eligibility of the named payment), `POST /v1/admin/reconciliation/{id}/resolve {note}`, `POST /v1/admin/payments/{id}/refund {reason, alert_id?}` and `GET /v1/admin/audit` (filters `actor`, `action`, `entity_type`, `entity_id`, `from`, `to`, keyset cursor). The two writes take a written reason, write one audit row each and use the `AdminWriteUser` limit (60 per minute). Errors: `alert.not_found`, `alert.already_resolved` and `payment.not_refundable {reason}`. **Built in client changes slice 3 (staff desk, spec §10.2 item 52):** `POST /v1/admin/reservations/{id}/arrival-exceptions {reason, reopen_minutes?}` (201 with the `AdminReservationDetail`; `reopen_minutes` is 5 to 30 in steps of 5, default 15) and `GET /v1/admin/arrival-exceptions?from&to&limit&cursor`; `POST /v1/admin/desk/tickets {plate, email?, locale?, delivery, reason}` (201 with the stay and the `ticket_code`, shown once; `409 gate.lot_full` or `gate.lot_closed` by the dispenser rule), `POST /v1/admin/desk/overflow-passes {place_id, plate, email?, locale?, delivery, reason}` (201 with the pass, the `pass_code` and the place; `409 overflow_pass.place_full` or `overflow_pass.place_unavailable`) and `GET /v1/admin/desk/history?kind&limit&cursor` (one keyset over desk stays and passes); `GET /v1/admin/overflow-places/{id}/passes?status&limit&cursor` and `POST /v1/admin/overflow-passes/{id}/void {reason}`; `GET` and `POST /v1/admin/overflow-places/{id}/attendants` (201 new, 200 re-issued; any other existing account answers `409 user.email_taken`) and `POST /v1/admin/attendants/{id}/revoke {reason}` (suspends the account). `GET /v1/admin/users/{id}` answers `404 user.not_found` for an attendant. Every write takes a reason, writes one audit row and uses `AdminWriteUser` | admin |
| Attendant | `GET /v1/attendant/me` (the attendant and its place), `POST /v1/attendant/passes/scan {code}` (always 200 with an `outcome`: `ok`, `unknown`, `wrong_place`, `void`, `exited` or `expired`; every scan is audited), `POST /v1/attendant/passes/{id}/check-in` and `/check-out`. Rate limits `attendant_scan_user` (30 per minute) and `attendant_write_user` (60 per minute), per user, not fail-open | attendant |

Pagination is **keyset**: `?limit=50&cursor=<opaque>`, where the cursor encodes `(sort_key, id)`. There is no OFFSET on large tables. Public IDs in URLs are UUIDv7 (`public_id`) and never the internal bigint.

### 4.5 Configuration

- `internal/config` exposes accessors over unexported fields (`cfg.DatabaseURL()`, `cfg.DBMaxConns()`, ...). Env vars and client input are both validated with `go-playground/validator/v10`.
- Defaults apply only to optional vars. Required vars such as `DATABASE_URL` have none, and `DATABASE_URL` must be in URL form.
- Errors are aggregated and each names its env var.
- `Config.LogValue()` redacts passwords, including `?password=` and `?sslpassword=` query parameters.
- `/readyz` reads `goose_db_version` directly; the baseline migration grants `select` on it to `mypark_app`.

---

## 5. Authentication and sessions

| Concern | Design |
|---|---|
| Password hashing | argon2id (m=64 MiB, t=3, p=2), parameters stored with the hash for future upgrades |
| Access token | JWT (EdDSA/Ed25519), 15 min, claims `sub` (public user id), `role`, `sid` (session id), `exp`, and `aud` set from the role: `mypark-attendant` for an attendant, the default audience for drivers and admins (client changes slice 3, D15) |
| Refresh token | 256-bit random opaque value. Only the SHA-256 hash is stored. 30-day lifetime, **rotated on every use** |
| Reuse detection | Each refresh token belongs to a `family_id`. Presenting a rotated token revokes the family and writes an audit entry |
| Verification / reset codes | 6 digits, stored hashed, 15-min TTL, max 5 attempts, single use |
| Web (BFF) | The browser talks only to Next.js, with one exception: the public availability stream (§12). Next.js route handlers (`app/api/*`) call Go with the bearer token and keep `access` and `refresh` in `httpOnly; SameSite=Lax` cookies, `Secure` only when `APP_ENV=production` (CC-4). Next 16 `proxy.ts` is the only place a session is refreshed (CC-1); RSC and route handlers never refresh. Mutating requests require `Origin` check + double-submit CSRF token |
| Mobile | Access token in memory (zustand), refresh token in `expo-secure-store`. The HTTP client does single-flight refresh on 401 |
| Per-request session check | Every authenticated request runs `Authenticator.Authenticate`: verify the JWT, then **one indexed query** joins the session and its user. A revoked or absolutely expired session, a suspended, deleted or unverified user, a role that differs from the database, and a token audience that does not match the database role (slice 3, D15) all fail at once, so logout, password reset and account deletion take effect immediately, not after the 15-min token expiry (spec 7.3, OC-4). The database role is authoritative. Failures are `401 auth.unauthenticated` or `auth.session_revoked`, and `403 auth.account_suspended` |
| No refresh grace window | Presenting a rotated refresh token revokes the whole session (OC-5). Clients must single-flight refresh. The mobile HTTP client does, and the **web BFF must single-flight per session** too: concurrent `proxy.ts` or RSC refreshes with one cookie trip reuse detection and log the user out |
| Client IP | The rate limiter and the audit log use the IP resolved by `middleware.ClientIP`: the TCP peer, or, **only when the peer is in `TRUSTED_PROXY_CIDRS`**, the right-most `X-Forwarded-For` entry outside that list (OC-22). The web BFF forwards the incoming `X-Forwarded-For` unchanged, and its address must be in the list. M1 limitation (X1, CC-5): behind Docker NAT local web users share one rate-limit bucket, and a local caller can spoof the header because web is bound to loopback. Phase 2: Caddy overwrites the header |
| Legal gate | A driver whose accepted terms or privacy version is not the current one gets `403 legal.acceptance_required` (with the current versions in `details`) on every route except those registered `LegalExempt`: `GET /v1/me`, `DELETE /v1/me`, `POST /v1/me/legal-acceptance`, logout and logout-all (spec §8.5). Admins are exempt (OC-15), and so are attendants (slice 3, D14). The current versions are cached for 60 s and refreshed by one shared query |
| Logout | `POST /v1/auth/logout` revokes the session in the token (`logout`). `POST /v1/auth/logout-all` revokes every live session of the user (`logout_all`). Both answer 204 and are audited. A second logout with the same token is rejected by the session check with 401 |
| Authorization | Role check in middleware (`driver` / `admin` / `attendant`) + ownership check in each use case (a driver only sees their own resources) |
| Attendant (client changes slice 3, D14, D15) | App role `attendant`, partner staff bound to one overflow place (`users.attendant_place_id`, not null exactly for attendants). Its access token carries the audience `mypark-attendant`, and a token minted for one audience is refused on the other (`401 auth.session_revoked`). Its routes live under `/v1/attendant/`, and that prefix requires the role (`router.AttendantOnly`, mirroring the admin rule); logout and logout-all accept any session. `/v1/me` answers it `403`, so it reads `GET /v1/attendant/me`. Every `/v1/attendant/*` request re-reads the place: a retired or inactive place answers `403 attendant.place_unavailable`, which ends access with no session sweep. There is no mobile login: `Login` with `client_kind = mobile` answers `403 auth.forbidden` (a UX guard, because `client_kind` is set by the client). The web has its own login (`/{locale}/attendant/login`), page and BFF (`app/api/attendant/v1/[...path]`, which checks `GET /v1/attendant/me` on every request). Attendants are created by an admin invitation on the place page (the `admin_invite` code purpose and accept page, template `attendant_invite`) and revoked by suspension |
| Simulator console (M2) | `/api/admin/simulator/*` is a web BFF route for admins only. On **every** request it asks Go `GET /v1/me` with the bearer and refuses any role but `admin`. The simulator's `SIMULATOR_CONTROL_TOKEN` stays on the web server: the BFF adds it to the upstream call and never logs, returns or bundles it (§12) |

**Why a BFF on web (our call):** tokens never reach browser JavaScript (XSS can't steal them), Go stays a pure bearer API for both clients, and the cookie domain matches the web origin, so CORS is avoided for authenticated calls. Public SSE availability is read directly from Go because it is anonymous: the one exception to "the browser never calls Go" (M2). It carries no credentials, and its REST fallback still goes through the BFF (§12).

---

## 6. Real-time availability

```mermaid
sequenceDiagram
  participant D as Device (simulator)
  participant A1 as API instance 1
  participant PG as Postgres
  participant A2 as API instance 2
  participant C as Clients (SSE)
  D->>A1: barrier.passed (entry)
  A1->>PG: tx: insert device_event, update lot_occupancy, insert stay, NOTIFY lot_changed
  PG-->>A1: NOTIFY lot_changed {lot_id, version}
  PG-->>A2: NOTIFY lot_changed {lot_id, version}
  A1->>C: event: availability {available, occupied, effective_holds, status, version}
  A2->>C: (same for its subscribers)
```

- Every state change that affects availability (gate pass, reservation confirm/cancel, QR check-in, hold becoming effective, space out of service, lot open/close) runs `pg_notify('lot_changed', lot_id || ':' || version)` **in the same transaction**, so it fires only on commit. The transaction takes `lot_occupancy FOR UPDATE` first and bumps `version`, because the stream drops any push that is not newer. A confirm or cancel counts only when the reservation's hold window contains `now`. **An expiry sends no NOTIFY** (M3 design I10): an unpaid expiry never held an effective hold, and a no-show acts after the window closed, so neither changes the effective holds.
- Each API instance holds **one dedicated listener connection** (acquired from the pool and hijacked) and fans out to in-memory subscribers. It coalesces bursts to at most 4 pushes/s per lot.
- Holds become effective with time, not with an event. The worker's `hold_boundary_notify` job (every 30 s) compares `effective_holds(now)` with the value it last notified, per lot, and bumps the version and NOTIFYs on a difference or on its first tick. Clients can therefore see a time-based change up to 30 s late. Gate decisions compute holds live and do not depend on the job.
- SSE (`GET /v1/lots/{id}/availability/stream`): `retry: 3000`, then **snapshot first**: the current `event: availability` with `id: <version>`, on every connect and reconnect. Then pushes and a heartbeat every **15 s** (`event: heartbeat`, so clients can observe it). Clients mark data **stale** when the connection drops or no event or heartbeat arrives for **45 s** **(our call)**. The admin stream (`GET /v1/admin/stream`, M4) sends `retry: 3000`, then a first frame per topic (`availability`, `spaces`, `alerts`, `system`), later `event: reservations` for status changes, and a `heartbeat` every 15 s. Changes arrive through Postgres NOTIFY: `lot_changed` (existing), plus `reservation_changed` and `alert_changed`, which triggers on `reservations` and `reconciliation_alerts` send in the same transaction, so every write path notifies. The stream ends 15 min after connect (the access token lifetime) so a demoted admin loses it, and the client reconnects. Caps are per user (3 streams, 10 connects per minute) plus a global `ADMIN_SSE_MAX_STREAMS`. A reservation event lost while the listener reconnects is not replayed, so clients refetch the dashboard on every (re)connect.
  - `Last-Event-ID` is parsed and logged, never trusted: the snapshot already carries the latest state, so there is nothing to replay. A malformed value is ignored.
  - The stream subscribes to the hub before it reads its snapshot, and drops any push whose version is not newer than the one it sent. A change that commits during connect is never lost, and an older push never follows the snapshot.
  - Coalescing: per lot, leading and trailing edge at 250 ms, one snapshot query per push, serialized once, and a latest-wins buffer of 1 per client. A slow client skips versions, never blocks the hub.
  - `include=spaces` adds `event: spaces`: one full list, then deltas. The handler compares the **whole raw query string** with `include=spaces`, so any extra parameter (for example a cache-buster added by an `EventSource` wrapper) turns the event off. Any other `include` value is ignored. Deltas that arrive while the hub reads the full list are queued and replayed after it, because the read may predate them. A client too far behind gets a full list again.
  - **Spaces layout (client changes slice 1).** The full `spaces` frame (public stream, admin stream and `GET /v1/lots/{id}/spaces`) is `{full: true, levels, spaces}`. `levels` is `[{code, name, blocks: [{code, name}]}]` for live levels and blocks that hold at least one live space, ordered by `sort` then `code`. Each space is `{code, state, kind, level, block, reserved}`, ordered by level, block, then code; `level` and `block` are codes, and `reserved` is true when a confirmed reservation holds that space in a window that contains now (slice 2, D11). Clients draw "reserved" only when `state === 'free' && reserved`; deltas stay `{code, state}`, so a car parking in a reserved space flips the cell through the delta. **Full-frame rule:** every change to `reserved` sends a full frame (`space_layout_changed`): an in-window confirm, cancel, admin cancel, closure cancel, check-in and undo-check-in, a guard reassignment, and `hold_boundary_notify`, which keeps a per-lot digest (`ReservedSpacesDigest`, an md5 of the reserved codes in order) and notifies on its first sight of a lot and whenever the digest changes, so a window that opens or closes with no transaction is caught. A delta is `{full: false, spaces: [{code, state}]}` only: the hub never enriches it, and a client ignores a delta for a code it does not know. Any layout write (a space, level or block create, edit or retire) runs `pg_notify('space_layout_changed', lot_id)` in its transaction. The listener calls `Hub.LayoutChanged(lotID)`, which drains every spaces subscriber and sends each a full frame, so a new or retired space appears or disappears without a reconnect. The REST and SSR snapshot reads spaces and levels in two statements, so it can be torn for an instant; the next full frame corrects it.
  - Availability shown here counts only passed entries (`active` and `paid` stays). A pending entry (ticket issued, barrier not yet passed) is not shown, per spec §5.2 rule 5, so for up to 60 s (until the void job runs) a space can look free that the gate already treats as taken.
  - Caps: `SSE_MAX_PER_IP` and `SSE_MAX_STREAMS`, plus the `sse_connect_ip` rate rule, answer `429` before the stream starts. Each write sets a fresh 10 s deadline, so the server `WriteTimeout` never ends a healthy stream. A client that stops reading is dropped only once the kernel send buffer fills and a write then blocks for the full 10 s. The response sets `X-Accel-Buffering: no` so a reverse proxy does not buffer events. Shutdown closes the hub first, which ends every stream.
- Mobile reads SSE with `expo/fetch` streaming bodies and a small line parser, since there is no native `EventSource` **(our call)**. Web public pages use `EventSource` directly to Go. The admin stream goes through a BFF streaming route handler.

---

## 7. Concurrency and the reservation cap

**Goal:** never more than `cap = floor(effective_capacity × max_reservable_pct)` overlapping holds at any instant (FR-RES-4), safe under concurrent requests. `cap` is computed at check time from the current `effective_capacity` (capacity minus out-of-service spaces), so it follows space status changes without stored state. Existing confirmed reservations are never cancelled when the cap drops. Any resulting overflow is handled at the gate (§7.1) **(our call)**.

**Approach (our call): slot-load counters + row locks.**

1. Time is split into 5-minute slots. A hold window is half-open, `[arrival − 15, arrival + 20)`, and covers 7 slots (M3B-18). `arrival_at` is rounded up to the next 5 minutes in UTC before anything else (M3B-17).
2. Table `reservation_slot_loads(lot_id, slot_start, held)` has a row per slot that has holds.
3. Create reservation (single short transaction). **As built (M3B-15), the reservation row is inserted first and the slots are locked after it**, so the one-active-reservation index rejects a second booking before any slot is touched, and a cap failure rolls the insert back. Every flow then locks in the same order (M3B-14, with `lots` added at the head in M4 for closures, P2): `lots` → `lot_occupancy` → `reservations` → `reservation_slot_loads` (ascending `slot_start`) → `stays` → `payments` → `refunds` → `users` (M4 slice 2 adds the exceptions in the addendum after item 5). `Create` takes the `lots` row `FOR SHARE` first (query `LockLotForBooking`), and scheduling a closure takes it `FOR NO KEY UPDATE` (`LockLotForClosure`), so a booking and a closure that overlap serialize and neither slips past the other. Neither lock blocks foreign-key inserts (`FOR KEY SHARE`), and quote stays unlocked. The sketch below shows the slot half only:
   ```sql
   insert into reservation_slot_loads (lot_id, slot_start, held)
   select $lot, s, 0 from generate_series($w_start, $w_end - interval '5 min', interval '5 min') s
   on conflict do nothing;
   select slot_start, held from reservation_slot_loads
    where lot_id = $lot and slot_start >= $w_start and slot_start < $w_end
    order by slot_start for update;              -- fixed order prevents deadlocks
   -- if any held >= cap → rollback, 409 reservation.capacity_reached
   update reservation_slot_loads set held = held + 1 where ...;
   ```
   `cap` uses an `effective_capacity` read unlocked in the create transaction (M3B-16). The no-show block is also read unlocked, so one create can slip past a block that committed a moment earlier (accepted; users are last in the lock order).
4. Releasing a hold (cancel, expiry, no-show, check-in, physically-full cancel) decrements the same slots in the same transaction as the status change. `check (held >= 0)` catches bugs. The one exception is the stranded check-in: when the void job voids a reservation stay, the same transaction moves the reservation `checked_in → confirmed` and re-increments its slots **without** a cap check (M3B-60). Overflow then falls under the gate's rule 2 and §7.1.
5. The external payment call happens **outside** the transaction (pending_payment first, then confirm), so locks are held for milliseconds. Driver-API transactions set `lock_timeout = '1s'` and `statement_timeout = '2s'` (M3B-55).

**Lock-order addendum (M4 slice 2, C15).** The global order above holds. These flows add or place rows as follows:

| Flow | Order | Why |
|---|---|---|
| Create | `lots` (share) → own `users` row (share, `LockUserForBooking`) → `vehicles` → `reservations` → slots | It is the order every vehicle flow already uses (user, then vehicles). A create racing a suspend or a delete of the same driver sees `suspended` or `deleted` and fails cleanly |
| Account deletion | `users` (`FOR UPDATE`) first → vehicles → erase | Taking the user row after the vehicle would deadlock a create against a delete of the same driver |
| Suspend | `lot_occupancy` → `reservations` → slots → `payments` → `refunds` → `users` | The normal order. It re-reads the live reservation after locking the user and retries once if a create slipped in |
| Card entry | card (`FOR SHARE`) → `lots`/`lot_occupancy` | An entry waits for a concurrent revoke instead of racing it. Results are unchanged (M2C-21) |
| Card revoke | the card row only | It takes no other lock |
| Pay-station card path | card (`FOR SHARE`, via `ActiveCardByHash`) → stay (`FOR UPDATE`) (`gate/paystation.go:167-171`) | There is no cycle, because revoke holds only the card row |
| Space assignment (client changes slice 2, D3) | `lot_occupancy` (window open) → `reservations` → advisory lock (`pg_advisory_xact_lock`, key `0x4D505341<<32 \| lot_id`) → `spaces` (read) → `payments` → `reconciliation_alerts` → `audit_log` → `outbox` | One per-lot point for the race on the last accessible space: two confirms for different reservations lock different rows and would not otherwise contend. Rule: no path locks a space row `FOR UPDATE` and then takes the advisory lock. The sensor and admin hooks run after their own transaction commits (D12), so they never hold a space lock when they reach it. `lock_timeout` also covers the advisory wait: a pay apply queued behind a slow guard transaction can time out, and the reconcile job re-applies it |
| Arrival exception reopen (client changes slice 3, D4, ruling F4) | `lots` (`FOR SHARE`, `LockLotForBookingByID`) → `lot_occupancy` (`LockLot`) → the reservation (`FOR UPDATE`, re-read, eligibility checked on it) → the driver's `users` row (`FOR NO KEY UPDATE`) → the status update → slot loads (the old window first when it is still `confirmed`, then the new window, each ascending) → the space advisory lock → `spaces` (read) → the block undo's `users` update → `reconciliation_alerts` → `arrival_exceptions` → `audit_log` → `outbox_messages` | It deviates from item 3 like Create does: `users` comes right after the reservation, ahead of the slot loads, not last. The no-show job and a suspend also take the reservation before `users`, so it cannot deadlock with the no-show job (reservation, slots, users; it skips a row the reopen holds with `SKIP LOCKED`) or a suspend. The plan's D6 took `users` first and would have deadlocked with a suspend; F4 replaced it, and that accepted deadlock no longer exists. The new window lies after the old one, so the slot locks stay ascending. `users` is taken exclusive up front, so the block undo needs no share-to-exclusive upgrade, and a create of the same driver (`FOR SHARE`) queues behind the reopen. Two reopens of one driver serialize on `lot_occupancy`. The status update runs before any slot lock and after the other-live-reservation check, so `reservations_user_active_key` never raises 23505 |
| Desk admit (slice 3, D9) | `lot_occupancy` (`LockLotOccupancy`) → `stays` (insert, already `active`) → `lot_occupancy` bump (+1) and NOTIFY → `audit_log` → `outbox_messages` | The dispenser's order and refusal rule (`CanAdmitDriveUp`, counting pending entries and holds), so a desk admit and a drive-up dispenser race for the last space under one lock and one of them is refused (`409 gate.lot_full`) |
| Pass issue, void and transition (slice 3, D11, D13) | Issue: `overflow_places` (`FOR UPDATE`, `LockOverflowPlace`) → `overflow_passes` (count, then insert) → `audit_log` → `outbox_messages`. Void, check-in and check-out: the pass row only (`FOR UPDATE`, status re-read) → `audit_log` | The place lock serializes issues, so the capacity count (passes `inside` plus unexpired `issued`) is never exceeded. Transitions need no place lock: `issued → inside` leaves the count unchanged, and exit and void only lower it. A scan reads without locking and writes one audit row |

A create that holds `users` passes `HasActive` only when the driver has no live reservation, so it never waits on a suspend or no-show transaction that holds that driver's slots.

Other invariants enforced by the database, not just the code:

| Invariant | Mechanism |
|---|---|
| One active reservation per driver | `unique (user_id) where status in ('pending_payment','confirmed')` |
| One stay per reservation, ever | `unique (reservation_id) where reservation_id is not null`. The index covers every status, so a voided stay is re-opened (`voided → entry_pending`) on re-presentation, never replaced (M3B-24) |
| One active plate per account system-wide | `unique (plate_normalized) where deleted_at is null` |
| Occupancy never negative and never above effective capacity | `lot_occupancy.occupied` has `check (occupied >= 0)`. Every entry acceptance re-checks under `select ... for update` on the `lot_occupancy` row (§7.1), counting `occupied + pending_entries` |
| Payments not duplicated | `unique (idempotency_key)` on payments and refunds |
| Device events not replayed | `unique (device_id, event_id)` |
| Tariff versions don't collide | `unique (lot_id, effective_from)` |
| One holder per space and window | `reservations_space_overlap_excl`: `exclude using gist (space_id with =, hold_window with &&) where (status in ('confirmed','checked_in') and space_id is not null)` (migration 00015). A backstop that should never fire, because the advisory lock serializes every assignment. `checked_in` is included so the void job's undo (`checked_in → confirmed` with the same space) can never collide. A `23P01` at confirm rolls back, the payment stays pending, and the reconcile job re-applies it |
| One arrival exception per reservation | `arrival_exceptions.reservation_id` is unique (migration 00016), and the app role has no update or delete on the table. A second exception answers `409 arrival_exception.exists` |
| A reopened window may lie after the arrival | `reservations_window_check` is half-open always, and requires `lower(hold_window) < arrival_at < upper(hold_window)` only when `reopened_at` is null (migration 00016). A reopened window is `[floor5(now), Ceil5(now + reopen_minutes))`, aligned to the 5-minute slot rows |
| A desk stay is a ticket with an issuer and a plate | `stays_desk_check`: `issued_channel = 'desk'` exactly when `issued_by` is set, and exactly when `plate_display` is set; `stays_desk_ticket_check`: a desk stay has `credential_kind = 'ticket'` |
| An attendant has exactly one place | `users_attendant_place_check`: `(role = 'attendant') = (attendant_place_id is not null)` |
| A pass's state carries its actors | `overflow_passes_*_check`: `inside` and `exited` need `checked_in_at` and `checked_in_by`, `exited` needs `checked_out_*`, and `void` needs `voided_*` |

**Layout writes (client changes slice 1, D5, D6).** Creating, editing or retiring a space, level or block locks in this order: `lots` (`FOR NO KEY UPDATE`, `LockLotForClosure`) → `lot_occupancy` (`LockLotOccupancy`) → `reservation_slot_loads` (read only) → `lot_levels` → `lot_blocks` → `spaces` (`FOR UPDATE`). After the locks it re-reads the `retired_at` of the target block and level, so a space cannot land in a block that was just retired. The lot lock conflicts with a booking's `FOR SHARE`, so a retire and a booking serialize and the cap is never exceeded. The one hold change outside this lock is the void-entry restore (`IncSlots`), which only restores a hold already counted; this is accepted.

**Retire cap rule.** A space retire is refused, in order, when it is already retired (`space.retired`), occupied by status or sensor (`space.occupied`), or the last live space (`space.last_space`). Then `oldCap = Cap(pct, capacity − oos)` and `newCap = Cap(pct, (capacity − 1) − (oos − wasOutOfService))`, with `pct` from the policy in force at `now` (no policy means 0, so allowed). If `newCap < oldCap` and any slot from the current 5-minute boundary has `held > newCap`, the answer is `409 space.retire_over_cap` with `details {slot_start, held, cap}` for the first such slot. Retiring an out-of-service space leaves the cap unchanged, so it passes. `Cap` lives in `internal/domain/capacity` because `lots` cannot import `reservations` (import cycle through `tariffs`). A successful retire sets `retired_at`, recomputes `lots.capacity`, bumps the occupancy version and notifies, all in one transaction.

### 7.1 Entry decision under lock

Every entry decision takes `select ... from lot_occupancy where lot_id = $1 for update`, then:

| Credential | Allowed when | Denial |
|---|---|---|
| Ticket request (drive-up) / employee card | `effective_capacity − occupied − effective_holds > 0` | `gate.lot_full` |
| Reservation QR inside its window | `occupied + pending_entries < effective_capacity` (its hold is already netted out of public availability) | `gate.lot_physically_full` → same transaction sets the reservation `confirmed → cancelled` (`refund_reason = facility_unavailable`), releases its slot loads, inserts a `refunds` row (`pending`) and a `reconciliation_alerts` incident **(our call)** |

`occupied` only increments on `barrier.passed`. Accepted-but-not-passed entries (`entry_pending`, 60 s) also count toward `occupied` for decisions, so two simultaneous acceptances can't both take the last space **(our call)**. The predicate is the same in every wording: `occupied + pending_entries(60 s) ≥ effective_capacity` is physically full (M3B-23). A pending entry that later voids can still cause a guaranteed driver's cancellation and refund; that is accepted.

Reservation QR outcomes (M3B-22, M3B-24, M3B-60): inside the window and `confirmed` opens a stay (`checked_in`); re-presenting a `checked_in` reservation whose stay is still `entry_pending` answers `open` with the same `stay_id`; after the void job restored the reservation to `confirmed`, a re-presentation reuses the voided stay; at or after `upper(hold_window)` the answer is `reservation.window_closed`; unknown, forged, cancelled, completed, expired-unpaid or `pending_payment` give `gate.credential_invalid`; a second car on a checked-in reservation whose stay is inside gives `gate.credential_in_use`.

Gate decisions serialize per lot on the `lot_occupancy` row (`for update`). At the expected ≤ 50 events/s this is a few milliseconds of contention, which is acceptable for one lot and partitionable per lot later.

---

## 8. Device API and simulator

### 8.1 Request authentication

```
POST /v1/devices/events
X-Device-Id: <device public_id>
X-Timestamp: 2026-11-20T14:03:11Z
X-Signature: hex(HMAC-SHA256(secret, METHOD + "\n" + REQUEST_URI + "\n" + X-Timestamp + "\n" + hex(sha256(raw body))))
Content-Type: application/json
{ "event_id": "<uuid>", "type": "entry.credential_presented", "occurred_at": "...", "payload": { ... } }
```

- The canonical string is `METHOD\nREQUEST_URI\nX-Timestamp\nhex(sha256(raw body))`. `REQUEST_URI` is the path plus the raw query exactly as sent, the timestamp is used verbatim, and hex is lowercase (M2C-16).
- Check order: headers present and well-formed, then the timestamp window (**±60 s**), then device lookup and signature (constant-time compare). The body is capped at 16 KiB.
- Error codes: `device.unauthenticated` (401: missing or malformed headers, unknown or revoked device, bad signature; the response never says which), `device.timestamp_out_of_window` (401), `device.event_not_allowed` (403: kind matrix), `device.event_conflict` (409: same `event_id`, different body), plus 400, 413, 415 and 422 (`validation.failed`, rule `unknown_field` for an unknown key) for the body.
- Unauthenticated requests are never stored. 4xx and 5xx answers are not stored either, so repeating them gives the same answer.
- Device secrets are 32 random bytes, shown once on creation or rotation, and stored **encrypted** (`secretbox`, master key from env), because HMAC verification needs the plaintext.
- `(device_id, event_id)` is unique. A repeated event with the same body returns the **original stored response** with `Idempotent-Replayed: true` (true idempotency).

### 8.2 Event types

Every response carries a `result` field: `ack`, `open`, `deny` or `rejected`. `deny` and `rejected` carry a `reason` code. The device kind decides which types are allowed (kind matrix, M2C-21); any other type is 403 `device.event_not_allowed`.

| Type | Device kinds | Synchronous response |
|---|---|---|
| `podium.vehicle_detected` | podium | `{result: ack}` |
| `entry.credential_presented` `{kind: ticket_request \| reservation_qr \| employee_card, value?}` | dispenser (`ticket_request`), entry barrier (`employee_card`, `reservation_qr`) | `{result: open, stay_id, ticket_code?}` or `{result: deny, reason}` (e.g. `gate.lot_full`, `gate.lot_physically_full`) |
| `barrier.passed` `{direction: entry \| exit, stay_id}` | entry barrier (`entry`), exit barrier (`exit`) | `{result: ack}` (this is the occupancy mutation; a duplicate is `ack` with `reason: gate.duplicate_pass`) or `{result: rejected, reason}`. On exit with amount due 0 (grace or employee), the same transaction inserts a zero `parking_fee` payment (method `none`) and moves the stay `active → paid → exited` **(our call)** |
| `paystation.scan` `{credential}` | pay station | `{result: ack, stay_id, status, amount_cents, breakdown}` or `rejected` |
| `paystation.lost_ticket` `{stay_id}` | pay station | `{result: ack, stay_id, ticket_code, amount_cents, breakdown}` or `rejected` |
| `paystation.cash_paid` `{stay_id, amount_cents}` | pay station | `{result: ack, receipt_no, amount_cents, paid_at, exit_deadline}` or `{result: rejected, reason}` |
| `exit.credential_presented` `{credential}` | exit barrier | `{result: open, stay_id}` or `{result: deny, reason, stay_id?, amount_cents?}` |
| `sensor.space_changed` `{space_code, occupied}` | sensor gateway | `{result: ack}` or `{result: rejected, reason: lot.space_unknown}` |
| `heartbeat` | any | `{result: ack}` |

Exit and payment details **(our call)**:

- The zero-amount payment (method `none`) is written at the **exit pass** (`barrier.passed`, direction exit), not at the exit credential. The credential only stores `exit_authorized_at` (valid 60 s) and takes the zero-due decision then (M2C-32).
- A pending exit authorization is cancelled by a lost-ticket mark, by the lazy `paid → active` reactivation after the exit window, and by an `exit.credential_presented` denied with `gate.payment_required`. The car must present its credential again, so a stale open cannot skip a payment.
- An employee card revoked while its car is inside may still leave through its open stay (entry still refuses it). Its exit credential, when it opens, writes the audit row `gate.revoked_card_exit`.

Gate audit actions (all `actor_kind = 'system'`, entity `stay`):

| Action | When |
|---|---|
| `gate.employee_entry` | An employee card entry is accepted |
| `gate.late_entry_pass` | An entry pass arrives for a `voided` stay and reactivates it |
| `gate.revoked_card_exit` | The exit credential of a revoked card opens through its open stay |

### 8.3 Simulator

- `internal/simulator` holds the scenario engine: a seeded RNG, arrival process (Poisson rate per scenario and hour), dwell-time distribution, and the probability of paying late or losing a ticket.
- Each simulated device is a client with its own key. The fleet is a committed manifest (`internal/devicefleet`) with fixed device public ids. Each device secret is derived as `HMAC-SHA256(SIMULATOR_FLEET_SECRET, "mypark/device-secret/v1/" + public_id)` (M2C-25), so no key file exists: `cmd/seed` (with `SEED_SIMULATOR_FLEET=true`) and `cmd/simulator` read the same env variable and derive the same keys. Secrets are sealed at rest in `devices.secret_ciphertext` with the `SECRETBOX_KEY` keyring (`secretbox`, key id in `secret_key_id`). Production refuses the committed dev values. Devices outside the fleet get random secrets, created by an admin (M4).
- The control API (`:8090`, compose-internal network only) is called by the web BFF for the Simulator console. Every route requires the `X-Simulator-Token` header, compared in constant time with `SIMULATOR_CONTROL_TOKEN`; an unknown or missing token is 401 and the committed dev value is refused when `APP_ENV=production`. It is not a user-facing API: it takes no bearer token and is not behind the router's role policies. In Phase 2 it is removed and real adapters post to the same device API.

---

## 9. Payment port

```go
type PaymentGateway interface {
    Charge(ctx context.Context, req ChargeRequest) (ChargeResult, error)   // req.IdempotencyKey required
    Refund(ctx context.Context, req RefundRequest) (RefundResult, error)   // req.IdempotencyKey required
}
```

- **Request shape (M3B-9):** `ChargeRequest` carries the card optionally. A `Charge` whose idempotency key the provider already saw returns the recorded result and does not need the card; a key it never saw with no card returns `ErrChargeUnknown`. That key-only call is the re-query, so no `Lookup` method exists. The gateway key is server-generated, `rsv-fee:<payment public_id>`; the client's `Idempotency-Key` is separate and scoped to the reservation (M3B-7, M3B-8).
- **Flow:** reservation created (`pending_payment`) → `payments` row `pending` committed → `Charge` called outside any transaction (deadline `PAYMENT_CHARGE_TIMEOUT`, default 5 s) → result committed in a second transaction on a context detached from the request (M3B-56). `succeeded` → reservation `confirmed`, holds already counted, and `200`. `failed` → `402 payment.declined`, the reservation stays `pending_payment`. An unknown outcome → `202`, the payment stays `pending`.
- If a timeout or crash leaves the result unknown, the worker (`payment_reconcile`) re-queries payments pending longer than `PAYMENT_CHARGE_TIMEOUT + 10 s` by key and finalizes. `ErrChargeUnknown` (the API died before calling the gateway) makes the payment `failed` with `failure_code = 'not_submitted'`.
- **Late-success rule (M3B-10):** a success that resolves while `now < upper(hold_window)` confirms the reservation. A later one moves it `pending_payment → expired_unpaid` and queues a full refund (`facility_unavailable`). The unpaid-expiry job skips a reservation with a pending fee payment, and cancel answers `409 payment.in_progress` while one is pending. If the driver paid again with a new key first, the late charge is not auto-refunded (one live fee per reservation); it raises a `refund_failed` alert with `details.reason` `duplicate_charge`, `orphan_charge` or `gateway_inconsistent`, and the M4 admin refund settles it.
- **Callback ports (plan gap 1):** `payments` cannot import `reservations` (the reverse import exists), so it defines `OutcomeApplier` and `RefundNotifier`, and `*reservations.Service` implements them.
- **Simulated adapter:** card `4242 4242 4242 4242` succeeds, `4000 0000 0000 0002` declines (`card_declined`), `4000 0000 0000 9995` is recorded as succeeded but answers after `SIM_GATEWAY_TIMEOUT_DELAY` (default 30 s), so the API answers `202` and the worker confirms it later, and any other Luhn-valid number declines (`card_not_supported`). Latency is `SIM_GATEWAY_LATENCY` (default 300 ms). Its state lives in its own table (`sim_gateway_charges`) so behavior survives restarts. `PAYMENT_GATEWAY` accepts only `simulated`, and production requires it set explicitly (M3B-54). A real adapter must guarantee one refund per charge across refund keys: the simulated gateway enforces it, and a refund requeued after `failed` gets a new key.
- **Refunds (our call):** a separate `refunds` table, one row per refund attempt chain, with status `pending → succeeded | failed`, plus `attempts`, `reason` (`cancelled_before_arrival`, `facility_unavailable`, `facility_closed`, `admin_override`) and its own idempotency key. The row is written in the same transaction as the cancellation and processed by the worker with exponential backoff. When it succeeds, the parent payment moves `succeeded → refunded`. When it fails after max attempts, an admin alert is raised. The worker claims a row with a lease (`attempts + 1`, `next_attempt_at = now + 60 s`), calls the gateway outside any transaction, then finalizes fenced on `(status, attempts)`. A finalize error after a gateway success counts as a failed attempt. A sweep at the attempt limit fails stranded refunds and raises a `refund_failed` alert with `details.reason` `max_attempts`. Claims stop at the lease edge. `payments.status in ('pending','succeeded','failed','refunded')`.
- **Zero payments:** grace and employee exits record a `parking_fee` payment with `amount_cents = 0`, `method = 'none'`, `status = 'succeeded'`, so every exited stay has a payment record.

---

## 10. Worker

| Job | Cadence | Mechanism |
|---|---|---|
| Expire unpaid reservations (`expire_unpaid_reservations`) | 30 s | `pending_payment` with `payment_due_at <= @now` and no `pending` fee payment, claimed `for update skip locked`; status change and slot release in one transaction; no NOTIFY |
| Expire no-shows (`expire_no_shows`) | 30 s | `confirmed` with `upper(hold_window) <= @now`, `for update skip locked`; releases nothing already released and applies the no-show block in the same transaction. **Reopened rows (client changes slice 3, D3, D7):** an arrival exception rewrites `hold_window` to the reopened window and sets `reopened_at`, so the job skips the row until that window closes, with no change to its filter. A reopened reservation missed again expires again, counts once toward the block (it is one row), and its second `reservation_no_show` email uses the dedupe key `reservation_no_show:<public_id>:reopened`, because the first email already took `reservation_no_show:<public_id>` |
| Hold boundary notifications (`hold_boundary_notify`) | 30 s | compares `effective_holds(@now)` per lot with the last notified value (in memory); on a difference or the first tick, bumps `lot_occupancy.version` and NOTIFYs. Since slice 2 it also keeps a per-lot digest of the reserved space codes and sends the full spaces frame when it changes (§6) |
| Assigned space guard (`assigned_space_guard`) | 30 s, plus a post-commit hook | keeps every `confirmed` reservation on a usable space (client changes slice 2, D7, D8). Candidates, keyset by id in pages of 200: no space and not waiting (a legacy row, or a confirm in the future); waiting with the window open; the space retired (any window); the window open and the space `out_of_service`; the window open and the space `occupied` for at least 30 s (`sensor_updated_at`) with the last assignment at least 60 s old. Each candidate runs in its own short transaction in the §7 order, and the chooser skips the current space. A new space sets `space_assigned_at`, writes the audit row `reservation.space_reassigned` (actor `system`, reason `initial`, `occupied`, `out_of_service`, `retired`, `kind_changed` or `space_freed`), sends `reservation_space_changed` and resolves the open alert. No space with the window open sets `space_waiting_since`, sends `reservation_space_pending` and opens the `space_unassigned` alert. An assignment in an open window calls `BumpLot`, which also sends the full frame (§6). `Guard.SpaceChanged` runs the same step right after a committed sensor free event (occupied events are skipped: the debounce restarts and the tick handles them) or an admin out-of-service, back-in-service, retire or kind-change commit, on a detached context with a 3 s deadline (the unassigned rows it lists are only those whose window is open; the tick keeps the rest), so the worst case for a car parked in the assigned space is the 30 s debounce plus one tick, never sooner than 60 s after the previous assignment. Every tick also resolves open alerts whose reservation is no longer confirmed |
| Payment reconcile (`payment_reconcile`) | 15 s | re-queries `pending` fee payments older than `PAYMENT_CHARGE_TIMEOUT + 10 s` by gateway key and finalizes them (late-success rule, §9) |
| Void unpassed entries | 15 s | `entry_pending` with `accepted_at` older than 60 s → `voided`, `voided_at = $now` (server clock), in batches of 200 claimed with `for update skip locked`, repeated while a batch is full. No occupancy change and no NOTIFY: a pending entry never counted. A car that passes later is a late entry pass (`voided → active`, counted, audited `gate.late_entry_pass`). Rows are never deleted |
| Purge device events | 24 h | `purge_device_events(5000)` (SQL function, `security definer`, 12-month floor enforced inside it, so no caller can shorten retention) called by `devices.PurgeEvents` until a call deletes fewer than 5000 rows; logs the total. `device_events` is otherwise append-only, so the function is the only delete path |
| Outbox dispatch (email) | 2 s | `for update skip locked`, retry with backoff, max attempts → `dead` |
| Refund processing (`refund_processing`) | 10 s | claim `pending` refunds with `next_attempt_at <= @now` (`for update skip locked`, batch 20) with a 60 s lease, call the gateway outside any transaction, finalize fenced on `attempts`. Backoff `10 s × 2^(attempts−1)`, capped at 30 min; 10 attempts, then `failed` + a `refund_failed` alert |
| No-show block | on each `expired_no_show` | count no-shows in `noshow_window_days` with the expired reservation's captured policy; if ≥ threshold set `users.reservation_blocked_until = greatest(existing, @now + noshow_block_days)`. An arrival exception that reopens an `expired_no_show` reservation undoes the block (slice 3, D5): it recounts without that row and sets the block to null only when the count is below the threshold and the block equals `previous_expired_at + noshow_block_days` exactly, so only the block this expiry set is lifted (an earlier block it superseded is not restored, spec §10.2 item 52.6) |
| Reservation reminders (`reservation_reminders`) | 1 min | enqueue `reservation_reminder` for `confirmed` reservations arriving within 30 min, deduplicated by `reservation_reminder:<public_id>` |
| Service heartbeat (`service_heartbeat`) | 15 s | upserts the worker's `service_heartbeats` row; the dashboard system card judges it against a freshness window |
| Occupancy snapshot (`occupancy_snapshot`) | 30 s tick, 5-min buckets | inserts `captured_at = now truncated to 5 min` with `on conflict (lot_id, captured_at) do nothing`, so replicas and extra ticks produce one row per bucket (P16) |
| Reconciliation (`reconciliation`) | 1 min | per lot: tracks `reconciliation_state.drift_since` while `abs(occupied − sensor_occupied) ≥ 3` and opens one `sensor_drift` alert after 10 min of continuous drift (never auto-resolved); opens one `stay_overrun` alert per stay when an `active` stay passes 24 h or a `paid` stay is 60 min past `exit_deadline_at`. An opened alert sends `alert_changed` through its trigger |
| Lot closure boundary (`lot_closure_boundary`) | 30 s | flips `lots.status` at each closure start and end, bumps the occupancy version and notifies, so the gate, availability and bookings follow the schedule |

Every time column a job compares is read against `@now` from `clock.Clock`, never SQL `now()` (M2 D3, M3 design I7), so jobs run on the fake clock in tests.

Running several worker replicas is safe because every job claims rows with `SKIP LOCKED` or is idempotent by unique key.

**Optional setting:** `WEB_PUBLIC_URL` (worker only) is an https origin, validated at startup (`http://localhost` only with `APP_ENV=development`). The dispatcher builds the email map link `<origin>/<locale>?level=<level_code>&space=<code>#lot-map` at render time when the payload has `space_code` and `level_code`; unset means the emails omit the link.

**Deploy order:** deploy the worker before the API. An old worker voids reservation stays without restoring the hold (M3B-60), so a mixed fleet in the other order strands guaranteed drivers. The worker pool is 8 connections (M3B-51).

**History seed (M4 slice 3, not a job).** `cmd/seed` fills the analytics history when `SEED_HISTORY_WEEKS` is 1 to 12 (unset or 0 is off, and `APP_ENV=production` refuses a value above 0). It runs in its own transaction after the base seed, using the pure generator in `internal/features/analytics/seedhistory` (fixed PCG seed `20261126`). The marker is the account `history+001@example.invalid` or any payment whose idempotency key starts with `hist:` (so it survives driver erasure), and a second run does nothing. The range ends at the earlier of today's lot-local midnight and the day of the first live snapshot, so seeded days never overlap the 5-minute snapshot job. Every row it writes is terminal (exited stays, `completed`, `cancelled`, `expired_no_show` or `expired_unpaid` reservations, `succeeded` refunds), so no worker job ever claims one. It never inserts a tariff or policy version. Compose passes `SEED_HISTORY_WEEKS: ${SEED_HISTORY_WEEKS:-0}`.

**Running since M1:** outbox dispatch (2 s), rate-limit purge (1 min), auth purge (1 h: tokens, codes and sessions 30 days past expiry) and outbox purge (24 h: `sent` and `dead` rows older than 90 days). **Since M2:** void unpassed entries (15 s, which also voids reservation stays per row and restores the hold, M3B-60) and device events purge (24 h). **Since M3:** the reservation, payment and refund jobs above. **Since M4 slice 1:** service heartbeat, occupancy snapshot, reconciliation of gate and sensor counts (deferred from M3, M3B-2) and the lot closure boundary. **Since M4 slice 4, staff act on alerts.** A resolve runs in one transaction. For `sensor_drift` it locks `reconciliation_state` and clears `drift_since` first (the job's lock order, so there is no deadlock), then updates the alert row with `resolved_at` from the clock, `resolved_by` and `resolution_note`. Zero rows updated means `409 alert.already_resolved` and a rollback. After a drift resolve the 10-minute timer restarts, so a new alert opens no sooner than 10 minutes later. The admin refund settles late-charge alerts. It locks the reservation, then the payment, then the open `refund_failed` alerts of that payment. It re-reads the state and applies `payments.RefundEligibility` (the same pure function the alert detail uses). It then queues a full `admin_override` refund, resolves every open `refund_failed` alert of the payment, and writes one `payment.refunded_by_admin` audit row. The refund processor settles it later and can finalize a refund of a `failed` payment, which stays `failed`. A refund the gateway already executed is refused again (one refund per charge). **Since client changes slice 3:** no new job. The no-show job handles reopened reservations (above), and the dispatcher knows the four new templates (`reservation_reopened`, `desk_ticket`, `overflow_pass`, `attendant_invite`) and attaches the inline pass QR to `overflow_pass` as it does for `reservation_confirmed`.

**Outbox failures and requeue:** every failed send is retried with backoff (5 s doubling, capped at 15 min) and the row goes `dead` after the 8th attempt. There is no permanent-failure path. With `EMAIL_TRANSPORT=brevo`, a 401 or 403 logs `brevo rejected the api key or sender` (check `BREVO_API_KEY` and that `SMTP_FROM` is a verified Brevo sender), and a 429 or 5xx retries the same way. No job or command requeues `dead` rows. After fixing the cause, requeue them by hand: `update outbox_messages set status = 'pending', attempts = 0, last_error = null, available_at = now() where status = 'dead' and created_at > now() - interval '1 day' and template not in ('verify_email', 'password_reset', 'admin_invite', 'reservation_confirmed', 'reservation_reminder', 'desk_ticket', 'overflow_pass', 'attendant_invite', 'reservation_reopened');`. The excluded templates either lost their `code` or `qr_token` when they went dead (the driver requests a new code instead, and the reservation QR stays in the app; a desk ticket gets a new code through the admin lost-ticket action, a pass is voided and issued again, and an attendant invite is re-sent from the place page) or are time-bound (a reminder after its time is wrong, a reopen email after its window has passed is wrong, and the dispatcher has no staleness check). The one-day bound keeps the requeue to the incident at hand; widen it deliberately, never drop it.

---

## 11. Data model

Conventions (from supabase-postgres-best-practices):
- Internal PKs are `bigint generated always as identity`. Exposed resources have `public_id uuid not null default uuidv7() unique`.
- Strings are `text` (with `check` length where it matters). Enumerations are `text` + `check` constraints, which are easier to evolve than enum types **(our call)**.
- All times are `timestamptz`. Money is `bigint` centavos (`*_cents`) with currency implied DOP.
- Every FK column is indexed. Hot "active" subsets use **partial indexes**.
- Identifiers are lowercase snake_case. Migrations are idempotent where possible (DO-blocks for constraints).
- Append-only tables (`device_events`, `audit_log`, `occupancy_snapshots`) have no UPDATE/DELETE grants for the app role.

### 11.1 Entities

| Table | Key columns | Constraints and indexes |
|---|---|---|
| `users` | id, public_id, email `citext`, password_hash, first_name, last_name, phone, role, status, locale, email_verified_at, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at, reservation_blocked_until, created_at, updated_at, deleted_at | `unique(email) where deleted_at is null`; `role in ('driver','admin')`; `status in ('pending_verification','active','suspended','deleted')`; `locale in ('es-DO','en')`. Migration 00016 (client changes slice 3) widens `role` with `attendant` and adds `attendant_place_id` (nullable, references `overflow_places`) with `users_attendant_place_check` (`(role = 'attendant') = (attendant_place_id is not null)`) and the partial index `users_attendant_place_idx` where it is set |
| `auth_codes` | id, user_id, purpose, code_hash, expires_at, attempts, consumed_at, created_at | `purpose in ('verify_email','reset_password','admin_invite')`; `attempts between 0 and 5`; `unique(user_id, purpose) where consumed_at is null`; idx(user_id); idx(expires_at). `code_hash` is an HMAC-SHA256 with the pepper |
| `auth_sessions` | id, public_id (JWT `sid`), user_id, client_kind, created_at, last_used_at, absolute_expires_at, revoked_at, revoked_reason, created_ip, user_agent | one row per login (a refresh-token family); `client_kind in ('web','mobile')`; `(revoked_at is null) = (revoked_reason is null)`; idx(user_id); idx(user_id) where revoked_at is null. Migration 00013 (M4 slice 2) adds the reason `account_suspended`, written when an admin suspends a driver |
| `refresh_tokens` | id, session_id, token_hash, created_at, expires_at, rotated_at | `unique(token_hash)`; idx(session_id); idx(expires_at); a non-null `rotated_at` on presentation means reuse |
| `vehicles` | id, public_id, user_id, plate_normalized, plate_display, make, model, color, deleted_at | `unique(plate_normalized) where deleted_at is null`; idx(user_id) |
| `lots` | id, public_id, name, address, latitude, longitude, timezone, capacity, status, opening_hours jsonb | `capacity > 0`; `status in ('open','closed')`. `opening_hours` is `{always_open}` plus an optional `weekly`, present only when `always_open` is false (P7). `status` is the one switch the gate, availability and reservations read: the closure job and the admin set it |
| `spaces` | id, lot_id, block_id, code, kind, status, sensor_state, sensor_updated_at, retired_at | `unique(lot_id, code)`; `status in ('free','occupied','out_of_service')`; `sensor_state in ('free','occupied')` (M4) keeps the last sensor reading even while a space is out of service, so drift counts stay honest; idx(lot_id, status). Migration 00014 adds `block_id` (not null, backfilled) and `retired_at` (a retired space is never reused, never deleted, and ignored by every count, snapshot and sensor path). `lots.capacity` is the number of live spaces, recomputed in the same transaction as each create or retire |
| `lot_levels` | id, public_id, lot_id, code, name, sort, retired_at, created_at | `unique(lot_id, code)` including retired rows; `code ~ '^[A-Z0-9-]{1,10}$'`; no delete for the app role. At most 20 live per lot (enforced by the service: `layout.limit_reached`) |
| `lot_blocks` | id, public_id, level_id, code, name, sort, retired_at, created_at | `unique(level_id, code)` including retired rows; same code check; no delete. At most 20 live per level. A block belongs to the lot of its level (the service checks it) |
| `overflow_places` | id, public_id, lot_id, name, address, maps_url, latitude, longitude, capacity, active, retired_at, created_at | `overflow_places_live_name_key`: unique `(lot_id, lower(name))` among live rows; capacity 1 to 10000; coordinates both or neither; no delete. The server builds `map_url` (the stored link, else coordinates or address). Since slice 3 the API also returns `inside` (passes `inside`) and `issued_today` (passes `inside` plus unexpired `issued`, the capacity count), read with the list; attendants reference the place (`users.attendant_place_id`) |
| `overflow_passes` | id, public_id, place_id, lot_id, plate_display, code_hash, delivery, status, issued_by, issued_at, expires_at, checked_in_at, checked_in_by, checked_out_at, checked_out_by, voided_at, voided_by, updated_at | Migration 00016 (slice 3). `plate_display` 2 to 15 characters; `code_hash` is the SHA-256 of the 16-character code (32 bytes, unique; the QR is `MPPASS:` plus the code, never stored); `delivery in ('email','print')`; `status in ('issued','inside','exited','void')`, default `issued`, with the `inside`, `exited` and `void` checks (§7). `expires_at` is the next lot-local midnight after issue and limits check-in only. **No email column:** the email lives only in the outbox row (policies §1.8). Indexes: `(place_id, status) where status in ('issued','inside')`, `(place_id, issued_at desc, id desc)`, `(lot_id, issued_at desc, id desc)` and `(issued_by)`. No delete or truncate for the app role (passes are voided) |
| `arrival_exceptions` | id, public_id, lot_id, reservation_id, reason, reopen_minutes, previous_status, previous_window, previous_expired_at, previous_blocked_until, reopened_window, created_by, created_at | Migration 00016 (slice 3). `unique(reservation_id)` (one per reservation); `reason` 3 to 500 characters; `reopen_minutes` 5 to 30 in steps of 5; `previous_status in ('confirmed','expired_no_show')`; `created_at` is business time from the clock. The row is the window history (the reservation row holds only the reopened window). Indexes `(lot_id, created_at desc, id desc)` and `(created_by)`. No update, delete or truncate for the app role |
| `lot_occupancy` | lot_id PK, occupied, version bigint, updated_at | `occupied >= 0`; single row per lot, the gate counter |
| `tariff_versions` | id, lot_id, effective_from, first_hour_cents, additional_hour_cents, exit_grace_min, post_payment_exit_min, daily_cap_cents, lost_ticket_cents, reservation_fee_cents, created_by | `unique(lot_id, effective_from)`; all cents `>= 0`. **In force at instant T (C2):** the row with the highest `id` among those with `effective_from <= T`, not the latest `effective_from`. A later save therefore replaces a scheduled version, and a new row never qualifies for an instant before its own `created_at`, so the past does not change. The list shows a computed `state`: `current`, `scheduled`, `superseded` or `past` |
| `policy_versions` | id, lot_id, effective_from, max_reservable_pct, booking_horizon_days, arrival_grace_min, early_arrival_min, payment_timeout_min, max_active_per_user, slot_min, noshow_block_threshold, noshow_window_days, noshow_block_days, created_by | `unique(lot_id, effective_from)`; `max_reservable_pct between 0 and 100`; no-show fields `> 0`. The same "in force" rule as `tariff_versions` applies (C2) |
| `legal_documents` | id, kind, version, published_at, url_es, url_en | `unique(kind, version)`; `kind in ('terms','privacy')` |
| `reservations` | id, public_id, user_id, vehicle_id, lot_id, arrival_at, hold_window `tstzrange` (half-open), status, fee_cents, tariff_version_id, policy_version_id, qr_nonce, payment_due_at, confirmed_at, cancelled_at, cancelled_by (`driver`/`admin`/`system`), refund_reason, checked_in_at, completed_at, expired_at | `tariff_version_id` and `policy_version_id` set **at booking**; `refund_reason in ('cancelled_before_arrival','none_after_arrival','facility_unavailable','facility_closed','admin_override')`; partial unique (user_id) for active statuses; idx(lot_id, status, arrival_at); GiST(hold_window) where status='confirmed'; idx(vehicle_id); `status in (...)`. An admin cancel records `cancelled_by = 'admin'` and a `refund_reason` that is the rule's reason when the refund choice matches the rules, else `admin_override` (M4-37). Migration 00015 (client changes slice 2) adds `space_id` (nullable, references `spaces`), `accessible_requested` (not null, default false), `space_assigned_at` (the last time a space was set; the guard reads it for the 60 s gap) and `space_waiting_since` (the waiting state), with `check (space_waiting_since is null or space_id is null)` and the exclusion `reservations_space_overlap_excl` (§7). A pre-slice row keeps `space_id` null until the guard assigns it. Terminal rows keep the space they had. Migration 00016 (client changes slice 3) adds `reopened_at` (set by an arrival exception) and swaps `reservations_window_check` so a reopened window may lie after `arrival_at` (§7) |
| `reservation_slot_loads` | lot_id, slot_start, held | PK(lot_id, slot_start); `held >= 0` |
| `stays` | id, public_id, lot_id, credential_kind, ticket_code_hash, employee_card_id, status, tariff_version_id, accepted_at, entered_at, paid_at, exit_deadline_at, exit_authorized_at, exited_at, voided_at, lost_ticket, updated_at | `tariff_version_id` is captured at acceptance (the reservation's version for reservation stays, from M3). There is no stored amount due: it is computed from the tariff and the timestamps. `status in ('entry_pending','active','paid','exited','voided')`; `credential_kind in ('ticket','reservation','employee_card')`; `unique(ticket_code_hash)`; state checks (`paid` needs `paid_at` and `exit_deadline_at`; `exit_deadline_at` needs `paid_at`); `unique(employee_card_id) where status in ('entry_pending','active','paid')`; idx(lot_id) where status in ('entry_pending','active','paid'); FK idxs. M3 adds `reservation_id` with `unique(reservation_id) where not null`. M4 adds `closed_by_admin boolean not null default false`, set by an admin force-close (which never stamps `paid_at`). Migration 00016 (client changes slice 3) adds `issued_channel` (`'device'` or `'desk'`, default `'device'`, because card and reservation stays enter at the gate too), `issued_by` (references `users`) and `plate_display` (2 to 15 characters, the plate as typed; the normalized plate is not stored), with `stays_desk_check` and `stays_desk_ticket_check` (§7), the index `stays_desk_idx (lot_id, accepted_at desc, id desc) where issued_channel = 'desk'` and a partial index on `issued_by`. A desk stay is inserted already `active`, so the pay station and the exit work unchanged |
| `payments` | id, public_id, kind, stay_id, method, amount_cents, status, idempotency_key, device_id, created_at, succeeded_at | M2 minimal. `unique(idempotency_key)`; `kind in ('reservation_fee','parking_fee')`; `status in ('pending','succeeded','failed','refunded')`; `method in ('gateway_sim','cash','none')`; `(method = 'none') = (amount_cents = 0)`; at most one `none` payment per stay; FK idxs. M3 drops `stay_id not null` and adds `reservation_id`, `user_id`, `num_nonnulls(reservation_id, stay_id) = 1` and the provider columns: `client_key` (the pay `Idempotency-Key`, unique per reservation), `request_fingerprint` (SHA-256 of reservation id, brand, last four and expiry, never the full number), `provider_ref`, `card_brand`, `card_last4`, `failure_code`, `failed_at`, `refunded_at`. A partial unique index allows one live `reservation_fee` per reservation. Fee rows write `created_at = @now` (M3B-53) |
| `refunds` | id, public_id, payment_id, amount_cents, reason, status, idempotency_key, attempts, next_attempt_at, last_error, provider_ref, succeeded_at, failed_at | `unique(idempotency_key)`; `status in ('pending','succeeded','failed')`; `unique(payment_id) where status in ('pending','succeeded')` (no double refund); idx(next_attempt_at) where status='pending'; idx(payment_id) |
| `devices` | id, public_id, lot_id, kind, name, secret_ciphertext, secret_key_id, status, last_seen_at, revoked_at, created_at | `kind in ('podium','dispenser','entry_barrier','exit_barrier','pay_station','sensor_gateway')` |
| `device_events` | id, lot_id, device_id, event_id uuid, type, occurred_at, received_at, body_sha256, payload jsonb, response jsonb | `unique(device_id, event_id)`; idx(lot_id, received_at); append-only; monthly partitioning when > 10M rows (Phase 2+) |
| `employee_cards` | id, public_id, lot_id, card_uid_hash, holder_name, employee_code, status, created_by, created_at, revoked_at | `unique(card_uid_hash)` (HMAC with `CARD_UID_PEPPER`, the UID is never stored); `status in ('active','revoked')`; `(status = 'revoked') = (revoked_at is not null)`; FK idxs |
| `occupancy_snapshots` | lot_id, captured_at, occupied, available, effective_holds, sensor_occupied, capacity, effective_capacity | PK(lot_id, captured_at); BRIN(captured_at); no update, delete or truncate for the app role. Written by the snapshot job, one row per 5-minute bucket. With `SEED_HISTORY_WEEKS` set, the history seed also inserts rows for the weeks before the first live snapshot (`on conflict do nothing`). No analytics index exists beyond these: measured medians were at most 31 ms on the 8-week seed, so migration 00014 was not written (spec §10.2 item 47) |
| `service_heartbeats` | name PK, last_seen_at | One row per background service (the worker, M4). Upserted every 15 s; the app role cannot delete or truncate it |
| `reconciliation_state` | lot_id PK, drift_since | When the sensor count first diverged from `occupied` by 3 or more; null while they agree. Stored in the database so replicas agree (M4-20) |
| `lot_closures` | id, public_id, lot_id, period `tstzrange`, reason, created_by, created_at, cancelled_at, cancelled_by | `period` is half-open with a lower bound (an open end means until reopened); GiST exclusion on `(lot_id, period)` where `cancelled_at is null`, so closures cannot overlap; `reason` is 3 to 500 characters; `(cancelled_at is null) = (cancelled_by is null)`; idx(lot_id, lower(period)); no delete for the app role (M4-38) |
| `reconciliation_alerts` | id, public_id, lot_id, kind, details jsonb, opened_at, resolved_at, resolved_by, resolution_note | idx(lot_id) where resolved_at is null. One table for every incident (M3 design I12). M3 kinds: `reservation_unadmitted` (physically-full cancel) and `refund_failed` (`details.reason`: `max_attempts`, `duplicate_charge`, `orphan_charge`, `gateway_inconsistent`); details hold public ids only. M4 slice 1 swaps the kind constraint to add `sensor_drift` and `stay_overrun`, with partial unique indexes: at most one open per `(lot_id, kind)` for drift and per `(lot_id, details->>'stay_id')` for overrun. It also indexes `details->>'payment_id'` for open `refund_failed`. `details` values are strings. Two triggers send NOTIFY in the writing transaction: `reconciliation_alerts_notify_changed` sends `alert_changed` (`lot_id:public_id`) on insert and on a change of `resolved_at`, and `reservations_notify_changed` sends `reservation_changed` (`lot_id:public_id:status`) on insert and on a status change. Since slice 4, staff resolve alerts through the API: `resolved_at` comes from the clock, `resolved_by` is the admin (null when the system resolves it), and `resolution_note` is the written note. An admin refund of a late charge resolves every open `refund_failed` alert of the payment with the refund reason as the note. A refund of a `failed` payment (a late charge) is allowed, because the processor finalizes it without changing the payment status. Migration 00015 adds the kind `space_unassigned` (details `{reservation_id, reason: no_space or no_accessible_space}`, the reservation's public id as text), at most one open per reservation (a partial unique index on `details->>'reservation_id'`). It resolves itself (`resolved_by` null, note `space_assigned`) in the transaction that assigns a space, and the guard resolves open ones whose reservation is no longer confirmed (note `reservation_closed`) |
| `outbox_messages` | id, kind, template, locale, to_address `citext`, user_id, payload jsonb, dedupe_key, status, attempts, last_error, available_at, created_at, sent_at | `unique(dedupe_key)`; `status in ('pending','sending','sent','dead')`; idx(user_id); idx(available_at) where status in ('pending','sending'). The plaintext `payload.code` is scrubbed once sent or dead. Migration 00015 widens the template check with `reservation_space_changed` and `reservation_space_pending`, and migration 00016 with `reservation_reopened`, `desk_ticket`, `overflow_pass` and `attendant_invite`. A walk-in email (desk ticket or pass) has a null `user_id`, and its address lives only here (90 days) |
| `rate_limit_counters` | key `bytea` PK (SHA-256 of the rule key), window_start, count, expires_at | `UNLOGGED`; idx(expires_at); purged by the worker every minute (ADR-12) |
| `audit_log` | id, occurred_at, actor_user_id, actor_kind, action, entity_type, entity_id, before jsonb, after jsonb, reason, ip, request_id | idx(occurred_at desc); idx(actor_user_id); idx(entity_type, entity_id); append-only. `reason` (M4-35, at most 500 characters) holds the admin's written reason, because `before` and `after` stay non-PII metadata. Account deletion does not scrub it (audit retention wins). Since M4 slice 4 the admin audit page reads it (`GET /v1/admin/audit`): newest first by `(occurred_at, id)`, filtered by actor, action prefix, entity and lot-local date range, inside a transaction under the 2 s statement timeout. `actor.email` is returned for admin actors only, and `ip` is never returned. No extra index was needed (about 10 ms for a rare action at 200,000 rows, spec §10.2 item 48.5) |

### 11.2 QR tokens

`qr = base64url(public_id || qr_nonce || HMAC-SHA256(qr_key, public_id || qr_nonce))`. The token is opaque, cannot be forged, and leaks nothing guessable. Rotating `qr_nonce` invalidates an old QR. Validation happens at the entry device event: signature → reservation lookup → status `confirmed` → time window.

As built (M3B-21): the token is 86 characters, `base64url_nopad(public_id[16] ‖ qr_nonce[16] ‖ HMAC-SHA256(QR_HMAC_KEY, public_id ‖ qr_nonce)[32])`, and `qr_nonce` is 16 random bytes generated at confirmation. There is one key and no key id. **Rotation note:** rotating `QR_HMAC_KEY` invalidates every outstanding QR, including offline copies, until clients re-fetch `GET /v1/reservations/{id}/qr`. Phase 1 does no rotation. The key (base64, at least 32 bytes) has a dev default in compose and is refused in production at that value. QR values are redacted in `device_events` and the logs show `sha256:<12 hex>`.

### 11.3 Roles and connections

| Role | Privileges |
|---|---|
| `mypark_migrator` | Owns the database, runs goose. Used only by `cmd/migrate` |
| `mypark_app` | DML only: `select/insert/update/delete` on mutable tables, `select/insert` only on append-only tables; no DDL |
| `mypark_readonly` | `select` for analytics/debug (optional) |

- The roles are created by the postgres init script `deploy/compose/postgres/init/01-roles.sh`, not by a migration, because creating roles needs a superuser.
- `revoke all on schema public from public`.
- pgxpool `max_conns = 10` per API instance (`DB_MAX_CONNS`), 8 for the worker (a constant in `cmd/worker`, M3B-51). Transactions are kept short: no network I/O inside a transaction.

---

## 12. Web architecture (Next.js 16)

```
src/
├─ app/
│  ├─ [locale]/(public)/       # home (availability), login, register, verify, reset
│  ├─ [locale]/(driver)/       # dashboard, reserve, reservations, vehicles, payments, profile
│  ├─ [locale]/(admin)/admin/  # dashboard, lot, reservations, stays, tariffs, devices, cards, users, analytics, reconciliation, audit, simulator
│  └─ api/                     # BFF route handlers (auth, proxy, SSE proxy)
├─ components/                 # presentational primitives (ui/: Button, Card, ...) and shell/ (AppShell, Sidebar, TopBar, nav-items)
├─ design/                     # tokens (CSS @theme: --color-brand-primary, --color-brand-accent = TODO(brand) placeholders), typography, logo slot
├─ features/<feature>/         # containers, hooks, API calls, zod schemas; lot/ (live block, map, stream) and simulator/ (admin console) are M2
├─ store/                      # zustand: client-only UI state (simulator console, filters, UI prefs)
├─ hooks/  lib/  i18n/{es-DO.json,en.json}  testing/
└─ proxy.ts                    # locale + session refresh (Next 16)
```

- **Server Components by default.** Data reads for first paint happen in RSC through the BFF server client. Interactive and live parts are client components using **TanStack Query** (cache, retries) plus an SSE hook that writes into the query cache **(our call)**.
- **State split:** TanStack Query owns server state. **zustand** (`store/`) owns client-only state such as UI preferences, filters and simulator console controls. Server data is not copied into zustand, with one exception: the simulator console keeps its event log rows and held cars in its store, because the log is cumulative and outlives a single poll (design §7.3, M2B-32). The stores are created per request/provider so nothing leaks between users during SSR.
- **Shell (M2).** Driver and admin pages sit in `components/shell/AppShell`: a navy sidebar and a top bar. `nav-items.ts` picks the items by variant (`guest`, `driver`, `admin`). Admins get Inicio, Administración, Simulador and Cerrar sesión, because `requireDriver` redirects admins away from the driver pages. On `(public)` pages the cookie hint cannot tell an admin from a driver, so an admin sees the driver items there.
- **Shell (admin groups).** In the admin sidebar, Monitoreo, Usuarios and Configuración are disclosure buttons (`aria-expanded`, `aria-controls`) whose links render only when open. The group that holds the current route is open, and navigating into a closed group opens it. Open state is kept per browser in `localStorage` under `mypark.admin.navGroups` (`components/shell/useNavGroups.ts`); a failed read or write means the default state. The narrow-screen menu shows the same groups.
- **Admin lists.** Every admin list is `usePagedList` (`features/admin/paging/`, container) plus `DataTable` (`components/admin/DataTable/`, presentational). The hook shows one page at a time over the existing keyset cursors: `useQuery` keyed `[...baseKey, {limit, cursor}]`, a client-side cursor stack for Previous, and a first-page reset when the filters or the page size change. Next fetches before it moves, and Previous reads the cache. Page size is 10, 25, 50 or 100 (default 25), sent as `limit` and stored per list under `mypark.admin.pageSize.<listId>`. The current page is never in the URL, because cursors are opaque and short-lived; filters stay there through `FilterBar`. There are no totals and no user-chosen sorting. `DataTable` renders a table from `md` up and cards with visible labels below it (`useMediaQuery`, one layout in the DOM), the loading, empty and error states, the paging bar with a live range announcement, row actions as a disclosure ("Acciones") and expandable detail rows. Decisions: `docs/spec.md` §10.2 item 49.
- **Features (M2).** `features/lot` holds the live block (`LotLive`, `LotSection`), the lot map, `api.ts`/`server.ts` and `live/` (the stream manager and `useLiveLot`). `features/simulator` holds the console (`SimulatorConsole`, forms, `EventLog`, the log cursor rules and its zustand store).
- **i18n namespaces (M2).** Shared with mobile and key-for-key identical (`check:i18n`): `lot`, `availability`, `spaces`, `tariff`, `money`. Web only: `simulator`, and the `common.nav` additions (`home`, `vehicle`, `profile`, `admin`, `simulator`, `logout`, `menu`). Navigation extends `common.nav`, not a new `nav`.
- **Container / presentational:** `features/*` own data and state. `components/*` are pure and props-driven.
- Validation: shared zod schemas per feature, matching the OpenAPI types from `packages/contracts`.
- i18n: **next-intl** with a `[locale]` segment (`es-DO` default, `en`). Error codes map to `errors.<code>` keys.
- Charts: Recharts `3.10.1`, pinned exactly (M4-27). Slice 1 uses it for the dashboard occupancy chart. The analytics heatmap (M4 slice 3) is a hand-built SVG grid of 7 days by 24 hours, with a table toggle. It has five bins (0 to 20, 20 to 40, 40 to 60, 60 to 80 and 80 to 100 percent), each `color-mix(in oklab, var(--color-brand-navy) X%, var(--color-surface))` at X = 12, 30, 48, 70 and 84. The text is `--color-ink` on the first three bins and `--color-brand-primary-contrast` on the last two (all at least 4.5:1). A cell with no data is `--color-surface-sunken` with a hairline border. Below 640 px the chart scrolls inside its panel. Charts take their colors from tokens and keep a text or table fallback.
- Role guard: `(admin)` layout checks the role server-side. `(driver)` requires a session.
- **BFF and session (M1).** The browser never sees a token and never calls the Go API directly, except for the public availability stream (below).
  - `proxy.ts` is the only place a session is refreshed. It runs for pages, `/api/v1/*`, `/api/admin/*` and `/api/session/*`. When `mp_access` is absent and `mp_refresh` is present it calls `POST /v1/auth/refresh` through a single-flight coordinator (`lib/session/refresh.ts`, one in-flight call per refresh token plus a 30 s result cache keyed by the caller's `mp_csrf`), then rewrites the forwarded `Cookie` header so the same request already sees the new tokens. Refresh tokens are single-use, so a second refresh outside this module would revoke the session; ESLint allows only `proxy.ts` to import it.
  - `app/api/v1/[...path]/route.ts` is an allow-list proxy (`lib/bff/allowlist.ts`): known method and path pairs only, ids must be UUIDs, everything else is `404 http.not_found`. It adds the bearer from the cookie, passes status, body, `Retry-After`, `Idempotent-Replayed` and `X-Request-Id` through, never forwards `Set-Cookie`, and uses a 20 s timeout on argon2 routes, 15 s on `POST reservations/:id/pay` and 5 s elsewhere. Entries may carry typed allow-lists (M3): `query` (parameter name to pattern) and `forwardHeaders` (header name to pattern). Unknown query parameters are dropped and the rest is appended to the upstream path; a repeated parameter or a value failing its pattern, and a forwarded header failing its pattern (`Idempotency-Key` on pay), answer `422 validation.failed` from the BFF with the field name and rule only, never the value, and no upstream call. Request headers other than the listed ones are never copied. The M3 routes are `reservations` (quote, create, list, get, patch, pay, qr, cancel) and `payments` (list). An unreachable or timed-out upstream is `502 internal.unexpected` (the pay flow reads it as "no answer"); a missing access cookie with a refresh cookie stays `503`. Logout always clears the cookies. Logout-all answers `502 session.logout_unconfirmed` (cookies still cleared) unless Go answered 2xx, and the client lands home with the `logout_all_failed` notice (`lib/bff/logout-all.ts`).
  - `app/api/auth/login/route.ts` forces `client_kind: "web"`, stores the tokens in cookies and returns only `{user, legal_acceptance_required}`. It sits outside the proxy matcher because a login needs no session.
  - `/api/session/end` (added with the guards) is the redirect target when a Server Component finds the session over.
  - Cookies: `mp_access` and `mp_refresh` (httpOnly, SameSite=Lax), and `mp_csrf` (readable by JS, 30 days, rotated at login). `Secure` only when `APP_ENV=production`. POST, PATCH and DELETE need an `Origin` listed in `WEB_ALLOWED_ORIGINS` and an `X-CSRF-Token` equal to `mp_csrf`.
  - `app/api/admin/v1/[...path]/route.ts` is the admin BFF (M4, `lib/admin-bff/`). It is an allow-list like `/api/v1/*` (`allowlist.ts`): known method and path pairs only, ids must be UUIDs or space codes, and typed `query` patterns (stays `from` and `to` are RFC 3339 date-times, reservations `from` and `to` are local dates). The caller must be an admin, asked of Go `GET /v1/me` on every request. A write passes the CSRF and `Origin` check and carries a JSON object body of at most 16 KB. The call goes to `/v1/admin/*` with the bearer from the cookie, and the status, body and `Retry-After` pass through.
  - **CSV downloads (M4 slice 3).** An allow-list entry with `csv: true` (the five `analytics/*.csv` routes) makes the admin BFF send `Accept: text/csv`, read the upstream body as bytes (`Response.text()` would strip the BOM) and copy `Content-Disposition` onto the answer. Errors stay JSON. The shared passthrough header list is unchanged, so the driver BFF is untouched. In the browser, `downloadAnalyticsCsv` checks for `text/csv` before saving a blob, and shows any other answer as an error (a bare link would save a JSON error as `.csv`).
  - `app/api/admin/v1/stream/route.ts` is the admin stream route. It runs the same admin check, opens `GET /v1/admin/stream` upstream with the bearer and passes the SSE body to the browser. The stream ends with the access token (15 min), so the client reconnects and `proxy.ts` refreshes the cookie on that request.
  - `app/api/admin/simulator/[...path]/route.ts` is the simulator console BFF (M2, `lib/simulator/`). Its checks run in this order:
    1. `SIMULATOR_INTERNAL_URL` and `SIMULATOR_CONTROL_TOKEN` are both set, else `404 http.not_found`.
    2. The request is one of exactly seven control operations: `GET status`, `POST scenarios/start`, `scenarios/stop`, `cars`, `cars/{car_id}/leave`, `sensors/{code}/fault` and `GET events`. Ids must match the contract patterns. Only a single int64 `after` is forwarded, and every other query parameter is dropped.
    3. The caller is an admin, asked of Go `GET /v1/me` on every request, so a demoted or revoked admin loses the console at once.
    4. A POST passes the CSRF and `Origin` check, and its body is a JSON object of at most 4 KB. The body is forwarded byte for byte, so seed digits survive.

    The upstream call to `http://simulator:8090/control/*` carries `X-Simulator-Token`, plus `Content-Type: application/json` on POST. It has a 5 s timeout and never carries client cookies. The token is a server-only runtime variable (never `NEXT_PUBLIC_*`), and is never logged or echoed. Responses pass through as for `/api/v1/*`. An unreachable simulator is `502 internal.unexpected`.
  - Server Components call Go only through `lib/api/server.ts` (`serverFetch`, `getMe`, `getLegalCurrent`). Run a single `web` replica: the lock is per process.
- **Live availability (M2).** The public availability stream is the one exception to "the browser never calls Go": the browser opens `EventSource` straight to `API_PUBLIC_URL` (`…/v1/lots/{id}/availability/stream?include=spaces`), anonymous and without `withCredentials`.
  - `API_PUBLIC_URL` is a runtime, server-only variable (no `NEXT_PUBLIC_` prefix, which Next would freeze at build). `lib/env/public-api.ts` validates it (absolute `http(s)`, origin only) and the Server Component passes it to the client live island as a prop. Missing or invalid: the page shows the server snapshot with "Live updates unavailable" and opens no stream. The API's `CORS_ALLOWED_ORIGINS` must list the web origin.
  - The manager rules live once in `packages/contracts` (`createLiveLotRegistry` in `m2/registry.ts`), shared with mobile. Each app supplies adapters: the transport, how a transport end is classified, and the page or app lifecycle. On web, `features/lot/live/manager.ts` adapts `EventSource` and `pagehide`/`pageshow`; on mobile, it adapts `expo/fetch` and `AppState`.
  - The registry keeps one connection per `(origin, lotId)`, reference-counted and closed 2 s after the last subscriber, so StrictMode and route changes reuse it. `pagehide` closes it. `pageshow` reopens it, but never before a pending backoff or `Retry-After` is due (M2B-5). It writes frames into the Query cache through the shared `reduceLive` (version guard, snapshot first) and the connection state into a small store read with `useSyncExternalStore` (`useLiveLot`).
  - The manager owns reconnection, because `EventSource` never retries after an HTTP failure (429, 404) and retries a drop with no jitter: every `error` closes the source and schedules `nextDelay` (1 s → 30 s, jittered; 10 s floor when `readyState` was `CLOSED`). Any frame, heartbeat included, keeps it fresh; 45 s of silence marks it stale and reconnects.
  - While stale, the REST fallback reads `lots/{id}/availability` and `lots/{id}/spaces` through the BFF (public allow-list entries), at most once per attempt and never within 10 s. A `lot.not_found` stops the stream and refreshes the route once.

## 13. Mobile architecture (Expo SDK 58)

```
src/
├─ app/                 # expo-router: (auth)/, (auth)/{welcome,map,...}, (tabs)/{home/{index,map,reserve/...},reservations,vehicles,profile}, _layout.tsx. M3 tabs are Inicio, Mis reservas, Vehículos, Perfil (X11, M3C-43)
├─ components/          # presentational
├─ features/<feature>/  # screens' containers, hooks
├─ services/            # httpClient (refresh single-flight), tokenStorage (secure-store), sse
├─ store/               # zustand: auth, settings, availability cache
├─ lib/                 # i18n (i18next + expo-localization), schemas (zod), money/date utils
├─ hooks/  design/tokens.ts  global.css (@import 'tailwindcss'; @import 'uniwind'; @theme ...)
```

- **Navigation:** the tabs are Inicio, Mis reservas, Vehículos and Perfil, in that order (`TAB_ORDER`; M3C-43 added Mis reservas). Reserve is not a tab: it opens as a stack screen under Inicio (`/home/reserve`, then `/home/reserve/[id]/pay`), and the reservation detail opens inside the Mis reservas tab, and Inicio is the landing after login (`rootHref('tabs')` is `/home`). The tab label is the `nav.<tab>` key (`nav.home`, `nav.reservations`, ...; there is no separate `tabs` namespace). Signed out, Welcome shows the live lot with Log in and Sign up. Inicio and Welcome show a 40-space map preview, and "View full map" opens a full-map screen of all 280 spaces (`/home/map` in the tabs, `/map` before login). The map is 10 columns on mobile, hidden from screen readers, and backed by a text summary and a list of free spaces.
- **Layout guard.** `npm run check:layout` (`scripts/check-mobile-layout.mjs`) statically checks `apps/mobile/src` for the M2B-52 rules: no horizontal scrolling, no fixed width above 328 dp (360 dp minus two 16 dp gutters), and every `*Screen.tsx` scrolls through `ScreenScroll`. The device pass at 360 x 640 and at font scale 1.3 is still manual.
- **Brand tokens** are the same names on web and mobile (`brand-primary`, `brand-primary-contrast`, `brand-accent`, `brand-accent-contrast`). Phase 1 ships placeholder values marked `TODO(brand)` in `src/global.css` `@theme` and `src/design/tokens.ts`. They are replaced from official Banreservas assets supplied by the team, and an AA contrast check runs on replacement. The app display name is "MyPark · Banreservas Zona Colonial".
- `metro.config.js` uses `withUniwindConfig(config, { cssEntryFile: './src/global.css', dtsFile: './src/types/uniwind-types.d.ts' })`.
- **Saved QR (M3C-1, M3C-16, M3C-28).** The QR is drawn on the device from the token (`react-native-qrcode-svg`). After every `/qr` fetch the token and a short summary (arrival, window, plate, status) are kept in `expo-secure-store` under one key, `mypark.saved_qr.v1` (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`): `{v: 1, user_id, records}`, at most two records (a `checked_in` one and a later one). `services/savedQr.ts` is the only reader and writer, and one validation path (`loadValid`) deletes a payload that is not JSON, fails the schema or belongs to another signed-in user, and prunes a record 24 h after its entry window. Records go on a terminal status, a `/qr` 409, and `signOutLocal`. The token is never logged, put in a URL or other storage, or shown as text.
  - **Offline.** The connectivity store goes `offline` on `client.network` or `client.timeout` and `online` on any response. Offline, Mis reservas shows only the saved QRs and their summary under "Sin conexión · QR guardado" and requests nothing; history and actions return with the connection. `useOfflineProbe` checks `GET /v1/reservations?scope=active&limit=1` every 15 s in the foreground.
  - **Cold start.** With no network the restore fails and `RestoreFailedScreen` offers "Ver mi QR guardado" when a record exists. It opens `saved-qr`, which sits outside the auth guards. `readForColdStart` shows only the records of the user who owns the stored refresh token: the owner id is written in the same secure-store item as the token (`{v: 1, token, owner}`), so they are stored and removed together. A payload that belongs to another user is deleted. An older token with no owner shows nothing. A restore that finds no stored token clears the saved QRs. Once the session is known to be over (signed out), the screen shows nothing and leaves.
- HTTP: the default transport is `expo/fetch` **(owner decision)**. The per-request timeout defaults to 3 s and is configurable per client and per request.
- Expo docs are pinned in `apps/mobile/AGENTS.md` → `https://docs.expo.dev/versions/v58.0.0/`.
- Monorepo: Expo SDK 58 auto-detects npm workspaces. React is pinned to **19.3.0** in both web and mobile so a single copy is hoisted. CI checks `npm ls react` (exactly one version) and `npx expo install --check`.

---

## 14. Observability and configuration

| Concern | Design |
|---|---|
| Logs | `slog` JSON. Fields: `time, level, msg, request_id, user_id?, device_id?, route, status, duration_ms`. PII is not logged (emails and plates are masked) |
| Request ID | Accepts `X-Request-Id` or generates a UUIDv7; echoed in responses and error envelopes |
| Health | `/healthz` (process alive), `/readyz` (DB reachable, migrations at the expected version, listener connected) |
| Metrics | Counters exposed at `/metrics` (Prometheus text) for events/s, SSE clients and notify latency **(our call)**. Moved from M2 to M5 (M2C-50) |
| Config | 12-factor env vars, validated at startup (fails fast). No `.env` files are committed or required: compose uses inline `${VAR:-dev-default}` dev-only defaults. Secrets: `JWT_SIGNING_KEY`, `AUTH_CODE_PEPPER`, `DATABASE_URL`, `SMTP_PASSWORD`, `BREVO_API_KEY` (worker, with `EMAIL_TRANSPORT=brevo`; `BREVO_API_URL` must be https in production), `SECRETBOX_KEY` (with `SECRETBOX_KEY_ID` and `SECRETBOX_OLD_KEYS` for rotation), `CARD_UID_PEPPER`, `RATE_LIMIT_PEPPER` (keys the logged and stored rate-limit key hashes), `SIMULATOR_FLEET_SECRET`, `SIMULATOR_CONTROL_TOKEN`; `QR_HMAC_KEY` (M3). M2 limits: `SSE_MAX_PER_IP` (20), `SSE_MAX_STREAMS` (2000), `DEVICE_RATE_LIMIT_PER_S` (100, range 1-10000). M3 adds `PAYMENT_GATEWAY` (only `simulated`; required explicitly in production), `PAYMENT_CHARGE_TIMEOUT` (default 5 s, range 1-10 s), `SIM_GATEWAY_LATENCY` (default 300 ms), `SIM_GATEWAY_TIMEOUT_DELAY` (default 30 s) and `SEED_SIMULATOR_DRIVERS` (dev only: the seed and the simulator refuse the simulated drivers when `APP_ENV=production`, whatever the secret) |

---

## 15. Deployment

- **Phase 1:** `deploy/compose/docker-compose.yml`. Multi-stage Dockerfiles (Go → distroless static; Next.js → standalone output). Migrations run as a one-shot service before `api`.
- **VPS-ready (Phase 2):** the same compose file plus `deploy/edge/Caddyfile` (automatic TLS, `web.<domain>` and `api.<domain>`), Postgres on a volume with nightly `pg_dump` + offsite copy, and secrets from an env file outside the repo.
- **Deploy order for the spaces and places slice (migration 00014):**
  1. Check the target database: `select code from spaces where code !~ '^E(0[0-9][1-9]|0[1-9][0-9]|1[0-9]{2}|2[0-7][0-9]|280)$';` must return no row. The same regex guards the migration, which raises and rolls back on any other code.
  2. Migrate job. On Railway it must be built from the **new** image: the old seed aborts after 00014 (its space insert has no `block_id`, so it fails with `23502`).
  3. Worker (it reads `retired_at`), then API, then the simulator.
  4. Web right after the API: old web bundles fail to parse the new spaces shape.
  5. Rebuild the review APK for the same reason.
  The migration is safe for the running old code: it adds tables and columns, backfills `block_id` before `NOT NULL`, and old reads ignore the new columns. No row is retired until the new API serves retire. Roll forward after a retire: an API image older than 00014 counts retired spaces again (while `lots.capacity` stays synced).
- **Deploy order for the assigned space slice (migration 00015):**
  1. Migrate job (00015). It runs in one transaction and holds `ACCESS EXCLUSIVE` on `reservations`, `reconciliation_alerts` and `outbox_messages` while it builds the exclusion constraint and widens the checks, so an old worker's outbox polling stalls for its duration. Fine at pilot size.
  2. Worker. The guard backfills, silently, the rows the old API confirms (reason `initial`, no email). A row with the window open and no space still enters the waiting state, with the email and the alert. Set `WEB_PUBLIC_URL` on the worker if the emails should link to the map (Railway worker included); it is optional.
  3. API, then the simulator.
  4. Web right after the API. Between the worker and the web, the old admin alerts list fails if a `space_unassigned` alert opens, because the old bundle parses `AlertSummary.kind` against a strict `ALERT_KINDS`.
  5. Rebuild the review APK.
  The migration is safe for the running old code: it adds nullable or defaulted columns, the exclusion ignores a null `space_id`, and the widened checks accept every old value. `Reservation` and `AdminReservationDetail` are strict zod objects, so old web bundles and the installed APK fail to parse reservation reads (the card shows its load error) until they are updated, the slice-1 situation again. The migration is forward-only.
- **Deploy order for the staff desk slice (migration 00016, spec §10.2 item 52.7):**
  1. Migrate job (00016), at low traffic. It runs in one transaction and takes `ACCESS EXCLUSIVE`, with validation scans, on `users`, `reservations`, `stays` and `outbox_messages`. The old API can return a brief burst of lock errors (`lock_timeout` is 1 s). If the job hits the migrator's lock timeout, rerun it.
  2. Worker. It must know the four new templates (`reservation_reopened`, `desk_ticket`, `overflow_pass`, `attendant_invite`) before the API enqueues them: an old worker marks an unknown template `dead`.
  3. API.
  4. Web right after the API. `AdminReservationDetail` (`arrival_exception`, `reopenable_until`) and `OverflowPlace` (`inside`, `issued_today`) are strict zod objects with new required fields, so an old admin bundle fails on the reservation detail and on "Lugares alternos" until the web is deployed. The attendant surface (`/{locale}/attendant`) arrives with this web.
  5. No APK rebuild is needed. The mobile app gained only error copy and the refusal of a non-driver session; a driver's reads did not change. Rebuild only to get the new error strings.
  The migration is safe for the running old code: every new column is nullable or defaulted, the old queries select explicit columns or never touch the new tables, and every swapped check is looser than the one it replaces. The simulator is unchanged. The migration is forward-only: roll forward, not back.
- **Demo reset (M5 slice 1, spec §10.2 item 53).** `npm run demo:reset -- local|review` (`scripts/demo/reset.mjs`) puts an environment back to one known demo state. It is the only destructive command in the repository.
  - **What it does.** The seed binary (`cmd/seed`) runs with `SEED_DEMO_RESET=true`. It opens a one-connection pool on the **table owner** (`MIGRATOR_DATABASE_URL`) and runs one `TRUNCATE ... RESTART IDENTITY CASCADE` over every table in schema `public` except `goose_db_version`, read from `pg_tables`. The owner role is required because `mypark_app` has no DELETE on `stays`, `payments`, `reservations`, `refunds` and other ledgers, and no UPDATE or DELETE on `audit_log` (migrations 00004 to 00016). A seed-only reset could not remove the last run's stays, closures or drivers. After the truncate, on a pool of the normal `DATABASE_URL`, the same run applies the base seed, the history (`SEED_HISTORY_WEEKS=8`) and the demo states (`SEED_DEMO_STATES=true`), all on one injected clock, so every pre-staged time keeps the same offset from the reset time. Running it twice gives the same rows and serial ids. Public ids, hashes, QR nonces and sessions differ, and every session dies.
  - **Guards**, all checked in `config.LoadSeedDemo` before any connection opens (errors name variables, never values): `APP_ENV` must be set explicitly to `development` (unset, `production` or anything else is refused, because the default is `development`); `MIGRATOR_DATABASE_URL` must be valid; `SEED_ADMIN_EMAIL` must be set and `SEED_SIMULATOR_FLEET=true` with valid fleet secrets (the truncate deletes the admins, `devices` and `employee_cards`, and the simulator cannot authenticate without them); `DATABASE_URL` and `MIGRATOR_DATABASE_URL` must name the same database, judged from `pgconn.ParseConfig` (host, port, database) and failing closed on a parse error, a unix socket, a multi-host URL, an empty database name or a connection override in the query. `SEED_DEMO_STATES` is refused in production and needs `SEED_DEMO_PASSWORD` of at least 12 characters. The seed step also fails unless its output has `demo reset applied`, `simulator fleet seeded` and `demo states seeded` or `demo states skipped`, so a stale image that ignores the switch cannot pass. The script stops `api` and `worker` before the truncate in both modes, because the worker writes between the truncate and the seed. If the reset fails after the truncate, the database stays empty: run the command again.
  - **local.** `docker compose -f deploy/compose/docker-compose.yml stop api worker simulator web`; `docker compose ... run --build --rm` of the `seed` service with the reset switches and the owner URL (`mypark_migrator`); `up -d --build --wait` with `NEXT_PUBLIC_DEV_QR_COPY=true` unless the operator set the variable (about 3 minutes in total; `--build` is needed so the simulator image is current, and the rebuilt web keeps the demo copy button); then `prestage()` (called by reset.mjs; it has no CLI) against `http://localhost:${API_PORT:-8080}`. The environment passes through (`POSTGRES_PORT=5433` on this machine).
  - **review (the Railway path, spec §10.2 item 53 sub-item 2.2).** The review Postgres has no public TCP proxy and none may be enabled, so the seed runs inside Railway, on the `simulator` service, which already has `SIMULATOR_FLEET_SECRET` and sits on the private network. Needs the Railway CLI, a clean `apps/server` on `main` (the script uploads the local checkout; `--allow-branch` overrides the branch rule), `APP_ENV=development` on `simulator` and `api`, and `deploy/review/.env.demo` (git-ignored; template `deploy/review/demo.env.example`; private `*.railway.internal` URLs). Order:
    1. Refuse a service already left in seed mode (`CMD=seed` or a temporary seed key), printing the recovery commands. Install the interrupt handlers.
    2. `railway down --service api` and `--service worker`.
    3. Snapshot the `simulator` variables. Set the temporary seed variables from `.env.demo` through stdin with `--skip-deploys`, `CMD=seed` last. `CMD` is a build ARG in `apps/server/Dockerfile.railway`, so a seed image needs a build, not a redeploy.
    4. `railway up apps/server --path-as-root --service simulator --ci`, then wait for the seed **by its deployment id** (not the latest deployment) until its logs hold the three proof lines. A dead (FAILED or CRASHED) seed ends the wait; the restore goes on, and the error says the database may be empty and to run the reset again.
    5. Neutralize with `variable set --skip-deploys` only: `SEED_DEMO_RESET=false`, then `CMD=simulator`, and every other touched key back to its snapshot value or a harmless one.
    6. Rebuild the simulator with `up` and wait until that deployment is SUCCESS. If it does not get there (the `up` fails, or the deployment ends FAILED or CRASHED), stop: the keys stay neutralized and are not deleted, and `api` and `worker` are NOT redeployed (R1), because the old seed deployment is still the active one and Railway may restart it. The error says to rebuild the simulator, wait for SUCCESS, then redeploy `api` and `worker`.
    7. Delete the keys that had no snapshot value. A delete starts a simulator deployment, so wait until the latest simulator deployment is SUCCESS before the next step: otherwise it would drop the ticket car prestage places. A dead one still brings the writers back (the image is the simulator and the seed keys are gone, so R1 holds), and the run fails without prestage.
    8. `railway redeploy --service api` and `--service worker` (fallback: `railway up` for each), then poll `${REVIEW_SIMULATOR_URL}/healthz` and `${REVIEW_API_URL}/readyz` (5 minutes each), then `prestage()` (called by reset.mjs; it has no CLI) against `${REVIEW_API_URL}`.
    If the seed deployment cannot be identified or does not end within 5 minutes, nothing else is touched and `api` and `worker` stay down; the error prints the recovery commands (neutralize, rebuild, delete, redeploy, in that order, after checking that no seed deployment still runs). Ctrl+C or SIGTERM only raises a flag; the step in flight settles, one cleanup runs, and the process exits 130. A review reset takes about 10 minutes and its cleanup can take as long again. A dedicated seed-job service (Railway Hobby) would replace steps 3 to 7.
  - **prestage** (`scripts/demo/prestage.mjs`, both modes). Places the pre-staged ticket car in the simulator (`POST /control/cars` with `credential: ticket`, the code `DEM0PA1DEX1T0001` and `hold: true`) and books Carla Demo's reservation for tomorrow 10:00 through the real API. Both steps are idempotent: a ticket code already inside returns that car's id, so the operator can add the code again in the console (its held list is client-side and does not show a car prestage placed).
  - **After a reset** (D14): `api`, `worker` and `simulator` are restarted by the script. Every client then reloads and signs in again: the live stream drops a frame whose `version` is not above the last seen and `lot_occupancy.version` restarts, and the simulator no longer holds the cars of the old run. Run it on the day of the demo, at most 60 minutes before it.
  - **Deploy order for M5 slice 1 (no migration):** simulator first (it accepts `ticket_code`), then web (it sends it; an old simulator answers `422` to the new field); the review project's Vercel Production deployment carries `NEXT_PUBLIC_DEV_QR_COPY=true`; no other project or VPS build does; rebuild the review APK; then run `npm run demo:reset -- review` once, which also clears sensors left occupied by earlier console stops (the simulator now frees them when a session starts).
- **Production (Phase 2 pilot):** two alternative paths, choice open: Railway (`superpowers/specs/2026-11-22-production-deploy-railway-design.md`) and one VPS (`superpowers/specs/2026-11-22-production-deploy-vps-design.md`).

---

## 16. Testing strategy

| App | Unit | Integration | E2E |
|---|---|---|---|
| server | Domain rules table-driven (fees, availability, state machines), fake clock | Real Postgres (compose/CI service) per package with transactional fixtures; concurrency test for the cap; device API signature/idempotency tests | Simulator-driven scenario tests in CI (`fill_to_full`, `no_show`) |
| web | vitest + Testing Library for components and hooks | Typed fixtures stubbed at the fetch boundary (X9, CC-14); `FakeEventSource` (`testing/event-source.ts`) stands in for the stream | Playwright: register→reserve→cancel, admin tariff change |
| mobile | jest-expo + RN Testing Library | Typed fixtures stubbed at the fetch boundary (X9, CC-14); `controllableStream` (`testing/stream.ts`) stands in for the stream | Manual demo script + Maestro (optional, M5) |

**M2 client tests.** The stream is faked with `FakeEventSource` (web) and `controllableStream` (mobile) instead of MSW (M2B-41); both feed the real manager. Each client has a *frame to screen* pair: a pushed `availability` frame changes the count, and a `spaces` delta changes a cell state, with no timer advanced (M2B-42). With `TestAvailability_PassToSSELatency` on the server (p95 < 2 s) this covers the "< 2 s" criterion until Playwright measures it end to end in M5.

---

## 17. Decision log (ADR summary)

| # | Decision | Alternatives | Why |
|---|---|---|---|
| ADR-1 | Gate count is authoritative; sensors only for the map and reconciliation | Sensor-derived count | Gates are where money and access happen. Sensors are noisy. The mismatch is itself a feature (anti-fraud) |
| ADR-2 | Slot-load counters with ordered row locks for the cap | Serializable isolation; advisory lock per lot; counting overlaps with GiST on each insert | Predictable O(slots) cost, no serialization retries, easy to reason about, and an exclusion constraint can't express "≤ N overlaps" |
| ADR-3 | SSE + LISTEN/NOTIFY | WebSockets; Redis pub/sub | One-way traffic. No extra infrastructure. Correct with multiple instances |
| ADR-4 | Next.js BFF with httpOnly cookies | Bearer tokens in browser storage | Removes token theft via XSS. One bearer API for both clients |
| ADR-5 | `bigint` PK + `uuidv7` public id | uuid PK everywhere | Index locality for joins, no enumerable public IDs |
| ADR-6 | Text + check instead of enum types | Postgres enums | Adding or removing states is a simple migration |
| ADR-7 | Simulated devices behind the real device API | Direct DB writes from the simulator | Phase 2 swaps the simulator for hardware adapters with no server changes |
| ADR-8 | Payment port with idempotent operations | Direct provider SDK in the use case | Real gateway swap in Phase 2; safe retries |
| ADR-9 | OpenAPI as the contract, generated TS types | Hand-written client types | One source of truth for three apps |
| ADR-10 | PostgreSQL 18 | 16/17 + pg_uuidv7 extension | Built-in `uuidv7()`, no extension to manage |
| ADR-11 | Stateful session check on every authenticated request | Trust the JWT until it expires (15 min); a deny-list of revoked session ids | A stateless check leaves a stolen or logged-out token valid for up to 15 min, and a deny-list is a second store to keep consistent. One PK or unique-index lookup per request is well inside the latency budget, and it makes revocation, suspension, deletion and role changes immediate |
| ADR-12 | Fixed-window rate limiter in an UNLOGGED Postgres table | Redis; in-memory counters per instance | Counts are shared by every API instance with no new infrastructure. A single upsert with `date_bin` keeps it cheap. UNLOGGED data is lost on a crash, which is fine for throttling. A boundary burst up to 2x is accepted. Keys are SHA-256 hashes (no emails or IPs at rest), and the worker purges expired rows every minute |
| ADR-13 | `proxy.ts` is the sole web refresher, with an in-flight lock and a 30 s result cache bound to `mp_csrf` | Refresh in RSC or route handlers; a backend replay window | RSC cannot set cookies, one entry point means one lock, and refresh tokens stay strictly single-use |
| ADR-14 | Local limiter scope (M2C-5, M2C-22): `Rule.Scope` routes device, public-read and SSE-connect rules to a per-instance in-memory fixed-window limiter (`ratelimit.Memory`, behind `Composite`); every M1 rule stays `ScopeShared` on Postgres | Postgres counters for every device request (1000/s per IP) or public read; Redis | A Postgres upsert per device event would dominate the hot path and contend on one row. These rules guard capacity, not credential abuse, so an approximate count is enough. Caveat: with N API instances the effective limit is up to N times the configured value, and a restart resets the counts. Auth rules (login, codes, refresh) need exact global counts and stay shared |
| ADR-15 | Derived fleet secrets (M2C-25): each simulated device secret is `HMAC-SHA256(SIMULATOR_FLEET_SECRET, "mypark/device-secret/v1/" + public_id)`, and card UIDs use a `card-uid` label, over a committed manifest of fixed public ids | A key file mounted into the simulator; random keys read back from the database; the simulator reading the DB | Policies §2.5 forbid secret files, and the simulator must not read the DB. One env value gives seed and simulator the same keys with nothing to copy. Caveat: whoever holds the fleet secret holds every simulated device key, so it is dev-only and the dev value is refused when `APP_ENV=production`. Real devices get random secrets, shown once, in M4 |
| ADR-16 | Pay is synchronous with a `202` fallback (M3B-3): `POST /v1/reservations/{id}/pay` calls `Charge` with a 5 s deadline and answers `200` on success, `402` on a decline and `202` when the outcome is unknown; the worker re-queries by key and the client polls the reservation | Always asynchronous (`202` plus polling); a webhook from the provider | One round trip in the common case, and the driver sees the result at once. The fallback needs the reconcile job and client polling, and keeps the reservation `pending_payment` (slots held) until the gateway answers. A real provider needs a timeout-to-alert rule in Phase 2 |
