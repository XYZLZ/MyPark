# MyPark — Project Specification

MyPark (branded "MyPark · Banreservas Zona Colonial") is a real-time parking availability and reservation platform for the 280-space Banreservas parking facility at Calle Arzobispo Meriño No. 386, Zona Colonial, Santo Domingo. Drivers can check live availability before leaving, see rates, hours and location, and reserve a guaranteed spot for a fee. Administrators get live occupancy, reservation management, configurable tariffs and demand analytics. In Phase 1, a simulator stands in for the facility's physical devices (podium, ticket dispenser, barriers, pay station, space sensors, employee cards).

> **How to read this document.** Section 1 explains *what and why*. Sections 2–6 are the *requirements contract*. Sections 7–8 give the *delivery plan*: phases and Phase 1 milestones. Decisions the product owner did not state explicitly are tagged **(our call)** and collected in §10. Companion docs: [`architecture.md`](./architecture.md) and [`policies.md`](./policies.md).

---

## 1. Project definition

### 1.1 Context (current system)

| Aspect | Today |
|---|---|
| Facility | ~280 spaces, open 24/7, used by employees, bank customers and Zona Colonial visitors |
| Entry | A digital podium detects the vehicle, a dispenser issues a paper ticket with a QR code, and employees enter with an access card |
| Occupancy | Tracked internally by the access system; the entry gate is closed when the lot is full |
| Payment | Cash at a pay station: scan the ticket QR, the system computes time-based fees, and the ticket is validated at the exit barrier |
| Gap | **Drivers cannot see availability remotely.** They must drive there to find out |

### 1.2 Problem (from the user survey and staff interview)

- Most respondents have had trouble finding parking in the Zona Colonial, and **90.5%** have arrived to find this lot full.
- Searching takes **5–20+ minutes**. When the lot is full, more than 70% look for another lot or leave the area.
- **95.2%** consider knowing availability in advance useful or very useful. No respondent has ever used an app for this.
- What drivers want to see, in priority order: available spaces count, open/full status, then location, rates and hours.
- Demand peaks on weekends and holidays.

### 1.3 Goals

| # | Goal | Measured by |
|---|---|---|
| G1 | Drivers see accurate, live availability before leaving | Availability shown within 2 s of a gate event (NFR-PERF-1) |
| G2 | Drivers can reserve a guaranteed spot | A confirmed reservation is never denied entry within its window because drive-ups took the spots (FR-RES-6) |
| G3 | Staff get exact, real-time control of free, occupied and reserved capacity | Live admin dashboard; gate vs sensor reconciliation |
| G4 | The data collected identifies demand peaks | Occupancy history and hour × weekday heatmap |
| G5 | Phase 1 is a convincing academic demo built to production standards | All Phase 1 milestones met by **2026-12-18** |

### 1.4 Non-goals (Phase 1)

- Low-level device integration (C/C++, serial, PLC, vendor SDKs). Devices are **simulated** behind the same API that real hardware will use later.
- Real payment processing. The gateway is **simulated** behind a port so a real provider can be plugged in later.
- Cameras, DVR and video streaming (placeholder panel only).
- Online payment of hourly parking fees. Hourly fees are paid at the simulated pay station **(our call)**.
- Multiple lots, dynamic pricing and demand forecasting (later phases). The schema is lot-aware from day one **(our call)**.
- Push notifications (Phase 2). Phase 1 uses email plus in-app messages.
- Cloud deployment. Phase 1 runs on local Docker Compose, kept ready for a VPS.

### 1.5 Anti-goals (failure even if it "works")

- A reserved driver arrives within the window and the lot is full because of drive-ups.
- Two concurrent requests push reservations past the reservable cap.
- The availability shown to the public drifts from the real gate count without anyone noticing.
- Charging a reservation fee twice, or a refund that is lost or duplicated.
- Hardcoded Spanish or English strings, so the second language becomes an afterthought.
- Using the Banreservas brand outside the agreed academic/demo scope, or in production without written authorization (see `policies.md` §1.9).

---

## 2. Actors and roles

| Actor | Kind | Channels | Description |
|---|---|---|---|
| **Driver** | App role `driver` | Web (driver area), mobile app | Registers, manages vehicles, checks availability, reserves, pays the reservation fee, presents the QR code |
| **Admin** | App role `admin` | Web (admin area) | Monitors occupancy, manages reservations, tariffs, policies, devices, employee cards and users; views analytics; runs the simulator console |
| **Attendant** | App role `attendant` | Web (attendant area, phone-first) | Partner staff at one overflow place. Scans a pass, records the car's arrival and exit, and sees that place's counts. Created by an admin invitation and bound to one place, with no access to the admin area |
| **Employee card holder** | Credential, **not** an app role | Physical card (simulated) | A facility employee. Counts toward capacity and parks for free (RD$0). May also hold a driver account |
| **Anonymous visitor** | No account | Web, mobile | Can view availability, rates, hours and location without logging in **(our call)** |
| **Device** | System actor | Device API (HMAC-signed) | Podium, ticket dispenser, entry/exit barriers, pay station and sensor gateway. All simulated in Phase 1 |
| **Worker** | System actor | Internal | Expires no-shows and unpaid holds, takes occupancy snapshots, sends email, processes refunds |

---

## 3. Functional requirements

Requirement IDs are stable; tests and PRs reference them. **Must** means Phase 1 scope.

### 3.1 FR-AUTH — Accounts and authentication

| ID | Requirement |
|---|---|
| FR-AUTH-1 | A driver registers with first name, last name, email, phone (optional) and password. The account starts as `pending_verification` |
| FR-AUTH-2 | The system emails a 6-digit verification code (15-minute expiry, max 5 attempts). Verifying sets the account to `active` **(our call)** |
| FR-AUTH-3 | Login uses email + password. Unverified accounts are asked to verify first |
| FR-AUTH-4 | Sessions: web uses httpOnly cookies via the BFF; mobile uses a short-lived access token plus a rotating refresh token stored in secure storage (see architecture §5) |
| FR-AUTH-5 | Password reset via an emailed code. A reset revokes all sessions |
| FR-AUTH-6 | Logout revokes the current session. "Log out everywhere" revokes all sessions |
| FR-AUTH-7 | Admin accounts are never self-registered. The first admin is created by `cmd/seed`, and later admins by an existing admin **(our call)** |
| FR-AUTH-8 | Repeated failed logins are rate-limited (see policies §2.7) |
| FR-AUTH-9 | A driver can update their profile and preferred language, and delete their account (soft delete + anonymization, policies §1.8) |
| FR-AUTH-10 | Registration requires accepting the current terms and privacy notice. The accepted versions and timestamps are stored on the user. When a new version is published, the user is asked to accept it at next login **(our call)** |

**Scenario — refresh token reuse**
- **Given** a mobile session whose refresh token R1 was already rotated to R2
- **When** a client presents R1 again
- **Then** the whole token family is revoked, the request gets `401 auth.session_revoked`, and an audit entry is written.

### 3.2 FR-VEH — Vehicles

| ID | Requirement |
|---|---|
| FR-VEH-1 | A driver can add, edit and remove vehicles (plate, make, model, color) |
| FR-VEH-2 | Plates are normalized (uppercase, no spaces or dashes) for uniqueness. The display form is kept as entered |
| FR-VEH-3 | A plate can be active on at most one account. A conflict returns `vehicle.plate_taken` **(our call)** |
| FR-VEH-4 | A vehicle with a `pending_payment`, `confirmed` or `checked_in` reservation cannot be removed (M3B-31: a vehicle deleted during the payment window would confirm a reservation on a deleted car) |
| FR-VEH-5 | A driver can have up to 5 vehicles **(our call, configurable)** |

### 3.3 FR-AVAIL — Live availability and lot information

| ID | Requirement |
|---|---|
| FR-AVAIL-1 | Anyone can see the lot's available spaces, status (`open` / `full` / `closed`), last update time, address with a map link, opening hours and current rates |
| FR-AVAIL-2 | Availability is pushed live (SSE). No manual refresh is needed |
| FR-AVAIL-3 | **Public available** = `effective_capacity − occupied − effective_holds` (definitions in §5.2), floored at 0 |
| FR-AVAIL-4 | Status is `full` when public available = 0, and `closed` when an admin closes the lot |
| FR-AVAIL-5 | The server sends a heartbeat every 15 s, and any event or heartbeat counts as fresh. Clients show the last known value with a "stale — last updated hh:mm" indicator when the connection drops or nothing arrives for **45 s**, and reconnect with backoff **(our call)** |
| FR-AVAIL-6 | The availability view also shows how many reservations are upcoming in the next 2 hours, as a count only **(our call)** |

**Scenario — live update**
- **Given** a driver viewing availability with 12 spaces available
- **When** the simulated entry barrier reports a vehicle passing
- **Then** within 2 seconds the driver sees 11 without refreshing.

### 3.4 FR-RES — Reservations (pool-based)

| ID | Requirement |
|---|---|
| FR-RES-1 | A verified driver picks a registered vehicle and a booked arrival time from now (rounded up to the next 5 minutes) up to **7 days** ahead, and sees the flat fee before confirming |
| FR-RES-2 | A reservation holds **a spot from the pool**: pool-based capacity with an assigned space shown to the driver (item 51; the pool-only wording is superseded, items 50 and 51) |
| FR-RES-3 | A driver can have at most **1 active reservation** (`pending_payment` or `confirmed`) |
| FR-RES-4 | Reservable cap: the number of reservations whose hold windows overlap must never exceed `floor(30% × effective_capacity)` (84 of 280 with every space in service). The check is enforced atomically (architecture §7). The cap is recomputed when spaces go out of or back into service. Confirmed reservations are **never** auto-cancelled by a cap change. Any overflow is handled by FR-GATE-2 **(our call)** |
| FR-RES-5 | Creating a reservation sets it to `pending_payment` and starts the fee payment. Unpaid reservations expire after **10 minutes** and release their hold **(our call)** |
| FR-RES-6 | **Guarantee:** while a confirmed reservation's hold is effective, it is subtracted from public availability, and drive-up entry is denied once public available reaches 0 (§5.2) |
| FR-RES-7 | When payment succeeds, the status becomes `confirmed` and the app shows a QR code holding an opaque signed token. The QR is available offline once loaded |
| FR-RES-8 | At the entry barrier, a valid QR inside its window (`arrival − 15 min` to `arrival + 20 min`) opens the barrier, sets the status to `checked_in` and starts a stay |
| FR-RES-9 | A QR presented too early is denied with `reservation.too_early`. The driver can still enter as a drive-up if there is room |
| FR-RES-10 | If not checked in by `arrival + 20 min`, the worker marks it `expired_no_show` and releases the hold. The fee is forfeited |
| FR-RES-11 | A driver can cancel a `confirmed` reservation. **Before** the booked arrival time the fee is fully refunded; at or after it, no refund |
| FR-RES-12 | Drivers see active and past reservations with status, fee, refund status and stay summary |
| FR-RES-13 | For an arrival less than 15 minutes away, the reservation is only allowed if public available ≥ 1 right now **(our call)** |
| FR-RES-14 | Reservations can be made for any time **24/7**, because the lot operates 24/7 **(our call)**. They are not allowed while the lot is `closed` |
| FR-RES-15 | **(M4, M3B-2)** If an admin closes the lot, every confirmed reservation whose hold window overlaps the closure is cancelled by the system (`refund_reason = facility_closed`) with a full refund and an email **(our call)** |
| FR-RES-16 | A driver can change the vehicle on a `confirmed` reservation until the booked arrival time (`PATCH /v1/reservations/{id}`). Fee and window stay the same **(our call)** |
| FR-RES-17 | No-show block: `noshow_block_threshold` (3) no-shows within `noshow_window_days` (30) block new reservations for `noshow_block_days` (7). The values are configurable in policy versions, and blocked attempts return `reservation.blocked_no_shows` with the unblock date **(our call)** |
| FR-RES-18 | The tariff version and policy version in effect at booking are captured on the reservation, and the resulting stay inherits that tariff version **(our call)** |

**Scenario — cap is atomic**
- **Given** 83 reservations whose hold windows overlap 10:00–10:35
- **When** two drivers submit reservations for 10:10 at the same instant
- **Then** exactly one succeeds and the other gets `409 reservation.capacity_reached`.

**Scenario — guarantee against drive-ups**
- **Given** capacity 280, occupied 279, and one confirmed reservation with arrival 10:00 (hold effective from 09:45)
- **When** a drive-up asks for a ticket at 09:50
- **Then** the dispenser denies entry (`gate.lot_full`) and public availability shows 0.
- **And when** the reserved driver presents the QR at 09:55, the barrier opens.

**Scenario — refund rules**
- **Given** a confirmed reservation for 15:00
- **When** the driver cancels at 14:59 → status `cancelled`, a RD$150 refund is issued
- **When** the driver cancels at 15:05 → status `cancelled`, no refund (`refund_reason = none_after_arrival`)
- **When** the driver never shows up → at 15:20 the status becomes `expired_no_show` and the fee is forfeited.

### 3.5 FR-PAY — Payments (simulated gateway)

| ID | Requirement |
|---|---|
| FR-PAY-1 | The reservation fee (RD$150, flat, upfront) is charged through the `PaymentGateway` port. Phase 1 uses the simulated adapter |
| FR-PAY-2 | Every charge and refund carries an idempotency key, so retries never double-charge |
| FR-PAY-3 | The simulated gateway takes test card numbers that decide the outcome (success, decline, timeout) so failure paths can be demoed **(our call)** |
| FR-PAY-4 | A failed charge leaves the reservation `pending_payment`. The driver can retry until it expires |
| FR-PAY-5 | Refunds are processed asynchronously by the worker and retried with backoff until they succeed |
| FR-PAY-6 | Hourly parking fees are paid at the simulated pay station (cash) and recorded as `parking_fee` payments with method `cash` |
| FR-PAY-7 | The reservation fee is **not** credited toward hourly charges |
| FR-PAY-8 | Drivers can see receipts (amount, date, method, status) for their payments |
| FR-PAY-9 | No raw card data is stored. Only the provider reference, last four digits and brand are kept (a simulated token in Phase 1) |

### 3.6 FR-GATE — Entry, exit and pay-station flows

| ID | Requirement |
|---|---|
| FR-GATE-1 | **Drive-up entry:** the podium detects a vehicle, the dispenser asks the API, and the API issues a ticket if public available > 0, otherwise denies with `gate.lot_full` |
| FR-GATE-2 | **Reservation entry:** the QR is validated as in FR-RES-8. It skips the public-availability check because its hold is already netted out, but under the `lot_occupancy` lock it still requires `occupied + pending entries < effective_capacity`, so occupancy never goes above effective capacity. If the lot is physically full, the gate denies with `gate.lot_physically_full`, and the system cancels the reservation (`confirmed → cancelled`, `refund_reason = facility_unavailable`), queues a full refund and opens an incident alert **(our call)** |
| FR-GATE-3 | **Employee entry:** an active employee card opens the barrier if public available > 0. The stay is marked as an employee stay (RD$0) |
| FR-GATE-4 | Occupancy changes **only** when the barrier reports the vehicle passed (`barrier.passed`), not when a credential is accepted. An entry accepted but not passed within 60 s is voided **(our call)** |
| FR-GATE-5 | **Pay station:** scanning a ticket or reservation QR returns the amount due per §5.1. A simulated cash payment marks the stay `paid` and sets `exit_deadline = paid_at + 15 min` |
| FR-GATE-6 | **Exit:** the barrier opens for a stay that is `paid` and within its exit deadline. If the amount due is 0 (exit grace or employee stay), the barrier opens. On the exit `barrier.passed`, one transaction records a zero payment (`amount 0`, method `none`) and moves the stay `active → paid → exited` **(our call)**. Otherwise it denies with `gate.payment_required` |
| FR-GATE-7 | After the exit deadline passes, the extra time since payment is billed using the same tariff rules (minimum one additional-hour unit) **(our call)** |
| FR-GATE-8 | **Lost ticket:** an admin or the pay station can mark a stay as lost and charge the lost-ticket fee (§5.1) |
| FR-GATE-9 | Every device request is authenticated (HMAC), idempotent (event id) and logged in `device_events` |
| FR-GATE-10 | A gate denial returns a reason code that the simulator and admin console display |

### 3.7 FR-SIM — Device simulator

| ID | Requirement |
|---|---|
| FR-SIM-1 | A Go service (`apps/server/cmd/simulator`) acts as the podium, dispenser, entry/exit barriers, pay station, 280 space sensors and employee cards |
| FR-SIM-2 | It uses only public APIs (the device API and the driver API), never the database. The device API is called with per-device HMAC keys, exactly as real hardware would. The driver API is called as 20 seeded simulated drivers (`sim-driver-01@mypark.test` and up) that log in, quote, create, pay and fetch their QR like a real app (M3B-44). The seed refuses them in production |
| FR-SIM-3 | Scenarios: `idle`, `weekday`, `weekend_peak`, `fill_to_full`, `reservation_arrivals`, `no_show`, `sensor_drift` (sensors disagree with gates). Each has a speed factor for how often events fire |
| FR-SIM-4 | Each simulated car has a lifecycle: arrive → (ticket / QR / card) → pass → occupy a random free space (sensor) → dwell (scenario distribution) → pay → exit → free the space |
| FR-SIM-5 | A control HTTP API (internal network only) lets you start/stop scenarios, inject a single car, present a specific reservation QR, present an employee card, mark a ticket lost and toggle a sensor fault |
| FR-SIM-6 | The admin web has a **Simulator console** that calls the control API through the BFF |
| FR-SIM-7 | The simulator is deterministic when given a seed, so demos and tests are reproducible |

### 3.8 FR-ADMIN — Administration

| ID | Requirement |
|---|---|
| FR-ADMIN-1 | **Dashboard** (based on the student mockup): KPI cards for total, available, occupied and active reservations; a per-space lot map (free / occupied / out of service) with a reserved-count badge; recent reservations; an occupancy history chart; system status (API, worker, simulator heartbeat, last event latency); and a cameras panel placeholder marked "Phase 2" |
| FR-ADMIN-2 | **Reservations:** search and filter by status, date or plate; view details and timeline; cancel with a refund override (reason required and audited) |
| FR-ADMIN-3 | **Stays:** list active stays, view details, mark a ticket lost, force-close a stay (reason required and audited) |
| FR-ADMIN-4 | **Tariffs and policies:** edit all values in §5.1 and §5.3. Each save creates a new version with an effective-from time. History is kept, and running stays and reservations keep the version they started with |
| FR-ADMIN-5 | **Lot:** edit name, address, coordinates and hours; open/close the lot; mark spaces out of service (reduces effective capacity) |
| FR-ADMIN-6 | **Devices:** list devices with last-seen time; create a device; rotate its key (the secret is shown once); disable it |
| FR-ADMIN-7 | **Employee cards:** register, revoke and list cards and their stays |
| FR-ADMIN-8 | **Users:** search drivers, view their reservations, suspend or reactivate; invite admins |
| FR-ADMIN-9 | **Reconciliation alerts:** show open discrepancies between the gate count and sensors, and stays that overran thresholds; resolve them with a note |
| FR-ADMIN-10 | **Audit log:** a read-only, filterable list of every admin action and security event |
| FR-ADMIN-11 | The admin dashboard updates live over SSE |

### 3.9 FR-ANALYTICS — Demand analytics

| ID | Requirement |
|---|---|
| FR-ANALYTICS-1 | The worker records an occupancy snapshot every **5 minutes** (occupied, available, effective holds, sensor-occupied) |
| FR-ANALYTICS-2 | Occupancy history chart (day / week / custom range) |
| FR-ANALYTICS-3 | Heatmap of average occupancy % by **hour of day × weekday** |
| FR-ANALYTICS-4 | Peak periods: the top N time slots with the highest average occupancy and the number of times the lot was full |
| FR-ANALYTICS-5 | Reservation metrics: created, confirmed, cancelled (with and without refund), no-show rate, fee revenue |
| FR-ANALYTICS-6 | Revenue summary by kind (reservation fees vs parking fees) and by credential type |
| FR-ANALYTICS-7 | CSV export for every analytics table |
| FR-ANALYTICS-8 | A seed command generates 8 weeks of plausible history so analytics are meaningful on demo day **(our call)** |

### 3.10 FR-I18N — Internationalization

| ID | Requirement |
|---|---|
| FR-I18N-1 | All UI is available in **Spanish (es-DO, default)** and **English (en)** |
| FR-I18N-2 | Language picks: the saved user preference, otherwise the device/browser locale, otherwise es-DO. Users can switch at any time |
| FR-I18N-3 | The API never returns user-facing prose. It returns stable error codes (e.g. `reservation.capacity_reached`) and the clients translate them |
| FR-I18N-4 | Currency is shown as `RD$` with es-DO number formatting. Dates and times are shown in `America/Santo_Domingo` |
| FR-I18N-5 | Emails are rendered in the recipient's preferred language |

### 3.11 FR-NOTIF — Notifications

| ID | Requirement |
|---|---|
| FR-NOTIF-1 | Emails: verification code, password reset, reservation confirmed (with QR), reminder **30 minutes** before arrival, cancellation + refund status, no-show expiry |
| FR-NOTIF-2 | Emails are sent through a transactional outbox (no lost or duplicated sends). In development they go to Mailpit |
| FR-NOTIF-3 | In-app: toasts for live events while the app is open (e.g. "your reservation window is open") |
| FR-NOTIF-4 | Push notifications are Phase 2 (Expo Notifications) |

### 3.12 FR-BRAND — Branding

| ID | Requirement |
|---|---|
| FR-BRAND-1 | Web and mobile use the **Banreservas** name, logo and brand colors (deep blue primary + orange accent, as in the student mockup) |
| FR-BRAND-2 | The product name is **MyPark**, shown as "MyPark · Banreservas Zona Colonial" in headers, the app name, page titles and emails |
| FR-BRAND-3 | Exact colors and logo files come from official brand assets supplied by the team. Until then, design tokens use placeholder values marked `TODO(brand)` and a text wordmark. No colors are sampled from the mockup image as final values |
| FR-BRAND-4 | Brand colors must still meet WCAG 2.2 AA contrast. Accessible shades are derived as tokens when an official color fails |
| FR-BRAND-5 | Brand use is limited to the academic/demo scope (`policies.md` §1.9) |

---

## 4. Non-functional requirements

| ID | Category | Requirement |
|---|---|---|
| NFR-PERF-1 | Freshness | From `barrier.passed` to an updated count on connected clients: p95 < **2 s** |
| NFR-PERF-2 | API latency | Read endpoints p95 < 200 ms, write endpoints p95 < 400 ms on the demo machine |
| NFR-PERF-3 | Scale | One API instance handles ≥ 500 concurrent SSE clients and ≥ 50 device events/s |
| NFR-AVAIL-1 | Resilience | Clients keep working with stale data when the API is unreachable. Device requests are idempotent so the simulator can retry safely |
| NFR-AVAIL-2 | Restart | All state lives in Postgres. Any container can restart without losing data or drifting the count |
| NFR-SEC-1 | Baseline | OWASP ASVS Level 1, details in `policies.md` §2.7 |
| NFR-SEC-2 | Transport | HTTPS everywhere outside local dev (Caddy edge when deployed) |
| NFR-SEC-3 | Data | Passwords hashed with argon2id. Tokens and codes stored only as hashes. Device secrets encrypted at rest |
| NFR-A11Y-1 | Accessibility | Web meets WCAG 2.2 AA. Mobile supports screen readers, dynamic type and 44 pt touch targets |
| NFR-I18N-1 | Language | No hardcoded user-facing strings in code (lint-enforced where possible) |
| NFR-OBS-1 | Observability | Structured JSON logs with request ID; `/healthz` and `/readyz` on every Go service |
| NFR-PORT-1 | Portability | `docker compose up` gives a working system on a clean machine. No cloud-only dependencies |
| NFR-PRIV-1 | Privacy | Collect only the data needed. Follow retention per `policies.md` §1.8 (Ley 172-13) |
| NFR-TEST-1 | Quality | Domain rules (tariffs, availability, reservation cap, state machines) have ≥ 90% branch coverage. CI must pass before merge |

---

## 5. Business rules

All values are **admin-configurable and versioned** (FR-ADMIN-4). The values below are the Phase 1 defaults. Money is stored as integer centavos (DOP).

### 5.1 Tariffs

| Rule | Default | Source |
|---|---|---|
| First hour (or any fraction of it) | **RD$50** | User |
| Each additional hour or fraction | **RD$25** | User-approved placeholder |
| Exit grace: total stay ≤ N minutes is free | **10 min** | User-approved placeholder |
| Post-payment exit window | **15 min** after payment | **(our call)** |
| Daily cap per rolling 24 h block from entry | **RD$400** | User-approved placeholder |
| Lost ticket fee | **RD$500** | User-approved placeholder |
| Reservation fee (flat, upfront, refundable before arrival) | **RD$150** | User-approved placeholder |
| Employee card stays | **RD$0** | User |

**Fee calculation (our call on the exact algorithm):**

```
duration = exit_or_scan_time − entered_at
if duration ≤ exit_grace:                   amount = 0
else:
  full_blocks = floor(duration / 24h)
  remainder   = duration − full_blocks × 24h
  block_fee(r) = (r == 0) ? 0 : min(daily_cap, first_hour + ceil(max(r − 1h, 0) / 1h) × additional_hour)
  amount = full_blocks × daily_cap + block_fee(remainder)
```

- For a reservation stay, `entered_at` is the time of the entry barrier pass, the same as every M2 stay (M3B-25). The credential is accepted (check-in) a few seconds earlier, so the stay is billed up to 60 s later than "the check-in time", in the driver's favour.
- **Lost ticket (our call):** the lost-ticket fee **replaces** the time charge for the first 24 h block. Any further full or partial 24 h blocks (if entry time is known from device events) are charged normally.
- **Tariff version capture (our call):** a reservation captures the tariff version and policy version in effect **at booking**, so its fee, rules and hourly rates are fixed then, and the resulting stay inherits `reservations.tariff_version_id`. Drive-up and employee stays capture the version in effect **at entry**. A later tariff change never affects a running stay or a confirmed reservation.

### 5.2 Availability and the reservation guarantee

| Term | Definition |
|---|---|
| `capacity` | The lot's configured spaces (280) |
| `effective_capacity` | `capacity − spaces marked out_of_service` |
| `occupied` | Vehicles inside, by gate count: `barrier.passed` entries minus exits. **The authoritative count** |
| `hold window` | Half-open `[arrival − early_arrival, arrival + arrival_grace)` = `[arrival − 15 min, arrival + 20 min)`. A QR is accepted when `lower ≤ now < upper`, and the no-show job acts when `now ≥ upper` (M3B-18) |
| `effective_holds` | Confirmed reservations whose hold window contains *now* and that have not yet checked in |
| `public available` | `max(0, effective_capacity − occupied − effective_holds)` |
| `sensor_occupied` | Spaces reported occupied by the sensors. Used for the map and reconciliation only, **never for gating** |

Rules:
1. Drive-up and employee entries are allowed only if `public available > 0`.
2. Reservation entries inside the hold window skip the public-availability check, because their spot is already in `effective_holds`. They are allowed whenever `occupied + pending entries < effective_capacity` (rule 5), re-checked under the `lot_occupancy` row lock, so `occupied` never goes above `effective_capacity` **(our call)**.
3. The reservable cap (§5.3) is `floor(max_reservable_pct × effective_capacity)` at any instant, so at least 70% always stays available to drive-ups. It is recomputed when spaces go out of or back into service. Existing confirmed reservations are never auto-cancelled by a cap change, and any overflow falls under rule 4 **(our call)**.
4. **Accepted limitation:** a hold only subtracts from availability once it becomes effective (15 min before arrival). If the lot is physically full of overstaying vehicles when a hold becomes effective, the reserved driver gets the **first** space that frees up, because drive-ups are denied while `public available = 0`. If the driver presents the QR while the lot is physically full (`occupied + pending entries ≥ effective_capacity`), entry is denied with `gate.lot_physically_full`, and the system **immediately** cancels the reservation (`confirmed → cancelled`, `refund_reason = facility_unavailable`), queues a full refund and opens an incident alert **(our call)**.
5. For entry decisions, accepted-but-not-yet-passed entries (`entry_pending`) count as occupied, so two simultaneous acceptances can't both take the last space. The displayed `occupied` still changes only on `barrier.passed` **(our call)**.
6. Gate vs sensor discrepancy: if `|occupied − sensor_occupied| ≥ 3` for more than 10 minutes, the system raises a reconciliation alert **(our call)**.

### 5.3 Reservation policy

| Rule | Default | Source |
|---|---|---|
| Model | Pool-based, no specific space | User |
| Max reservable at any instant | **30% of effective capacity** (84 with all 280 in service) across overlapping hold windows | User-approved (effective-capacity basis: our call) |
| No-show block | 3 no-shows in 30 days → no new reservations for 7 days | **(our call)** |
| Lot closed after booking | System cancellation, full refund (`facility_closed`) | **(our call)** |
| Vehicle change | Allowed until the booked arrival time | **(our call)** |
| Booking horizon | **7 days** ahead | User-approved |
| Active reservations per driver | **1** | User-approved |
| Arrival grace (no-show cutoff) | **20 min** after booked arrival | User |
| Early arrival window | **15 min** before booked arrival | **(our call)** |
| Payment timeout for `pending_payment` | **10 min** | **(our call)** |
| Cancel before booked arrival | Full refund | User |
| Cancel at/after booked arrival | No refund | User ("before arrival" = before booked arrival time; our call on interpretation) |
| No-show | Fee forfeited | User |
| Facility unable to admit within window | Full refund | **(our call)** |
| Requires registered vehicle | Yes | **(our call)** |
| Employees reserving via the app | Pay the normal fee (the benefit applies to card stays only) | **(our call)** |
| Time slot granularity for cap accounting | 5 min | **(our call)** |
| Timezone for all rules | `America/Santo_Domingo` (UTC−4, no DST) | **(our call)** |

### 5.4 State machines

**Reservation**

```mermaid
stateDiagram-v2
  [*] --> pending_payment: create
  pending_payment --> confirmed: payment succeeded
  pending_payment --> expired_unpaid: payment timeout (10 min), never while a fee payment is pending
  pending_payment --> expired_unpaid: a charge resolves as succeeded after the window - full refund queued (facility_unavailable)
  pending_payment --> cancelled: driver cancels
  confirmed --> checked_in: valid QR at entry within window
  checked_in --> confirmed: the void job voids its stay (no pass within 60 s) - hold restored without a cap check
  confirmed --> checked_in: QR presented again, or a late entry pass, after that void
  confirmed --> cancelled: driver/admin cancels (refund per rules)
  confirmed --> cancelled: system - QR presented while physically full (facility_unavailable, full refund)
  confirmed --> cancelled: system - lot closed (facility_closed, full refund; M4)
  confirmed --> expired_no_show: arrival + 20 min passed
  checked_in --> completed: stay exited
  completed --> [*]
  cancelled --> [*]
  expired_unpaid --> [*]
  expired_no_show --> [*]
```

**Payment** (row in `payments`)

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> succeeded: gateway success
  pending --> failed: gateway decline, or never submitted (failure_code not_submitted)
  pending --> pending: unknown outcome or timeout - stays pending until the worker re-queries by key
  succeeded --> refunded: its refund succeeded
  failed --> [*]
  refunded --> [*]
```

**Refund** (separate row in `refunds`, linked to a succeeded payment) **(our call)**

```mermaid
stateDiagram-v2
  [*] --> pending: cancellation / system refund
  pending --> pending: retry with backoff (attempts++)
  pending --> succeeded: gateway refund ok → payment becomes refunded
  pending --> failed: max attempts reached → admin alert
  succeeded --> [*]
  failed --> [*]
```

**Stay**

```mermaid
stateDiagram-v2
  [*] --> entry_pending: credential accepted
  entry_pending --> active: barrier.passed (entry)
  entry_pending --> voided: not passed within 60 s
  voided --> active: late barrier.passed (entry) - counted, warn log, audited
  voided --> entry_pending: reservation stays only - QR presented again (one stay per reservation, ever)
  active --> paid: pay station payment
  active --> paid: exit barrier.passed with amount 0 (grace/employee) - zero payment, method none, then exited in the same tx
  paid --> active: exit deadline passed (extra time due)
  paid --> exited: barrier.passed (exit)
  active --> exited: admin force-close (audited, M4: the M2 state machine rejects it)
  exited --> [*]
  voided --> [*]
```

---

## 6. Screens (Phase 1)

| Area | Web | Mobile |
|---|---|---|
| Public | Home with live availability, rates, hours, location; login; register; verify; reset | Same as web home; auth flow |
| Driver | Dashboard (availability + active reservation); Reserve flow; My reservations (+ QR); Vehicles; Payments/receipts; Profile & language | Tabs: Inicio · Mis reservas (QR) · Vehículos · Perfil. Reserve is a stack from Inicio; receipts sit under Perfil (M3C-43, I6) |
| Admin | Dashboard (mockup); Lot map; Reservations; Stays; Tariffs & policies; Lot settings; Devices; Employee cards; Users; Analytics; Reconciliation; Audit log; Simulator console | — |

---

## 7. Phases (product roadmap)

| Phase | Name | Scope | Exit |
|---|---|---|---|
| **1** | Academic MVP | Everything in §3 with simulated devices and gateway, a single lot, local Docker Compose | Demo on 2026-12-18 (§8) |
| **2** | Pilot | Real device adapters (podium, barriers, pay station, sensor gateway), a real payment provider, VPS deployment with TLS, push notifications, in-app payment of hourly fees, camera feeds (DVR integration), formal legal/privacy review | Running in the facility with real hardware for 4 weeks |
| **3** | Smart management | Dynamic pricing from demand analytics, occupancy forecasting, multiple lots, loyalty/subscriptions, public API for third-party maps | Business KPIs from the ROI analysis are tracked |

Phase 2 production deployment paths A/B, choice open: Railway (`superpowers/specs/2026-11-22-production-deploy-railway-design.md`) or one VPS (`superpowers/specs/2026-11-22-production-deploy-vps-design.md`).

---

## 8. Phase 1 milestones

Timeline: **2026-11-09 → 2026-12-18** (6 weeks). Each milestone ends with a short demo. Driver features take priority, as the user requested.

| Milestone | Dates | Theme |
|---|---|---|
| M0 | Nov 9 – Nov 13 | Foundations |
| M1 | Nov 16 – Nov 20 | Auth + vehicles |
| M2 | Nov 23 – Nov 27 | Live availability + simulator + gate flows |
| M3 | Nov 30 – Dec 4 | Reservations + payments |
| M4 | Dec 7 – Dec 11 | Admin + analytics + tariff config |
| M5 | Dec 14 – Dec 18 | Hardening + demo |

### Team and parallel tracks

There are two developers, and each reviews the other's PRs (`policies.md` §2.2). Work runs in **two parallel tracks** **(our call)**:

| Track | Owner | Covers |
|---|---|---|
| **A — Backend + simulator** | Developer A | `apps/server` (API, worker, simulator, migrations), `api/openapi.yaml`, compose |
| **B — Web + mobile** | Developer B | `apps/web`, `apps/mobile`, design tokens, i18n messages |

**Contract-first handoff:** at the start of each milestone, Track A publishes the milestone's endpoints and error codes in `apps/server/api/openapi.yaml`. They are regenerated into `packages/contracts` and merged before implementation starts. Track B builds against those types (MSW mocks from the OpenAPI fixtures) while Track A implements, and the two tracks integrate by mid-week. Contract changes after the handoff need a PR that both developers approve.

| Milestone | Track A | Track B |
|---|---|---|
| M0 | Go scaffold, migrations baseline, compose, CI (Go) | Web + mobile scaffold, tokens, i18n, CI (JS), contracts pipeline |
| M1 | Auth, vehicles, outbox/email, audit, rate limits | Auth screens + BFF sessions (web), secure storage (mobile), vehicles UI |
| M2 | Device API, gate flows, occupancy, SSE, simulator + control API | Live availability (web/mobile), lot info, basic Simulator console |
| M3 | Reservations, cap, payment port, refunds, worker jobs | Reserve flow, payment UI, QR display, My reservations |
| M4 | Admin endpoints, analytics queries, tariff versions, reconciliation, history seed | Admin dashboard, analytics charts, settings screens |
| M5 | Security review, perf checks, scenario tests | Accessibility pass, Playwright e2e, EAS preview build, demo script |

### M0 — Foundations (ready-to-start detail)

**Scope**
0. Repository `github.com/XYZLZ/MyPark` with branch protection on `main` (required CI checks + 1 approval, no direct pushes). Go module path `github.com/XYZLZ/MyPark/apps/server`. A PR template with the security checklist (`policies.md` §2.2).
1. Monorepo scaffold per architecture §3: root `package.json` with npm workspaces (`apps/web`, `apps/mobile`, `packages/contracts`), `.gitignore`, `.editorconfig`, root `README.md`. No `.env` files are committed or required: compose uses inline `${VAR:-dev-default}` dev-only defaults.
2. `apps/server`: Go 1.27 module; `cmd/api`, `cmd/worker`, `cmd/migrate`, `cmd/simulator`, `cmd/seed` stubs; `internal/config` (env parsing with validation); slog JSON logger; request-ID middleware; `/healthz` + `/readyz` (DB ping); response/error envelope package.
3. Database: goose migration baseline (extensions `citext`, `btree_gist`; `lots` + `spaces` tables; roles `mypark_migrator` / `mypark_app` are created by the postgres init script `deploy/compose/postgres/init/01-roles.sh`, not by a migration), sqlc config, seed of the lot and 280 spaces.
4. `deploy/compose/docker-compose.yml`: `postgres:18`, `mailpit`, `api`, `worker`, `simulator`, `web` (mobile runs on the host with Expo). Healthchecks and named volumes.
5. `apps/web`: Next.js 16 + Tailwind 4 + TypeScript; route groups `(public)`, `(driver)`, `(admin)`; next-intl with `es-DO`/`en` message files; design tokens; vitest set up; a page showing API health.
6. `apps/mobile`: Expo SDK 58 + expo-router + Uniwind; `src/` layout per architecture §13; i18next + expo-localization; design tokens in `global.css` `@theme` (Banreservas brand placeholders, see FR-BRAND); an HTTP client pointing at the API; a screen showing API health.
7. `packages/contracts`: error code catalog + OpenAPI-generated TS types (pipeline only, generated from `apps/server/api/openapi.yaml`).
8. CI (`.github/workflows/ci-server.yml` job `server`; `.github/workflows/ci-js.yml` jobs `contracts`, `web`, `mobile`): Go vet/test/lint (golangci-lint), sqlc diff check, migrations up on an ephemeral Postgres, web lint/typecheck/test/build, mobile lint/typecheck/test, `npm ls react` single-version check, `npx expo install --check`.

**Exit criteria**
- [ ] `docker compose up` on a clean machine brings everything up healthy, and `GET /readyz` returns 200.
- [ ] Web and mobile both show "API: healthy" in es-DO and en.
- [ ] CI is green on `main`. A failing test blocks merge.
- [ ] Branch protection on `main` is active: required CI checks, 1 approval, no direct pushes (verified by a rejected direct push).
- [ ] The Go module builds as `github.com/XYZLZ/MyPark/apps/server`.
- [ ] Brand tokens exist with placeholder values marked `TODO(brand)`, and the header shows "MyPark · Banreservas Zona Colonial".
- [ ] `docs/` reflects any decisions changed during scaffolding.

**Demo:** clone → `docker compose up` → web at `localhost:3000`, mobile in Expo Go/dev client, Mailpit UI at `localhost:8025`.

### M1 — Auth + vehicles

**Scope:** FR-AUTH-1…10 (including terms/privacy acceptance), FR-VEH-1…5, the BFF session layer on web, secure token storage on mobile, the email outbox + Mailpit, the audit log table, rate limiting, and the first admin seed.
**Exit criteria** (backend verified on branch `feat/m1-backend`; items marked *needs Track B* are not complete until the web and mobile clients land)
- [ ] Register → verification email in Mailpit → verify → login on web **and** mobile. Backend verified: `TestM1BackendAcceptance` covers both `client_kind` values and Mailpit, and a compose smoke run confirmed it. *Needs Track B* for the web and mobile screens. Demo run on 2026-11-13: every step in `docs/m1-demo-script.md` passed at the API and web BFF level; the on-screen, on-device and screen-reader checks are still pending.
- [x] Refresh rotation + reuse detection covered by integration tests (`TestRefresh_ReuseRevokesFamily`, `TestRefresh_ConcurrentSameToken`, `TestRefresh_ReuseRevocationSurvivesErrorResponse`).
- [ ] Vehicle CRUD with plate uniqueness. All errors shown in both languages. Backend verified: vehicle integration tests, and every returned code is in `errcodes` and the generated contract. *Needs Track B* for the translated messages and the vehicles UI. Demo run on 2026-11-13: every step in `docs/m1-demo-script.md` passed at the API and web BFF level; the on-screen, on-device and screen-reader checks are still pending.
- [x] An admin can log into the admin area. A driver cannot (403). Backend verified: `TestAuthzMatrix` and the acceptance test (seeded admin 200, driver 403 `auth.forbidden`). *Needs Track B* for the admin area itself. Demo run on 2026-11-13: every step in `docs/m1-demo-script.md` passed at the API and web BFF level; the on-screen, on-device and screen-reader checks are still pending.
**Demo:** create an account on mobile, add a car, log in on web with the same account.

### M2 — Live availability + simulator + gate flows

**Scope:** FR-AVAIL-1…6, FR-GATE-1…10, FR-SIM-1…7, the device registry with HMAC keys, `device_events`, the occupancy counter, the SSE stream (LISTEN/NOTIFY fan-out), the per-space sensor map, the pay-station fee calculation (§5.1), and a basic Simulator console.
**Exit criteria** (backend verified on branch `feat/m2-backend` by `TestM2BackendAcceptance` and the tests named below; items marked *needs Track B* are not complete until the web and mobile clients and the Simulator console land)
- [ ] The `weekday` scenario runs and availability on web and mobile updates in < 2 s. Backend verified: the acceptance subtest runs `weekday` (seed 42, one virtual hour) over the production handler and an SSE client holds the availability event whose `version` equals `lot_occupancy.version`; `TestAvailability_PassToSSELatency` measures pass → SSE over 50 clients (p95 < 2 s); `TestScenario_WeekdayInvariants` and `TestScenario_Deterministic` cover the run. *Needs Track B* for the web and mobile screens and the console that starts the scenario.
  - 2026-11-16 (Track B state): the four frame-to-screen tests are in the repo (web `LotLive.test.tsx` and `useLiveLot.test.tsx`; mobile `LotLive.test.tsx` and `useLiveLot.test.tsx`) and pass in `npm test`. Left unticked because (1) `TestAvailability_PassToSSELatency` was not re-run in the docs slice (it needs the test Postgres on port 55432), and (2) demo steps 2 to 5 of `docs/m2-demo-script.md` have not been run on both clients. Tick it after both are done.
- [x] `fill_to_full` reaches 0 and the dispenser denies with `gate.lot_full`. Proven by the acceptance subtest and `TestScenario_FillToFull` (availability 0, next ticket request `deny gate.lot_full`, occupancy invariant holds).
- [x] The tariff calculator passes a table-driven test suite (grace, cap, multi-day, lost ticket). Proven by the pure suite in `internal/features/tariffs` and, through the device API on the fake clock, by the acceptance subtest (+10 min → 0, +15 h 0 m 1 s → 40000, +75 h → 130000, lost at +26 h → 57500 centavos).
- [x] A replayed device event (same id) is a no-op. A bad signature returns 401. Proven by the acceptance subtest (same `receipt_no`, `Idempotent-Replayed: true`, one payment row, occupancy unchanged; a flipped signature is 401 `device.unauthenticated` and stores nothing) and `TestDeviceEvents_ReplayReturnsStoredResponse`.
**Demo:** start `weekday` from the console and watch the count and lot map move live; pay and exit a car. The console, web and mobile maps are built, and the script is `docs/m2-demo-script.md`. The demo has not been run yet: after the run, replace this sentence with "Demo run on <date>: every step in `docs/m2-demo-script.md` passed on web, phone and console".

### M3 — Reservations + payments

**Scope:** FR-RES-1…18 except FR-RES-15 (the lot-closed refund moved to M4, M3B-2; including vehicle change, no-show block and version capture), FR-PAY-1…9, the refunds table and worker, the cap accounting (slot loads), QR tokens, the worker jobs (unpaid expiry, no-show expiry, refunds, reminders), and reservation emails.
**Exit criteria**
Backend criteria are ticked with their evidence (`TestM3BackendAcceptance` in `apps/server/cmd/api` runs each one and names the fuller test). The UI criteria belong to the M3 clients track.
- [x] A concurrency test: 200 parallel reservation attempts never exceed the cap (`TestReservations_CapConcurrent200`, `TestReservations_CapAtomicPair`).
- [x] Guarantee scenario (§3.4) passes end-to-end with the simulator (`TestScenario_Guarantee`, `TestGateQR_Guarantee`).
- [x] Cancel before arrival → refund `refunded`; cancel after → no refund; no-show → `expired_no_show` (`TestCancel_*`, `TestRefunds_SuccessFlow`, `TestNoShow_*`).
- [x] Simulated decline (`402`) and timeout (`202`) paths work (`TestPay_DeclineThenRetry`, `TestPay_TimeoutCardReturns202`, `TestReconcile_ConfirmsTimeoutCard`). Visible in the UI: clients done (pay tests on web and mobile); demo pending, tick after `docs/m3-demo-script.md` runs.
- [x] A QR presented while physically full → `gate.lot_physically_full`, the reservation is cancelled and the refund succeeds (`TestGateQR_PhysicallyFull`).
- [x] After 3 no-shows in 30 days, a new reservation is rejected with `reservation.blocked_no_shows` (`TestNoShow_BlocksAfterThreshold`).
- [ ] ~~Closing the lot refunds overlapping reservations~~ moved to M4 with the admin lot endpoints (M3B-2). M3 keeps the schema hooks (`facility_closed` refund reason).
**Demo:** reserve on mobile → pay → show QR → the simulator presents it → the barrier opens → the stay is billed hourly at exit.
Clients (web, mobile, console): done on `feat/m3-clients`; demo pending (`docs/m3-demo-script.md`, written, not yet run).

### M4 — Admin + analytics + tariff config

**Scope:** FR-ADMIN-1…11, FR-ANALYTICS-1…8, versioned tariffs/policies, employee cards, reconciliation alerts, CSV export, the 8-week history seed.
**Exit criteria**
- [ ] The dashboard matches the mockup layout with live data (cameras = placeholder).
- [x] Changing the tariff creates a new version. Running stays keep their old version (test: `TestScenario_TariffChangeKeepsRunningStays`, `apps/server/cmd/api/tariff_version_scenario_test.go:21`).
- [x] The heatmap and peak periods render from seeded history (tests: `TestAdminAnalytics_SeededHistory`, `apps/server/cmd/api/admin_analytics_test.go:340`, and the web test `renders the heatmap and peaks from the seeded fixture`, `apps/web/src/features/admin/reports/reports.test.tsx:133`). The demo in `docs/m4-demo-script.md` still confirms it visually.
- [x] The `sensor_drift` scenario raises a reconciliation alert (test: `TestScenario_SensorDriftOpensOneAlert`, `apps/server/cmd/api/scenario_monitoring_test.go:181`). A late-charge alert is settled by refund (test: `TestScenario_LateChargeSettledByRefund`, `apps/server/cmd/api/scenario_monitoring_test.go:192`). The demo in `docs/m4-demo-script.md` still confirms both visually.
**Demo:** a staff walkthrough of "today" (live ops) and "tomorrow" (analytics, pricing levers).

Slices 1 (Ops), 2 (Config), 3 (Analytics) and 4 (Monitoring) built. Slices 1 to 3 are merged to local `main` (not pushed: slice 1 `e7e87e2..2aa9af1`, slice 2 `a58df1b`, slice 3 `b39db45`), and slice 4 is on `feat/m4-monitoring`, not merged. Slice 1 was on `feat/m4-ops` (the live dashboard, reservations, stays, lot settings with closures, space service controls), slice 2 on `feat/m4-config` (versioned tariffs and policies, devices, employee cards, drivers and admins, and the account deletion block) and slice 3 on `feat/m4-analytics` (the 8-week history seed, five analytics reads with audited CSV twins, and the Reportes page). The tariff box and the heatmap box above are ticked from tests. The dashboard box is ticked only after the demo in `docs/m4-demo-script.md` runs (written, not yet run). Slice 4 (Monitoring, on `feat/m4-monitoring`) adds the alerts list, detail and resolve, the admin refund, the audit log, and the Alertas and Auditoría pages. The sensor-drift box above is ticked from tests, and the design §11 late-charge criterion is covered by `TestScenario_LateChargeSettledByRefund`. Decisions: §10.2 items 45, 46, 47 and 48.

### M5 — Hardening + demo

**Scope:** accessibility pass (WCAG 2.2 AA audit on web, screen-reader pass on mobile), security review against ASVS L1, Playwright e2e for the critical driver flows, performance check (NFR-PERF-1/3), error/empty/loading states, a demo script with seeded data, an EAS preview build (Android APK), a VPS-readiness checklist (Caddy config drafted, not deployed). Switch zod response parsing to non-strict before the first store build.
**Exit criteria**
- [ ] All Phase 1 FRs are traced to at least one passing test or a demo-script step.
- [ ] No open critical/high findings.
- [ ] The demo script runs start to finish twice without manual DB edits.
**Demo:** the final presentation (2026-12-18).

---

## 9. Glossary

| Term | Meaning |
|---|---|
| Lot | A parking facility (Phase 1: one) |
| Space | A physical parking spot with a sensor |
| Stay | One vehicle's visit from entry to exit |
| Hold | A pooled spot reserved for a confirmed reservation during its hold window |
| Assigned space | The specific space the system holds for a confirmed reservation and shows to the driver; it can change (an occupied or unavailable space is replaced) and is empty while the reservation waits for one |
| Reserved space | A free space that a confirmed reservation holds in a window containing now; the map draws it apart from free |
| Hold window | Half-open `[arrival − 15 min, arrival + 20 min)` |
| Effective hold | A hold whose window contains now and that hasn't checked in |
| Public available | Spaces shown as available to drive-ups (§5.2) |
| Drive-up | A driver entering without a reservation (paper ticket) |
| Credential | What opens the entry barrier: ticket, reservation QR or employee card |
| Device | A podium, dispenser, barrier, pay station or sensor gateway (simulated in Phase 1) |
| Reconciliation alert | A flagged mismatch between the gate count and sensors, or an anomalous stay |
| Tariff/policy version | An immutable snapshot of configurable rules with an effective-from time |

---

## 10. Decision register

### 10.1 Decided by the product owner

Simulator instead of hardware (no C/C++); pool-based reservations; 20-min arrival grace; flat upfront reservation fee, refundable if cancelled before arrival, forfeited on no-show; simulated gateway designed for a real swap; web for admin + drivers, mobile for drivers; plain Postgres with Go owning auth and real time; ~6-week deadline with the full driver experience + admin; ES + EN; **two developers who review each other's PRs**; repository `github.com/XYZLZ/MyPark` with protected `main` (required CI + 1 approval, no direct pushes); **Banreservas branding** (name, logo, brand colors; product name "MyPark", shown as "MyPark · Banreservas Zona Colonial"); employees count toward capacity and pay nothing; first hour RD$50; placeholder tariffs approved and configurable; 30% / 7 days / 1 active; local Compose now, VPS-ready later; npm (not pnpm); Go, Next.js + Tailwind, Expo + Uniwind (latest); Go 1.27; server config through accessors + `go-playground/validator/v10`; `expo/fetch` as the mobile HTTP transport; no `.env` files in the repo (owner permission constraint).

### 10.2 Our calls (review these)

1. Email verification by 6-digit code; admins created only by seed or invite.
2. Anonymous visitors can see availability without an account.
3. A plate is active on at most one account; max 5 vehicles per driver.
4. Hourly fees are paid at the simulated pay station only (online payment in Phase 2).
5. Post-payment exit window 15 min; extra time is billed afterwards.
6. Exact fee algorithm with rolling 24 h blocks (§5.1).
7. The lost-ticket fee replaces the first 24 h time charge.
8. Early arrival window 15 min; payment timeout 10 min; slot granularity 5 min.
9. "Before arrival" means before the booked arrival time.
10. Same-time reservations (< 15 min away) need current availability ≥ 1.
11. A reserved driver may enter while `occupied + pending entries < effective_capacity` (re-checked under lock). If they present the QR while the lot is physically full: `gate.lot_physically_full`, immediate system cancellation (`facility_unavailable`), full refund, incident alert.
12. A sensor/gate discrepancy of ≥ 3 for 10 min raises an alert. Sensors never gate.
13. An entry not passed within 60 s is voided.
14. Employees who reserve through the app pay the normal fee.
15. Single lot in Phase 1 with a lot-aware schema.
16. Cameras are a placeholder only. Push notifications in Phase 2. 8-week analytics seed.
17. Language split: project docs in English, UI bilingual es-DO/en.
18. Test card numbers drive simulated gateway outcomes.
19. Reminder email 30 min before arrival.
20. Zero-due exit (grace/employee): on exit `barrier.passed`, one transaction records a zero payment (method `none`) and moves the stay `active → paid → exited`.
21. The tariff and policy versions are captured at booking for reservations, and the stay inherits the tariff version. Drive-up and employee stays capture the version at entry.
22. Refunds live in a separate `refunds` table (`pending/succeeded/failed`, attempts, reason). The payment moves `succeeded → refunded` when its refund succeeds.
23. Terms/privacy acceptance stored as version + timestamp on users (FR-AUTH-10, M1).
24. Lot closed after booking → system cancellation with a full refund (`facility_closed`) (FR-RES-15, M3).
25. Reservable cap = `floor(pct × effective_capacity)`, recomputed on space status changes. Confirmed reservations are never auto-cancelled by a cap change.
26. The vehicle on a confirmed reservation can be changed until the booked arrival time (FR-RES-16, M3).
27. No-show block: 3 in 30 days → blocked 7 days, configurable on policy versions (FR-RES-17, M3).
28. Data retention periods per `policies.md` §1.8.
29. Availability freshness: 15 s heartbeats. "Stale" after a dropped connection or 45 s without any event or heartbeat.
30. Pending (accepted, not yet passed) entries count as occupied for gate decisions (§5.2 rule 5).
31. Reservations are available 24/7 (FR-RES-14).
32. Two parallel tracks (A backend+simulator, B web+mobile) with contract-first OpenAPI handoffs (§8).
33. Sensitive PRs get a security checklist + automated risk review instead of a second human review (`policies.md` §2.2).
34. Architecture-level calls (Postgres 18, BFF cookies, SSE + LISTEN/NOTIFY, slot-load cap, OpenAPI contract, stdlib router, TanStack Query, next-intl/i18next) are listed in `architecture.md` §1 and §17.
35. TypeScript 6.0.3 in every JS workspace, pinned by Expo SDK 58.
36. M1 backend calls OC-1 to OC-39 are accepted as listed in the M1 backend design (`docs/superpowers/specs/2026-11-07-m1-backend-auth-vehicles-design.md` §2.2), including the "Changes during implementation" table at its top.
37. Gaps resolved while building M1: a second logout (this device) with a revoked session returns 401 and clients treat it as success, while a 401 on logout-all is unconfirmed on both clients (web answers 502 `session.logout_unconfirmed`, mobile shows `logout_all_failed`); refresh for a suspended or pending user returns 401 without a write, and a deleted user's session is revoked with `account_deleted`; `DELETE /v1/me` is limited to 5 per 15 min per user (fails closed); the seed admin takes `SEED_ADMIN_FIRST_NAME` and `SEED_ADMIN_LAST_NAME`; vehicle CRUD is not audited in M1.
38. M1 client calls CC-1 to CC-27 are accepted as listed in the M1 clients design (`docs/superpowers/specs/2026-11-08-m1-clients-auth-vehicles-design.md` §2.2).
39. M2 backend calls M2C-13 to M2C-56 are accepted as listed in the M2 backend design (`docs/superpowers/specs/2026-11-13-m2-backend-availability-gates-simulator-design.md` §2.2), including the "Changes during implementation" and "Post-handoff contract changes (approved)" sections at its end.
40. Gaps resolved while building M2: (1) the scenario and acceptance tests live in `cmd/api`, not `cmd/simulator`, because `newHandler` is unexported in `package main` (the simulator's own parity test stays in `cmd/simulator`); (2) the signing code shared by the API and the simulator is its own package, `internal/devicesig`, pinned by a golden vector; (3) business timestamps are written as the `@now` query parameter taken from `clock.Clock`, never `now()` (only `created_at` and `received_at` defaults use `now()`); (4) the slice that adds `stays` depends on the tariff slice, because `stays.tariff_version_id` references `tariff_versions`; (5) a card UID is the uppercase hex of the first 7 bytes of `HMAC-SHA256(secret, "mypark/card-uid/v1/" + code)`, and ticket codes and card UIDs are normalized before hashing; (6) `amount_cents` on `paystation.cash_paid` must be at least 1 and equal the amount the server computes, with no separate ceiling (a long stay can legitimately owe a large amount); (7) `X-Timestamp` must be exactly `YYYY-MM-DDTHH:MM:SSZ`, and fractions or offsets are `401 device.unauthenticated`; (8) an OpenAPI operation published before it is served carries `x-mypark-pending: <slice>`, and none remain at the end of M2 (`TestOpenAPI_NoPendingOperations`); (9) admin force-close of a stay (spec §5.4, `active → exited`) is M4: the M2 state machine rejects it, and a lost card with an open stay blocks its employee until then; (10) a card revoked while its car is inside may still exit through its open stay (audited `gate.revoked_card_exit`), but cannot enter; (11) pending entries (ticket issued, barrier not yet passed) count as occupied for gate decisions only, so REST and SSE availability can show a space the gate already treats as taken for up to 60 s.
41. M2 client calls M2B-7 to M2B-52 are accepted as listed in the M2 clients design (`docs/superpowers/specs/2026-11-15-m2-clients-availability-console-design.md` §2), including the visual-direction decisions M2B-46 to M2B-52. FR-AVAIL-6 (upcoming reservations in 2 h) stays hidden until M3 (design §15). Plan decisions and preflight rulings accepted while building:
    1. Mobile Inicio is `(tabs)/home/{_layout,index,map}.tsx` plus `(auth)/map.tsx`, because the design's `(tabs)/index.tsx` and `(tabs)/map.tsx` collide with `app/index.tsx` and `(auth)/map.tsx` (PF9).
    2. Admins see Inicio, Administración, Simulador and Cerrar sesión in the web sidebar, not Mi Vehículo and Perfil, because `requireDriver` redirects admins to `/admin` (PF7). On `(public)` pages a signed-in admin's cookie hint selects the driver variant, so the driver links appear there and redirect.
    3. `@mypark/contracts/fixtures` points at `src/fixtures/index.ts`, which re-exports `m1` and `m2`.
    4. Stat figures, space counts, announcement throttling and the Query keys are shared pure rules in `packages/contracts` (`m2/live.ts`).
    5. A console request with no access cookie gets 401 `auth.unauthenticated`; with only a refresh cookie it gets 503 `internal.unexpected`, as in the M1 BFF.
    6. There is no draining fixture: draining is client memory (M2B-45) and status reports `running: true` while it lasts.
    7. Held cars clear when the status goes from running to not running, not "on a new run" as M2B-32 says (PF10), because a Start that takes over an implicit idle session keeps its cars (M2B-44).
    8. Navigation keys extend existing namespaces: web `common.nav.*` and mobile `nav.*`, not the design's `nav` and `tabs` (PF8).
    9. Known limits: the console event log cannot detect a simulator restart between two successful polls; the mobile Button focus outline relies on Uniwind `outline` support (device check pending); on mobile, a late spaces REST response can briefly overwrite a newer stream frame because the spaces payload carries no version (availability is guarded; the next frame corrects it).

42. M3 backend decisions M3B-5 to M3B-59 (our calls) are accepted as listed in the M3 backend design (`docs/superpowers/specs/2026-11-16-m3-backend-reservations-payments-design.md` §2.2), with §19 and §20 folded into this spec and `docs/architecture.md`. M3B-1 to M3B-4, M3B-44 and M3B-60 are decisions of the user, not our calls: scope, closure moved to M4, pay semantics, delivery, simulated drivers (FR-SIM-2 reworded) and the stranded check-in (`checked_in → confirmed`). Plan decisions and gaps resolved while building:
    1. Import cycle: `payments` calls back into `reservations` through `payments.OutcomeApplier` and `payments.RefundNotifier`, defined in `payments` and implemented by `*reservations.Service`.
    2. `gate.Reservations` gains `RestoreAfterVoid` and `LateEntryPass`. Reopening and finding a reservation stay are gate repository methods, because stays belong to `gate`.
    3. `email.Message` gains inline attachments (`multipart/related`) for the QR image.
    4. The payment and refund `public_id` is generated in Go (`uuid.NewV7`), so the gateway key `rsv-fee:<public_id>` exists at insert.
    5. Each task adds its own sqlc queries instead of S2 adding them all.
    6. Card numbers are accepted with spaces or hyphens; the server strips them before validation, and anything else non-numeric is `422`.
    7. S1 ships OpenAPI types and fixtures typed with `satisfies`; the clients track adds the m3 zod schemas.
    8. The worker pool stays at 8 connections (`cmd/worker` already had it), with a test.
    9. The email port is `notifications.Notifier`, not `Enqueuer`.
    10. The same-key concurrency test asserts one charge, one row and `202` replays of the in-flight attempt, not "all answers equal".
    11. `max_active_per_user` and `slot_min` stay fixed at 1 and 5 in Phase 1 (M3B-48), because the active-reservation index and the slot rows hard-code them. The reservation service refuses a policy version with other values, or with window minutes that are not multiples of 5, and the M4 admin form must validate the same. A zero reservation fee is refused too (M3B-49).
    12. `VoidUnpassedEntries` stays batch-only and excludes reservation stays; the per-row path is `gate.ReservationVoider`, run in the same worker tick.
43. Accepted limits of the M3 backend (none moves money wrongly; each has a follow-up in `CLAUDE.md`):
    1. **No-show block race.** Create reads the no-show block unlocked (users are last in the lock order), so one create can slip past a block that committed a moment earlier.
    2. **Pay key fingerprint.** The `Idempotency-Key` fingerprint excludes the full card number (M3B-7). Reusing a key with another card that shares brand, last four and expiry replays the stored outcome instead of `409`. No money moves.
    3. **Late charge after a re-pay.** If the driver paid again with a new key, a late success of the first charge is not refunded automatically, because the live-fee index allows one live fee per reservation. It raises a `refund_failed` alert with `details.reason` `duplicate_charge`, `orphan_charge` or `gateway_inconsistent`, and the M4 admin refund settles it.
    4. **Coverage.** NFR-TEST-1 is measured as at least 90% statement coverage, because Go has no branch coverage (M3B-52).
    5. **Simulated drivers** are refused in production whatever the secret: `SEED_SIMULATOR_DRIVERS` must be `false` there.

44. M3 client calls M3C-7 to M3C-40 and M3C-44 to M3C-47 are accepted as listed in the M3 clients design (`docs/superpowers/specs/2026-11-20-m3-clients-reservations-payments-design.md` §2.2). M3C-1 to M3C-6 and M3C-41 to M3C-43 are decisions of the user. Plan decisions and rulings accepted while building:
    1. **Shared pay flow.** `packages/contracts/src/m3/pay-flow.ts` holds the step-2 reducer and the Idempotency-Key rule (M3C-7), so both clients run identical transitions. `PayFlow` has seven keys: `key`, `phase`, `dirty`, `retryAfterMs`, `rateLimitMinutes`, `failureCode` and `notice`. It never holds card fields. Callers send `no_answer` only for `client.*` transport errors or an HTTP `502`; any unlisted `failed` code returns to `ready`; the next attempt gets a new key. "Fields changed" compares the card values with the last attempt's snapshot, kept in component memory only.
    2. **Web-only dev copy keys** are `qrDev.copy` and `qrDev.copied`, so the shared `qr` namespace keeps parity. Console keys are `simulator.*`, nav keys `common.nav.*` (web) and `nav.*` (mobile).
    3. **Web lot id.** Server pages call `listLots()` and `readPublicApiOrigin()` and pass `lotId` and `origin` as props. `lot.not_found` runs `router.refresh()` once.
    4. **Mobile `saved-qr.tsx`** is a root screen outside the auth guards. `readForColdStart` shows only the records of the user who owns the stored refresh token (the owner id is stored with the token); a missing owner shows nothing.
    5. **A reservation absent from a successful active list is terminal.** `savedQr.sync` deletes any saved record missing from it, only after a successful fetch. A `checked_in` record expires like a `confirmed` one, 24 h after the window end.
    6. **BFF validation errors** use rule names from `VALIDATION_RULES` (`oneof`, `numeric`, `cursor`, `idempotency_key`); a repeated parameter fails the same way. `PAY_TIMEOUT_MS` is 15 s in the BFF and on mobile, and the browser waits 20 s.
    7. **Formatting.** `formatClock` is the design's `formatTime`; `formatDate` is new. `formatClockAt` carries the Spanish article ("a la 1:00", "a las 2:30"), so the five es-DO keys that end in a time hold no hardcoded "las".
    8. **Contract changes after the S1 handoff** (both developers approve): `CONSOLE_SCENARIOS` gains `reservation_arrivals` and `no_show`; `injectCarSchema` gains the `reservation_qr` credential and an optional `qr` token (request body only); the M3 schemas, rules and pay flow are exported from `@mypark/contracts`; the fixtures fix `payment_timeout_min = 10`, the receipt number `MP-00000123` and a pending latest payment in the `202` fixture (I1 to I3).
    9. **Dependencies.** Three new packages on mobile (`react-native-qrcode-svg`, `react-native-svg`, `expo-brightness`, M3C-6) plus `qrcode` 1.5.4 and `@types/qrcode` on both clients, pinned to the major the QR library uses; a golden test asserts the fixture token's matrix (37 modules) on both; real tokens encode to 41 and both clients size the drawing from the matrix. The CVC field uses `secureTextEntry`.
    10. **Accepted limits of the M3 clients.**
        - No web layout test enforces 360 px and 200 % zoom (device checklist).
        - The pay step is not screenshot-protected, so app-switcher thumbnails can show the card number. Phase 2 item for the real gateway (`expo-screen-capture` would be a fourth new package).
        - Card digits stay in memory while a pay request is unanswered, across a tab switch.
        - Failed payment attempts in receipts show no failure reason.
        - The proactive save and the QR block can each call `/qr` once per reservation per session. The focus refetch of the active list waits for the 60 s global stale time.
        - Web home shows no reservation card when the lot snapshot fails (mobile still shows it).
        - Two active-list hooks on web home double the edge invalidations (at most one extra request). An admin with a session hint sends one 403 per page load (M3C-46).
        - An old refresh token with no owner restores the session but shows no cold-start QR once.
        - 20 moderate `minimatch` advisories remain, below the high audit gate (the only fix is a major downgrade). Revisit in M5.
    11. **Plural forms (merged 2026-12-02).** The shared copy rule "availability.upcoming is one key with no plural forms" (M3 clients plan, ruling C4) is replaced: `availability.upcoming` uses `_one`/`_other` keys on both apps (web picks the form with `Intl.PluralRules`; mobile fills any missing `_many`, `_few`, `_two` and `_zero` from `_other` at init, since es-DO has a `many` category at 1e6). The pooled-hold copy from the same branch (`feat/pooled-hold-visibility`: the held count under the map and "estaciona en cualquier espacio libre") was not merged, because slice 2 (item 51) assigns the driver a space.
45. M4 slice 1 (Ops). Decisions M4-6 to M4-39 are accepted as listed in the M4 design (`docs/superpowers/specs/2026-11-24-m4-admin-analytics-tariffs-design.md` §2.2). Slice 1 builds the ones for ops, closures and the admin stream. The rest (users, tariffs, analytics, the alerts page, the account deletion block M4-39) arrive in later slices. Plan decisions and rulings accepted while building (plan `docs/superpowers/plans/2026-11-24-m4-ops-admin-foundation.md`):
    1. P1: pending operations carry `x-mypark-pending: m4-ops`, and the pending-slice regex in `cmd/api/openapi_test.go` widens to accept the M4 slice names.
    2. P2: `Create` locks the lot row `FOR SHARE` and scheduling a closure locks it `FOR NO KEY UPDATE`, so a closure and a booking serialize. The lock order gains `lots` at its head.
    3. P3: `reservation_changed` and `alert_changed` are sent by database triggers (migration 00012), so every write path, present and future, notifies inside its own transaction.
    4. P4: force-close uses `gate.CanForceClose` (active or paid stays) and its own query. It never touches `paid_at`, inserts no zero payment and clears `exit_authorized_at`. `entry_pending`, `exited` and `voided` answer `409 stay.not_closable`.
    5. P5: the admin lost-ticket action rotates the code as the device does and returns the new `ticket_code` once. The web shows it in a once-only dialog and never keeps it in the query cache or the URL.
    6. P6: a lot status flip, or a space going in or out of service, bumps the occupancy version (delta 0) and then notifies, because the stream drops a push that is not newer.
    7. P7: `opening_hours` keeps `always_open` and gains an optional `weekly`, present only when `always_open` is false. The public `lotSchema` is extended additively, so the installed review APK must be rebuilt before an admin first saves a weekly schedule (U1).
    8. P8: new error codes and the validation rule `after` need `errors.*` and `validation.*` keys in both web and mobile locales (`check:i18n` parity).
    9. P9: the codes `stay.not_found`, `stay.not_ticket`, `lot.closure_not_found` and `lot.closure_not_upcoming`, and the validation rule `after`, are added to the design's list.
    10. P10: admin endpoints act on the pilot lot (the lot with the lowest id, `admin.PilotLot`). No `lot_id` parameter exists in slice 1.
    11. P11: the header bell is a non-link count (`role="status"`) until slice 4 adds the alerts page. **Reversed by N13 (item 48):** in slice 4 the bell is a link to `/admin/alerts`. Navigation lists only finished sections: Inicio, Reservas, Estadías, Simulador, Parqueo, Espacios and sign out.
    12. P12: web layout at 360 px and 1280 px is covered by vitest class assertions and the demo checklist. `check:layout` scans `apps/mobile/src` only.
    13. P13: a queued refund's `refunds.reason` equals the reservation's `refund_reason` (M4-37), with new constants `facility_closed` and `admin_override`. This supersedes M4-15.
    14. P14: a closure cancels a `pending_payment` reservation even with a charge in flight. A later success is an expected path in `Apply`: for a reservation cancelled with `refund_reason` null, or `facility_closed` by `system`, it queues a `facility_closed` refund and logs at info.
    15. P15: the admin stream ends 15 minutes after connect (`jwt.AccessTTL`). The client reconnects silently and the web proxy refreshes the cookie on that request.
    16. P16: the snapshot job ticks every 30 s and inserts `captured_at = now.Truncate(5 min)` with `on conflict do nothing`, giving one row per wall-aligned bucket across replicas.
    17. P17: the admin cancel email and the closure email reuse `reservation_cancelled` with a `cancelled_by` datum. Web and mobile reservation detail show "Cancelada por el parqueo" when it is `admin` or `system`.
    18. P18: admin confirmations use native `<dialog>` (`ReasonDialog`, `OnceSecretDialog`). CC-22 (no custom modals) stays binding for driver screens only.
    19. P19: admin stream caps are keyed by user (`ratelimit.AdminStreamUser`, 10 per minute, and `ops.UserStreamCaps` with 3 per user and `ADMIN_SSE_MAX_STREAMS` in total), because every admin reaches Go through the BFF and shares one IP.
    20. Account deletion does not scrub audit reasons (M4-35). Audit retention wins, and the `ReasonDialog` tells staff not to include personal data. A reason can still hold personal data if staff ignore the hint.
    21. Rulings made during the build, in effect:
        - When a voided reservation stay is restored, `RestoreAfterVoid` cancels the reservation (`system`, `facility_closed`, full refund, email) instead of confirming it if its hold window overlaps a non-cancelled closure. Otherwise the fee would be forfeited as a no-show.
        - The closure dialog warns that overlapping reservations will be cancelled and refunded, without a count, because there is no preview endpoint. The count appears in the toast afterwards. M4-38 is met by the warning.
        - The stays list filters `from` and `to` are RFC 3339 date-times (both inclusive, on `accepted_at`), as the contract says. The web sends the lot-local day bounds as date-times.
        - The admin cancel audit entry records the effective refund outcome in `after.refund`.
        - The map on Espacios is display-only, and the table buttons are the controls. The plan's "map with selection" is not built.
        - Over-budget task commits (Tasks 8, 9, 14, 16, 22 and 23, from about 500 to 1,350 lines, mostly tests) were accepted as size exceptions, because the slice ships as one branch PR and tests stay with code.
    22. Contract changes made after the S1 handoff that both developers must approve (U3): the error codes `stay.not_found`, `stay.not_ticket`, `lot.closure_not_found` and `lot.closure_not_upcoming`; the validation rule `after`; the rewritten description of the admin cancel endpoint to follow M4-37; the corrected closure error examples; and the admin stream event name `reservations` (the design called it `reservation_changed`). The admin stream events are `availability`, `spaces`, `alerts`, `reservations`, `system` and `heartbeat`. The public `lotSchema` also gains `opening_hours.weekly` (P7).
    23. Carried to slice 4 (alerts):
        - Resolving a `sensor_drift` alert must clear `reconciliation_state.drift_since` before it updates the alert row (lock order, deadlock risk).
        - A `stay_overrun` alert reopens while the stay is still over, so staff must force-close the stay first.
        - Alert `details` is a string map.
    24. Known limits (the per-task review notes list the small ones): a reservation event can be lost while the database listener reconnects, so the web refetches the dashboard on every stream connect; the Espacios map shows a skeleton until the stream sends `spaces`; the web stays filter hardcodes the `-04:00` offset; the admin cancel and closure email templates are checked at the outbox payload, not rendered; `TestReconcile_RaceWithPayTx2` is an intermittent timing flake that predates this slice.
46. M4 slice 2 (Config). Decisions M4-6 to M4-39 stay as accepted in item 45. Slice 2 builds tariff and policy versions, devices, employee cards, driver and admin management, and the account deletion block (M4-39). Plan: `docs/superpowers/plans/2026-11-25-m4-config-tariffs-devices-users.md`. How to read this item: sub-items 1 and 2 hold the decisions, 3 the contract additions, 4 the open points, 5 the known limits, 6 the carry-overs.
    1. Plan decisions in effect (C1 to C22):
        - C1: pending operations carry `x-mypark-pending: m4-config`, and the temporary skip in `TestOpenAPI_NoPendingOperations` is removed at the end of the slice.
        - C2: the version in force is the most recently **saved** one (`id desc`) whose `effective_from <= @at`, so a later save supersedes a scheduled one. The list reports `state`: `current`, `scheduled`, `superseded` or `past`. The past never changes.
        - C3: `effective_from` is optional. Omitted means exactly now, and a value is cut to the minute. A value up to 60 s old becomes now. Older is `422 tariff.effective_from_invalid` (`past`), more than 30 days ahead is `too_far`, and a clash is `taken`. Tariffs and policies share this one code.
        - C4: field errors are `validation.failed` with two new rules, `multiple_of` and `gte_field`. The design's `policy.invalid` is not added.
        - C5: `tariffs.CheckPolicy` and `tariffs.CheckTariff` are the single validator, and the reservation service wraps them (M4-18).
        - C6: form bounds are constants in `tariffs/validate.go`, for example money 0 to RD$100 000, a reservation fee of at least RD$1, and a booking horizon of 1 to 30 days.
        - C7: migration 00013 swaps the `auth_sessions.revoked_reason` check to add `account_suspended`. No table is added.
        - C8: a fleet device (the simulator's) cannot be rotated (`409 device.fleet_managed`) because its key is derived (ADR-15). It can be disabled.
        - C9: a device secret is 32 random bytes from `crypto/rand`, sealed at rest and shown once as 43 unpadded base64url characters. It never reaches a log, an audit row or the query cache.
        - C10 and C11: new device and card codes. A card UID hash is unique across lots and forever, so `card.uid_taken` also answers for a revoked card. Disabling a device or revoking a card twice is a 200 with no audit row. A UID is 8 to 20 hex characters once `: -` and spaces are dropped.
        - C12: suspend accepts only an active driver and reactivate only a suspended one. Anything else is `409 user.not_suspendable`, so reactivating can never skip email verification.
        - C13: suspending cancels the driver's live reservation. A confirmed one gets `cancelled_by admin`, `admin_override` and a full refund with the cancel email. A pending one is cancelled with no charge. A `checked_in` one is left alone because the car is inside. Every session is revoked as `account_suspended`.
        - C14: suspend re-reads the live reservation after locking the user and retries once if a create slipped in. `Create` locks the driver's row `FOR SHARE`, so a racing create answers `403 auth.account_suspended` (or `401` when deleted).
        - C15: the lock order gains the driver's `users` row in `Create` (architecture §7).
        - C16: `DELETE /v1/me` locks the user, runs one blocker query and answers `409 account.deletion_blocked` with `details.reasons` in the fixed order `active_reservation`, `pending_payment`, `pending_refund`. A `failed` refund does not block. This closes the M3 product decision on account deletion.
        - C17: `GET` and `POST /v1/admin/admins` keep their M1 contract (no `reason`), and the invite gets an admin write rate limit.
        - C18 and C19: the drivers list searches by email, names and public id prefix. `role` defaults to `driver`, `deleted` is listed only on request, and a search audits `admin.searched`. The detail audits `user.viewed` and shows the profile, the vehicles and the 20 newest reservations.
        - C20: a card's stays reuse the stays list with a `card_id` filter and are not audited.
        - C21: navigation adds Usuarios (Conductores, Administradores, Tarjetas) and, under Configuración, Tarifas, Políticas and Dispositivos.
        - C22: audit actions are `tariff.version_created`, `policy.version_created`, `device.created`, `device.key_rotated`, `device.disabled`, `card.registered`, `card.revoked`, `user.suspended`, `user.reactivated` and `user.viewed`. They never hold a secret, a UID or its hash, a holder name, an email or a plate.
    2. Rulings made while building, in effect:
        - Searches over users and cards audit `entity_type` `user` or `employee_card` with `after {query_hash, filter: "q"}`, the shape slice 1 uses (F15).
        - Suspend and reactivate share one internal detail read, so a mutation writes exactly one audit row (F17).
        - `GetActiveCardByHash` takes `FOR SHARE`. Results are unchanged (M2C-21), and an entry now waits for a concurrent revoke instead of racing it.
        - Re-seeding does not bring back a disabled fleet device, because `SeedFleet` never resets `status`. Only a recreated database does (F19).
        - The client search guard keeps a pasted card UID (8 to 20 hex characters) out of the URL, the query key and the request.
        - The device secret stays in the mutation cache only until the dialog closes (`gcTime 0` and a reset, F13).
        - Task 4 (about 1 320 lines, half of them tests) was accepted as a size exception.
        - Test scope: each task ran only its own tests and those of the code it changed. The full suites ran once after the backend tasks and once after the client tasks.
    3. Contract additions beyond design §6.4, for approval: the codes `device.name_taken`, `device.revoked`, `device.fleet_managed`, `card.not_found`, `user.not_found` and `account.deletion_blocked`; the validation rules `multiple_of` and `gte_field`; the single `tariff.effective_from_invalid`; and the dropped `policy.invalid`. Each new code has `errors.*` keys in both locales (`check:i18n`).
    4. Open points and approvals:
        - The user approved these additions (U2) on 2026-11-26. **The second developer's approval is pending.** It does not block the next slice.
        - U1: C2 changes which version applies (newest saved, not latest `effective_from`). It is the only way "superseded" works under the unique index. History is unchanged.
        - U3 to U9 are accepted as written in the plan: the C6 bounds; a disabled device stays disabled until the database is recreated; a revoked card's UID cannot be registered again; a `failed` refund does not block deletion; the invite has no reason; a suspend with a charge in flight answers `409 payment.in_progress`; and migration 00013 despite the design's "no migrations" (deploy order stays worker before API).
        - **Open for the user:** the card search guard also blocks searching an employee code made only of digits, 8 to 20 characters long (for example an 11-digit national id), because it looks like a UID. Decide whether to relax the guard, search codes on a separate field, or accept it.
    5. Known limits:
        - U6a (accepted 2026-11-26): a late charge can queue a `pending` refund on an already-deleted account. A fee times out (`failed/not_submitted`) and the reservation becomes `expired_unpaid`, so no blocker remains and the driver deletes the account. An in-flight charge then lands, and `lateCharge` (`reservations/apply.go`) marks the payment `succeeded` and queues the refund. The `duplicate_charge`, `orphan_charge` and `gateway_inconsistent` alerts do the same. The refund still goes to the card, M3 already skips the emails of a deleted owner, and staff settle the alerts in slice 4. There is no fourth deletion reason, so the contract enum stays at three.
        - `TestReconcile_RaceWithPayTx2` (`apps/server/cmd/api/pay_pending_test.go:161`) failed once in the backend run and passed on rerun. It is an M3 test that predates this slice, and slice 2 never touched the files it covers. The likely cause is that it asserts one reconcile run while `Apply` can commit before the batch reads the pending payment. Follow-up for slice 4 or M5.
        - `TestCardAndPayRequest_NeverEncodePANOrCVC` (`apps/server/internal/features/payments/card_test.go:267`) is a pre-existing M3 flake: the slog JSON timestamp nanoseconds can contain the CVC literal "987". The Task 19 full run found it. Not fixed.
        - The invariant "a new row never qualifies before its own `created_at`" is enforced only in Go (`tariffs.NormalizeEffectiveFrom`). The seed inserts take any `effective_from`. Follow-up: a DB guard.
        - The `card.registered` audit `after` holds `employee_code`, which may be a national id. Open for the user.
        - A direct API card search with a UID-shaped `q` writes an unkeyed 48-bit query hash to the audit log. Follow-up for M5: refuse a UID-shaped `q` server-side.
        - The user search `q` (often an email) is kept in the URL and the query key, as in slice 1's reservations. Follow-up for M5.
        - A disabled device cannot be re-enabled, and a revoked card cannot be re-issued (U4, U5).
        - Suspension leaves a `checked_in` reservation alone, and a charge in flight blocks it for up to `payment_timeout_min`.
        - The shared validator is stricter than before: a stored tariff that passed the old create check but breaks the new bounds would be a logged 500 on create. The seeded defaults are valid.
    6. Slice-2 carry-overs (small, not blocking; the per-task review notes hold the detail):
        - Forms: no in-flight guard on the device create and rotate confirms (a double click can issue two secrets, a fix-wave candidate); the tariff form rounds more than two decimals silently; the prefill falls back to the first (scheduled) row past 50 versions; `effective_from` goes out with a `-04:00` offset.
        - Dialogs: `OnceSecretDialog` closes on Escape without a confirm and its `aria-describedby` misses the secret (both pre-existing); the card form keeps pasted text in the box and moves no focus on `email_taken`; the card registration lacks the 429 lock that `useApiForm` has.
        - Mobile delete screen: no focus move after the 409 (web parity), no re-announce on a language change, the Android live region is unverified on a device, and the `TextLink` contrast on the danger tint needs a check.
        - Backend: `admin.searched` is written per page, not per search (users and cards, as in slice 1); `holder_name` and `employee_code` accept control characters; a failed insert drops the pg code and constraint from the error; the other-lot card stays 404 case and disabling a fleet device have no test; the `DeviceFilter` cursor is a string, not a typed cursor.
        - OpenAPI and tests: the bound blocks are copied three times in the YAML, and the bounds-parity test should cover each copy; `multiple_of` re-parses its tag on every call; some tests decode a body with `t.Fatal` inside a goroutine.

47. M4 slice 3 (Analytics). Decisions M4-6 to M4-39 stay as accepted in item 45. Slice 3 builds the deterministic history seed, the five analytics reads with their audited CSV twins, and the Reportes page. Plan: `docs/superpowers/plans/2026-11-26-m4-analytics-reports-csv.md`. How to read this item: sub-item 1 holds the plan decisions, 2 the user decisions and rulings, 3 the contract additions, 4 the performance measurement, 5 the known limits, 6 the carry-overs.
    1. Plan decisions in effect (A1 to A24):
        - A1: pending operations carry `x-mypark-pending: m4-analytics`, and the temporary skip in `TestOpenAPI_NoPendingOperations` is removed at the end of the slice.
        - A2: `from` and `to` are optional, inclusive lot-local dates on all five endpoints. The default is the last 56 days ending today. A malformed date is `422 validation.failed` (`pattern`). A range with `from` after `to`, over 366 days or ending after today is `422 analytics.range_invalid` with `details.reason` `order`, `too_long` or `future`.
        - A3: the resolution follows the day count: 1 to 2 days is `5m`, 3 to 31 is `1h`, 32 to 366 is `1d`, cut in the lot time zone.
        - A4: `occupancy_pct` is the average of occupied over effective capacity, to one decimal. A snapshot with zero capacity is skipped from the average but counts in `samples`. A bucket with no snapshot is absent, and the chart breaks the line there.
        - A5: the heatmap always has 168 cells (weekday 1 to 7, hour 0 to 23). Peaks come from the same cells, sorted by percent descending, then weekday and hour, and `n` is 1 to 20 (default 5).
        - A6: "times full" counts runs of snapshots with `available = 0` that are exactly 5 minutes apart. A missing bucket ends a run.
        - A7: the reservation card is a cohort by `created_at`. `no_show_rate` is `expired_no_show / (completed + expired_no_show)`, or `null` when that is 0. A cancelled reservation counts "con reembolso" when any refund row exists on its fee.
        - A8: gross revenue counts payments in `succeeded` or `refunded` by `succeeded_at`, and refunds count by `refunds.succeeded_at`, so a refunded fee is never taken from a gross that no longer holds it.
        - A9: revenue has three fixed lines (reservation fee, ticket stays, reservation stays) and a total. Employee-card stays have no line.
        - A10: a CSV has the UTF-8 BOM, CRLF line ends and typed cells. Only text cells starting with `= + - @`, TAB or CR get a leading `'`. A number is never prefixed. Money is `RD$1,500.00` and a negative is `RD$-15.00`. Times carry the lot offset.
        - A11: five CSV tables with English snake_case headers (`occupancy`, `heatmap`, `peaks`, `reservations`, `revenue`). "Times full" and the reservation totals are on screen only (changed by item 54: D6 adds `times_full` to the peaks CSV; D8 and D9 change the reservations and revenue headers).
        - A12: a CSV download reads and audits in one transaction (`analytics.exported`, `entity_type` `analytics`, `entity_id` the table name, `after {table, from, to, rows}`). A view is not audited. Every analytics query runs under the 2 s statement timeout.
        - A13: one rate limit, `analytics_read_user` (30 per minute, keyed by user), shared by the ten routes.
        - A14: `TestEveryRouteReturnsEnvelope` exempts the `*.csv` routes. Errors stay JSON envelopes.
        - A15: the admin BFF passes a CSV through as bytes, so the BOM survives, and copies `Content-Disposition`. The driver BFF is untouched.
        - A16: the download button saves a blob only when the answer is `text/csv`. Any other answer is read as an error and shown inline.
        - A17: the seed skips when `history+001@example.invalid` exists or any payment is keyed `hist:`. Otherwise it ends at the earlier of today's midnight and the day of the first live snapshot, so a seeded day never overlaps a live one.
        - A18: the seed never inserts a tariff or policy version. It references the versions in force at seed time.
        - A19: 40 synthetic drivers (`history+001..040@example.invalid`, plates `HST-NNN`) with a null password hash, so they cannot log in.
        - A20: a fixed shape (PCG seed `20261126`): a weekday peak near 90% from 10:00 to 14:00, weekends near 40%, one full spell per week, 15 reservations per weekday and 4 per weekend day. Every seeded row is terminal.
        - A21: `SEED_HISTORY_WEEKS` is off at 0 or unset, accepts 1 to 12, refuses production, and runs in its own transaction after the base seed.
        - A22: indexes only on evidence (see sub-item 4).
        - A23: Reportes is a leaf between Usuarios and Configuración.
        - A24: presets are `today`, `7d`, `8w` (default) and `custom`. Queries use `staleTime` 5 minutes and no refetch on focus. One error shows inline per section.
    2. User decisions and rulings, in effect:
        - U1 to U7 were approved by the user on 2026-11-26. **U7 is approved by both developers**: the second developer approved the contract additions the same day.
        - U1 (heatmap scale): five bins with `color-mix` of navy at 12, 30, 48, **70** and 84 percent. The plan said 66 for the fourth bin ("bin 3" counting from 0), but neither text color reached 4.5:1 there. At 70 percent white text reaches 4.88:1. The ratios measured in Chrome are: bin 1 ink 12.50, bin 2 ink 8.61, bin 3 ink 5.68, bin 4 white 4.88, bin 5 white 7.20. No new token.
        - U2: the revenue card is cash basis ("Cobrado en el período"). The reservation card's fee revenue is a cohort ("De las reservas creadas en el período"). A range can show a negative net.
        - U3: no reports mockup. The layout follows design §9.4.
        - U4: the 30 per minute limit stays. A page load costs 5 of the 30.
        - U5: run the seed once with `8` on the Railway review deployment. Not done yet.
        - U6: the §8 box is ticked from tests (`TestAdminAnalytics_SeededHistory` and the web test `renders the heatmap and peaks from the seeded fixture`). The demo still confirms it visually.
        - Four deviations from the design, each keeping its intent:
            - M4-26 against A17: the seed uses a marker and ends before the first live snapshot, so "idempotent" holds by construction.
            - §5.2 against A8: the candidate index predicate would be `status in ('succeeded','refunded')`. No index was added (sub-item 4).
            - M4-25 against A10: TAB and CR join the four formula characters (OWASP).
            - M4-23 against A2: the 8-week default applies on all five endpoints.
        - Revenue counts only payments with `amount_cents > 0`. Free exits and employee cards are not in it (F13).
        - Task 6 fixes: `times_full` skips snapshots with zero effective capacity, and an occupancy ratio is clamped to 100%.
        - The history marker is any payment keyed `hist:`, so it survives driver erasure (Task 5 fix).
    3. Contract additions beyond design §6.4 (U7, approved by both developers): the code `analytics.range_invalid` with `details.reason` `order`, `too_long` or `future`; the `n` bounds 1 to 20; the 56-day default on all five endpoints; and the CSV column sets of A11. Each new code has `errors.*` keys in both locales.
    4. Performance (A22, R2 under 500 ms). Measured on the 8-week seed (16,128 snapshots, 72,282 stays, 664 reservations, 72,858 payments, 66 refunds) with `EXPLAIN (ANALYZE, BUFFERS)`, median of 5 runs, over the default range and over 366 days:

        | Query | Default (ms) | 366 days (ms) |
        |---|---|---|
        | Occupancy 1h | 9.44 | 9.56 |
        | Occupancy 5m | 15.10 | 15.30 |
        | Occupancy 1d | 8.90 | 8.96 |
        | Heatmap | 11.41 | 11.58 |
        | Zero-available instants | 0.75 | 0.76 |
        | Reservation cohort by day | 3.01 | 3.11 |
        | Revenue gross | 30.84 | 31.29 |
        | Revenue refunds | 0.71 | 0.72 |

        - Outcome: **no migration 00014**. The seq-scan clause of A22 fired literally (revenue gross scans `payments` and `reservations`, and the cohort scans `reservations`). With both candidate indexes the plans did not change, because the range holds the whole table. At a 7-day range the planner does use them (gross 12.65 ms). Every median is at most 31 ms against the 500 ms budget, and an index would only add write cost on `payments`. The two candidates stay ready if a larger table needs them.
        - The revenue lot filter `coalesce(stays.lot_id, reservations.lot_id) = @lot_id` is applied after the joins. It does not block the index on `payments`, and it costs nothing with one lot.
    5. Known limits:
        - Seeded rows reference a tariff or policy version whose `effective_from` is later than they are (A18). No read path re-prices exited stays.
        - An outage during a full spell may count it twice (A6). The endpoint description says so.
        - Seeding queues one `reservation_changed` NOTIFY per seeded reservation at commit, and a connected admin stream receives it.
        - The 40 synthetic drivers show in Usuarios (`q=history` finds them), and live data after the seed date follows the seeded weeks.
        - The heatmap below 640 px scrolls inside its panel (minimum 560 px wide). The table view is the accessible form. A real-device check is pending.
        - CI: `cmd/api` took about 601 s under `-race` locally, over the 10-minute default once. Task 15 adds `-timeout 20m`.
        - A CI-mode full Go run needs `TEST_SMTP_ADDR` and `TEST_MAILPIT_API` (the mailpit test container). Without them three packages fail.
    6. Slice-3 carry-overs (small, not blocking; the per-task review notes in `.superpowers/sdd/` hold the detail):
        - Contract and helpers (tasks 1 to 3): three minors in the error-code and contract tests, nine in the contract and OpenAPI work, and four in the range and CSV helpers.
        - Seed (tasks 4 and 5): six minors in the generator, including that the snapshot-to-stay test samples every 23rd snapshot (the full-range properties run over all); the batch inserts rely on `RETURNING` order; the erase test inlines SQL instead of the sqlc query; a seed with zero payments is an untested edge.
        - Reads (tasks 6 and 7): a mixed-capacity bucket is untested, one SQL comment is long, and no test shows that a `pending` refund is excluded from revenue.
        - HTTP (task 8): six minors. The CSV sets `Content-Length`, and the matrix runner skips the JSON decode for `text/csv`.
        - BFF (task 10): the BFF forwards `Content-Type` and `Content-Disposition` from Go unvalidated (no injection path), the client filename pattern allows `/` and `..`, and the proxy matcher test calls `proxy()` directly.
        - Web (tasks 11 to 13): chart ticks use the series color and the chart has no tooltip (copied from `OccupancyChart`); the heatmap SVG is not re-indented under its wrapper; the Retry-After fix in `downloadAnalyticsCsv` has no direct unit test and duplicates `withRetryAfter`; the amount pattern `[.,]` is loose; the per-day table shows ISO lot dates.
        - Process: tasks 5 and 11 had no RED capture, and the dataviz references were not opened in task 11.

48. M4 slice 4 (Monitoring). Decisions M4-6 to M4-39 stay as accepted in item 45. Slice 4 builds the reconciliation alert list, detail and resolve (FR-ADMIN-9), the admin refund that settles late-charge alerts (M4-16), the read-only audit log (FR-ADMIN-10), and the Alertas and Auditoría pages. Plan: `docs/superpowers/plans/2026-11-27-m4-monitoring-alerts-refund-audit.md`. How to read this item: sub-item 1 holds the plan decisions, 2 the user decisions and rulings, 3 the deviations from the design, 4 the contract additions, 5 the audit measurement, 6 the known limits, 7 the carry-overs.
    1. Plan decisions in effect (N1 to N18):
        - N1: pending operations carry `x-mypark-pending: m4-monitoring`, and the temporary skip in `TestOpenAPI_NoPendingOperations` is removed at the end of the slice.
        - N2: the alert list is `GET /v1/admin/reconciliation?state&kind&limit&cursor`. `state` is `open` (default) or `resolved`. Open rows order by `opened_at`, resolved rows by `resolved_at`, both newest first with a keyset cursor. A row carries the subject ids lifted from `details` (`reservation_id`, `stay_id`, `payment_id`). The list is not audited, because `details` holds public ids and short codes only.
        - N3: the alert detail adds `details` (a string map), `resolved_by` (`{id, email}` or null), `resolution_note`, `automatic` and `refund`. `refund` is null unless `details.payment_id` is set. Otherwise it is the output of `payments.RefundEligibility`, so the web never copies the rules. A malformed, unknown or other-lot id is the same `404 alert.not_found`.
        - N4: resolve is `POST /v1/admin/reconciliation/{id}/resolve {note}`. The note follows the M4-7 reason rules (3 to 500 characters, else `422 admin.reason_required`) and goes to both `resolution_note` and the audit `reason`. An already resolved alert answers `409 alert.already_resolved {resolved_at}`.
        - N5: after a drift resolve, `drift_since` is null. If the gap still holds, the next job run starts a new 10-minute timer, so a new drift alert opens no sooner than 10 minutes after the resolve (M4-36).
        - N6: `payments.RefundEligibility` answers in a fixed order with seven refusal reasons: `not_gateway` (a parking fee), `history` (a `hist:` seeded payment), `pending` (this covers `apply_failed`), `refund_in_progress`, `already_refunded`, `already_returned` (an open `finalize_failed` alert) and `no_open_alert`.
        - N7: the admin refund is `POST /v1/admin/payments/{id}/refund {reason, alert_id?}`. It queues a full `admin_override` refund and resolves every open `refund_failed` alert of the payment, with one audit row `payment.refunded_by_admin`. The refund processor settles it later.
        - N8: the refund processor can finalize a refund of a `failed` payment. The payment stays `failed` and the succeeded refund row is the money record. Revenue (`RevenueRefunds`) ignores refunds of failed attempts.
        - N9: the audit list is `GET /v1/admin/audit?actor&action&entity_type&entity_id&from&to&limit&cursor`. `actor` is a public id or an email, `action` is a literal prefix (`_` is escaped), and `from` and `to` are inclusive lot-local dates. Rows order by `(occurred_at desc, id desc)`. An actor email search on the first page writes `admin.searched`.
        - N10: an audit index only on evidence (see sub-item 5). None was added.
        - N11: the three `GET` routes are plain `AdminOnly`. Resolve and refund use `AdminWriteUser` (60 per minute).
        - N12: no server change for live updates (the `alert_changed` trigger from 00012 already fires). In the web live manager an `alerts` frame also invalidates the alert queries, and a resolve or refund also invalidates the reservation detail when the alert names one.
        - N13: navigation gains Alertas (Monitoreo) and Auditoría (Configuración). The header bell becomes a link to `/admin/alerts`, which reverses P11 (item 45.11).
        - N14: the open alert list groups the loaded rows by kind in a fixed order (`refund_failed`, `reservation_unadmitted`, `stay_overrun`, `sensor_drift`). The resolved view is flat.
        - N15: the detail shows `details` as labelled fields, links to the reservation and stay, a Resolver action, a Reembolsar action when the server says the payment is eligible, and a plain-language reason when it is not.
        - N16: `ReasonDialog` gains an optional `label` prop (default "Motivo").
        - N17: the Auditoría page builds on the shared `FilterBar`, with a URL-synced filter set, expandable `before` and `after`, and cards below 640 px.
        - N18: the exit scenarios are `TestScenario_SensorDriftOpensOneAlert` and `TestScenario_LateChargeSettledByRefund`. The drift test pins seed 15 (`driftSeed`): the gap holds 24 fake minutes across the resolve, so both episodes open an alert. Seeds 1 to 14 lose the gap within minutes of the drift start.
    2. User decisions and rulings, in effect:
        - U1 to U9 were approved by the user on 2026-11-27 as recommended.
        - U1: the admin refund accepts only a payment named by an open `refund_failed` alert whose reason can be settled. A general goodwill refund is not part of this slice.
        - U2: a refunded late-charge payment stays `failed`, and the succeeded refund row records the money returned. A driver's receipt shows that payment as failed with a succeeded refund under it.
        - U3: resolving a `stay_overrun` alert while the stay is still over is allowed. The page warns and links to the stay, and the job reopens the alert while the stay stays over.
        - U4 and U5 are deferred to M5 (sub-item 7).
        - U6: the audit list shows an email only for an admin actor (based on the current role). A driver actor shows its public id. No `ip` is returned.
        - U7: the §8 sensor-drift box is ticked from tests (see §8 M4). The demo still shows both.
        - U8: no mockup for Alertas and Auditoría. The layout follows design §9.4 and N14 to N17.
        - U9: the contract additions in sub-item 4 need both developers. The user approved them. **The second developer's approval is pending.**
        - F4: a `max_attempts` alert settles both `succeeded` and `failed` payments, so the money has a way back.
        - F6: the refund checks eligibility before `alert_id`. If the payment's only open alert was resolved first, the answer is `409 payment.not_refundable {no_open_alert}` even when `alert_id` named it. `alert.already_resolved` appears only while another open alert keeps the payment eligible.
        - F23: a `max_attempts` refund that the gateway already executed (a timeout, or a lease sweep) is refused again, because the gateway allows one refund per charge. The new admin refund fails and opens another `max_attempts` alert. This is a known limit. The page tells staff to check the gateway before retrying.
        - Lock orders: the refund locks reservation, then payment, then the open alerts `FOR UPDATE`. A drift resolve locks `reconciliation_state`, then the alert (the job's order). Any other resolve locks the alert only. The 1 s `lock_timeout` can surface as a lock error instead of `409` under contention.
        - The audit list is global, not lot-scoped (one pilot lot, and design §6.2 gives the audit route no lot filter). Add a lot scope when a second lot exists.
        - Audit emails are shown only for admin actors, and an email search is itself audited: one `admin.searched` row per applied value, so the 400 ms debounce and the email pattern bound the count.
    3. Deviations from the design, each ruled with the spec as authority:
        - M4-16 lists the three late-charge reasons. N6 adds `max_attempts`, the same alert kind and the same settle-by-refund path (U1, F4).
        - M4-16 names an optional `alert_id`. N7 resolves every open `refund_failed` alert of the payment, because duplicates exist.
        - The design's resolve body is `{note}`. N4 gives it the M4-7 reason rules.
        - A refund resolves its alerts with one `payment.refunded_by_admin` row and no `alert.resolved` rows. `?entity_type=reconciliation_alert&entity_id=<id>` therefore does not show an alert settled by refund. The row's `after.resolved_alert_ids` names them.
        - M4-37 decides "with refund" by whether a refund row exists. A refund of a `failed` attempt is not a refund of the reservation's fee (U2), so the cohort and revenue ignore it (F11, F24).
    4. Contract additions beyond design §6.2 and §6.4 (U9, **second developer's approval pending**):
        - Error codes `alert.not_found`, `alert.already_resolved` (with `details.resolved_at`) and `payment.not_refundable` (with `details.reason`, the seven N6 values).
        - Audit actions `alert.resolved` and `payment.refunded_by_admin`.
        - Five operations: `GET /v1/admin/reconciliation`, `GET /v1/admin/reconciliation/{id}`, `POST /v1/admin/reconciliation/{id}/resolve`, `POST /v1/admin/payments/{id}/refund` and `GET /v1/admin/audit`.
        - `AlertSummary` gains `resolved_by` and `automatic`. The detail adds `refund` (eligibility).
        - The `AuditEntry` shape with no `ip` and the admin-only email, and the `actor`, `action`, `entity_type` and `entity_id` patterns.
        - `audit_log` joins `AUDIT_ENTITY_TYPES`, and the enum types (`AlertKind`, `AlertState`, `NotRefundableReason`, `AuditEntityType` and the action prefixes) are exported from `@mypark/contracts`.
    5. Audit list measurement (N10). Scratch database, 200,000 `audit_log` rows (15 action prefixes, a rare action at 0.1%, 90 days), `ANALYZE` run, `ListAuditEntries` with limit 51, `EXPLAIN (ANALYZE, BUFFERS)`, median of 5 runs:

        | Filter | Default plan (ms) | Forced generic plan (ms) |
        |---|---|---|
        | No filter | 0.07 | 313.7 |
        | Rare action (0.1%) | 10.2 | 15.2 |
        | Common prefix `gate.%` | 0.21 | 24.1 |
        | Actor id | 0.44 | 261.0 |
        | Entity type and id | 0.02 | 12.0 |

        - Through pgx (statement cache, 40 calls per filter) the medians are 1.1 ms with no filter and 7.7 ms for the rare action, worst call 11.5 ms. Postgres never switched to the generic plan on that path.
        - Outcome: **no migration 00014**. The rare-action median is far under the 250 ms threshold.
        - Caveat: under `plan_cache_mode = force_generic_plan` (or a pooler that forces it) the default list becomes a seq scan and sort, about 310 ms at 200,000 rows. Revisit past about 1M rows. The resolved-alert list was not measured (alerts are few per lot).
        - The drift scenario seed (15) is pinned in `scenario_monitoring_test.go` (`driftSeed`).
    6. Known limits:
        - The header bell is now a link, not a live region (F19). A screen reader does not announce a changing count. The accessible name carries the count.
        - `alertNotOpen` answers `404 alert.not_found` for an alert committed after the locked read.
        - `after.reason` is absent from the `alert.resolved` audit row when the alert has no `details.reason`.
        - Tariff and policy audit rows carry the internal version id as `entity_id` (slice 2), so the entity filter takes that number.
        - The audit row `id` is the keyset-encoded value. It is opaque, not secret (F15).
        - The refund refusal banner lives in component state and is lost when the detail remounts.
        - `stay_overrun` reopens after a resolve while the stay is still over (U3).
        - A late-charge refund leaves the payment `failed` with a succeeded refund (U2). The reservation cohort and revenue ignore it.
        - A transient `apply_failed` alert stays open until staff resolve it (U4). The detail says the charge may have been applied.
        - The audit email filter writes one `admin.searched` per applied value. A window refocus refetch can audit again.
        - An email-shaped `actor` that matches no user answers an empty page, not 404.
    7. Carry-overs:
        - Deferred to M5: U4 (resolving a transient `apply_failed` alert automatically after a later success) and U5 (a gateway failed outcome whose apply keeps failing is not moved to the back of the reconcile batch).
        - Closed: the index on alerts `details->>'payment_id'` already exists (`reconciliation_alerts_open_payment_idx`, 00012). The M3 admin refund hook is done.
        - Deploy: no migration in this slice, so the order is unchanged from slice 3 (worker before API for 00013).
        - Review minors carried (small, none blocking):
            - Server tests: the duplicate-key mapping to `refund_in_progress` is untested; the race test holder does not also lock the alert (state-then-alert order is not pinned); the concurrent refund and resolve tests may not overlap (no barrier); `waitForLock` duplicates the poll loop in `resolve_test`; `driftScenario` mixes `t.Fatal` and string returns; no HTTP test walks `next_cursor`; the late-charge HTTP test sets payment columns by SQL (the scenario test covers the real path); the `openapi_test.go` message prints `pending` twice; new audit constants are covered only through the service tests.
            - Server code: bare strings for `parking_fee`, `finalize_failed` and the refund states (named constants would read better); `eligibilityFor` reads unlocked by design (the refund re-reads under locks); `QueueRefund` and `audit.Record` errors are not wrapped at the call site (both wrap inside); an already-resolved drift alert writes the state row before the 409, which rolls back in the same transaction; `keyset.FieldError` is reused for a body field (same 422 shape).
            - Contract tests: `m4.types.test.ts` uses `arrayContaining` without a count; enum runtime-vs-generated checks and the `AlertDetail`/`AuditEntry` shapes are guarded by the key-set test and `toEqualTypeOf`; `AlertDetail` repeats the summary properties (no `allOf`).
            - Web: no test that a cached alert detail is refetched after a live event (the prefix-key test proves reach); the alerts frame plus a mutation can fetch twice; the bell link has no `aria-current` at `/admin/alerts`; cursor deletion in `pickState` is untested; the resolve-side reservation invalidation is untested; the `LINK` class is duplicated in `AlertDetail` and `AlertFields`; `M4_RESERVATION_CODES` could be renamed `M4_CODES`; `FilterBar` `onCommit` re-arms its timer (pre-existing); `refetchOnWindowFocus` on the audit query could be turned off to avoid the extra `admin.searched` rows.
            - Accessibility: in card mode (below 640 px) the audit table cell labels are `aria-hidden` and `display:block` drops header semantics, so screen-reader users hear unlabelled values.
            - Demo: `docs/m4-demo-script.md` Monitoring is written, not yet run.

49. Admin navigation and shared tables (client feedback items 1 and 2). Source: the client's feedback items 1 (the admin sidebar groups collapse) and 2 (every admin list gets a rows-per-page control and paging). Design: `docs/superpowers/specs/2026-11-27-admin-nav-and-data-tables-design.md`. Plan: `docs/superpowers/plans/2026-11-27-admin-nav-and-data-tables.md`. Branch `feat/admin-nav-tables`, not merged. How to read this item: sub-item 1 holds the design's developer calls, 2 the plan decisions, 3 the user decisions and rulings, 4 the contract change, 5 the known limits, 6 the carry-overs.
    1. Developer calls (design §7), for the user to check:
        - Keyset Previous and Next paging with no totals, not numbered pages.
        - Page size options 10, 25, 50 and 100, default 25. The server default stays 50 for other clients.
        - No new delete or update operations in this change. Existing actions only.
        - No user-chosen column sorting.
        - The sidebar open state is remembered per browser.
    2. Plan decisions in effect (D1 to D13), one sentence each:
        - D1: `GET /v1/admin/spaces?status&q&limit&cursor` is a keyset list ordered by `code`. `status` is `free`, `occupied` or `out_of_service`. `q` is a code prefix that the server upper-cases, so `e01` matches `E010` to `E019`. Both answer `422 validation.failed` on a bad value, and `q` is not audited.
        - D2: the Espacios map is fed by the admin stream's full `spaces` frame (`useAdminLive().spaces`), as the dashboard already is. This deviates from the design's first option, which was the public `GET lots/{id}/spaces` snapshot (that endpoint exists). The admin stream already holds the full frame, so the page adds no second polling read. With no full frame yet, the map shows its waiting state while the table works.
        - D3: `usePagedList` uses `useQuery` keyed by `{limit, cursor}`, not `useInfiniteQuery`. Existing key prefixes still match, so live and mutation invalidations reach the shown page. Next fetches before it moves, and a failure keeps the page and offers a retry. Previous reads the cached page without a request, and so without a new audited search row, only while the page is fresh (60 s `staleTime`); after that it refetches, and an email search writes another `admin.searched` row. A filter or page-size change returns to the first page, and a non-first page that comes back empty drops back to the first page.
        - D4: page size options are 10, 25, 50 and 100 (default 25), sent as `limit` and stored per list under `mypark.admin.pageSize.<listId>`. A stored value outside the options is ignored.
        - D5: browser storage goes through `lib/storage/local.ts`, wrapped in try/catch and read with `useSyncExternalStore`, so SSR and hydration match and a failure falls back to the default.
        - D6: the card layout switches at `md` (48rem) with `useMediaQuery`. Only one layout is in the DOM, and the cards keep visible labels. This fixes the audit card-mode label gap carried from item 48.
        - D7: `DataTable` has no search box of its own. A page's server search stays its `FilterBar` `q` field, with its debounce and audit rules.
        - D8: row actions are a disclosure button ("Acciones para {name}"), not an ARIA menu. The panel expands inline, and choosing an item focuses the trigger first, so a dialog returns focus to it.
        - D9: `DataTable` takes `rowDetail(row)` for expandable rows (audit "Ver cambios", card "Estadías").
        - D10: a version history row diffs against the next row on the same page only. The last row of a non-final page shows "Se compara en la página siguiente".
        - D11: Closures keeps its state tabs above the table, and a tab change resets paging.
        - D12: `LoadMore` and its `loadMore` and `loadingMore` keys are deleted.
        - D13: the open alerts view is a flat table in server order with a "Tipo" column and the kind filter (see U1).
    3. User decisions and rulings:
        - U1 (approved 2026-11-27): a flat Alertas table replaces slice 4's grouping by kind (N14), because one page of 25 rows grouped by kind would show counts that are not totals. Ruling F5: the grouped-heading and 640 px stacking tests are rewritten for the flat table, and `groupAlerts` and its test are deleted. Cost if wrong: grouping returns as a follow-up.
        - U2 (approved 2026-11-27): the spaces contract change in sub-item 4. The second developer's approval is pending.
        - Ruling (Task 8, F7): the tariff and policy forms must survive a rows-per-page change. The version-in-force query keeps its previous data, so the form is never unmounted and edits are not lost.
    4. Contract change (**second developer's approval pending**): `GET /v1/admin/spaces` now answers 50 rows by default instead of all 280, and gains `status`, `q`, `limit` (1 to 100) and `cursor`, with `meta.page.next_cursor` set. The admin BFF allow-list passes the four parameters. Deploy the API, then the web immediately in the same session. Until the web is updated, an old web shows only the first 50 of 280 spaces on Espacios.
    5. Known limits:
        - No totals and no numbered pages.
        - No user-chosen sorting. Each list keeps its server order.
        - The version diff stops at a page boundary (D10): the last row of a non-final page does not diff.
        - The card layout appears after hydration on phones (D6), so a phone can show the table layout for a moment.
        - The current page is not in the URL, so a reload or a shared link returns to the first page. Filters stay in the URL.
        - Alertas: switching Abiertas to Resueltas shows the previous rows briefly while the new page loads (`keepPreviousData`).
        - The Espacios map depends on the admin live stream, so it waits while the stream is not live (D2).
        - Employee cards: the per-card stays list is a nested table inside the card's detail row (it uses the shared table).
        - When more scheduled tariff or policy versions than one page precede the current one, the form falls back to the first row (existing behavior).
    6. Carry-overs:
        - Deploy: the API first, then the web immediately in the same session (see the contract change). No migration.
        - Mobile is out of scope.
        - Demo: `docs/m4-demo-script.md` "Admin navigation and tables" is written, not yet run.
        - `expo install --check` drift stays deferred to M5.
50. Client changes slice 1 (Spaces and places), client feedback items 3 and 6 (the map with levels, blocks and codes; admin create, edit and retire of spaces, levels, blocks and overflow places). Design: `docs/superpowers/specs/2026-11-28-client-changes-spaces-assignment-desk-design.md` (U-1 to U-16, approved 2026-11-28). Plan: `docs/superpowers/plans/2026-11-28-client-spaces-and-places.md` (D1 to D20, U1). Branch `feat/client-spaces-places`, not merged (the user decides; no push). Supersedes FR-RES-2 (pool only, no assigned space) from slice 2 on, and M2B-23 and M2B-49 now. How to read this item: sub-item 1 holds the design's developer calls, 2 the plan decisions, 3 the user decisions, 4 the rulings, 5 the map-link rule, 6 the contract additions, 7 the known limits, 8 the carry-overs and deploy notes.
    1. Developer calls (design §15), as built in this slice: (1) a space code is its identity, immutable, and never reused, so a typo is fixed by retire plus create; (2) a retire is refused while the space is occupied and when it would push held reservations above the 30% cap (`409 space.retire_over_cap` with `details {slot_start, held, cap}` for the first slot over); (9) accessible reservations wait for slice 2; (12) the simulator reads the live spaces (every 30 s) so an admin-created space behaves like a real one. Calls 3 to 8, 10 and 11 belong to slices 2 and 3.
    2. Plan decisions in effect (D1 to D20), one line each:
        - D1: the spaces snapshot is `{levels, spaces}`; each space is `{code, state, kind, level, block, reserved}` with `reserved` always `false` (U1; live since item 51); deltas stay `{code, state}`.
        - D2: any layout write sends `pg_notify('space_layout_changed', lot_id)`; the hub then sends every spaces subscriber a full frame.
        - D3: retired spaces leave every count and sensor path (seven queries plus the snapshot list gain `retired_at is null`); a sensor event for a retired code is `rejected lot.space_unknown`.
        - D4: each space create or retire recomputes `lots.capacity` in the same transaction; retiring the last live space is `409 space.last_space`.
        - D5: layout lock order is `lots` (`FOR NO KEY UPDATE`) then `lot_occupancy`, slot loads (read), `lot_levels`, `lot_blocks`, `spaces`.
        - D6: retire order is already retired, occupied, last space, then the 30% cap rule (the new cap uses the policy in force now; no policy means 0%, so allowed).
        - D7: codes match `^[A-Z0-9-]{1,10}$`, are upper-cased server side, immutable and unique including retired rows (`space.code_taken`, `level.code_taken`, `block.code_taken`).
        - D8: a level or block retires only when it holds no live space (`level.not_empty`, `block.not_empty`); retiring a level retires its empty blocks with one audit row; nothing is ever deleted.
        - D9: at most 20 live levels per lot, 20 blocks per level and 1000 spaces per lot (`409 layout.limit_reached` with `details.limit`); the levels tree is answered unpaged.
        - D10: the admin spaces list gains `level`, `block` and `status=retired`; the default lists live spaces only; retired rows show only under the retired filter.
        - D11: every create, edit and retire takes a reason and writes one audit row; an edit that changes nothing answers 200 with no audit row and no notification.
        - D12: overflow places (name, address, optional Maps link and coordinates, capacity, active), with a server-built `map_url`; the inside count arrives in slice 3.
        - D13: migration 00014 backfills the U-14 layout (N1 to N4, blocks A and B) and aborts on any code outside `E001` to `E280`.
        - D14: the seed creates the layout idempotently, inserts missing `E001` to `E280`, and no longer resets capacity on conflict.
        - D15: the map has level tabs, one section per block and a code in every cell; the grid is hidden from assistive tech and a text summary and list carry the same facts.
        - D16: the mobile home preview shows the first level ("Nivel 1 · E001–E070"); `PREVIEW_COUNT` is gone.
        - D17: the legend is free, occupied, out of service and accessible; "reservado" came with slice 2 (item 51).
        - D18: the simulator starts with no spaces and refreshes them from the API every 30 s.
        - D19: the sensor and simulator space-code pattern widens to `^[A-Z0-9-]{1,10}$` (an `e001` sensor code is still refused).
        - D20: level and block names are 1 to 40 characters, `sort` is 0 to 999.
    3. User decisions: design U-1 to U-16 and developer calls 1 to 12 approved 2026-11-28. Plan U1 approved 2026-11-28: deploy the web right after the API, rebuild the review APK, and add `reserved: false` now so slice 2 changes values, not the shape. The user also decided to merge `feat/client-spaces-places` into local `main` when the final review is clean, with no push.
    4. Rulings accepted while building (plan preflight F1 to F28 and task rulings):
        - Preflight: all 28 findings accepted as written. The ones with lasting effect: `levels` travel on the REST, SSR and cache paths too (F13); block audit `entity_id` is `N1:A` and the audit filters know `level`, `block` and `overflow_place` (F14); the pre-migration check uses one regex that lists bad codes and also catches `E000` (F15); `google.com.do` hosts are accepted (F18).
        - A retire-only re-seed must leave capacity at 279 (T3), and a block must belong to the lot (T7).
        - Layout writes take the D5 locks and re-read the block's and level's `retired_at` after them, so a space cannot land in a block that was just retired (T6, T7).
        - Race tests: a booking and a retire at cap minus one cannot both succeed; exactly one answers 409, and the final `held` never exceeds the final cap (F22).
        - Retiring an out-of-service space leaves effective capacity and the cap unchanged (F10: 279 before and after).
    5. The map-link rule, as built. The server is the authority (`internal/features/overflow/mapurl.go`); the web zod check (`mapsUrl.ts`) mirrors it for UX and was cross-checked against the Go code on 99 cases.
        - https only, at most 500 characters, a fail-closed allow-list of hosts and paths on the lower-cased host: `maps.google.com` (`/`, `/maps`, `/maps/…`), `google.com`, `www.google.com`, `google.com.do` and `www.google.com.do` (`/maps`, `/maps/…`), `goo.gl` (`/maps/…`), and `maps.app.goo.gl` (any path; share links are always accepted). The bare `https://maps.google.com` (empty path) is refused.
        - Desktop place links on the Google hosts are accepted (Task 11 ruling). `/url` redirects are refused.
        - The stored link is canonical: it is rewritten to `u.String()`. A path is refused for a `%XX` escape that Go would not write (escapes of unreserved characters, lower-case hex) or a bad escape. Raw `! * ( ) [ ]` are accepted and canonicalised.
        - Refused: `//` in the path, dot segments, whitespace, control characters, `" ' < > \`, and `%0d`, `%0a`, `%00`. Name and address refuse control characters, U+2028 and U+2029, and bidi controls (U+202A to U+202E, U+2066 to U+2069).
        - An empty `maps_url` is treated as omitted. An unusual link is fixed by re-copying it from the Maps Share button.
        - Failure is `422 validation.failed` with `{field: maps_url, rule: map_url}`.
    6. Contract additions, **pending the second developer's approval** (the U2-style list of this slice):
        - OpenAPI: the 14 new operations (levels list, create, edit, retire; blocks create, edit, retire; spaces create, edit, retire; overflow places list, create, edit, retire), all served; `listAdminSpaces` gains `level`, `block` and `status=retired`; `AdminSpace` gains `level`, `block` and `retired_at`.
        - Schemas: `SpaceState {code, state, kind, level, block, reserved}`, `SpaceDelta`, `LotSpaces {levels, spaces}`, `SpacesEvent` as a union on `full`, `AdminLevel`, `AdminBlock`, `OverflowPlace` and `OverflowPlaceRequest`, and the create and update requests for levels, blocks and spaces.
        - Errcodes (17): `level.not_found`, `level.code_taken`, `level.not_empty`, `level.retired`, `block.not_found`, `block.code_taken`, `block.not_empty`, `block.retired`, `space.code_taken`, `space.occupied`, `space.retired`, `space.retire_over_cap`, `space.last_space`, `layout.limit_reached`, `overflow_place.not_found`, `overflow_place.name_taken`, `overflow_place.retired`.
        - Validation rule `map_url`; `SPACE_CODE_PATTERN` widened to `^[A-Z0-9-]{1,10}$`; the audit entity types and action prefixes `level`, `block` and `overflow_place`; the BFF allow-list entries for levels, blocks, spaces and overflow places; and `@mypark/contracts` exports `groupLayout` and the layout fixtures.
    7. Known limits:
        - The overflow place has no "inside" count until slice 3.
        - `ListAdminSpaces` shows retired rows only under the retired filter.
        - The REST and SSR snapshot reads spaces and levels in two statements, so a layout change between them can show a torn snapshot; the streams correct themselves with the next full frame.
        - A gate entry that waits on a retire may read the pre-retire capacity (one space too high, rare).
        - A void-entry hold restore is not serialized with a retire (D5): it only restores a hold already counted.
        - After a retire, rolling the API back to a pre-00014 image counts retired spaces again. Roll forward instead.
        - Old web bundles and the installed review APK fail on the new spaces shape until they are updated (U1).
        - Font scale 1.3 and 320 px checks are device and demo items, not tests; the web level-tabs wrap test checks classes, because jsdom does no layout.
        - Space code cells use raw font sizes and may clip at font scale 1.3 (device check).
        - Invisible characters (`%09`, `%7F`, bidi escapes) are still accepted inside a map link. Slice 3 must not decode the link before showing it.
        - The place state tabs on Lugares alternos lack Home and End keys; after a retire in Niveles y bloques the opener is gone and focus is not moved (Espacios moves it to the heading).
    8. Carry-overs and deploy notes:
        - The `reserved` legend entry and token arrive with slice 2. `feat/pooled-hold-visibility` is obsolete (the pooled-hold text is replaced by the assigned space), but do not drop it yet: it holds an unmerged fix, a62d6b8 (mobile i18next falls back to the `_other` plural when `_many` is missing, for es-DO), and is stacked on `fix/mobile-tabs-and-contrast`. Cherry-pick or merge both before deleting the branch.
        - Deploy order: migrate job (00014), worker, API, simulator, web right after the API, then rebuild the review APK. The Railway migrate and seed job must use the new image: the old seed aborts after 00014 (its space insert has no `block_id`).
        - Before migrating, run `select code from spaces where code !~ '^E(0[0-9][1-9]|0[1-9][0-9]|1[0-9]{2}|2[0-7][0-9]|280)$';`. It must return no row.
        - Demo: `docs/client-changes-demo-script.md`, "Slice 1 - Spaces and places" (written, not yet run).
51. Client changes slice 2 (Assigned space), client feedback (the driver sees the space held for the reservation and is moved when someone parks in it; accessible spaces can be requested). Design: `docs/superpowers/specs/2026-11-28-client-changes-spaces-assignment-desk-design.md` (U-2 to U-5, U-15, §6.2, §7.4, developer calls 4 and 9). Plan: `docs/superpowers/plans/2026-11-28-client-assigned-space.md` (D1 to D22, U1). Branch `feat/client-assigned-space`, not merged: the user decided to merge it into local `main` when the final review is clean, with no push. Supersedes FR-RES-2 (pool only, no assigned space), which now reads "pool-based capacity with an assigned space shown to the driver"; the pool still decides how many reservations exist (the 30% cap is unchanged), the assigned space decides where the driver parks. How to read this item: sub-item 1 holds the developer calls, 2 the plan decisions, 3 the user decisions, 4 the rulings, 5 the contract additions, 6 the known limits, 7 the deploy notes.
    1. Developer calls (design §15), as built: (4) an accessible reservation is chosen at booking (`accessible: true`) and counted against the live, in-service accessible spaces: the booking is refused with `409 reservation.no_accessible_space` when overlapping accessible demand already equals them (the quote does not check); (9) an accessible booking is only ever given an accessible space, and a standard booking never one, so the accessible spaces are not spent by drivers who did not ask. Calls 3 to 8, 10 and 11 not named here are covered by the design and slice 3.
    2. Plan decisions in effect (D1 to D22), one line each:
        - D1: migration 00015 adds `reservations.space_id`, `accessible_requested`, `space_assigned_at` and `space_waiting_since`, and the exclusion `reservations_space_overlap_excl` (confirmed or checked-in reservations cannot share a space in overlapping windows); forward-only.
        - D2: the chooser takes the first live, in-service space of the right kind in map order that no other confirmed or checked-in hold window overlaps, free right now when the window is open, excluding the current space.
        - D3: every assignment takes a per-lot advisory lock after the reservation row lock; lock order in `docs/architecture.md` §7.
        - D4: confirm sets the space in the same update as the status; no space with the window open starts the waiting state (alert, waiting email); no space in a future window leaves it null for the guard.
        - D5: the accessible check at create runs after the slot lock, so it serializes like the cap.
        - D6: window times are the stored `hold_window`, computed at booking from the policy then in force.
        - D7: the guard candidates: unassigned, waiting, space retired, space out of service, and space occupied for 30 s (and at least 60 s since the last assignment).
        - D8: per candidate, one short transaction: assign silently (`initial`), or reassign with audit, email and auto-resolved alert, or enter the waiting state.
        - D9: audit action `reservation.space_reassigned`, actor `system`, reasons `initial`, `occupied`, `out_of_service`, `retired`, `kind_changed` (ruling F13) and `space_freed`; no row at confirm.
        - D10: alert kind `space_unassigned`, one open per reservation, auto-resolved on assignment and when the reservation leaves `confirmed`.
        - D11: `reserved` on the spaces snapshot, and the full-frame rule (architecture §6).
        - D12: post-commit hooks (`SpaceHook`), as built: the sensor path (free events only; occupied events are skipped, because the debounce restarts and the tick handles them) and the admin paths for out of service, back in service, retire and kind change. They run on a context detached from cancellation with a 3 s deadline (`context.WithTimeout(context.WithoutCancel(ctx), 3s)`), failures logged, and the 30 s tick heals whatever the deadline cuts short. The per-space candidate query lists a lot's unassigned rows only while their window is open (a future-window row cannot use a space freed now); the tick keeps them.
        - D13: emails `reservation_space_changed` and `reservation_space_pending`; confirmation and reminder emails carry the space; dedupe keys include the assignment time.
        - D14: the optional worker setting `WEB_PUBLIC_URL` builds the "Ver en el mapa" link in emails.
        - D15: reads: `Reservation.space` and `accessible`; the admin detail adds `space` and `space_history`.
        - D16: the client rule `assignedSpace(r)`: assigned, assigning, or nothing; card, QR (compact line only) and detail show it.
        - D17: while a confirmed reservation's window is open, the driver card refetches on availability version changes, throttled to 10 s.
        - D18: the map draws reserved bays (tokens `space-reserved` `#6d3fb2` and `space-reserved-tint` `#f1eafb`, outline plus a symbol, legend "Reservado") and the driver's own space (navy ring, star, "Tu espacio"); level counts show "N libres · M reservados de T"; `?level=&space=` choose the level and highlight. Refinement after the final review (I1): a signed-in driver with an assigned space always sees that space highlighted and named ("Tu espacio: CODE"), and its level opens first; the `space` param is only a fallback when the driver has no assigned space or is signed out, where it draws a plain highlight without the "Tu espacio" text line (a stale link or old email must not outrank the live assignment). The `level` param keeps its behaviour.
        - D19: the mobile home preview shows the driver's level when they have a space.
        - D20: the simulator `InjectCarRequest` gains an optional `space`; the console form gets an "Espacio" field.
        - D21: no accessible spaces in the seed or the backfill; the demo marks two through the admin.
        - D22: no new BFF entry; the admin alert-kind allow-list follows `ALERT_KINDS`.
    3. User decisions: design U-1 to U-16 and developer calls approved 2026-11-28. Plan U1 approved as recommended (2026-11-28): an accessible booking that loses its space before payment goes to the waiting state with a `space_unassigned` alert (`reason: no_accessible_space`) and is given the first accessible space that frees up, never a standard one; there is no automatic refund and no new money path. The user also decided to merge `feat/client-assigned-space` into local `main` when the final review is clean, with no push.
    4. Rulings accepted while building (preflight F1 to F31 accepted as written, plus task rulings). The ones with lasting effect: 00015 is forward-only with no Down (F1); the gap rule stays "60 s since any assignment, including the one at confirmation" (F2); the history reason `kind_changed` is a contract value (F13); the QR panel shows the compact space line only (T11); the summary keeps the colon, "Nivel 1: 12 libres · 3 reservados de 70" (T12); `space_history.at` is the database clock, as the audit log is wall-clock by design (F27); the seed gets no accessible space (T17). The advisory lock key and the `LockSpaceAssignment` query live in `reservations.sql` (F21).
    5. Contract additions, **pending the second developer's approval** (the list for this slice):
        - OpenAPI schemas: `ReservationSpace {code, kind, level: {code, name}, block: {code, name}}`; `Reservation.space` (nullable) and `Reservation.accessible`; `CreateReservationRequest.accessible` (optional, omitted means false; no default so generated clients keep it optional); `SpaceHistoryEntry {at, from, to, reason}` with the reasons `initial`, `occupied`, `out_of_service`, `retired`, `kind_changed`, `space_freed`; `AdminReservationDetail.space`, `accessible` and `space_history`, oldest first (the latest 50 changes); `AlertKind` gains `space_unassigned` (details `reservation_id` and `reason` `no_space` or `no_accessible_space`); `InjectCarRequest.space` (`^[A-Z0-9-]{1,10}$`, upper case only); the description of `SpaceState.reserved` (now live).
        - Errcode `reservation.no_accessible_space` (409). Audit action `reservation.space_reassigned`.
        - `@mypark/contracts`: the schemas, `ALERT_KINDS`, the `assignedSpace` rule, `spaceMapQuery` and the fixtures (`reservationAssigningFixture`, space fields on the confirmed fixture, history on the admin detail fixture).
        - Email templates `reservation_space_changed` and `reservation_space_pending`, and the worker setting `WEB_PUBLIC_URL` (optional).
        - Design tokens `space-reserved` and `space-reserved-tint` (web `tokens.css`, mobile `global.css` and `tokens.ts`, with a 3:1 contrast pair in `scripts/check-design-tokens.mjs`).
    6. Known limits:
        - A car parked in the assigned space is replaced within the 30 s debounce plus one 30 s tick, and never sooner than 60 s after the previous assignment (including the one at confirmation): worst case about 60 s. The demo allows about two minutes, because the simulated car also takes 20 to 60 s to park.
        - The card refreshes within about 10 s of a reassignment, and only while the window is open; outside the window it refreshes on the usual focus refetch. The saved offline QR does not show the space.
        - The confirm-time assignment writes no audit row, so the admin history shows changes only; a booking that never moved has an empty history, and the current space is the main element of the detail.
        - After a future-window retire with no replacement, the space is cleared silently; a later assignment of that row is audited `initial` and sends no email (the optional F24 email is not sent). The reminder email carries the space at send time, and the card shows it on the next focus refetch.
        - A future-window confirm with no space leaves the row null and the guard assigns it later (reason `initial`) with no email naming the space, like the retire case above; the driver sees it in the app on the next focus refetch and in the reminder.
        - `space_history` returns at most the newest 50 changes.
        - A `space_unassigned` alert that staff resolve by hand re-opens within 30 s while the booking still waits (the tick re-asserts it); it stays resolved only once the booking has a space or leaves `confirmed`.
        - Creating a space has no hook: a waiting booking waits for the next guard tick, up to 30 s.
        - A confirm can commit onto a space that an admin retires concurrently; the guard sees the retired space on the next tick and heals it (up to 30 s).
        - A `23P01` at confirm (the exclusion firing, which should never happen) rolls back; the payment stays pending and the reconcile job re-applies it. A pay apply queued behind a slow guard transaction can hit `lock_timeout` the same way.
        - The seeded pilot lot has no accessible space, so an accessible booking is refused until an admin marks one (D21).
        - The lot-wide line "En todo el parqueo: X libres de Y" has no reserved figure, so it does not sum with the reserved count. The web `FreeSpacesList` has no text list of reserved, occupied or out-of-service codes. `SpaceMap` hard-codes `id="lot-map"`, which the admin page also renders. ICU plurals for "1 reservados" and "1 libres" are not handled (M5 hardening).
        - Duplicated client logic: the `space` and `level` param parsing and the focus logic exist on web and mobile; candidates for `@mypark/contracts`.
        - A waiting row that is checked in or cancelled has its alert resolved on the next tick (`reservation_closed`), not immediately. Staff who assign a space by hand (slice 3) must resolve the open alert on that path.
        - The txt confirmed and reminder templates leave an extra blank line when the payload has no space keys, and the dispatcher has one redundant `TrimRight`. Old queued payloads without space keys render neither line.
        - The simulator: a requested space that is taken at park time falls back to a random free one (logged); an out-of-service space is parked as listed.
        - Old web bundles and the installed review APK fail to parse reservation reads until they are updated (U1 of the plan).
    7. Deploy notes. Order: migrate job (00015), worker, API, simulator, web right after the API, then rebuild the review APK. Details in `docs/architecture.md` §15.
        - 00015 runs in one transaction and holds `ACCESS EXCLUSIVE` on `reservations`, `reconciliation_alerts` and `outbox_messages` while it builds, so an old worker's outbox polling stalls for that time. Fine at pilot size.
        - The worker goes first so the guard backfills, silently, the rows the old API confirms.
        - Between the worker and the web deploys, the old admin alerts list fails if a `space_unassigned` alert opens (the old bundle parses `AlertSummary.kind` against a strict `ALERT_KINDS`). Deploy the web right after the API.
        - Set `WEB_PUBLIC_URL` on the worker (compose, `README.md` and the Railway worker) to get the map link in emails; it is an https origin and optional.
        - Roll forward, not back: the migration is forward-only.
    8. Demo: `docs/client-changes-demo-script.md`, "Slice 2 - Assigned space" (written, not yet run). The device checklist at the bottom of that script lists what only a device or a screen reader can confirm.

52. Client changes slice 3 (Staff desk), client feedback (an admin excuses a late arrival, staff admit a walk-in with a ticket or send a driver to an overflow place with a pass, and partner staff check passes in and out). Design: `docs/superpowers/specs/2026-11-28-client-changes-spaces-assignment-desk-design.md` (§6.3 to §6.5, §7.5 to §7.7, §8 to §10, U-6, U-7, U-10 to U-13, U-16, developer calls 3, 5 to 8, 10 and 11). Plan: `docs/superpowers/plans/2026-11-29-client-staff-desk.md` (D1 to D28, Q1). Branch `feat/client-staff-desk`, not merged (the user decides; no push). Builds on FR-RES-10 and FR-RES-17 (a late arrival is excused by an admin, not by the driver), and adds the actor "Attendant" (§2). How to read this item: sub-item 1 holds the developer calls, 2 the plan decisions, 3 the user decision, 4 the rulings, 5 the contract additions, 6 the known limits, 7 the deploy notes, 8 the demo.
    1. Developer calls (design §15), as built:
        - (3) An arrival exception reopens the reservation for 15 minutes by default (5 to 30, steps of 5), only within 2 hours of `arrival_at` (inclusive), once per reservation. The fee is kept, and the no-show is not counted toward the block when this expiry set it.
        - (5) A place's capacity counts passes that are `inside`, plus `issued` passes that have not expired. `OverflowPlace.issued_today` is that count, and `inside` is the cars inside.
        - (6) The `attendant` role is bound to one overflow place (`users.attendant_place_id`), with its own JWT audience and the `/v1/attendant/` route prefix. A partner never gets admin access.
        - (7) MyPark does not charge at an overflow place. A pass is an access record only.
        - (8) A desk ticket uses the dispenser's refusal rule (`409 gate.lot_full` or `gate.lot_closed`), so a full lot sends the driver to an overflow place instead.
        - (10) One exception per reservation (`arrival_exceptions.reservation_id` is unique). A reopened reservation that is missed again expires again, counts once toward the block, and sends a second no-show email (dedupe key `reservation_no_show:<public_id>:reopened`).
        - (11) The module is named "arrival exceptions" in code and "Excepciones de llegada" in the UI, to stay apart from the FR-GATE-2 "incident" alerts.
    2. Plan decisions in effect (D1 to D28), one line each:
        - D1: eligibility: `expired_no_show`, or `confirmed` with a closed window; at most `arrival_at + 2h`; no earlier exception; an `active` driver. Refusals are `409 arrival_exception.not_eligible` with `details.reason` `status`, `window_open`, `too_late` or `account`, and `409 arrival_exception.exists`.
        - D2: `reopen_minutes` is 5 to 30 in steps of 5 (default 15), because slot loads are 5-minute rows.
        - D3: the reopened window `[floor5(now), Ceil5(now + minutes))` is written to `reservations.hold_window` with `reopened_at`; the original window and status go to `arrival_exceptions`. The QR nonce is unchanged, so the same QR works, and every window-based rule keeps working.
        - D4: one transaction: release the old slots when it was `confirmed`, take the new slots under the cap (`reservation.capacity_reached`), refuse closures (`reservation.facility_closed`, `reservation.lot_closed`) and another live reservation (`reservation.active_exists`), choose a space (or wait, with the alert), and send the email.
        - D5: the no-show block is lifted only when the recount is below the threshold and `reservation_blocked_until` equals `previous_expired_at + block days`.
        - D6: the reopen lock order (ruling F4, in sub-item 4).
        - D7: re-expiry through the existing job, with its own email dedupe key.
        - D8: `AdminReservationDetail` gains `arrival_exception` and `reopenable_until`.
        - D9: desk admit: `LockLotOccupancy`, the dispenser refusal, a ticket stay inserted already `active`, `BumpOccupancy(+1)`, audit `stay.desk_admitted`, the `desk_ticket` email when the delivery is `email`.
        - D10: the ticket code is the 16-character Crockford code of the pay station, shown in groups of four. Only its hash is stored.
        - D11: pass issue under `overflow_places FOR UPDATE`, `409 overflow_pass.place_full` at capacity, expiry at the next lot midnight.
        - D12: the pass QR is `MPPASS:` plus the 16 characters; any other text (a reservation QR) scans as `unknown`.
        - D13: `issued → inside` only before `expires_at`; `inside → exited` at any time; `issued` or `inside → void` by an admin.
        - D14: attendant identity; the legal gate does not apply; a mobile login of an attendant is refused (`403 auth.forbidden`); every `/v1/attendant/*` request re-reads the place (`403 attendant.place_unavailable`).
        - D15: audience `mypark-attendant`; rate limits `attendant_scan_user` (30 per minute) and `attendant_write_user` (60 per minute).
        - D16: migration 00016, forward-only, amended by ruling T3 (sub-item 4).
        - D17 and D18: the `arrival_exceptions` and `overflow_passes` tables. There is no email column on either.
        - D19: four email templates.
        - D20: audit actions (sub-item 5).
        - D21: the 14 operations (sub-item 5).
        - D22: a scan answers 200 with an outcome (`ok`, `unknown`, `wrong_place`, `void`, `exited`, `expired`) and every scan is audited.
        - D23: attendant invitation through the place, reusing the admin invitation code and accept page.
        - D24: one desk history keyset over desk stays and passes.
        - D25: `OverflowPlace.inside` and `issued_today`, required.
        - D26 and D27: the web attendant surface and the camera scanner (`BarcodeDetector`).
        - D28: print views render only from the once-dialog state and are cleared when it closes.
    3. User decision: Q1 (the driver's "pass page"). The user approved the plan without asking for a public page, so the plan's recommendation stands: no public pass page. The driver gets the pass by email (QR attached, code in text) or as the printed sheet. If the user wants the page, it is one added task (a public read endpoint and a page); the code would then sit in a URL.
    4. Rulings accepted while building (preflight F1 to F23 accepted as written, plus task rulings). The ones with lasting effect:
        - D16 amended (T3): `stays_desk_check` enforces both sides, so a device stay carries neither `issued_by` nor `plate_display`, and a desk stay carries both.
        - D6 rewritten (F4): the reopen does not take the driver's `users` row first. The order is `lots` (share) → `lot_occupancy` → the reservation → the driver's `users` row (`FOR NO KEY UPDATE`, T7, so the block undo needs no share-to-exclusive upgrade) → the status update, before any slot lock → slot loads → the space advisory lock → `spaces` → the block undo's `users` update → alerts → `arrival_exceptions` → `audit_log` → `outbox_messages`. It keeps the global rule that `users` comes after the reservation, so it cannot deadlock with the no-show job or a suspend; the plan's accepted suspend deadlock no longer exists.
        - Q1: no public pass page (sub-item 3).
        - T8: the server accepts the exception up to and including `arrival_at + 2h`. The web shows the action while `reopenable_until` is non-null and lets the server's `409 arrival_exception.not_eligible` (`too_late`) decide at the limit.
        - T9: a desk stay keeps the plate as typed (`plate_display`), as vehicles do. The normalized plate is not stored.
        - T17: the place picker label is `issued_today` (the server's capacity count) with "ocupados".
        - Reopen window times are aligned to 5 minutes (D3). The email says "hasta las 10:45", not the minute the admin clicked.
        - A pass's expiry (23:59 lot time) limits check-in only. Check-out works at any time (D13).
        - The attendant has its own JWT audience and route prefix (D15). A token minted for one audience is refused on the other (`401 auth.session_revoked`), even if a role set were misconfigured.
        - The scan code limit is 1 to 200 characters, not the plan's 1 to 40, so an 86-character reservation QR is answered `unknown` and audited instead of `422`.
        - No pass email column (D18, policies §1.8). The email travels only in the outbox row.
        - Ticket codes are shown in groups of four (`ABCD-EFGH-JKMN-PQRS`); the QR and the bare code are 16 characters.
        - F2: `User.role` gains `attendant`, because the web login and refresh parse the answer with a strict schema.
        - F9: `GET /v1/admin/users/{id}` answers `404 user.not_found` for an attendant; attendants are managed only on the place page.
        - F6: the `overflow_pass` email carries `qr_attached` like the reservation confirmation, so Brevo mode shows an attachment note instead of a broken image.
        - F7: the four `not_eligible` reason lines are web-only keys `admin.arrivalExceptions.notEligible.*`; only the nine `errors.*` strings are shared with mobile.
        - F12: an attendant invite for any existing account (including a pending driver registration) answers `409 user.email_taken`; unlike the admin invite, there is no takeover.
        - F18: the attendant web guard has a `place_unavailable` state, with a sign-out button.
    5. Contract additions, **pending the second developer's approval** (the list for this slice):
        - OpenAPI operations (14; each carried `x-mypark-pending: client-staff-desk` until its task served it, and none remains): `createArrivalException`, `listArrivalExceptions`, `admitAtDesk`, `issueOverflowPass`, `listDeskHistory`, `listOverflowPassesForPlace`, `voidOverflowPass`, `listPlaceAttendants`, `inviteAttendant`, `revokeAttendant`, `getAttendantMe`, `scanPass`, `checkInPass` and `checkOutPass`.
        - OpenAPI schemas: `ArrivalException`, `ArrivalExceptionRequest`, `DeskTicketRequest`, `DeskTicketResult`, `OverflowPassRequest`, `OverflowPass`, `OverflowPassResult`, `DeskEntry`, `Attendant`, `AttendantInviteRequest`, `AttendantMe`, `PassScanRequest`, `AttendantPass`, `PassScanResult` and `NamedRef`; the path parameters `OverflowPassId` and `AttendantId`; the responses `OverflowPassNotFound`, `AttendantNotFound` and `AttendantForbidden`. `AdminReservationDetail.arrival_exception` and `reopenable_until`; `OverflowPlace.inside` and `issued_today` (required); `User.role` gains `attendant`; the security scheme `attendantAuth` (a bearer token with the attendant audience).
        - Errcodes (nine): `arrival_exception.not_eligible`, `arrival_exception.exists`, `overflow_pass.not_found`, `overflow_pass.place_full`, `overflow_pass.place_unavailable`, `overflow_pass.invalid_state`, `overflow_pass.expired`, `attendant.not_found` and `attendant.place_unavailable`.
        - Audit actions: `reservation.arrival_exception`, `stay.desk_admitted`, the prefix `overflow_pass.` (`issued`, `voided`, `checked_in`, `checked_out`, `scanned`; entity type `overflow_pass`) and the prefix `attendant.` (`invited`, `invitation_reissued`, `invitation_accepted`, `revoked`; entity type `user`). The role `attendant` and the JWT audience `mypark-attendant`.
        - Email templates `reservation_reopened`, `desk_ticket`, `overflow_pass` and `attendant_invite`.
        - `@mypark/contracts`: the desk and attendant schemas, the widened `User.role`, the `ERROR_CODES` additions (now 118) and the desk fixtures.
    6. Known limits:
        - Migration 00016 takes `ACCESS EXCLUSIVE` locks, with validation scans, on `users`, `reservations`, `stays` and `outbox_messages` in one transaction. Run it at low traffic. The old API can return a brief burst of lock errors (`lock_timeout` is 1 s), and the migrate job should be rerun if it hits the migrator's lock timeout.
        - The mobile `403` for an attendant who signs in with the right password reveals that the account is an attendant. It is a UX guard: `client_kind` is set by the client, so it is not a security boundary (D14).
        - Revoking an attendant suspends the account and does not revoke its sessions, because the per-request session check already refuses a suspended user. The address stays taken (a re-invite answers `409 user.email_taken`), and there is no reactivate path. A future reactivate path would revive the old sessions, so it must revoke them.
        - A reopen from `expired_no_show` that lifts a block sets `reservation_blocked_until` to null. If an earlier block was still active and a later no-show extended it with `greatest`, the lift can erase the earlier block (it needs `block_days` above `window_days`). The superseded block is not restored.
        - Passes inside a retired place cannot be checked out: retiring a place does not refuse open passes, and the retire removes attendant access (D14). An admin voids them (void allows `inside`). One attendant request already in flight can finish after a retire.
        - Desk ticket and pass issue have no idempotency key. The UI guards double submits with an in-flight ref, but a replayed API call creates a second stay (and +1 occupancy) or a second pass.
        - The place detail page has no single-place read: it looks the place up in the first 100 live places, then in the first 100 retired ones. A lot with more places than that shows "not found" for the rest.
        - A reopened reservation's card shows the original arrival time, and only the email and the admin detail show the new bound.
        - The ticket delivery in the desk history comes from the `stay.desk_admitted` audit row (`after.delivery`), because a stay has no delivery column. A stay with no such row shows `print`. Audit rows are kept 2 years and stays 5 (policies §1.8), so a desk stay older than 2 years shows `print`.
        - The simulator console cannot pay a typed ticket code, so the demo covers the desk ticket's pay and exit with `TestDeskAdmit_PaysAndExitsAtPayStation`. A console action for it is a follow-up.
        - Camera scanning depends on `BarcodeDetector` (Chrome and Android). Safari on iOS has none, so it uses manual entry. The camera was only tested with a mock.
        - An exception for a reservation whose driver has since booked another live one is refused with `409 reservation.active_exists`; the admin waits until that booking ends.
        - Desk and pass plates are kept with the stay and the pass for the financial and access record (policies §1.8), and the walk-in email lives only in the outbox, for 90 days.
        - Carried minors (final review wave): a reopen-limit unit test at the limit and one nanosecond after; the desk history query applies its audit join after the limit but its per-branch work grows with the whole history; `getPlace` does not follow `next_cursor`; the mobile `admin_web_only` copy is shared by attendants.
    7. Deploy notes. Order: migrate job (00016), worker, API, web right after the API. Details in `docs/architecture.md` §15.
        - The worker goes before the API, because it must know the four new templates. An old worker marks an unknown template `dead`.
        - The migration is safe for the running old code: every new column is nullable or defaulted and every swapped check is looser. Run it at low traffic (sub-item 6).
        - `AdminReservationDetail` and `OverflowPlace` are strict zod objects with new required fields, so an old admin web bundle fails on the reservation detail and on "Lugares alternos" until the web is deployed.
        - The review APK needs no rebuild. The mobile app gained only error copy and the refusal of a non-driver session (`session.ts`); a driver's reads did not change. A rebuild is advised only to get the new error strings.
        - Roll forward, not back: the migration is forward-only.
    8. Demo: `docs/client-changes-demo-script.md`, "Slice 3 - Staff desk" (written, not yet run). The device checklist at the bottom of that section lists what only a device, a browser print or a screen reader can confirm.
53. M5 slice 1 (Demo-ready base), the resettable review and local environments for the final presentation (2026-12-18). Design: `docs/superpowers/specs/2026-12-02-m5-hardening-demo-design.md` (§5 slice 1). Plan: `docs/superpowers/plans/2026-12-02-m5-demo-ready-base.md` (D1 to D17, Q1, Q2). Branch `feat/m5-demo-base`, not merged (the user decides; no push). How to read this item: sub-item 1 holds the plan decisions as built, 2 the user and controller rulings, 3 the contract additions, 4 the accepted advisories, 5 the known limits, 6 the deploy notes, 7 the human actions, 8 the demo.
    1. Plan decisions, as built:
        - D1: the reset is one `TRUNCATE ... RESTART IDENTITY CASCADE` over every table in schema `public` except `goose_db_version`, read from `pg_tables`, in `cmd/seed` with `SEED_DEMO_RESET=true` (`internal/demo/reset.go`). It runs on the owner role (`MIGRATOR_DATABASE_URL`), because `mypark_app` has no DELETE on `stays`, `payments`, `reservations`, `refunds` and others, and no UPDATE or DELETE on `audit_log`. The base seed, the history and the demo states follow on one injected clock.
        - D2: guards in `config.LoadSeedDemo`, before any connection opens: `APP_ENV` explicitly `development` (the default is not trusted), a valid `MIGRATOR_DATABASE_URL`, `SEED_ADMIN_EMAIL` set, `SEED_SIMULATOR_FLEET=true`; `SEED_DEMO_STATES` is refused in production. Errors name variables, never values. Built with one more guard (sub-item 2.3): the two database URLs must name the same database.
        - D3: "same state" means the same rows and serial ids, with every pre-staged time at the same offset from the reset time T. Public ids, password hashes, QR nonces and tokens differ per run. Every session dies.
        - D4: demo states (`SEED_DEMO_STATES=true`), in their own transaction, skipped when `luis.demo@mypark.test` exists. Accounts (domain `mypark.test`): Ana Demo (`A100001`, part 1 fallback), Luis Demo (`A100002`, the no-show), Carla Demo (`A100003`, the event reservation) and Pedro Encargado (attendant, bound to "Parqueo Plaza Colonial", capacity 2). Pedro is seeded already accepted, not invited (preflight F9: an invite would need the email flow during the demo, while spec §5 item 3 of the design says "invited"). He signs in on the web only: a mobile login of an attendant answers 403.
        - D5: `SEED_DEMO_PASSWORD`, at least 12 characters, required with the states. Compose defaults to the dev-only `mypark-demo-2026`; review keeps it in the git-ignored `deploy/review/.env.demo`. Only the argon2id hash is stored.
        - D6: Luis's reservation is `expired_no_show`, arrival `floor5(T) - 30 min`, window `[arrival - 15 min, arrival + 20 min)`, fee RD$150.00 paid. The arrival exception stays eligible until `arrival + 2 h`, about 90 minutes after the reset.
        - D7: the pre-staged ticket stay entered 16 h before T (code `DEM0PA1DEX1T0001`, `demo.TicketCode`), inserted through the gate repository with `BumpOccupancy(+1)`. The seed marks no space occupied. The amount is RD$400.00 from T to T + 8 h: the daily cap applies **above** 14 h (at exactly 14 h the fee is RD$375.00), and at T + 8 h the stay reaches the 24 h overrun.
        - D8: Carla's reservation (A100003, tomorrow 10:00 lot time, card `4242 4242 4242 4242`) is booked through the real API by `scripts/demo/prestage.mjs` after the reset, so the closure's refund has a gateway charge. It is skipped if she already has an active one.
        - D9: the simulator's `POST /control/cars` accepts `ticket_code` (only with `credential: ticket`; normalized by trimming, dropping `-` and spaces and upper-casing, then `^[0-9A-Z]{16}$`). The car starts inside and held; on Leave it scans the code, pays cash and exits. `space` and `dwell_minutes` are refused with it (`422`, rule `excluded_with`), `lose_ticket` is refused on it, and the code is never logged (`sha256:<12 hex>`). As built, the inside car parks in a free space and its sensor reports occupied (sub-item 2.4), so the count and the map agree. A code that a pre-issued car of the active session still holds returns that car's id and admits nothing (final-review wave): the console's held list is client-only state and never shows the car prestage placed, so the operator adds the code again after "Iniciar" and gets the same car, never a second inside car on the same stay.
        - D10: console speed needs no code. Before the demo, start `idle` at speed 120, so the walk to the exit takes at most 5 seconds. Business time is the server's clock, so speed changes no amount. 2 heartbeats per second per device stay under the 100 per second device limit.
        - D11: `apps/mobile/src/services/clock.ts` is the one clock seam for `savedQr` and `useProactiveQrSave`. Tests pin it with `FIXED_NOW`. The fixture dates did not move.
        - D12: `npm audit fix` without `--force` (lockfile only): `cross-spawn` 7.0.6 to 7.1.2 and `ws` to 7.5.14 and 8.23.1. No version line of `expo`, `react-native`, `react`, `react-dom` or `jest` moved, and no override was needed.
        - D13: `npm run demo:reset -- local|review` (`scripts/demo/reset.mjs`). Local: stop `api`, `worker`, `simulator` and `web`; run the seed image with the reset switches and a fixed 8-week history; `up -d --build --wait` (the `--build` deviates from the plan, because the first real run used a stale simulator image that answered `422 unknown_field ticket_code`); then `prestage.mjs`. Review: the Q2 path (`docs/architecture.md` §15, "Demo reset"). In both modes the seed step fails unless its output has `demo reset applied`, `simulator fleet seeded` and `demo states seeded` or `demo states skipped`, because a stale image would ignore the switch and exit 0.
        - D14: after a reset, `api`, `worker` and `simulator` restart (the script does it), and every client reloads and signs in again. The live stream drops a frame whose `version` is not above the last seen, and the reset restarts `lot_occupancy.version`.
        - D15: the dev "Copiar código QR" button renders only when `NEXT_PUBLIC_DEV_QR_COPY === 'true'` at build time (sub-item 2.1). `apps/web/Dockerfile` has `ARG`/`ENV NEXT_PUBLIC_DEV_QR_COPY=false` and compose passes `${NEXT_PUBLIC_DEV_QR_COPY:-false}`. A build without the flag cannot render the button: the class literal `inset_0_0_0_1.5px_var(--color-status-stale)` is in `.next/static` with the flag (1 file) and absent without it (0 files). The review project's Vercel Production deployment carries `NEXT_PUBLIC_DEV_QR_COPY=true`; no other project or VPS build does. The local reset builds web with it (F7).
        - D16: the old demo scripts (`docs/m1-demo-script.md` to `docs/m4-demo-script.md`, `docs/client-changes-demo-script.md`) stay as milestone records, each with a pointer line to `docs/final-demo-script.md`.
        - D17: live registration uses a fresh address at the presenter's own inbox (`<name>+demo<N>@...`) and the plate `A200001`. On review, mail to `@mypark.test` bounces at Brevo, so the script shows the admin views instead. Locally, Mailpit catches everything. No password or verification code is shown in clear on the projector.
    2. User and controller rulings:
        1. Q1 = A (the user, 2026-12-02): the dev QR copy is gated on its build flag only. This **changes M3C-42**, which also required `NODE_ENV !== 'production'`; that check could never pass in a Vercel or compose build, because `next build` forces production. The review project's Vercel Production deployment carries `NEXT_PUBLIC_DEV_QR_COPY=true`; no other project or VPS build does. Slice 5's VPS readiness checklist must assert that no VPS build has it.
        2. Q2 (controller): the review Postgres has no public TCP proxy, and enabling one would expose it, so the review reset goes through the Railway `simulator` service: temporary seed variables, a seed build of the simulator service, then the restore (the full order is in `docs/architecture.md` §15, "Demo reset"). Nothing may assume a public database URL. `.env.demo` holds the private `*.railway.internal` URLs.
        3. Same-database guard (T3): `LoadSeedDemo` refuses a reset when `DATABASE_URL` and `MIGRATOR_DATABASE_URL` do not name the same database. The identity (host, port, database) comes from `pgconn.ParseConfig`, the parser the connection itself uses, so no differential between a URL parser and pgx can fool it. It fails closed: a parse error, a unix socket, a multi-host URL, an empty database name (pgx would default it to the user name) and the query keys `host`, `hostaddr`, `port`, `dbname`, `database` and `service` are all refused. It took four review rounds; each earlier version failed open in one of those cases.
        4. The inside ticket car parks in a space (T5): the simulator's `ArriveInside` schedules the normal `park` step, so the car takes a free space and reports its sensor occupied, and frees it on Leave. Without it the pre-staged car showed count 1 and map 0.
        5. Task 5b, the simulator frees stale occupied sensors on session start. Root cause, from the 2026-12-02 review incident (gate count 1 against 11 sensor-occupied spaces, a `sensor_drift` alert open since 2026-12-01): a console "Stop now" forgets the cars while their stays stay active and their sensors stay occupied, then an admin force-closed 10 stays (occupancy 11 to 1) without touching sensors. The simulator assumed every space free at session start and never re-reported, so the phantom sensors never cleared. It was not a server bug and not the deploy. Fix: on session start (a scenario start or the implicit session of an inject), before the engine runs, the simulator reads the lot's spaces from the public spaces endpoint and sends `occupied: false` for every space the API shows occupied that no simulated car holds, paced at 20 ms (50 per second, under the 100 per second device limit). Best effort: a read or send failure is skipped.
        6. Task 8 restore order (opus review, five rounds). A service left in seed mode wipes the database on its next deploy, and `CMD` is a build ARG in `Dockerfile.railway`, so a plain redeploy does not switch binaries. The order: stop `api` and `worker` first (R1: the worker writes between the truncate and the seed); snapshot the simulator variables; set the temporary seed variables from `.env.demo` through stdin with `--skip-deploys`; build the seed on the simulator service; **wait for the seed by its deployment id** (not "latest": variable deletes start new deployments) until the three proof lines appear; **neutralize** with `variable set --skip-deploys` only (`SEED_DEMO_RESET=false`, then `CMD=simulator`, every other touched key back to its snapshot value or a harmless one); rebuild the simulator and wait for that id to be SUCCESS; only then **delete** the keys that had no snapshot value, and wait until the latest simulator deployment (the one the deletes start) is SUCCESS; redeploy `api` and `worker`. A rebuild that does not reach SUCCESS leaves the keys neutralized and `api` and `worker` down (sub-item 5). Interrupts: Ctrl+C or SIGTERM only raises a flag; the step in flight settles, one memoized cleanup runs, then exit 130. If the seed deployment cannot be identified, or does not finish within 5 minutes, nothing is touched and `api` and `worker` stay down, with the exact recovery commands printed. A snapshot that already holds `CMD=seed` or a temporary seed key is refused with the same recovery text. The script uploads the local checkout, so it refuses a dirty `apps/server` and a branch other than `main` (`--allow-branch` overrides), and requires `APP_ENV=development` on `simulator` and `api`.
        7. F3: the Railway path is the review path, not a "fallback". F7, as built: `reset.mjs` passes `NEXT_PUBLIC_DEV_QR_COPY=true` to the local `up -d --build --wait` unless the operator set the variable, so the local web keeps the copy button after every reset and no separate flagged build is needed. F9: Pedro is seeded accepted (D4). F10: the daily cap applies above 14 h (D7).
    3. Contract additions, **pending the second developer's approval**:
        - `InjectCarRequest.ticket_code` in `apps/server/api/openapi.yaml` (`type: string`, `pattern: '^[0-9A-Z]{16}$'`, applied to the normalized form), `packages/contracts/src/openapi.d.ts` regenerated, and the web `injectCarSchema` field. An older simulator answers `422` to the field, so the order in sub-item 6 matters. Its description also says that a code already inside returns that car's id and adds no car (D9; final-review wave, `openapi.d.ts` regenerated again).
        - The validation rule `excluded_with` in `VALIDATION_RULES` (`packages/contracts/src/m1/validation.ts`) and its `validation.*` message in all four locale files (web and mobile, es-DO and en). The simulator emits it for `space` and `dwell_minutes` next to `ticket_code`, and `m1/validation.test.ts` requires every server rule to be listed. The copy is ticket-specific.
        - Web-only copy `simulator.inject.ticketCode` and `ticketCodeHint` (es-DO "Código del ticket (opcional)"). No shared namespace changed.
        - A behavior change, not a schema: the M3C-42 copy gate (sub-item 2.1).
    4. Accepted audit advisories: the gate is `npm audit --omit=dev --audit-level=high`, and it passes. 20 moderate advisories remain (the `minimatch` chain under `@expo/fingerprint` and `expo`); the only fix is a major downgrade. Revisit in slice 5. The `expo install --check` patch drift (expo 58.0.26 to ~58.1.1, expo-router, expo-splash-screen, expo-dev-client, jest-expo) is unchanged and stays deferred to slice 5.
    5. Known limits:
        - A reset ends every session, and every client must reload and sign in again (D14). The review reset stops `api` and `worker`, but a write from any other source in those seconds can fail.
        - The time windows: the arrival exception for Luis works for about 90 minutes after the reset, and the pre-staged ticket owes RD$400.00 only until 8 hours after it. The reset day must equal the demo day: Carla's "tomorrow 10:00" and the part 2 closure both mean the day after the reset. Reset at most 60 minutes before presenting.
        - Brevo bounces mail to `@mypark.test` on review (D17).
        - The pre-staged car occupies no space in the seed (D7); the simulator parks it when the first session starts. Until then the gate count is one above the map. The console's held list is client-side, so the presenter adds the code again after "Iniciar" (`docs/final-demo-script.md` pre-flight step 6); the simulator returns the same car (D9).
        - An inside ticket car in a full lot gets no space and sends no sensor event, so the count and the map disagree. It does not happen in the demo.
        - A takeover of a resyncing implicit session can exceed the web BFF's 5 second simulator timeout (the resync takes up to about 6 seconds for 280 stale sensors). The scenario still starts. The spaces are read twice per start, and a send failure shows only in the event log.
        - The Task 8 window: a non-zero `railway up` (a Ctrl+C killing the CLI) whose upload Railway accepted, while `deployment list --limit 1` does not show it yet, restores without waiting. If `deployment list` is not newest-first or lags, this window widens.
        - A cleanup can take up to about 10 minutes (the seed wait plus the rebuild wait, 5 minutes each). A second Ctrl+C cannot stop a hung cleanup (only a kill can), and it kills the step in flight; if that lands on the neutralize of `SEED_DEMO_RESET` or `CMD`, `api` and `worker` stay down (safe) and the operator follows the recovery text.
        - The variable deletes have no `--skip-deploys` in Railway CLI 5.75.0, so each delete can start a non-reset simulator build. A reset that fails after the truncate leaves the database empty: run it again.
        - The review reset takes about 10 minutes and the local one about 3 (it rebuilds images). Locally it needs `POSTGRES_PORT=5433` on this machine.
        - Review mode, `railway redeploy` after `railway down` is unverified on a deployment that `down` marked REMOVED; the script falls back to `railway up apps/server --path-as-root --service X --ci`, which rebuilds from the local checkout. R1, as built in the final-review wave: when the simulator rebuild does not reach SUCCESS (its `up` exits non-zero, or its deployment ends FAILED or CRASHED), the cleanup leaves the temporary keys neutralized and not deleted and does **not** redeploy `api` or `worker`, because the old seed deployment is still the active one and Railway may restart it (restart policy ON_FAILURE) with the reset on; the error says to rebuild the simulator, wait for SUCCESS, then redeploy `api` and `worker`, and an interrupted run logs that `api` and `worker` are still down. A seed that ended FAILED or CRASHED followed by a good rebuild still brings the writers back, and the error says the database may be empty and to run the reset again. After the deletes, the script waits until the latest simulator deployment is SUCCESS before the writers and prestage; if a delete starts no deployment, or Railway lists it late, that wait sees the rebuild's SUCCESS and goes on (dry-run item (e)).
        - Carried minors: the same-database identity ignores `search_path` and `options`; the no-show window constants are hardcoded instead of read from the seeded policy; upper-casing folds `ı` and `ſ` in a ticket code; the web console has no compile-time assignability check from `InjectCarValues` to `InjectCarRequest`; the local migrator password appears in docker argv; prestage treats a pending reservation as staged and reads "already held" from the event log of the current simulator process only.
    6. Deploy notes. No migration. Order:
        1. Simulator first (it accepts `ticket_code`), then the web (it sends it): an old simulator answers `422` to the new field, and an old web never sends it.
        2. Set `NEXT_PUBLIC_DEV_QR_COPY=true` as a build variable on the **review** Vercel project's Production environment: the review project's Vercel Production deployment carries `NEXT_PUBLIC_DEV_QR_COPY=true`; no other project or VPS build does. Confirm it. The flag is inlined at build time, so redeploy the web after setting it.
        3. Rebuild the review APK. Task 11 uses a build from this branch (the installed one was built from `feat/pooled-hold-visibility` and rejects the slice 2 reservation shape); after the merge, rebuild from `main`.
        4. After the reset code is deployed, run `npm run demo:reset -- review` once, from a clean `main`. That also clears the 11 phantom sensors of the 2026-12-02 incident; the user chose to wait for it instead of repairing the review environment by hand.
        5. The seed image is used only by the reset. The review reset needs the Railway CLI (5.75.0 syntax), `deploy/review/.env.demo` (from `deploy/review/demo.env.example`, including `REVIEW_API_URL` and `REVIEW_SIMULATOR_URL`), and `APP_ENV=development` on `simulator` and `api`.
    7. Human actions:
        - Move Railway `mypark-review` from Trial to Hobby before the first rehearsal. On Hobby, a dedicated seed-job service would replace the borrowed simulator service and remove most of the restore logic in sub-item 2.6.
        - Verify a new Brevo sender and set it as `SMTP_FROM` on the review worker.
        - Turn on two-factor authentication on Vercel.
        - Revoke the admin mobile session that the 2026-12-02 investigation left behind (login 20:03:05Z). The reset also kills every session.
        - Fill `deploy/review/.env.demo` with the private database URLs and the other keys.
        - Run the review dry-run checklist once (Task 11): (a) whether `railway variable set KEY --stdin` accepts an empty value from stdin; (b) whether `railway deployment list --limit 1` is newest-first and shows the `up --ci` deployment by the time the CLI returns; (c) whether `railway redeploy` works after `railway down` (otherwise the `up` fallback runs); (d) what the simulator service's restart policy does with a seed that exits 0 or crashes; (e) whether `railway variable delete` starts a simulator deployment; (f) that the simulator service's Railway healthcheck path is `/healthz` or none: the simulator's `/readyz` polls the API, which is down during the reset, so with `/readyz` the rebuild would never reach SUCCESS. Also confirm that adding the code `DEM0-PA1D-EX1T-0001` again after "Iniciar" lists the same car id the reset logged.
    8. Demo: `docs/final-demo-script.md` (written, not yet run). The first full run on the review environment (Task 11) is a human step, followed by the CI run, the final review and slice 2 (analytics filters).
54. M5 slice 2 (Analytics filters), client feedback at the last review: "there should be more optional filters for each item being measured and downloaded, since for some items only a download option is visible—which implies downloading everything". Every Reportes item gets its own optional filters, applied on the server, and each CSV carries exactly the filters of its view. Design: `docs/superpowers/specs/2026-12-02-m5-hardening-demo-design.md` (§5 slice 2). Plan: `docs/superpowers/plans/2026-12-02-m5-analytics-filters.md` (D1 to D19, Q1). Branch `feat/m5-analytics-filters`, not merged (the user decides; no push). How to read this item: sub-item 1 holds the plan decisions, 2 the user ruling, 3 the decisions made during execution, 4 the contract additions, 5 the D18 timing, 6 the known limits, 7 the deploy notes, 8 the demo.
    1. Plan decisions:
        - D1: compatibility. A new response key appears only when a new parameter asks for it, so with no new parameter every JSON answer has exactly the M4 keys and an old web still parses it (the M4 schemas are strict).
        - D2: list parameters (`weekdays`, `status`, `refund_reason`, `source`, `method`) are one comma-separated value. Duplicates drop and the list is sorted; a full set normalizes to "no filter", except `refund_reason`, whose full set still drops reservations without a reason.
        - D3: validation answers `422 validation.failed` with the rules `oneof`, `integer`, `min`, `max` and `after` (`hour_to` after `hour_from`). The range is checked first. `VALIDATION_RULES` does not change.
        - D4: `bucket` (occupancy only) is `5m`, `1h`, `1d` or `1w`; absent means the automatic choice. A bucket finer than the range allows is `422 analytics.range_invalid` with `details.reason = "bucket_too_fine"` (`5m` up to 7 days, `1h` up to 92 days). `1w` starts on Monday in the lot time zone.
        - D5: weekday and hour predicates read `captured_at` in the lot time zone, with ISO weekdays (Sunday is 7) and the half-open window `[hour_from, hour_to)`. The nil-slice guard is `coalesce(cardinality(...), 0)`. On the heatmap an excluded cell has no data; the CSV keeps all 168 rows. Peaks takes `weekdays` only.
        - D6: peaks `n` is 1..20 on the server (5, 10 or 20 on screen). The peaks CSV gains a last column `times_full`; with no ranked cell it has one row that holds only the count.
        - D7: reservations filter `status` and `refund_reason` (both must match). `confirmed` keeps its M4 meaning, "ever confirmed". `group` is `day`, `week` or `month`; the first and last period are clipped to the range. The totals and `no_show_rate` come from the filtered rows.
        - D8: reservations without `group` keep today's `ReservationMetrics`; with `group` the answer is `ReservationPeriods` with four more counters (Q1). The CSV always has one fixed header, per day without `group`.
        - D9: revenue `source` is computed in SQL (`reservation`, `ticket`, `desk_ticket`); `method` filters the payment's method, and a refund follows its payment. The three lines stay fixed, and a filtered-out line shows 0. `group` is `none`, `day`, `week` or `month`, and the CSV always has one fixed header with three rows per period.
        - D10: a parameter counts as a filter only when it changes the rows or the data. Reservations `group=day` does not count. `Narrowed`, the audit row and the file name use this one rule.
        - D11: with at least one counting parameter, the CSV name becomes `mypark-<table>-<from>-<to>-f<8 hex>.csv`, where the hex is the start of the SHA-256 of the normalized query string. The audit row's `filters` maps a file back to its filters.
        - D12: Go shape. One `Filters` value is parsed per request (`ParseFilters`), and the view and its CSV call the same loader.
        - D13: web URL. The item parameters are prefixed per item (`occ_`, `hm_`, `pk_`, `res_`, `rev_`) and survive a range change. An invalid URL value, or a bucket too fine for the range, falls back to its default without a request.
        - D14: `analyticsSearch` is the only query builder, so the CSV carries the view's filters. The controls update a draft at once and write the URL 400 ms after the last change, merged into the latest URL. Each item refetches alone.
        - D15: every CSV column is on screen: the history table gains "Disponibles (promedio)" and "Muestras", the heatmap cells show their sample count, the peaks table gains "Muestras", the reservations table is always visible with every D8 column, and a grouped revenue shows a period table.
        - D16: new copy only under `admin.reports.*` (web only). Statuses reuse `reservations.status.*` and refund reasons reuse `admin.reservations.refunds.reason.*`, both read-only, so the shared parity does not change.
        - D17: the rate limit `AnalyticsReadUser` (30 per minute per admin, shared by the 10 routes) is unchanged.
        - D18: no index and no migration (the timing is in sub-item 5).
        - D19: deploy the API, then the web (sub-item 7).
    2. User ruling: Q1 = A (the user, 2026-12-02). The reservations answer carries four more counters: `pending_payment`, `awaiting_arrival`, `checked_in` and `expired_unpaid`, so the table adds up to `created`.
    3. Decisions made during execution:
        - The revenue `method` filter: `payments_gateway_check` allows `gateway_sim` only on `reservation_fee` payments, so every parking payment (stays) is cash. `method=gateway_sim` can only match the fee line.
        - A disabled bucket option shows its hint as visible text, "(No disponible para este rango)", plus a `title`, because a native `<option>` cannot hold sr-only markup.
        - The completed status chip reads "Completada" (the shared `reservations.status.completed` key, read-only per D16); the reservations table column reads "Completadas".
        - BFF: each list parameter is one comma-separated value. A repeated key or an empty item is a `pattern` 422 at the BFF. Go keeps only the first value of a repeated key.
        - The web always sends peaks `n`.
    4. Contract additions, **pending the second developer's approval**:
        - New query parameters on the 10 analytics routes (the five views and their `.csv` twins), in `apps/server/api/openapi.yaml` and `packages/contracts/src/m4/analytics.ts`, with `packages/contracts/src/openapi.d.ts` regenerated: `bucket`, `weekdays`, `hour_from`, `hour_to`, `status`, `refund_reason`, `group`, `source` and `method`, each only on the routes where the design table lists it.
        - `granularity` `1w` (only with `bucket=1w`).
        - The `bucket_too_fine` reason on `analytics.range_invalid`.
        - `ReservationPeriods` and `RevenueReport`, returned only when `group` asks for them (D1).
        - `after.filters` in the `analytics.exported` audit row (D10).
        - The file-name suffix `-f<8 hex>` (D11).
        - CSV header changes, with the same header whatever the filters:
            - reservations (D8): `period_start,period_end,created,confirmed,pending_payment,awaiting_arrival,checked_in,completed,cancelled_with_refund,cancelled_without_refund,expired_unpaid,expired_no_show,fee_revenue_cents,fee_revenue_dop`;
            - revenue (D9): `period_start,period_end,kind,credential_kind,payments,gross_cents,refunds_cents,net_cents,net_dop`;
            - peaks (D6): a last column `times_full`.
    5. D18 timing: 10 filtered reads (5 views and 5 CSVs, every filter) on a 366-day range took 153.98 ms in `TestAdminAnalytics_SeededHistory`, on a Windows host with Docker `golang:1.27` and `postgres:18` in Docker. The seed holds only 8 weeks of history, so this is **not** a year-scale figure. No index was added.
    6. Known limits:
        - No split by level or block (design §2 non-goal).
        - `1w` buckets can start before `from` (the first Monday), but their samples come only from the range.
        - The filters do not narrow the 366-day range check.
        - If the range changes within 400 ms of choosing a bucket that the new range forbids, the bucket select can keep showing the forbidden option while the view and the CSV use automatic. It is display only; no wrong data.
        - The URL merge when the timer fires reads `window.location.search` and relies on `router.replace` having updated it (D14).
        - The 30 per minute budget is shared by the 10 routes. A page load spends 5; the debounce keeps a burst of clicks to one request per item.
    7. Deploy notes. No migration, and no worker, simulator or APK change. Order: the API MUST be live before the web (D19). An old web keeps working against the new API (D1), but a new web against the old API does not: the M4 handler ignores unknown parameters, so Reservas always fails (the new web always sends `group=day`, the old API answers the M4 shape and the strict `reservationPeriodsSchema` rejects it), Revenue fails the same way whenever a group is set, and every other section silently ignores its filters (the chips look active, but the view and the CSV hold everything and the file name has no filter suffix). Rollback rule: roll the web back before the API, never the API alone.
    8. Demo: `docs/final-demo-script.md` Part 2, step 3b (written, not yet run).

### 10.3 Open questions

None at this time. New questions are added here with a default to use if unanswered.

### 10.4 Pending inputs

| Input | Owner | Needed by |
|---|---|---|
| Official Banreservas brand assets (logo files, exact hex values) | Team | M4 (placeholders until then) |
