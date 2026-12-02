# MyPark production deployment, Path B: one VPS with Docker Compose and Caddy

| | |
|---|---|
| Status | Design, written 2026-11-22. **Not executed.** It runs once the gates in §4 clear |
| Target | Phase 2 pilot in the Banreservas Zona Colonial facility (spec §7) |
| Alternative | Path A, everything on Railway: `docs/superpowers/specs/2026-11-22-production-deploy-railway-design.md`. The choice between A and B is open (Q9) |
| Inputs | `docs/spec.md`, `docs/architecture.md` (§15 plans this path), `docs/policies.md`, `deploy/compose/docker-compose.yml`, `apps/server/internal/config`, `apps/web/src/lib`, `apps/mobile/app.json` and `eas.json`, and what the Railway review deploy of 2026-11-22 learned |

Placeholders: `<domain>` is the production domain (Q5). The web is served at `https://<domain>` (or `https://app.<domain>`) and the API at `https://api.<domain>`. Staging uses `staging.<domain>` and `api.staging.<domain>`.

## 1. Intent

Phase 1 runs on local Docker Compose, and a review copy runs on Railway (backend) and Vercel (web) with simulated devices, a simulated gateway and `APP_ENV=development`. The Phase 2 pilot puts MyPark in front of real drivers, real money and real barriers. This document is the step-by-step path to run it on **one Linux VPS** with the same images and compose stack the team already runs, behind **Caddy** for automatic TLS, plus the mobile app through EAS and the two stores.

**Why a VPS (this path's thesis):**

- It is what the architecture already plans (architecture §1 "VPS-ready", §15) and what spec §7 names for Phase 2 ("VPS deployment with TLS"). `docker compose up` already gives a working system (NFR-PORT-1); production adds an edge, a production override and operations.
- Caddy is the single edge. It **overwrites** `X-Forwarded-For` with the client address, and the web BFF and Caddy are the only trusted proxies inside a pinned Docker network, so the rate limiter and the audit log see real driver addresses (architecture §5 "Client IP": "Phase 2: Caddy overwrites the header").
- Postgres has no public address, and the simulator is **not deployed** in production because the devices are real. Full control of Postgres makes WAL archiving and point-in-time recovery straightforward.
- Flat, low monthly cost and no platform lock-in.

## 2. Goals, non-goals and anti-goals

**Goals**

1. Run the pilot with real devices and a real payment provider, with HTTPS everywhere (NFR-SEC-2) and production configuration checks on (`APP_ENV=production`).
2. Repeatable releases from a tagged commit on `main`, gated by the CI-equivalent checks, deployed in the order migrate → worker → API → web (M3B-60).
3. Recover from data loss with a tested restore, and from a bad release with a rollback that never moves money wrongly.
4. Know within 15 minutes when a refund fails, a payment sticks, email stops, the worker stops, or the server runs out of disk (G10).

**Non-goals**

- Multiple lots, dynamic pricing, forecasting (Phase 3).
- High availability. One server, one API instance (NFR-PERF-3 says one instance carries the pilot load). Recovery is by restore onto a new server, measured in the drill.
- Kubernetes, Swarm or any orchestrator.
- Push notifications, in-app hourly payment, camera feeds: Phase 2 scope, but not needed to start the pilot (G14).
- Changing the architecture. This path deploys what exists, plus the required changes in §5.

**Anti-goals** (from spec §1.5, failure even if it "works")

- Charging a reservation fee twice, or a refund that is lost or duplicated. Production must never run the simulated gateway (G3), and every failed refund must reach a human (G10).
- A reserved driver turned away because of drive-ups, or two requests pushing past the cap. Deploy order and migrations must not strand guaranteed drivers (M3B-60).
- The public count drifting from the gate count unnoticed.
- Using the Banreservas brand in production without written authorization (G1).
- Simulated devices, simulated drivers or development secrets in production (`SEED_SIMULATOR_FLEET=false`, `SEED_SIMULATOR_DRIVERS=false`, spec §10.2 #43.5), including the compose file's inline dev defaults.
- Personal data processed before the Law 172-13 review (G2).

## 3. Approaches

The user asked for **both Path A and Path B to be written as alternatives**. Each design stands alone, so a builder can execute either one without reading the other. **The choice between A and B is still open** (question Q9). Path C is today's review setup and is listed for comparison only.

| | **A — Everything on Railway (Pro)** | **B — One VPS with Docker Compose and Caddy** | **C — Railway backend + Vercel web (review setup today)** |
|---|---|---|---|
| Shape | API, worker, Postgres 18 and web as Railway services in one project; web reaches the API over Railway's private network | The existing `deploy/compose` stack on one Linux VPS, with Caddy as the TLS edge (architecture §15) | API, worker, Postgres and simulator on Railway; web on Vercel calling the API over the public internet |
| Pros | Managed TLS, deploys, restarts and private networking; no OS to patch; the web BFF is a stable, known proxy for `X-Forwarded-For`; the simulator and Postgres have no public address; scales by replicas | Closest to what the repo already runs and tests (`docker compose up`); full control of Postgres (WAL archiving, extensions, tuning); flat, predictable cost; no platform lock-in (NFR-PORT-1) | Least change from today; Vercel's CDN and edge caching for the web; Vercel previews per branch |
| Cons | Usage-based bill; Railway-specific build quirks (no BuildKit cache mounts, `Dockerfile.railway`); one binary per image, so migrations need a job service; Postgres backups and point-in-time recovery are the team's job; vendor lock-in for config and networking | The team operates the server: OS patches, Docker upgrades, firewall, disk, backups, monitoring; single host is a single point of failure; deploys have a short API restart unless blue/green is added | Vercel functions call the API from shared, changing Vercel IP addresses that cannot be trusted as proxies, so **all web users share rate-limit buckets** keyed by Vercel IPs; the simulator needs a public URL for the console in review; **two platforms** to secure, bill and monitor |
| Fit for the pilot | Good: small team, no ops staff | Good: lowest cost, matches the Phase 2 plan in spec §7 ("VPS deployment with TLS") | Not recommended for production; keep it as the review environment only |

## 4. Gates before go-live

> This section is identical in both production deployment designs (Path A: Railway, Path B: VPS). Change it in both or in neither.

Nothing in this document is executed against production until every **blocker** below is closed with the stated evidence. **Can-follow** items may ship after go-live, but each needs an owner and a date before go-live.

| # | Gate | Kind | Owner | Evidence that closes it |
|---|---|---|---|---|
| G1 | **Banreservas written brand authorization** for production use of the name, logo and colors (`policies.md` §1.9, spec §1.5 anti-goal). If it is refused or late, ship with neutral branding: swap the tokens and assets (no code change, `policies.md` §1.9 "Withdrawal") and rename the store listings | Blocker | Product owner | Signed letter or email from an authorized Banreservas representative, filed with the team; the official asset files are in the repo and every `TODO(brand)` placeholder is replaced (spec §10.4) |
| G2 | **Law 172-13 legal review**, plus a published **privacy policy** and **terms of use** in es-DO and en (`policies.md` §1.8: required before any production use) | Blocker | Product owner + counsel | Written sign-off from counsel; the two documents live at stable production URLs; the `legal_documents` rows point at those URLs (today the seed writes `http://localhost:3000/...`, see required change RC-1) |
| G3 | **Real payment gateway adapter** behind the `PaymentGateway` port (architecture §9). Today `PAYMENT_GATEWAY` accepts only `simulated`, **and `simulated` passes production validation**, so a misconfigured production would accept the test cards. The adapter must: (a) add a new allowed `PAYMENT_GATEWAY` value and its credentials to both the API and the worker; (b) guarantee **one refund per charge across refund keys** (a refund requeued after `failed` gets a new key); (c) add a **timeout-to-alert rule** for fee payments stuck `pending` (ADR-16); (d) pass the M3 money tests against the provider's sandbox (decline, timeout, late success, refund) | Blocker | Developer A | Merged PR with sandbox test evidence; `/healthz` or the startup log of the API and the worker shows the real gateway name in production |
| G4 | **PCI DSS scope decision** for the real gateway. Today the clients send the full card number to the Go API, which forwards it (FR-PAY). With real cards that puts the API in full PCI scope. Prefer the provider's client-side tokenization (hosted fields or SDK) so the API only sees a token | Blocker | Product owner + Developer A | Written decision; if tokenization is chosen, the pay flow and contracts are changed (contract approval, G7) |
| G5 | **Real device adapters** replace the simulator (podium, dispenser, barriers, pay station, sensor gateway), each signing the device API with a **random per-device secret shown once** (ADR-15: the fleet-derived secrets are dev-only; real-device provisioning is M4 work) | Blocker | Developer A + facility staff | Every real device is registered, has sent signed events in staging or on site, and a full entry → pay → exit and a reservation QR entry have passed on the real hardware |
| G6 | **Account deletion product decision**: today deletion has no guard for active reservations, pending fees or queued refunds (`CLAUDE.md` M3 leftovers). Decide between blocking deletion and cancel-and-refund-first. Both stores also require in-app account deletion, which exists | Blocker | Product owner | Decision recorded in `spec.md` §10, implemented and tested |
| G7 | **Contract approvals**: both developers approve the contract changes made after the M3 S1 handoff (`SimulatorEvent.credential`, `credential_ref`; the new `VALIDATION_RULES`) and any change made for G3/G4 (`policies.md` §2.2) | Blocker | Both developers | Approvals recorded on the PRs |
| G8 | **M4 complete** (spec §8): the admin refund that settles `refund_failed` alerts (`duplicate_charge`, `orphan_charge`, `gateway_inconsistent`, `max_attempts`), lot closure with refunds (FR-RES-15), gate vs sensor reconciliation, real-device provisioning, and the tariff/policy forms that enforce `max_active_per_user = 1`, `slot_min = 5` and a fee above zero (M3B-48, M3B-49). Without the admin refund, a failed refund has no remedy (anti-goal "a refund that is lost") | Blocker | Both developers | M4 exit criteria ticked in spec §8 |
| G9 | **M5 exit criteria** (spec §8): OWASP ASVS L1 security review with no open critical/high finding; WCAG 2.2 AA web audit and a mobile screen-reader pass; Playwright e2e for the critical driver flows; NFR-PERF-1/3 checks; the demo script runs twice without manual DB edits. Includes the M2/M3 leftovers (demo runs, `TestAvailability_PassToSSELatency` re-run, the device/browser checklist) | Blocker | Both developers | M5 exit criteria ticked; security review report linked |
| G10 | **Alert delivery**: open `reconciliation_alerts` rows (`refund_failed`, `reservation_unadmitted`, and the M4 kinds) and `dead` outbox messages reach a human within 15 minutes. Today they only sit in the table | Blocker | Developer A | A staging drill: a forced `refund_failed` alert produces a notification |
| G11 | **Mobile store readiness**: zod response parsing switched to non-strict (spec §8 M5) before the first store build; production bundle id decided (Q1); store accounts owned by the right party (Q2) | Blocker for store release | Developer B + product owner | See §14 |
| G12 | The **platform-specific required changes** of this document (§5) are done | Blocker | Builder | Each item's verification passes in staging |
| G13 | **Screen-capture protection on the pay step** (spec §10.2 #44.10, `expo-screen-capture`). Moot if G4 moves card entry to a provider-hosted UI | Blocker if card entry stays in the app; otherwise not needed | Developer B | Card fields hidden in the app switcher on iOS and Android |
| G14 | Push notifications, in-app payment of hourly fees, camera feeds (spec §7 Phase 2 scope) | Can-follow | Both developers | Planned in the Phase 2 backlog |
| G15 | Prometheus `/metrics` endpoint (architecture §14, moved to M5 and not built) | Can-follow | Developer A | Endpoint scraped in staging |
| G16 | Hide the Simulator console nav entry when the console is not configured; take the email `Message-ID` domain from `SMTP_FROM` instead of the hardcoded `@mypark.local` | Can-follow | Developers | Small PRs |

The Phase 2 exit (spec §7) is "running in the facility with real hardware for 4 weeks". Go-live in this document means the start of that 4-week pilot, not the end of Phase 2.

## 5. Required changes before production (Path B)

These are found in the code as of `main` `8d68dd7`. Each is a separate PR under the normal review rules (`policies.md` §2.2).

| # | Change | Why (evidence) | Kind |
|---|---|---|---|
| RC-1 | Make the legal document URLs configurable (for example a `LEGAL_WEB_BASE_URL` for the seed, or publish new `legal_documents` versions through a migration) | `apps/server/internal/features/legal/seed.go` hardcodes `webBase = "http://localhost:3000"`, so production rows would link drivers to localhost (G2) | Blocker |
| RC-2 | `deploy/edge/Caddyfile` (§7.5), with HSTS, compression and the two sites | Planned in architecture §15 and does not exist; `policies.md` §2.7 requires HSTS when deployed and the web sends none today | Blocker |
| RC-3 | Alert delivery (G10): a scheduled job that checks the queries in §11.4 and notifies by email or webhook | Alerts only sit in `reconciliation_alerts` today | Blocker |
| RC-4 | Real `PaymentGateway` adapter and its config (G3, G4) | `PAYMENT_GATEWAY` accepts only `simulated` | Blocker |
| RC-5 | Mobile release changes (§14.2) | Production profile has no API URL; strict parsing; no `expo-updates` | Blocker for the store |
| RC-6 | `.github/workflows/deploy.yml` (§10): build and push images to GHCR, deploy over SSH, and a GitHub `production` environment with required reviewers | CI only checks today | Blocker |
| RC-7 | `deploy/compose/docker-compose.prod.yml` (§7.4), a standalone production stack | The dev compose file breaks production in four ways: (1) `seed` defaults `SEED_SIMULATOR_FLEET` and `SEED_SIMULATOR_DRIVERS` to `true`, and under `APP_ENV=production` the drivers flag makes the seed exit non-zero, and `api` waits for `seed: service_completed_successfully`, so the **API never starts**; (2) `api` publishes `8080` on **all interfaces**, and Docker-published ports bypass a host firewall such as `ufw`; (3) `mailpit` and `simulator` are in the stack and the worker depends on `mailpit`; (4) every secret has an inline dev default, so a missing variable silently becomes a public dev value instead of failing | Blocker |
| RC-8 | Backup and WAL archiving setup (§9.4) | Architecture §15 plans nightly `pg_dump` + offsite copy; nothing exists | Blocker |
| RC-9 | Host provisioning runbook or script (§7.6) | No server setup exists | Blocker |

## 6. Environments

| | Review (exists) | Staging (new) | Production (new) |
|---|---|---|---|
| Where | Railway project `mypark-review` (trial) + Vercel `mypark-web` | A second, smaller VPS running the same production compose file | The production VPS |
| Purpose | Demos and UI review with every simulated part | Release rehearsal: same images, compose file, Caddyfile and deploy order as production | The pilot |
| `APP_ENV` | `development` (the seed refuses simulated drivers in production) | `production`, so every production check runs (builder's call, §18) | `production` |
| Devices | Simulator + fleet seed | Simulator (compose profile `staging`, internal only) with **fresh** fleet secrets, then the real devices' staging registrations before go-live | Real devices only, no simulator container |
| Gateway | `simulated` | Provider **sandbox** once G3 lands; `simulated` until then | Provider **live** |
| Email | Mailpit | Real SMTP provider, sandbox or a staging sender domain | Real SMTP provider |
| Data | Seeded demo data | Synthetic data only (Q12) | Real |
| Deployed by | Developers by hand (`railway up`, `vercel deploy`) | CI on every merge to `main` | CI on a `v*` tag, after approval by the developer who did not author the release |

Review stays as it is (Path C shape) for demos and is not promoted to production. Staging on its own server keeps a staging mistake (a wrong `docker compose down -v`) away from production data.

## 7. Topology and networking

### 7.1 Diagram

```
        Drivers (browser)        Drivers (Expo app)        Real devices at the facility
              │ HTTPS                  │ HTTPS                    │ HTTPS, HMAC-signed
              ▼                        ▼                          ▼
  ┌──────────────────────────── VPS (public IPv4/IPv6) ───────────────────────────────┐
  │  host firewall: 22 (restricted), 80, 443 tcp, 443 udp                             │
  │                                                                                   │
  │  caddy :80/:443 ── network "edge" (172.28.0.0/24) ──┬──► web :3000 ──┐            │
  │     <domain>  ───────────────────────────────────────┘                │            │
  │     api.<domain> ──────────────────────────────────────────────► api :8080        │
  │                                                                        │           │
  │  network "data" (internal: true) ── api, worker, migrate, seed, backup ─► postgres │
  │                                                                       (volume)    │
  └───────────────────────────────────────────────────────────────────────────────────┘
        worker ──► SMTP provider (STARTTLS :587)     api, worker ──► payment provider (HTTPS)
        backup ──► offsite object storage (HTTPS)
```

The browser opens the public availability stream directly on `https://api.<domain>` (the one exception to "the browser never calls Go", architecture §5). Everything else the browser does goes through the web BFF.

### 7.2 Server and sizing

| Item | Production | Staging |
|---|---|---|
| Size | 4 vCPU, 8 GB RAM, 80+ GB SSD | 2 vCPU, 4 GB RAM, 40 GB SSD |
| OS | Ubuntu 24.04 LTS, Docker Engine and the compose plugin from Docker's apt repository | Same |
| Region | The provider's region closest to Santo Domingo (Miami or US East) | Same region |
| Provider | **Builder's call**: any provider with snapshots, an IPv4 address, and SMTP submission (port 587) allowed outbound. Some providers block mail ports on new accounts: confirm before buying | Same provider |
| Block storage | Optional separate volume for `/var/lib/docker/volumes` so a resize does not need a new server | — |

| Container | Image | Networks | Published ports | Memory limit |
|---|---|---|---|---|
| `caddy` | `caddy:2` (pinned minor) | edge | `80`, `443/tcp`, `443/udp` | 256 MB |
| `web` | `ghcr.io/xyzlz/mypark-web:<tag>` | edge | none | 1 GB |
| `api` | `ghcr.io/xyzlz/mypark-api:<tag>` | edge, data | none | 1 GB |
| `worker` | `ghcr.io/xyzlz/mypark-worker:<tag>` | data | none | 512 MB |
| `postgres` | `postgres:18.x` | data | none (or `127.0.0.1:5432` for SSH-tunnelled maintenance) | 2 GB |
| `migrate`, `seed` | `ghcr.io/xyzlz/mypark-migrate:<tag>`, `...-seed:<tag>` | data | none | 256 MB, run once |
| `backup` | Small image with `pg_dump` 18 and an upload client | data + outbound | none | 512 MB |
| `simulator` | — | — | — | **Not in production**; staging profile only |

### 7.3 Networking rules

- **Two networks.** `edge` (Caddy, web, API) is pinned to `172.28.0.0/24`, the subnet the dev compose file already pins (`MYPARK_SUBNET`). `data` is `internal: true` (no outbound route of its own) and holds Postgres and its clients. Caddy cannot reach Postgres. The worker and backup need outbound internet, so they also join a normal network with egress (the default bridge or `edge`; if they join `edge`, they sit inside the trusted range, which is harmless because they never call the API).
- **Published ports**: only Caddy's 80 and 443. Docker writes its own iptables rules, so a port published by a container is reachable **even if `ufw` denies it**; that is why nothing else publishes a port (RC-7).
- **Client IP** (architecture §5, OC-22). The API trusts `X-Forwarded-For` only from peers in `TRUSTED_PROXY_CIDRS` and takes the right-most entry outside that list. Set `TRUSTED_PROXY_CIDRS=172.28.0.0/24` (the `edge` network, narrower than the dev default `172.16.0.0/12`). Two kinds of peer reach the API, both inside it:
  1. **Caddy**, for mobile, the browser stream and the devices. Caddy's `reverse_proxy` sets `X-Forwarded-For` to the client address and ignores an incoming header unless `trusted_proxies` is configured, so a spoofed header is dropped. Do **not** configure `trusted_proxies` in the Caddyfile.
  2. **The web container**, which forwards the incoming `X-Forwarded-For` unchanged; Caddy already set it to the driver's address.
- **Do not put a CDN or proxy in front of Caddy** (for example Cloudflare in proxied mode) without a code change: Caddy would then see the CDN's addresses, and every driver would share one rate-limit bucket. Use DNS-only records.
- **Outbound**: the worker needs SMTP submission (587); the API and worker need HTTPS to the payment provider; the backup needs HTTPS to the bucket.
- **SSH**: key-only, no root login, allowed from the developers' addresses or through a VPN or the provider's console; consider changing nothing else (no port knocking) and using `fail2ban` or the provider firewall.

### 7.4 Production compose file (RC-7)

`deploy/compose/docker-compose.prod.yml` is a **standalone** file (not an override of the dev file), so no dev default, Mailpit dependency or published port can leak in. A sketch of its contract (the builder writes the full file):

- Every secret uses `${VAR:?VAR is required}`, so a missing variable stops `docker compose` instead of falling back to a dev value.
- Images come from GHCR by tag: `image: ghcr.io/xyzlz/mypark-api:${VERSION:?}`. No `build:` sections, so the server never builds code.
- Boot order as in dev: `postgres` (healthy) → `migrate` (exits 0) → `seed` (exits 0) → `worker` → `api` → `web` → `caddy`. `seed` sets `SEED_SIMULATOR_FLEET: "false"` and `SEED_SIMULATOR_DRIVERS: "false"` literally, not from variables.
- No `mailpit`. `simulator` only under `profiles: ["staging"]`.
- `postgres` mounts `./postgres/init:/docker-entrypoint-initdb.d:ro` (creates the roles on the first start, as in dev).
- Healthchecks as in dev (`/app/api -healthcheck`, `/app/worker -healthcheck`, `wget` for web).
- Logging: `driver: json-file` with `max-size: 10m`, `max-file: "5"` on every service, so logs cannot fill the disk.
- `restart: unless-stopped` on long-running services; `restart: "no"` on `migrate` and `seed`.

The command on the server is `docker compose -f deploy/compose/docker-compose.prod.yml --env-file /etc/mypark/production.env up -d`.

### 7.5 Caddyfile (RC-2)

`deploy/edge/Caddyfile`, a sketch:

```caddyfile
{
	email {$ACME_EMAIL}
}

(common) {
	encode zstd gzip
	header Strict-Transport-Security "max-age=31536000; includeSubDomains"
	header -Server
}

{$DOMAIN} {
	import common
	reverse_proxy web:3000 {
		lb_try_duration 10s
	}
}

{$API_DOMAIN} {
	import common
	reverse_proxy api:8080 {
		flush_interval -1
		lb_try_duration 10s
	}
}
```

`{$DOMAIN}`, `{$API_DOMAIN}` and `{$ACME_EMAIL}` come from the env file (§8.5), so one file serves staging and production. `flush_interval -1` sends server-sent events to the browser at once, and `lb_try_duration` holds requests while a container restarts (§10.3). Caddy obtains and renews Let's Encrypt certificates on its own and redirects HTTP to HTTPS. Keep its `/data` and `/config` on named volumes, or it re-issues certificates on every restart and can hit the CA's rate limits.

### 7.6 Host provisioning (RC-9)

1. Create the server with an SSH key; enable the provider's snapshots and firewall (allow 22 from known addresses, 80, 443/tcp, 443/udp).
2. Create a sudo user, disable password and root SSH login, enable `unattended-upgrades` for security updates, set the time zone to UTC (the apps use `America/Santo_Domingo` in code).
3. Install Docker Engine and the compose plugin from Docker's repository; add `{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"5"},"live-restore":true}` to `/etc/docker/daemon.json`.
4. Create `/etc/mypark/production.env` owned by root, mode `600`, with the variables of §8. It is outside the repository (architecture §15, `policies.md` §2.5).
5. Check out the repository (read-only deploy key) at `/opt/mypark` for the compose file, the Caddyfile and the init script only.
6. Log in to GHCR with a read-only token (`read:packages`).

### 7.7 Domains, TLS and DNS

| Record | Type | Value | Purpose |
|---|---|---|---|
| `<domain>` (or `app.<domain>`) | A / AAAA | the VPS addresses | Web |
| `api.<domain>` | A / AAAA | the VPS addresses | API, mobile, devices, browser stream |
| `staging.<domain>`, `api.staging.<domain>` | A / AAAA | the staging VPS | Staging |
| Sender domain (for example `mail.<domain>`) | TXT (SPF), CNAME/TXT (DKIM), TXT `_dmarc` | from the SMTP provider; DMARC starts at `p=none`, moves to `quarantine` after two clean weeks | Email deliverability |
| `<domain>` | CAA | `0 issue "letsencrypt.org"` | Limit certificate issuers |
| PTR (reverse DNS) | — | set at the provider to the API name | Hygiene |

Create the records before the first `up`, because Caddy requests certificates on start. Set TTLs to 300 s during go-live week, then 3600 s.

## 8. Configuration

Rules:

- Every variable lives in `/etc/mypark/production.env` (mode 600, root) and a copy in the team password manager. Nothing is committed (`policies.md` §2.5). Generate each key with `openssl rand -base64 32`; every key below is standard base64.
- The code refuses the committed development values of `JWT_SIGNING_KEY`, `JWT_VERIFY_KEYS`, `AUTH_CODE_PEPPER`, `SECRETBOX_KEY`, `SECRETBOX_OLD_KEYS`, `CARD_UID_PEPPER`, `RATE_LIMIT_PEPPER`, `QR_HMAC_KEY`, `SIMULATOR_FLEET_SECRET`, `SIMULATOR_CONTROL_TOKEN` and `SEED_ADMIN_PASSWORD` when `APP_ENV=production`. **It does not refuse** the compose defaults of `POSTGRES_PASSWORD`, `MYPARK_MIGRATOR_PASSWORD`, `MYPARK_APP_PASSWORD`, `SEED_ADMIN_EMAIL` or the key ids (`dev-1`). The `:?` rule in the production compose file (§7.4) plus this procedure cover them.
- One env file feeds every service, so shared values (`QR_HMAC_KEY`, `PAYMENT_GATEWAY`) cannot drift between the API and the worker.

### 8.1 `api` (`config.Load`, `apps/server/internal/config/config.go`)

| Variable | Purpose | Source | Secret | Production rule |
|---|---|---|---|---|
| `APP_ENV` | Environment; turns on the production checks | Env file | No | `production` |
| `HTTP_ADDR` | Listen address | Compose file | No | `:8080` |
| `DATABASE_URL` | Postgres URL as `mypark_app` | Compose file, password from the env file | Yes | `postgres://mypark_app:<pw>@postgres:5432/mypark?sslmode=disable` (internal Docker network on one host) |
| `LOG_LEVEL` | Minimum log level | Env file | No | `info` |
| `CORS_ALLOWED_ORIGINS` | Origins allowed to open the public stream from a browser | Env file | No | Exactly the web origin, `https://<domain>`. No wildcard, no Expo dev origins, no review or staging origins. **Not validated by the code**: check it by hand |
| `DB_MAX_CONNS` | API pool size | Env file | No | `10` (default) |
| `JWT_SIGNING_KEY` | Ed25519 seed for access tokens | Env file | Yes | Base64 of exactly 32 random bytes |
| `JWT_KEY_ID` | `kid` of the signing key | Env file | No | Not `dev-1`; for example `prod-2026-12` |
| `JWT_VERIFY_KEYS` | Rotated-out public keys, `kid:base64` | Env file | No (public keys) | Empty at go-live; used during rotation (§12.2) |
| `AUTH_CODE_PEPPER` | HMAC pepper for one-time codes | Env file | Yes | ≥ 32 random bytes |
| `TRUSTED_PROXY_CIDRS` | Peers whose `X-Forwarded-For` is trusted | Env file | No | `172.28.0.0/24` (the `edge` network, §7.3). **Not validated for production**: an empty value makes every web user share the web container's bucket |
| `MAX_VEHICLES_PER_USER` | Vehicle cap | Env file | No | `5` (default) |
| `SECRETBOX_KEY` | Seals device secrets at rest | Env file | Yes | Exactly 32 random bytes |
| `SECRETBOX_KEY_ID` | Id of that key | Env file | No | Not `dev-1`; for example `prod-1` |
| `SECRETBOX_OLD_KEYS` | Rotated-out keys, `kid:base64` | Env file | Yes | Empty at go-live |
| `CARD_UID_PEPPER` | HMAC pepper for employee card UIDs | Env file | Yes | ≥ 32 random bytes. Never rotate without re-enrolling every card |
| `SSE_MAX_PER_IP` | Concurrent streams per IP | Env file | No | `20` (default); raise if many drivers share a carrier NAT address |
| `SSE_MAX_STREAMS` | Concurrent streams per instance | Env file | No | `2000` (default) |
| `DEVICE_RATE_LIMIT_PER_S` | Per-device event rate | Env file | No | `100` (default) |
| `RATE_LIMIT_PEPPER` | HMAC pepper for rate-limit key hashes | Env file | Yes | ≥ 32 random bytes |
| `QR_HMAC_KEY` | Signs reservation QR tokens | Env file | Yes | ≥ 32 random bytes; **same value on `api` and `worker`**. Rotating it invalidates every outstanding QR |
| `PAYMENT_GATEWAY` | Gateway adapter | Env file | No | The real adapter's value (G3). **`simulated` is accepted by the code in production and must never be used there** |
| `PAYMENT_CHARGE_TIMEOUT` | Charge deadline | Env file | No | `5s` (range 1–10 s), tune to the provider |
| `SIM_GATEWAY_LATENCY`, `SIM_GATEWAY_TIMEOUT_DELAY` | Simulated gateway timings | — | No | Unset (ignored by a real adapter) |
| Provider credentials | Added by G3 | Env file | Yes | Defined by the adapter PR, on `api` and `worker` |

### 8.2 `worker` (`config.LoadWorker`, `apps/server/internal/config/worker.go`)

| Variable | Purpose | Source | Secret | Production rule |
|---|---|---|---|---|
| `APP_ENV` | Turns on the QR key and gateway checks | Env file | No | `production` |
| `DATABASE_URL` | Postgres as `mypark_app` | As the API | Yes | Same rule as the API |
| `WORKER_HEALTH_ADDR` | Health listener | Compose file | No | `:8091`, not published |
| `SMTP_HOST` | SMTP provider host | Env file | No | The provider's submission host; required |
| `SMTP_PORT` | SMTP port | Env file | No | `587`. **Port 465 does not work**: the client only supports STARTTLS, not implicit TLS (`internal/infrastructure/email/smtp.go`) |
| `SMTP_STARTTLS` | Upgrade before auth | Env file | No | `true`. The default is `false`, which would send the credentials in clear text |
| `SMTP_USERNAME`, `SMTP_PASSWORD` | SMTP auth (set together) | Env file | Yes | From the provider; a send-only credential |
| `SMTP_FROM` | From address | Env file | No | For example `MyPark <no-reply@mail.<domain>>`, on the domain with SPF, DKIM and DMARC |
| `QR_HMAC_KEY`, `PAYMENT_GATEWAY`, `PAYMENT_CHARGE_TIMEOUT` | As the API | Env file | As the API | Same values as the API |
| Provider credentials | Refunds and the reconcile job | Env file | Yes | From G3 |

The worker pool is a fixed 8 connections (`cmd/worker`, M3B-51).

### 8.3 `migrate`, `seed` and `postgres`

| Service | Variable | Purpose | Secret | Production rule |
|---|---|---|---|---|
| migrate | `MIGRATOR_DATABASE_URL` | Postgres as `mypark_migrator` (DDL) | Yes | Only on this service. Never on `api` or `worker` |
| seed | `DATABASE_URL` | Postgres as `mypark_app` | Yes | As the API |
| seed | `APP_ENV` | Production checks | No | `production` |
| seed | `SEED_ADMIN_EMAIL`, `SEED_ADMIN_FIRST_NAME`, `SEED_ADMIN_LAST_NAME`, `SEED_ADMIN_PASSWORD` | First admin, created only while no admin exists | Password yes | A real mailbox of the facility administrator (not `admin@mypark.local`) and a generated password handed over out of band. **Remove the password from the env file after the first successful run** (the seed then logs "admin seed skipped" once the email is also removed); the admin changes the password through reset at first use |
| seed | `SEED_SIMULATOR_FLEET` | Seeds the six simulated devices and cards | No | **`false`**, written literally in the production compose file. With a fresh fleet secret the code would accept it and seed devices whose keys anyone with that secret can derive |
| seed | `SEED_SIMULATOR_DRIVERS` | Seeds 20 simulated drivers | No | **`false`**, literally (refused in production anyway, and the seed then exits non-zero, which blocks the API's start) |
| seed | `SECRETBOX_*`, `CARD_UID_PEPPER`, `SIMULATOR_FLEET_SECRET` | Only read when the fleet seed is on | Yes | Not passed to `seed` |
| postgres | `POSTGRES_PASSWORD` | Superuser password | Yes | Fresh random value; not `dev_postgres` |
| postgres | `POSTGRES_DB` | Database name | No | `mypark` |
| postgres | `MYPARK_MIGRATOR_PASSWORD`, `MYPARK_APP_PASSWORD` | Read by `01-roles.sh` on the first start only | Yes | Fresh random values; not `dev_migrator`/`dev_app` |

### 8.4 `web` (`apps/web`)

| Variable | Purpose | Source | Secret | Production rule |
|---|---|---|---|---|
| `APP_ENV` | Turns on `Secure` cookies (CC-4) | Env file | No | `production` |
| `API_INTERNAL_URL` | API base for the BFF | Compose file | No | `http://api:8080`. **Required**: unset falls back to `http://localhost:8080` |
| `API_PUBLIC_URL` | API origin for the browser stream | Env file | No | `https://api.<domain>`; must be an absolute https URL without credentials, or the live stream is skipped |
| `WEB_ALLOWED_ORIGINS` | Origins accepted on BFF mutations (CSRF) | Env file | No | Exactly `https://<domain>`. **Required**: unset falls back to the localhost origins and every mutation answers 403 |
| `SIMULATOR_INTERNAL_URL`, `SIMULATOR_CONTROL_TOKEN` | Console BFF to the simulator | — | Token yes | **Unset in production.** The console route then answers 404 and the page shows `NotConfiguredPanel` (no crash). The admin nav still shows the Simulator entry (G16) |
| `NEXT_PUBLIC_DEV_QR_COPY` | Dev-only "copy QR token" button | Build arg in CI | No | **Unset at build time.** `NEXT_PUBLIC_*` is inlined into the bundle when `next build` runs |
| `NODE_ENV`, `PORT`, `HOSTNAME`, `NEXT_TELEMETRY_DISABLED` | Runtime | Set by `apps/web/Dockerfile` | No | `production`, `3000`, `0.0.0.0`, `1` |

The web holds no session secret: sessions are the API's tokens in httpOnly cookies.

### 8.5 Caddy

| Variable or file | Purpose | Production rule |
|---|---|---|
| `deploy/edge/Caddyfile` | Sites, headers, proxies | §7.5; the `<domain>` values are filled in from the env file with Caddy's `{$DOMAIN}` placeholders, so the file is the same for staging and production |
| `DOMAIN`, `API_DOMAIN`, `ACME_EMAIL` | Placeholders read by the Caddyfile | From the env file |

### 8.6 Variables that are unclear or not configurable

| Item | Problem | Resolution |
|---|---|---|
| Legal document URLs | Hardcoded `http://localhost:3000` in the seed | RC-1 |
| Email `Message-ID` domain | Hardcoded `@mypark.local` in `smtp.go` | G16, can-follow |
| Web base URL for emails | No variable exists. Today's templates carry codes, not links; confirm no template needs a link before go-live | Check during G9 |
| Real gateway credentials | Not defined until G3 | G3 PR adds them to this table |

## 9. Database

### 9.1 Engine, roles and extensions

- **Postgres 18** (ADR-10: built-in `uuidv7()`), image `postgres:18` pinned to a minor tag at go-live (for example `postgres:18.x`), on a named volume (data under `/var/lib/postgresql/18/docker`).
- **Roles** (architecture §11.3): `mypark_migrator` owns the database and runs goose; `mypark_app` is DML only and is used by the API, the worker and the seed; `revoke all on schema public from public`. The image runs `deploy/compose/postgres/init/01-roles.sh` on the **first** start of an empty volume, exactly as in dev. Changing the passwords later needs `alter role` (the script only runs on an empty data directory).
- Add a **`mypark_backup`** role with `LOGIN` and the predefined `pg_read_all_data` role, so backups do not use the owner or the superuser.
- **Extensions** `citext` and `btree_gist` are created by the baseline migration as the database owner (both are trusted extensions), so no superuser step is needed.
- **Tuning** for 8 GB RAM with Postgres capped at 2 GB: `shared_buffers=512MB`, `effective_cache_size=1536MB`, `work_mem=8MB`, `maintenance_work_mem=128MB`, set with `command: postgres -c ...` in the compose file. Defaults are acceptable at pilot load; tune from `pg_stat_statements` later.

### 9.2 Connections

| Client | Pool |
|---|---|
| API | `DB_MAX_CONNS` = 10 |
| Worker | 8 (constant) |
| Seed | 2, only while it runs |
| Migrate | 1–2, only while it runs |
| Backup and WAL archiving | 1–3 |
| Maintenance (psql) | 2 |

At most about 27. The default `max_connections = 100` leaves room; keep it, and alert at 80% (§11.4). No pooler is needed at this size; the SSE fan-out uses one `LISTEN` connection per API instance.

### 9.3 Migrations as a release step

Migrations are forward-only goose migrations embedded in `cmd/migrate` (`policies.md` §2.4). They run **before** the new worker and API, as `mypark_migrator`, and the deploy stops if they fail. A new API whose schema is behind reports `/readyz` "behind" and is unhealthy; an old API with a newer schema stays ready (`internal/features/health/handler.go`), which makes the expand → migrate → contract rule safe while the old containers still run.

On this path the `migrate` image is its own one-shot container: `docker compose ... run --rm migrate` (exit code checked by the deploy script). `MIGRATOR_DATABASE_URL` is set only on that service.

**Migration failure runbook**

1. The deploy script stops; worker, API and web keep running the previous release. Nothing to roll back in the apps.
2. Read the `migrate` output and `select version_id, is_applied, tstamp from goose_db_version order by id desc limit 5;` (`docker compose exec postgres psql -U postgres mypark`).
3. goose runs each migration in a transaction unless the file says `-- +goose NO TRANSACTION` (none do today), so a failed migration leaves the schema at the previous version. Fix forward with a new migration in a new release; never edit an applied migration.
4. A `NO TRANSACTION` migration (for example `create index concurrently`) can fail half-way: drop the invalid index or object by hand as `mypark_migrator`, record what was done in the incident note, then re-run.
5. If the failure was data-dependent (a constraint the live data violates), fix the data with a reviewed SQL script before re-running, and keep the script with the incident note.

### 9.4 Backups, point-in-time recovery and the restore drill (RC-8)

| Layer | How | Frequency | Retention | Where |
|---|---|---|---|---|
| Logical dump | `backup` container on a cron (a host systemd timer running `docker compose run --rm backup`): `pg_dump -Fc` as `mypark_backup`, encrypted (for example `age` or `restic`), uploaded with `rclone` or `restic` | Daily at 03:00 America/Santo_Domingo, plus before each release (deploy script) | 35 daily, 12 monthly (Q10) | Offsite object storage at another provider (Backblaze B2, Cloudflare R2 or S3, builder's call) |
| Point-in-time recovery | WAL archiving with `wal-g` or `pgBackRest` (`archive_mode=on`, `archive_command` to the bucket); needs a Postgres image with the tool or a sidecar | Continuous; base backup weekly | 14 days | Offsite |
| Server snapshot | Provider snapshot of the whole VPS | Weekly | 4 | Provider |

PITR is **strongly recommended** because the database holds payments and refunds: a daily dump alone means up to 24 h of lost money records, which then have to be rebuilt from the provider's records. Whether to ship it at go-live or in the first month is the builder's call, recorded in §18. A provider snapshot of a running database is crash-consistent at best and is not a substitute for either.

**Restore drill** (before go-live, then quarterly, owner: Developer A):

1. On the staging server or a scratch VPS, start an empty `postgres:18` with the init script.
2. Restore the latest dump: `pg_restore --no-owner --role=mypark_migrator -d mypark <file>`, or for PITR, a base backup plus WAL to a chosen time.
3. Run `migrate` against it (it must be a no-op), start an API against it with throwaway secrets, and check `/readyz`.
4. Compare row counts of `users`, `reservations`, `payments`, `refunds` and `max(created_at)` of `payments` with production at the dump time.
5. Record the time taken (the RTO) and the age of the newest row (the RPO), then delete the scratch database (Q12).
6. Once a year, rehearse the full disaster case: a new VPS from §7.6, restore, DNS switch.

## 10. Release process and CI/CD

### 10.1 Versioning

- Releases are SemVer tags `vMAJOR.MINOR.PATCH` on `main`, created after the PR that bumps them merges. The tag is the images' tag and the build's `VERSION` (`-X main.version`), so `/healthz` of the API and the worker reports it.
- The mobile app has its own version (`expo.version`) and remote build numbers (§14).

### 10.2 Pipeline

`ci-js.yml` and `ci-server.yml` already run every CLAUDE.md check on pushes to `main` and on PRs. Add `deploy.yml` (RC-6):

| Trigger | Job | Gate |
|---|---|---|
| Push to `main` | Build images tagged with the commit SHA, push to GHCR, deploy to **staging** | The CI workflows for that commit are green |
| Tag `v*` | Retag the staging-tested images with the version, deploy to **production** | Tag's commit is on `main` and green; GitHub environment `production` requires approval by the developer who did not author the release; staging runs the same commit |

Images are built with the shared `apps/server/Dockerfile` (BuildKit cache mounts work in GitHub Actions) with `--build-arg CMD=<binary> --build-arg VERSION=<tag>`, and `apps/web/Dockerfile` from the repo root with no `NEXT_PUBLIC_*` arguments.

Production deploy, run over SSH by the workflow (a deploy key restricted to one script, or a dedicated `deploy` user), each step waiting for the previous:

1. `export VERSION=<tag>`; `docker compose ... pull`.
2. **Backup**: `docker compose ... run --rm backup` and check the upload.
3. **Migrate**: `docker compose ... run --rm migrate`; stop on a non-zero exit (§9.3).
4. **Worker** first (M3B-60: an old worker voids reservation stays without restoring the hold, so the new worker must be live before the new API): `docker compose ... up -d --no-deps worker`, then wait until `docker inspect` shows it healthy.
5. **API**: `up -d --no-deps api`, wait for healthy.
6. **Web**: `up -d --no-deps web`, wait for healthy.
7. **Smoke test** from the runner: `GET https://api.<domain>/healthz` shows the tag, `GET /readyz` 200, `GET https://<domain>/es-DO` 200, and one anonymous lot read through the BFF.

The `seed` runs only on the first install and when seeded reference data changes (it is idempotent, but the release should not depend on it).

### 10.3 Downtime during a release

- `up -d` replaces a container, so the API and the web are unavailable for a few seconds each. The Caddyfile's `lb_try_duration 10s` on each `reverse_proxy` makes Caddy hold and retries requests while the new container starts, which hides most of the gap.
- SSE streams drop when the API restarts; clients reconnect with backoff and fall back to stale data (NFR-AVAIL-1). Devices retry with the same `event_id`, so a device event during the gap is not lost (NFR-AVAIL-1).
- True zero downtime needs two API containers and a blue/green switch in Caddy. Not needed for the pilot; builder's call (§18).
- Two workers running together for a moment are safe (`SKIP LOCKED`, idempotent keys).

## 11. Observability

### 11.1 Logs

All Go services write `slog` JSON with `request_id` and no PII (architecture §14). Docker keeps them in rotated `json-file` logs (§7.4), readable with `docker compose logs`. For search and a 30-day retention, ship them to a log service (Better Stack, Axiom or Grafana Cloud with Alloy or Vector as a container, builder's call). Caddy access logs go to stdout in JSON; they hold client IPs, so keep them only 30 days (Q10).

### 11.2 Health and readiness

| Service | Liveness | Readiness | Used by |
|---|---|---|---|
| api | `/healthz` (reports the version) | `/readyz`: DB reachable, migrations not behind, listener connected | Docker healthcheck, deploy script, uptime monitor |
| worker | `/healthz` on `:8091` | `/readyz` on `:8091` | Docker healthcheck, deploy script |
| web | — | `/es-DO` returns 200 | Docker healthcheck, uptime monitor |

Docker marks a container unhealthy but does not restart it for that reason. The uptime monitor and the checks in §11.4 catch it.

### 11.3 Uptime checks

An external monitor (Better Stack, UptimeRobot or similar) every 1 minute on `https://api.<domain>/readyz`, `https://<domain>/es-DO`, and the TLS expiry of both names, alerting both developers after 2 failed checks. A heartbeat monitor pinged by the backup job catches a backup that stopped running.

### 11.4 Alerting (G10, RC-3)

A scheduled job every 5 minutes (a small Go command or SQL from the `backup` image on a systemd timer, builder's call), as a read-only role, notifies by email and a chat webhook when:

| Signal | Query or check (sketch) | Why |
|---|---|---|
| Open alerts | `select kind, count(*) from reconciliation_alerts where resolved_at is null group by kind` | `refund_failed`, `reservation_unadmitted` and M4 kinds need a human |
| Stuck fee payments | `select count(*) from payments where kind = 'reservation_fee' and status = 'pending' and created_at < now() - interval '5 minutes'` | The timeout-to-alert rule (G3) |
| Refunds retrying | `select count(*) from refunds where status = 'pending' and attempts >= 5` | Early warning before `max_attempts` |
| Dead email | `select count(*) from outbox_messages where status = 'dead' and created_at > now() - interval '1 day'` | SMTP problems |
| Worker alive | `select max(captured_at) from occupancy_snapshots` older than 15 minutes | The snapshot job runs every 5 minutes |
| Connections | `select count(*) from pg_stat_activity` above 80 | Pool exhaustion |
| Disk | Host filesystem above 80% (`df` in the same job, or the provider's monitoring) | Postgres stops on a full disk |
| Memory and load | Provider monitoring or `node_exporter` | A single host has no headroom to hide a leak |

### 11.5 Error tracking

Proposal: **Sentry** (Go SDK in the API and worker, `@sentry/nextjs` on web, `@sentry/react-native` through its Expo plugin on mobile), with `beforeSend` scrubbing of emails, plates, card fields, tokens and QR values, and no session replay. **Builder's call**: any equivalent works (for example a self-hosted GlitchTip on the staging server, or Better Stack). Adding one makes it a data processor: list it in the privacy policy (G2) and in the store privacy forms (§14).

## 12. Security

### 12.1 Secrets management

- Production secrets live only in `/etc/mypark/production.env` (root, 600) and in the team password manager (for recovery). Nobody copies them into chat, tickets or local files. The env file is excluded from server snapshots only if the provider allows it; otherwise snapshots are treated as secret.
- Only the two developers have SSH access, each with a personal key; the CI deploy key can only run the deploy script.
- GitHub, Expo, Apple, Google, the VPS provider, the SMTP provider, the payment provider and the backup bucket accounts use two-factor authentication, and their recovery codes are in the password manager.

### 12.2 Rotation

| Secret | How | Effect |
|---|---|---|
| `JWT_SIGNING_KEY` | New seed with a new `JWT_KEY_ID`; put the old public key in `JWT_VERIFY_KEYS` as `kid:base64(public key)`; remove it after 15 min (the access token life). No helper derives the public key today: use a short Go snippet with `ed25519.NewKeyFromSeed` (builder's call) | None for users |
| `SECRETBOX_KEY` | New key and id; the old one moves to `SECRETBOX_OLD_KEYS` until device secrets are resealed (the reseal path for real devices is M4) | None |
| `QR_HMAC_KEY` | Only on compromise | Every outstanding QR, including offline copies, stops working until the app re-fetches it |
| `CARD_UID_PEPPER` | Only on compromise | Every employee card must be re-enrolled |
| `AUTH_CODE_PEPPER` | Any time | Outstanding codes (15 min) fail |
| `RATE_LIMIT_PEPPER` | Any time | Rate-limit counts reset |
| Database passwords | `alter role ... password` as superuser, update the env file, `up -d` the affected services | Brief reconnect |
| SMTP, provider and GHCR tokens, SSH keys | In the provider console or `authorized_keys`, then update the env file | None |

Rotate every secret that review or staging ever shared with production (there should be none) and whenever someone leaves the team.

### 12.3 Least privilege

- `mypark_app` (DML only) for API, worker and seed; `mypark_migrator` only in the `migrate` container; `mypark_backup` read-only; the superuser only for setup and role changes.
- Only Caddy publishes ports. Postgres is on an internal network. Containers run as non-root (distroless `nonroot`, `nextjs` user).
- The server pulls images with a read-only GHCR token; it never holds source-code write access.

### 12.4 Rate limiting and client IP

The limiter and the audit log are only correct if the client address is right (§7.3). Verification before go-live, from a machine outside the server:

1. Six failed logins through the web with a spoofed `X-Forwarded-For: 203.0.113.9` → the sixth is `429`; the `audit_log.ip` of the attempts is your real public address, not `203.0.113.9` and not a `172.28.0.x` address.
2. The same directly against `https://api.<domain>/v1/auth/login` with `client_kind` mobile → same result.
3. A second machine on another network is not limited by the first machine's attempts.
4. `curl http://<server-ip>:8080/healthz` from outside times out (no port published besides Caddy).

### 12.5 HTTPS everywhere

Caddy terminates TLS for both names, redirects HTTP, and adds HSTS (§7.5). Internal hops (Caddy → web → API, services → Postgres) stay on Docker networks inside one host.

### 12.6 Dependency, image and host gates

`npm audit --omit=dev --audit-level=high` and `govulncheck` already run in CI and block the release on high or critical findings (`policies.md` §2.6). Pin the base images (`golang:1.27`, `distroless/static-debian12:nonroot`, `node:22-alpine`, `postgres:18`, `caddy:2`) to digests at go-live and update them monthly. `unattended-upgrades` covers OS security patches; Docker Engine upgrades and reboots are planned monthly in a low-traffic window, with a note to facility staff.

### 12.7 Admin access

- The first admin is created once by the seed with a real mailbox (§8.3); further admins only by invitation (FR-AUTH).
- There is no MFA for admins today. ASVS L1 does not require it, but the admin area can refund money after M4: track MFA for admins as a Phase 2 item, and review the `audit_log` of admin actions weekly during the pilot. Optionally restrict `/<locale>/admin` to known addresses in the Caddyfile (builder's call; admins on mobile networks make this awkward).

### 12.8 `policies.md` security checklist

| Control (`policies.md` §2.7) | Production status on this path |
|---|---|
| Passwords, sessions, CSRF | As built; `Secure` cookies through `APP_ENV=production` on web |
| Rate limits | Correct only with the client-IP rules (§7.3, §12.4) |
| CORS | `CORS_ALLOWED_ORIGINS` = the web origin only |
| Input, authorization, device API | As built; real devices get random secrets (G5) |
| Headers | HSTS from Caddy (RC-2); CSP, `X-Content-Type-Options`, `Referrer-Policy` already sent by web |
| Errors | As built (`code` + `request_id` only) |
| PR security checklist and risk review (§2.2) | Required on every PR in this plan, including RC-1 to RC-9 |

## 13. Web

- **Build**: `apps/web/Dockerfile` with the repo root as build context (the app needs `@mypark/contracts` and the root lockfile), producing the Next.js standalone server, built in CI and pushed to GHCR.
- **Runtime config** is read per request on the server (`API_PUBLIC_URL`, `API_INTERNAL_URL`, `WEB_ALLOWED_ORIGINS`), so the same image serves staging and production. Only `NEXT_PUBLIC_*` values are baked in at build, and none is needed in production.
- **Domain**: `https://<domain>` (Q5), with the `es-DO` default locale route, behind Caddy.
- **Caching and CDN**: no CDN. Next.js serves `/_next/static/*` with immutable cache headers, Caddy compresses responses, and browsers cache the hashed assets; pages with session data are dynamic and must not be cached by any shared cache. For one facility this is enough. Do not add a proxying CDN without the client-IP code change (§7.3).
- **Simulator console**: absent in production (§8.4).

## 14. Mobile: EAS builds and store release

> This section is identical in both production deployment designs (Path A: Railway, Path B: VPS). Change it in both or in neither. The only platform input is the production API origin, written here as `https://api.<domain>`.

### 14.1 State today (2026-11-22)

| Item | Value |
|---|---|
| EAS project | `projectId` `c6df1e2b-84df-407f-828e-e5eb3a4a2127`, owner `xyzlz` (`apps/mobile/app.json`) |
| Bundle id / package | `dev.xyzlz.mypark` on both platforms. This is a **review id** |
| App version | `expo.version` `1.0.0`; `eas.json` uses `appVersionSource: remote` and the `production` profile has `autoIncrement: true` |
| Profiles | `development` (dev client, internal) and `preview` (internal, Android APK) both set `EXPO_PUBLIC_API_URL` to the Railway review API. `production` sets **no** `EXPO_PUBLIC_API_URL`, so a production build would fall back to the unreachable default in `src/lib/env.ts` |
| OTA updates | `expo-updates` is **not** a dependency, so there are no channels and no `runtimeVersion` |
| Response parsing | The contracts use `z.strictObject` (`packages/contracts/src/envelope.ts` and the resource schemas). Any field the API adds later would make installed apps reject the response |
| Pay step | Not screenshot-protected (spec §10.2 #44.10); `expo-screen-capture` is not a dependency |

### 14.2 Required changes before the first store build

1. **Non-strict response parsing** (spec §8 M5, gate G11). Switch response schemas from `z.strictObject` to `z.object` (unknown keys stripped) in `packages/contracts`, keep request schemas strict, and keep the drift tests against the generated OpenAPI types. Reason: a store build lives on phones for months, and the API must stay free to add fields.
2. **Production profile** in `apps/mobile/eas.json`: `"production": { "autoIncrement": true, "channel": "production", "env": { "EXPO_PUBLIC_API_URL": "https://api.<domain>" } }`. Add a `staging` profile (internal distribution, `channel: "staging"`, the staging API). Point `preview` at staging once staging exists. Alternative (builder's call): EAS environment variables (`eas env:create --environment production`) with `"environment": "production"` in the profile, which keeps URLs out of the repo. The value is public either way: `EXPO_PUBLIC_*` is inlined into the bundle.
3. **EAS Update**: add `expo-updates` with `npx expo install expo-updates` (this is a fourth dependency beyond the M3C-6 set, record it in spec §10), run `eas update:configure`, and set `"runtimeVersion": { "policy": "fingerprint" }` in `app.json`, so an OTA update only reaches binaries with the same native fingerprint. Channels: `production`, `staging`, `preview`. OTA updates ship JS and asset fixes only; any native change (new native module, permission, SDK upgrade) needs a store build.
4. **Screen-capture protection** on the pay step with `expo-screen-capture` (gate G13), unless card entry moves to a provider-hosted UI (G4).
5. **Production identifiers** (question Q1): set `ios.bundleIdentifier` and `android.package` to the approved production id. A store listing is bound to its id forever, so this happens before the first upload.
6. **Brand assets** (gate G1): replace the icon, adaptive icon layers, splash image and the `TODO(brand)` tokens with the official assets, and re-run the AA contrast check (architecture §13).
7. **Display name**: `MyPark · Banreservas Zona Colonial` is 34 characters. App Store and Google Play titles allow 30 (verify the current limits), and launchers truncate long names. Choose a store title and a short home-screen name (question Q3).

### 14.3 Signing

- **Android**: EAS-managed upload keystore (`eas credentials`), with **Play App Signing** enabled, so Google holds the app signing key and the upload key can be reset if lost. Export a backup of the upload keystore to the team password manager.
- **iOS**: EAS-managed distribution certificate and provisioning profile, created through `eas build` with the Apple account of the team that owns the app (question Q2). Use an App Store Connect API key for `eas submit` in CI.

### 14.4 Google Play

1. **Account**: a Google Play Console developer account (one-time US$25). An **organization** account needs a D-U-N-S number; a new **personal** account must run a closed test with a minimum number of testers for a minimum period before it can publish to production (12 testers for 14 days at the time of writing; verify). Decide which with question Q2.
2. **App setup**: create the app with the production package name, default language es-DO (Spanish, Dominican Republic, if offered; otherwise `es-419`) plus en-US.
3. **Tracks**: internal testing (team) → closed testing (facility staff and pilot drivers) → production with a staged rollout (10% → 50% → 100%).
4. **Data safety form**: collected data is name, email, phone (optional), vehicle plate/make/model/color (other user content), purchase history and payment info (card brand and last four; full card data is processed by the gateway, G4), app interactions only if error tracking is added. Data is encrypted in transit, not sold, not used for advertising. Account deletion is available in the app; Play also requires a **web link for deletion requests**, so publish one (it can be a page that explains the in-app flow plus a support contact).
5. **Target API level**: Play requires a recent `targetSdkVersion` for new apps and updates. Confirm that the Expo SDK 58 default meets the requirement in force on the submission date.
6. **Content rating** questionnaire, **target audience** (adults, not for children), **privacy policy URL** (gate G2), app category Maps & Navigation or Auto & Vehicles.

### 14.5 Apple App Store

1. **Account**: Apple Developer Program (US$99 per year). An organization enrollment needs a D-U-N-S number and legal entity verification (question Q2).
2. **App Store Connect**: create the app with the production bundle id, primary language Spanish (Mexico or Spain; there is no es-DO locale, verify the list) plus English (U.S.).
3. **TestFlight**: internal testers first, then external testers (needs a short beta review) for the pilot group.
4. **Privacy nutrition labels**: contact info (name, email, phone), user content (vehicle data), identifiers (user id), purchases and financial info (payment info), diagnostics only if error tracking is added. Linked to the user, not used for tracking. No App Tracking Transparency prompt is needed because nothing tracks across apps.
5. **Payments review**: the reservation fee pays for a physical parking space used outside the app. App Review guidelines allow payment methods other than in-app purchase for physical goods and services consumed outside the app, so the card form (or the gateway's hosted UI) is allowed. **Verify the current guideline wording before submission** and state it in the review notes.
6. **Review notes**: a demo driver account with a vehicle, an explanation that the lot is a real facility in Santo Domingo, and how to see a reservation QR without visiting the lot. In production the reviewer cannot be given a free reservation unless the product owner approves a reviewer flow (question Q8).
7. **Account deletion** inside the app is required and exists (`DELETE /v1/me`, subject to gate G6).

### 14.6 Store listing (es-DO and en)

- Title, subtitle or short description, full description, keywords (iOS), and release notes in both languages, written from the i18n tone of the app.
- Screenshots per required device size (iPhone 6.9" and 6.5", Android phone; tablets only if tablet support is declared), taken from a staging build with official brand assets.
- Google Play feature graphic (1024 × 500) and a 512 × 512 icon; iOS 1024 × 1024 icon without transparency.
- Support URL and support email (question Q4), marketing URL optional.
- `TODO(brand)`: every listing asset waits for gate G1.

### 14.7 Release flow

| Step | Command or place | Verification |
|---|---|---|
| Build | `eas build --profile production --platform all` from a tagged commit on `main` | Build page shows the tag's commit; the app opens against `https://api.<domain>` (check the request host in the API logs) |
| Submit | `eas submit --profile production --platform android` (internal track) and `--platform ios` (TestFlight) | Build visible in Play Console and App Store Connect |
| Promote | Play: internal → closed → production staged rollout. iOS: TestFlight → App Review → phased release | Crash-free sessions and API error rates stable at each step |
| Hotfix (JS only) | `eas update --channel production --message "<summary>"` | `eas update:list`; the fix is visible after two cold starts on a test phone |
| Roll back an update | `eas update:rollback` (or republish the previous update group) to the `production` channel | Test phone returns to the previous behavior after two cold starts |

A store binary cannot be recalled. A broken binary is fixed by an OTA update (if JS-only) or by a new build with a higher build number, and Play's staged rollout can be halted.

## 15. Go-live checklist

Roles: **PO** product owner, **DevA** backend owner, **DevB** clients owner, **RM** release manager (the developer who did not author the release), **Staff** facility staff.

| # | Step | Owner | Verification |
|---|---|---|---|
| 1 | Confirm Path B (Q9), the account owners (Q2) and the VPS provider; confirm outbound port 587 is allowed on the account | PO, DevA | Provider account with 2FA; a test `openssl s_client -starttls smtp -connect <smtp-host>:587` from a test server succeeds |
| 2 | Close gates G1–G13 (§4), or record a dated exception signed by PO for a can-follow item | PO, DevA, DevB | Each gate's evidence linked in the release issue |
| 3 | Merge RC-1 to RC-9 (§5) | DevA, DevB | PRs merged; CI green on `main`; `docker compose -f deploy/compose/docker-compose.prod.yml config` fails when a required variable is missing |
| 4 | Register the domain or subdomain (Q5); set the CAA record and the SMTP sender records (SPF, DKIM, DMARC `p=none`) | DevA | `dig` shows the records; the provider marks the domain verified |
| 5 | Provision the **staging** server (§7.6); point `staging.<domain>` and `api.staging.<domain>` at it | DevA | SSH key-only; `ufw status` and the provider firewall show only 22, 80, 443 |
| 6 | Write `/etc/mypark/production.env` for staging (staging domains, sandbox gateway, fresh secrets) | DevA | File mode 600; values in the password manager |
| 7 | First start on staging: `up -d` with `--profile staging` (simulator on, `SEED_SIMULATOR_FLEET` true only here) | DevA | `postgres` initialized the roles; `migrate` and `seed` exited 0; `/readyz` 200; Caddy obtained certificates |
| 8 | Create `mypark_backup`; remove the seed admin password from the env file | DevA | `\du` lists the roles; one admin exists |
| 9 | Run the client-IP and port checks (§12.4) | DevA | Audit rows show the real public address; port 8080 closed from outside |
| 10 | Wire `deploy.yml` with the staging SSH key; merge a trivial change and watch the ordered deploy | DevA | Staging deploys in the order backup → migrate → worker → API → web |
| 11 | Rehearse on staging: register (real email arrives), add a vehicle, reserve, pay with the sandbox (success, decline, timeout), QR entry with the simulator, exit, cancel with refund, and a forced refund failure that triggers an alert (G10) | DevB, DevA | Every step passes; the alert notification arrives |
| 12 | Backups: run the backup; enable WAL archiving if chosen; run the **restore drill** (§9.4) | DevA | Restored copy matches counts; RTO and RPO recorded |
| 13 | Register the real devices in staging and drive them on site against staging (G5) | DevA, Staff | Entry → pay → exit and a reservation QR entry pass on hardware |
| 14 | Build the mobile **staging** profile, test on Android and iOS against staging (§14) | DevB | Login, reserve, pay, QR on two physical phones |
| 15 | Provision the **production** server (§7.6) and its env file with production values (live gateway, no simulator profile) | DevA, RM | Second person checks the env file against §8 line by line (values not read aloud) |
| 16 | Point production DNS at the server; first `up -d` with the tag that passed staging | DevA | `curl -I https://<domain>` and `https://api.<domain>/healthz` succeed; HSTS header present; startup logs show `env=production` and the real gateway; no `simulator` or `mailpit` container exists |
| 17 | Create `mypark_backup`, remove the seed admin password, enable the backup timer, WAL archiving and the alert job | DevA | First production dump uploaded; a test alert reaches both developers |
| 18 | Register the real devices in production with fresh secrets; disable their staging registrations | DevA, Staff | Each device's `last_seen_at` updates in production |
| 19 | Production smoke test with a real card and a small fee, then refund it | PO, DevA | Charge and refund visible in the provider dashboard and in `payments`/`refunds`; receipt email arrives |
| 20 | Turn on uptime monitors, the backup heartbeat and error tracking for production; take the first provider snapshot | DevA | Monitors green |
| 21 | Submit the mobile production builds and release to the closed track and TestFlight (§14.7) | DevB | Pilot testers install from the stores |
| 22 | Announce to facility staff with the fallback procedure (paper tickets, manual barrier) and the on-call contacts (Q11) | PO, Staff | Staff briefing done |
| 23 | First 48 hours: check the alert queries, logs, disk and the gate vs app count twice a day | DevA, DevB | Daily note in the release issue |

## 16. Rollback plan

| Situation | Action | Notes |
|---|---|---|
| Migration fails | Nothing to roll back; follow §9.3 | Apps keep the previous release |
| New API or worker unhealthy at deploy | The deploy script stops; run `VERSION=<previous> docker compose ... up -d --no-deps worker api web` in that order | The old containers were replaced, so this is a quick redeploy, not an automatic keep-alive |
| Bad release discovered after deploy | Same: redeploy the previous tag in the order worker → API → web | Safe because migrations are expand-only within a release; a contract step is never in the same release as the code that stops using the column |
| Release with a contract migration is bad | Roll forward with a fix; do not restore the database | Old code cannot run on the contracted schema |
| Payment adapter misbehaves | Stop new charges: set the lot to closed in the admin (M4) or deploy the previous tag; refunds keep running in the worker | Never switch production to `simulated` |
| Data corruption or loss | Restore to a new database from PITR or the latest dump, point the services at it, then reconcile every payment and refund after the restore point against the provider's dashboard before reopening | A restore must never silently drop a charge: list the provider's charges since the restore point and re-create or refund each one |
| Server lost | New VPS from §7.6, restore (§9.4), switch DNS (TTL 300 s during the pilot's first weeks) | Rehearsed yearly in the drill |
| Mobile release bad | OTA rollback for JS (§14.7); halt the Play staged rollout; ask Apple to remove the version from sale if needed | Store binaries cannot be recalled |
| Outage | Facility falls back to paper tickets and manual barrier control (Q11); availability shows stale data (NFR-AVAIL-1) | |

## 17. Cost estimate (per month)

**Estimates, not quotes**, as of 2026-11-22, from typical published prices that were **not fetched** for this document. Verify on the chosen provider's pricing page before deciding.

| Item | Basis | US$/month |
|---|---|---|
| Production VPS | 4 vCPU, 8 GB RAM, 80+ GB SSD (price varies widely by provider) | ~15–50 |
| Provider snapshots or backups | Usually a percentage of the server price | ~3–10 |
| Staging VPS | 2 vCPU, 4 GB RAM | ~8–25 |
| Offsite backups | ~50 GB object storage, plus WAL | ~1–5 |
| SMTP provider | Low volume (codes, receipts, reminders) | 0–15 |
| Error tracking, uptime, logs | Free or entry tiers | 0–30 |
| Domain | Annual fee spread monthly | ~1–2 |
| Apple Developer Program | US$99 per year | ~8.25 |
| Google Play | US$25 once | — |
| EAS | Free tier may suffice for a few builds; a paid plan for faster builds and more updates | 0–19+ |
| Payment provider | Per-transaction fees, provider-dependent (Q6) | variable |
| **Total** | Excluding payment fees and the team's operating time | **~40–160** |

The real extra cost of this path is people time: OS and Docker patching, monitoring the host, and the yearly disaster rehearsal (budget about 2–4 hours a month).

## 18. What is left to the builder

Explicit calls the builder makes and records in this document (or in spec §10) when executing it:

1. VPS provider and region (§7.2), with outbound port 587 confirmed.
2. Staging `APP_ENV`: `production` (recommended, for parity) or `development` (needed only to seed simulated drivers; driver-based scenarios then run in review instead).
3. PITR at go-live or within the first month, and the tool (`wal-g` or `pgBackRest`) (§9.4).
4. Backup bucket provider and encryption tool.
5. Error tracking, log shipping and uptime providers (§11).
6. Alert job form: a new Go command or SQL on a timer (§11.4) and its notification channel.
7. Blue/green for the API, or accept a few seconds of restart per release (§10.3).
8. SSH access model: allow-listed addresses, a VPN, or the provider's console.
9. Whether to restrict the admin area by address in Caddy (§12.7).
10. The HSTS `preload` decision (only after the domain is stable for months).
11. EAS environment variables vs `env` in `eas.json` (§14.2).

## 19. Open questions for the product owner

> This list is identical in both production deployment designs, so the question numbers match. Each has a default that the builder uses if it is not answered before the step that needs it.

| # | Question | Needed by | Default if unanswered |
|---|---|---|---|
| Q1 | **Production app id.** `dev.xyzlz.mypark` is a review id. Keep it, or use an id under a domain the owner controls (for example `do.<owner-domain>.mypark`)? It can never change after the first store upload | First store build | Keep `dev.xyzlz.mypark` only if the `xyzlz` accounts own the store listings; otherwise block the store build |
| Q2 | **Who owns the accounts**: Apple Developer, Google Play, Expo (EAS), the hosting platform, the domain and the payment merchant account? The team, the university or Banreservas? Personal or organization accounts (organization needs a D-U-N-S number)? | Before any account is created | Organization accounts owned by the party that signs G1 |
| Q3 | **Store title and home-screen name.** The display name `MyPark · Banreservas Zona Colonial` is longer than the store title limit | Store listing | `MyPark Zona Colonial` (title) and `MyPark` (home screen), subject to G1 |
| Q4 | **Support contact**: the support email and URL shown in the stores, the privacy policy and the emails, and who answers them | G2 | None: required for store submission |
| Q5 | **Production domain**: a Banreservas subdomain or a domain the team owns? Who controls its DNS? | Environment setup | A team-owned domain; the web at the apex or `app.`, the API at `api.` |
| Q6 | **Payment provider and merchant account**: which provider operates in the Dominican Republic with DOP card payments and refunds, and whose bank account receives the reservation fees? | G3, G4 | None: blocks go-live |
| Q7 | **Account deletion with money in flight** (G6): block deletion while a reservation is active or a refund is queued, or cancel and refund first? | G6 | Block deletion with a clear message until nothing is active or queued |
| Q8 | **Reviewer access**: may App Review and the Play pre-launch report make a real reservation (paid by whom), or is a reviewer flow with a zero fee needed? | Store submission | A dedicated reviewer account and review notes; no free-fee flow |
| Q9 | **Hosting path**: Path A (Railway) or Path B (VPS)? Who pays the monthly bill? | Before §15 step 1 | Still open by request; the builder does not start either path without an answer |
| Q10 | **Data location and backups under Law 172-13**: may personal data be hosted outside the Dominican Republic (both paths host abroad), and how long may backups keep data of deleted accounts? | G2 | Follow counsel; until then daily backups are kept 35 days and monthly backups 12 months |
| Q11 | **Service level and on-call**: the facility runs 24/7. What uptime is expected for the pilot, and who responds to alerts at night and on weekends? | G10 | Best effort; alerts go to both developers; facility staff fall back to the existing paper-ticket flow |
| Q12 | **Staging data**: may staging ever hold real personal data (for example a copy of production to debug)? | Environment setup | No. Staging uses synthetic data only; restore drills use a scratch database that is deleted afterwards |
| Q13 | **Pilot users**: open to the public from day one, or invited drivers first (closed testing track, TestFlight)? | Store rollout | Invited drivers for the first two weeks, then public |
