# Client changes (items 3–7): spaces and places, assigned space, staff desk — design

Date: 2026-11-28. Status: draft for approval. Approach A (one design, three vertical slices) chosen by the user on 2026-11-28.
Source: the client's feedback after the M4 review (7 items). Items 1 and 2 (collapsible admin menu, shared data tables) are designed in `2026-11-27-admin-nav-and-data-tables-design.md` and built on `feat/admin-nav-tables`. This document covers items 3 to 7.

## 1. Intent

The client reviewed M4 and found that the lot is hard to read and that staff have no way to handle the everyday exceptions of a real garage. In their words:

- **Item 3.** The occupancy map "was not very clear — specifically, identifying which parking space was which". The facility has four levels; they should be clearly marked, with garage-style numbering "so that users know which floor they are on and which range of parking spaces is located on that specific level".
- **Item 5.** "The system should clearly indicate to the user exactly which parking space has been assigned to them." A new color or symbol marks reserved spaces; the reservation and QR screens show the assigned space.
- **Item 6.** "The total number of spaces is not fixed at 280; capacity might occasionally increase through arrangements with other locations." Administrators must be able to add spaces and say which block each belongs to.
- **Item 4.** An "incidents" module so staff can excuse a driver who arrived late for a valid reason (for example, a queue at the entrance) and let them proceed.
- **Item 7.** Walk-in drivers who pay the standard rate are not tracked when the kiosks are not used. Staff need a module to issue a code and email it; it is also the fallback when the kiosks fail.

**Why now:** all of it is needed for the M5 demo (Dec 14–18, 2026).

**Success:** at the demo, a driver books, sees "your space: N2-A · E087" on the card and the QR, and finds it on a map that shows levels, blocks and codes; a space taken by someone else is replaced and the driver is told; an admin excuses a late arrival and the driver's QR works again; a staff member admits a walk-in at the desk and emails the ticket; a driver sent to a partner location is checked in there by scanning the QR in MyPark.

## 2. Decisions made by the user (binding)

| # | Decision |
|---|---|
| U-1 | Approach A: one design, built as three vertical slices (Go + web + mobile each), in the order Spaces and places → Assigned space → Staff desk. |
| U-2 | A specific space is chosen and shown at booking, but held (and shown as "reservado") only during the reservation's arrival window `[arrival − 15 min, arrival + 20 min)`. Outside the window, walk-ins may use it. |
| U-3 | If another car is in the assigned space when the window opens, or at any point during the window before the driver is admitted, the driver gets another space assigned. |
| U-4 | Drivers can see the "reservado" status on the map. |
| U-5 | The system never assigns an accessible space unless the driver asks for one. |
| U-6 | Extra capacity comes from partner locations ("a different kind of place"), not new levels in the building. A partner location is a simple overflow place: staff send drivers there; MyPark does not run its gates, sensors, bookings or live map. |
| U-7 | At an overflow place, the driver is identified by a QR that the place's staff scan in MyPark, and MyPark records the arrival and the exit. When staff add a place they enter its location for the driver. |
| U-8 | Deleting a space retires it: hidden and archived read-only, with its history kept. |
| U-9 | Space codes are typed by staff (for example `S…` for a basement unit, `E…` for a parking space); there is no automatic numbering. |
| U-10 | Any admin can log an arrival exception (the client's "incident"). |
| U-11 | An excused late arrival reopens the same reservation, so its QR works again for a short window. |
| U-12 | The walk-in desk emails the ticket number the driver uses to pay and exit. |
| U-13 | Staff may give a walk-in a printed ticket instead of an email, but the transaction is always recorded. |
| U-15 | When a reassignment finds no free space (the lot is physically full of overstaying cars, an accepted limit in spec §10 item 4), the reservation and its QR stay valid, the driver is told "Tu espacio se asignará al liberarse uno" (email and card), the first space that frees up is assigned, and an alert is opened for staff. |
| U-16 | A walk-in admitted at the desk is recorded as already inside (staff let the car through by hand, the kiosk-failure case): it counts toward occupancy at once and is refused when the lot is full. There is no "open barrier" action. |
| U-14 | The placeholder layout for the Banreservas building: four levels (Nivel 1–4) of 70 spaces, two blocks (A, B) of 35 per level, continuous numbering: Nivel 1 = E001–E070 (A E001–E035, B E036–E070), Nivel 2 = E071–E140, Nivel 3 = E141–E210, Nivel 4 = E211–E280. Existing codes do not change. The client will send the real layout later; it is data, edited in the admin. |

## 3. Goals, non-goals, anti-goals

Goals
- G1. Levels and blocks as data; every space belongs to one block; the map (web and mobile, driver and admin) shows levels, blocks, visible codes and a "reservado" state.
- G2. Admin CRUD for levels, blocks and spaces (create, edit, retire), with codes typed by staff.
- G3. Admin CRUD for overflow places with a location the driver can open in a map app.
- G4. Each reservation has one assigned space, shown on the card, the QR screen, the confirmation email and the admin detail; held only in the arrival window; reassigned when taken; accessible only when asked.
- G5. Arrival exceptions (the client's "incidents"): any admin can excuse a late arrival and reopen the reservation for a short window; exceptions are listed and audited.
- G6. Staff desk: admit a walk-in with a ticket (email or print), or send a driver to an overflow place with a QR pass (email or print); every transaction recorded.
- G7. Overflow check-in: overflow staff scan the pass QR in MyPark to record arrival and exit; the place's count of drivers inside is visible.

Non-goals
- Running a partner location like the main lot (gates, sensors, live map, bookings there). Multiple full lots stay Phase 3.
- Charging at the overflow place in MyPark. The partner charges by its own means; MyPark records arrival and exit only.
- Online payment of the walk-in's hourly fee (Phase 2). The ticket is paid at the pay station as today.
- Drivers choosing their own space.
- Real hardware at the desk (printer drivers, scanners). Printing uses the browser's print dialog; scanning uses the phone camera in the browser, with manual code entry as a fallback.

Anti-goals
- A reserved space that blocks walk-ins for hours or days (U-2 prevents it).
- Losing history: a retired space, level or block still resolves in old stays, reservations, audit rows and reports.
- A staff shortcut that admits or excuses without a record: every desk, arrival-exception and overflow action writes an audit row with the acting admin and a reason where the M4 rules require one (M4-7).
- Changing how much is reserved: the 30% reservation cap and the capacity guarantee stay exactly as today; only *which* space becomes visible.

## 4. Constraints

- Contract-first (`openapi.yaml` → `gen:contracts` → Go → clients). UI copy only via i18n (es-DO default, en), web/mobile parity. Tokens-only styling. No horizontal overflow at 360 px web / 360 dp mobile (`check:layout`). Business time from `clock.Clock`, never SQL `now()`.
- Deploy order: worker before API (new jobs and migrations).
- Admin lists use the shared `DataTable` from `feat/admin-nav-tables`, which must be merged first.
- The existing spaces endpoint pages by code (`feat/admin-nav-tables`); the new level/block fields extend it.
- The demo date fixes the scope; slice 3 is the cut line (section 11).
- Superseded decisions, recorded in spec §10: FR-RES-2 ("pool-based, never a specific space") becomes "pool-based capacity with an assigned space shown to the driver"; M2B-23 ("no row or zone labels") is replaced by levels and blocks; the unmerged branch `feat/pooled-hold-visibility` becomes obsolete (its "N spaces held" line may be reused).

## 5. Approaches

- **A. One design, three vertical slices (chosen).** The three requests share one data model (levels, blocks, spaces, places); one design keeps it consistent, and each slice ships Go + web + mobile together.
- **B. One design per item.** Easier to reorder, but items 3, 5 and 6 would each invent their own version of the space model. Rejected.
- **C. Demo-only shortcuts** (levels drawn in the UI, no data). Rejected: it breaks the first time the client adds a space.

## 6. Data model

### 6.1 Levels, blocks, spaces (slice 1)

- `lot_levels(id, public_id, lot_id, code text, name text, sort int, retired_at)` — code unique per lot (e.g. `N1`), name for display (e.g. "Nivel 1").
- `lot_blocks(id, public_id, level_id, code text, name text, sort int, retired_at)` — code unique per level (e.g. `A`), name e.g. "Bloque A".
- `spaces`: add `block_id` (not null after backfill) and `retired_at`. `code` stays the identity shown everywhere; it becomes staff-typed, pattern `^[A-Z0-9-]{1,10}$` (upper-cased on input), unique per lot **including retired spaces**, so an old record never becomes ambiguous.
- Migration backfills the U-14 placeholder layout for the pilot lot (4 levels × 2 blocks, codes E001–E280 placed by number). Existing `kind` (`standard`/`accessible`) and `status` stay.
- **Simulator (developer call).** The simulator stops hard-coding 280 spaces and `E%03d`: it reads the lot's live spaces, so an admin-created space (e.g. `S001`) gets a simulated sensor and can become occupied in the demo; a retired space stops being simulated.
- **Capacity.** `lots.capacity` stays the stored number every capacity rule reads; space create/retire updates it in the same transaction (count of non-retired spaces). Effective capacity is still `capacity − out_of_service`.
- **Retire (U-8).** Allowed only when the space is not occupied. The space disappears from the map and the public counts; it stays visible (read-only, "Retirado") in the admin list with a filter, and everywhere history refers to it. Reservations assigned to it are reassigned at once (6.2). Retiring may not push held reservations above the 30% cap of the new capacity for any future slot: the request answers 409 with the first conflicting slot. A retired code cannot be reused. Levels and blocks retire the same way, only when they hold no live spaces.

### 6.2 Assigned space (slice 2)

- `reservations.space_id` (nullable for history before this change; set for every new confirmed reservation) and `reservations.accessible_requested boolean default false`.
- **Choice at confirmation** (inside the existing pay transaction, after the capacity checks): a non-retired, in-service space of the right kind (`accessible` only when requested, U-5; otherwise `standard`) with no other confirmed reservation whose hold window overlaps. Among those, prefer the lowest level/block sort and then code, so assignments cluster. If none of the requested kind is free for the window, the booking is refused with a new code `reservation.no_accessible_space` (accessible only). A standard booking always gets an assignment at confirmation, because the capacity guarantee counts held reservations per slot; it can still find the lot physically full later (U-15).
- **Hold (U-2).** During the window, if the assigned space is free it is shown as `reserved` on every map; the public available count is unchanged (holds are already subtracted).
- **Reassignment (U-3).** A worker job (every 30 s, `assigned_space_guard`) and the sensor event path check confirmed reservations whose window is open and whose driver is not admitted: if the assigned space is occupied, out of service or retired, pick another by the same rule, store it, write an audit row (`reservation.space_reassigned`, actor system), bump the occupancy version, and send the driver an email ("your space changed from E117 to E121"). The QR stays valid (the gate checks the reservation, not the space).
- **No free space (U-15).** If the job finds no eligible space, it clears `space_id` (the reservation stays `confirmed`), emails the driver "Tu espacio se asignará al liberarse uno", opens a `space_unassigned` alert (a new kind in the slice-4 alerts module), and keeps trying on every run and on every sensor "free" event; the first eligible space is assigned, the driver is emailed it, and the alert resolves automatically. The card shows "Asignando espacio…" meanwhile. `space_id` may therefore be null on a confirmed reservation in this state.
- **Accessible reservations (developer call).** They are only ever reassigned to another accessible space; if none is free they go to the U-15 state, never silently to a standard space.
- **Window times** come from the policy in force (`early_arrival_min`, `arrival_grace_min`), not fixed numbers; 15/20 are today's values.
- After admission the reservation's space is no longer "reserved"; it is whatever the sensor says.
- Lock order follows the existing global order; the reassignment takes the reservation lock before reading spaces.

### 6.3 Overflow places (slices 1 and 3)

- `overflow_places(id, public_id, lot_id, name, address text, maps_url text, latitude, longitude (optional), capacity int > 0, active bool, created_at, updated_at, retired_at)`.
- `overflow_passes(id, public_id, place_id, plate, email (nullable), qr_token_hash, issued_by, issued_at, checked_in_at, checked_in_by, checked_out_at, checked_out_by, voided_at, status issued|inside|exited|void, delivery email|print)`.
- A place's "inside" count = passes with status `inside`. Issuing a pass is refused when `issued + inside` (not exited, not void, issued today) reaches the place's capacity.

### 6.4 Arrival exceptions (slice 3)

The client calls this module "incidents". In the code it is named **arrival exceptions** (UI: "Excepciones de llegada"), because "incident" already names a kind of alert in the spec (FR-GATE-2).

- `arrival_exceptions(id, public_id, lot_id, reservation_id unique, reason text, reopen_minutes int, previous_expired_at timestamptz, created_by, created_at)`. One exception per reservation (developer call): a reopened reservation that is missed again cannot be reopened a second time.
- Reopening clears the reservation's `expired_at` and sets it back to `confirmed`; the original expiry is kept in `previous_expired_at`, so the status check constraints hold and history is not lost.
- If the reopened window closes without admission, the no-show job expires it again (`expired_no_show`); it counts **once** toward the 3-in-30-days block (the block query counts reservations, not expirations).

### 6.5 Desk tickets (slice 3)

- `stays` gains `issued_channel text ('dispenser' | 'desk')` and `issued_by` (admin id, desk only). A desk stay is created already inside (U-16): the state that a dispenser stay reaches after the entry barrier, with `entered_at = now`. The walk-in's email is not stored on the stay; it is used only to send the ticket through the outbox, which keeps it for the outbox retention (90 days).

## 7. Behaviour

### 7.1 Map (item 3, slice 1; reserved state in slice 2)

- The spaces snapshot (public and admin) gains `level` (code, name), `block` (code, name) and a `reserved` flag; mobile and web stop hard-coding 280.
- Driver map (web and mobile): a level switcher (tabs/segmented control) "Nivel 1 · E001–E070" (range computed from the block's first and last code in sort order); inside a level, one section per block "Bloque A · E001–E035"; every cell shows its code. Free, occupied, out of service as today, plus **reservado**: a distinct color token with a symbol (not color alone) and a legend entry. The driver's own assigned space is highlighted on their own map.
- The home screen preview shows the driver's level (or Nivel 1) instead of the first 40 spaces.
- Accessible spaces keep their accessible symbol.
- Admin Espacios: the same map plus the paged list (DataTable) with level/block/status filters.

### 7.2 Spaces, levels, blocks admin (item 6, slice 1)

- Pages under Configuración: "Niveles y bloques" (tree or two DataTables) and "Espacios" (existing page, gains Create, Edit, Retire).
- Create space: code (typed), block, kind. Edit: block and kind (code is immutable once used; a typo is fixed by retiring and creating). Retire: reason, confirmation, the 409 rule in 6.1.
- All actions audited (`space.created`, `space.updated`, `space.retired`, `level.*`, `block.*`).

### 7.3 Overflow places admin (item 6, slice 1)

- Configuración → "Lugares alternos": DataTable with name, address, capacity, inside count, active. Create/edit: name, address, a maps link (paste from Google Maps) and/or coordinates, capacity, active. Retire like spaces.
- The driver sees the place's name, address and an "Abrir en mapas" link on the pass email and the pass page.

### 7.4 Reservation screens (item 5, slice 2)

- Card, QR panel, confirmation email and reminder email: "Tu espacio: E087 · Nivel 2 · Bloque A", a "Ver en el mapa" link that opens the map on that level with the space highlighted, and the note "Si alguien lo ocupa, te asignamos otro y te avisamos".
- Reservation form: an "Necesito un espacio accesible" checkbox (U-5).
- Admin reservation detail shows the assigned space and its reassignment history (from the audit rows).

### 7.5 Arrival exceptions (item 4, slice 3)

- From the admin reservation detail, for a reservation `expired_no_show` (or confirmed with the window closed and no admission) whose arrival was at most 2 hours ago: "Registrar excepción de llegada". Fields: reason (required, M4-7 rules), reopen minutes (default 15, 5–30).
- Effect, in one transaction: the reservation returns to `confirmed` with a new hold window `[now, now + reopen_minutes)`; the no-show forfeit is undone (the fee stays paid, no refund) and the no-show does not count toward the 3-in-30-days block; a space is assigned again (6.2); capacity is checked like a new hold (refused with the existing capacity error if the lot cannot take it); an incident row and an audit row are written; the driver gets an email "Tu reserva fue reabierta hasta las 10:42"; the QR works at the gate until the new window ends.
- Monitoreo → "Excepciones de llegada": DataTable of exceptions (date, reservation, driver, reason, admin).

### 7.6 Staff desk (item 7 and the overflow send, slice 3)

- Monitoreo → "Mostrador". Two actions:
  - **Admitir aquí**: plate, optional email, delivery (email or print). Creates a ticket stay exactly like the dispenser does (`issued_channel = desk`, `issued_by`), respecting the same availability check (refused when the lot is full). Shows the ticket number once; if email, sends it ("Tu ticket: 4827-1930 — paga en la estación de pago antes de salir"); if print, opens a print view. The driver pays and exits with the ticket number at the pay station as today.
  - **Enviar a un lugar alterno**: place, plate, optional email, delivery. Creates an overflow pass with a QR; emails it with the place's address and map link, or prints it. Refused when the place is full or inactive.
- Both write audit rows and appear in a desk history DataTable.

### 7.7 Overflow check-in (item 6/U-7, slice 3)

- A new role `attendant`, bound to one overflow place, created by an admin from the place's page (invitation email like admins). An attendant can open only the check-in screen of their place.
- Check-in screen (phone-first): scan the pass QR with the camera (browser `BarcodeDetector`, with a manual code field as fallback). Shows plate, status and the action: "Registrar entrada" (issued → inside) or "Registrar salida" (inside → exited). Wrong place, void or already exited passes are refused with a clear message. Inside count shown at the top.
- Admins see each place's passes and counts in "Lugares alternos".

## 8. Endpoints (summary; exact shapes in the plans)

- Slice 1: `GET/POST/PATCH /v1/admin/levels`, `.../blocks`, `POST /v1/admin/spaces`, `PATCH /v1/admin/spaces/{code}`, `POST /v1/admin/spaces/{code}/retire`; `GET/POST/PATCH /v1/admin/overflow-places`, `POST .../{id}/retire`; snapshot fields `level`, `block`, `reserved` on the public and admin space reads.
- Slice 2: reservation create gains `accessible`; reservation reads gain `space {code, level, block}`; new error `reservation.no_accessible_space`; email templates.
- Slice 3: `POST /v1/admin/reservations/{id}/arrival-exceptions`, `GET /v1/admin/arrival-exceptions`; `POST /v1/admin/desk/tickets`, `POST /v1/admin/desk/overflow-passes`, `GET /v1/admin/desk/history`; `GET /v1/attendant/me`, `POST /v1/attendant/passes/scan`, `POST /v1/attendant/passes/{id}/check-in|check-out`; attendant invitation through the place.

## 9. Worker jobs

- `assigned_space_guard` (30 s): reassignment (6.2). Also triggered from the sensor event path for the affected space.
- Existing no-show job: skips reservations reopened by an arrival exception until their new window closes.

## 10. Security and privacy

- Attendants: own role, own session audience, access limited to their place's scan and check-in endpoints; rate-limited; every scan audited. QR pass tokens are random, stored hashed, single place, expire at end of day.
- Desk emails are stored only to send the ticket/pass and purged with the outbox retention.
- Every admin action here takes a reason when it changes money, access or a driver's booking (M4-7): arrival exception, retire, desk admit, desk overflow send, pass void.

## 11. Slices, order and the cut line

| Slice | Contents | Exit criterion |
|---|---|---|
| 1 Spaces and places | migration (levels, blocks, space fields, overflow places), backfill U-14, admin CRUD for levels/blocks/spaces/places, the new map on web + mobile (levels, blocks, codes) | An admin creates `S001` in a new block; it appears on the driver map under its level; retiring it hides it and keeps its history |
| 2 Assigned space | `space_id`, choice at confirmation, reserved state, reassignment job + emails, accessible request, card/QR/email changes, admin detail | A booked driver sees their space; when a car parks in it during the window, the driver is reassigned and emailed (scenario test) |
| 3 Staff desk | arrival exceptions + reopen, desk tickets (email/print), overflow passes, attendant role and check-in screen | A late driver is excused and admitted with the same QR; a walk-in is admitted at the desk and pays with the emailed ticket; a pass is checked in and out at an overflow place |

Order: `feat/admin-nav-tables` merges first; then slice 1 → 2 → 3, each on its own branch from `main`.
Cut line if time runs out before Dec 14: drop 7.7 (overflow check-in) first — passes are still issued and shown — then the print delivery.

## 12. Testing

- Go: TDD per task; scenario tests for each exit criterion; concurrency tests for the assignment choice (two confirmations racing for the last accessible space) and for reassignment vs gate admission.
- Web and mobile: component tests for the map (levels, blocks, codes, reserved legend, own space highlight), forms, DataTables; 360 px/360 dp layout checks.
- Demo script section per slice.

## 13. Risks

- R1. Schedule: three slices plus M5 hardening in ~2.5 weeks. Mitigation: the cut line in 11.
- R2. Reassignment churn: a sensor flapping could reassign repeatedly. Mitigation: reassign only when the space has been occupied for a short debounce (builder's value, ~30 s) and never more than once per minute per reservation.
- R3. Camera scanning support varies by browser; manual entry is the fallback.
- R4. The placeholder layout may differ from the real building; it is data and can be corrected in the admin without code.

## 14. Left to the builder

- Exact table and column names, indexes, and the shape of each endpoint.
- The assignment tie-break beyond "lowest level/block sort, then code".
- The debounce value for reassignment.
- The visual tokens for "reservado" (must pass contrast and not rely on color alone).
- The print layout of the ticket and the pass.
- Whether levels/blocks admin is one page or two.

## 15. Developer calls (for the user to check)

1. The space code stays the identity and is immutable once used; a typo is fixed by retire + create.
2. Retiring a space is refused while it is occupied, and when it would push held reservations above the 30% cap.
3. An arrival exception reopens for 15 minutes by default (5–30), only within 2 hours of the original arrival; the fee is kept and the no-show does not count toward the block.
4. Accessible requests that cannot be met are refused at booking (no silent fallback to a standard space).
5. Overflow capacity counts today's issued and inside passes.
6. A new `attendant` role bound to one place, rather than giving partner staff admin access.
7. MyPark does not charge at the overflow place.
8. Desk-issued tickets use the same availability check as the dispenser (no admission when full; send to an overflow place instead).
9. Accessible reservations are reassigned only to accessible spaces; otherwise they wait for one (U-15).
10. One arrival exception per reservation; a reopened reservation missed again expires again and counts once toward the no-show block.
11. The module is named "arrival exceptions" in code ("Excepciones de llegada" in the UI) to avoid clashing with FR-GATE-2's "incident" alerts.
12. The simulator reads the live spaces so admin-created spaces behave like real ones in the demo (slice 1).
