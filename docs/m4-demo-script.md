# M4 demo script

For the final presentation, use `docs/final-demo-script.md`. This file stays as the milestone record.

## Ops (slice 1)

Shows the live admin dashboard and the ops controls (space service, lot closures, stays, reservation cancel) against the real backend. Run it from the repository root. It takes about 25 minutes. Alerts and the audit log have their own section at the end. Analytics has its own section further down. Tariffs, devices, cards and drivers are in the Config section further down.

**Status:** written, not yet run. Run it once, record the date in `docs/spec.md` §8 M4, tick the dashboard exit criterion only for what you saw, and tick the checklists at the bottom only for what you saw.

## Setup

```bash
POSTGRES_PORT=5433 docker compose -f deploy/compose/docker-compose.yml up -d --build
```

| Piece | Where |
|---|---|
| Web | `http://localhost:3000` |
| API | `http://localhost:8080` |
| Admin | `admin@mypark.local` / `mypark-dev-admin-2026` at `/es-DO/admin/login`, then `/es-DO/admin` |
| Console | `http://localhost:3000/es-DO/admin/simulator` (Simulador) |
| Mailpit | `http://localhost:8025` |
| Driver | A verified account with one vehicle and one confirmed reservation (steps 4 and 7) |

The worker must run. It writes the heartbeat and the 5-minute occupancy snapshots, runs the closure boundary job, and sends the emails and refunds. Run the web service with a single replica.

## Steps

| # | Where | Do | Expect |
|---|---|---|---|
| 1 | Console | Start the `weekday` scenario at speed 30 | The scenario reports running and cars begin to enter |
| 2 | Dashboard (`/es-DO/admin`) | Watch it for two minutes | The occupancy count, the space map and the system card update with no reload. The bell shows no open alerts |
| 3 | Espacios (Configuración) | Use "Fuera de servicio" on a free space, with a reason | The dialog explains the consequence. After confirming, the space row and the map show it out of service and the dashboard capacity drops by one. "Volver a servicio" restores it, and the sensor reading shows again |
| 4 | Driver phone or web, then Parqueo (Configuración) | As the driver, confirm a reservation for tomorrow. As admin, open "Programar un cierre" for a window that covers it, with a reason | The dialog warns that overlapping confirmed reservations will be cancelled and refunded, without a count. After confirming, the toast shows the number cancelled |
| 5 | Mailpit, driver's Mis reservas | Open the new message and the reservation | The email says the lot will be closed. The reservation is cancelled with a full refund and reads "Cancelada por el parqueo". The closure appears in "Próximos" |
| 6 | Estadías | Open an `active` stay and use "Cerrar estadía", with a reason | The stay moves to exited, flagged "Cerrada por administración". No payment is created and occupancy drops by one |
| 7 | Estadías | Open an `active` ticket stay and use "Marcar ticket perdido" | A once-only dialog shows the new ticket code. Closing it hides the code for good. The old code is refused at the exit |
| 8 | Reservas | Open a confirmed reservation and use "Cancelar reserva". Keep the preselected refund, then repeat on another with the other choice and a reason | The preselected choice follows the driver rules. Choosing the other one shows "Esto se registra como excepción del administrador". The detail page shows the refund, the reason and the timeline, and the driver gets the cancellation email |
| 9 | Console, then dashboard | Start the `sensor_drift` scenario and wait about 10 real minutes (the drift timer uses the real clock, spec §5.2 rule 6) | One alert opens. The bell shows one open alert without a reload. The alert list and the resolve flow are in the Monitoring section below |
| 10 | Parqueo | Use "Reabrir ahora" on an active closure, if one is running | The closure ends, the lot opens, and cancelled reservations are not restored |

Optional: stop the worker for a minute and watch the system card stop showing the worker as healthy, then start it again.

## Notes

- **Reasons.** Every write asks for a written reason (3 to 500 characters). The dialog tells staff not to include personal data. The reason is stored in the audit log and is not scrubbed when an account is deleted.
- **Pilot lot.** Slice 1 acts on the first lot only. There is no lot selector.
- **Stream.** The admin stream ends after 15 minutes and the browser reconnects on its own. Watch for a brief reconnect with no error on a long run.
- **Weekly hours.** A weekly schedule saved under Parqueo is shown to drivers only. It does not open or close the lot. A closure does.

## Accessibility and device checklist

- [ ] Admin at 1280 px wide: dashboard, Reservas, Estadías, Parqueo and Espacios against the mockups, with no clipped text (the layout is covered by class assertions only, P12)
- [ ] Admin at 360 px wide: the same pages with no horizontal scroll, the navigation reachable, and tables readable
- [ ] Web at 200 % zoom: dashboard, a table page and a dialog with no horizontal scroll and no clipped controls
- [ ] Keyboard only on the `ReasonDialog`: it opens with focus inside, Tab stays in the dialog, Escape cancels, and focus returns to the control that opened it
- [ ] NVDA on the `ReasonDialog`: the title and consequence are announced on open, the reason field has a label and its error is announced, and the confirm button names the action
- [ ] NVDA on the once-only ticket dialog: the new code is announced once, and after closing it cannot be found in the page
- [ ] NVDA on the dashboard: the live count and the bell ("N alertas abiertas") are readable without an announcement flood
- [ ] The space map is not a control: every action is reachable from the table buttons
- [ ] Dark and light themes: the occupancy chart, the status pills and the dialogs keep readable contrast
- [ ] The installed review APK still opens the lot after an admin saves a weekly schedule, only if it was rebuilt from this branch (U1)

---

## Config (slice 2)

Shows versioned tariffs, device and card management, driver suspension and the account deletion block. It uses the same setup as the Ops section above and takes about 30 minutes. Alerts are in the Monitoring section. Analytics has its own section below.

**Status:** written, not yet run. Run it once, record the date in `docs/spec.md` §8 M4, and tick the checklist below only for what you saw.

**Before you start:** disabling a device is permanent in slice 2 (U4). Use a device you create in step 3, not a simulator device. If you disable a simulator device by mistake, the simulator stays stopped until the database is recreated.

| # | Where | Do | Expect |
|---|---|---|---|
| 1 | Tarifas (Configuración) | Save a new version with a first hour above the current one and `effective_from` set to tomorrow. Then save a corrected version with the date left empty (now) | The history shows the first one as "Programada" until you save the second. After the second save it shows "Reemplazada", and the corrected one shows "Vigente". Older rows read "Anterior" |
| 2 | Console, then Tarifas | Inject a ticket car and let it stay. Raise the first hour and save it for now. Then pay and exit the car | The car pays the **old** price, because its stay kept the tariff version it entered under. A new car entering afterwards uses the new price |
| 3 | Dispositivos (Configuración) | Use "Registrar dispositivo" (a name and a kind). Copy the secret from the dialog and close it. Use "Nueva clave", then "Desactivar" | The secret shows once, as 43 characters, and cannot be found in the page after closing. "Nueva clave" shows a new secret once. After "Desactivar" the device reads "Revocado" and has no "Nueva clave" or "Desactivar" buttons. A simulator device shows no "Nueva clave" action |
| 4 | Tarjetas (Usuarios), then Console | Use "Registrar tarjeta", typing the UID with colons (for example `04:A2:2B:1C:7F:90`). In the console, use "Agregar carro" with that card credential. Then revoke the card while the car is inside, and exit | The card registers, and the UID is not shown again. The entry opens the barrier. After revoking, the stays list of the card still shows the stay, and the car can still exit. A second entry with the revoked card is refused. Registering the same UID again answers that it is taken |
| 5 | Conductores (Usuarios), Mailpit | As a driver, confirm a reservation for tomorrow. As admin, search the driver by email and open the detail. Use "Suspender" with a reason | The detail shows the profile, the vehicles and the reservation. The dialog says the reservation will be cancelled and refunded. After confirming, the driver is suspended and the reservation is cancelled by the admin with a full refund. Mailpit has the cancellation email. The driver's open session stops working |
| 6 | Conductores | Use "Reactivar" on the same driver | The driver is active again and can log in |
| 7 | Driver web and mobile | As a driver with a confirmed reservation, open Settings and try to delete the account | The server answers 409. The screen lists the reasons in this order: active reservation, pending payment, pending refund. It names no account data. Cancel the reservation and try again once the refund is done: the deletion proceeds |
| 8 | Administradores (Usuarios) | Invite an admin with an email and a name | The invitation is sent (see Mailpit). Inviting the same email again says it was re-sent. No reason is asked, because the invite keeps its M1 contract |

Optional: in step 5, suspend a driver whose fee payment is still in flight (a pending reservation just created). Expect `409 payment.in_progress`, and retry once the charge settles.

### Notes (Config)

- **Tariff history.** A new version never changes a running stay or a past reservation. A scheduled version can be replaced by any later save that takes effect at or before it.
- **Late charge after deletion.** A late gateway charge can still queue a refund for an already-deleted account (U6a). Staff settle it from the alert (Monitoring section). This is a known limit, not a step.
- **Card search.** A search for an 8 to 20 character hex-looking text is not sent, to keep a pasted UID out of the URL. It also blocks an all-digit employee code of that length (spec §10.2 item 46, open for the user).

### Accessibility and device checklist (Config)

- [ ] NVDA on `OnceSecretDialog` (device create and rotate): the title is announced, the secret is readable once, and after closing it cannot be found in the page
- [ ] NVDA on the tariff, policy, device, card and suspend forms: every field has a label, errors are announced, and the submit button names the action
- [ ] Admin at 360 px wide: Tarifas, Políticas, Dispositivos, Tarjetas, Conductores and the driver detail with no horizontal scroll and the new navigation reachable
- [ ] Admin at 1280 px wide: the same pages with no clipped text and the history table readable
- [ ] Web at 200 % zoom: a tariff form, the history table and a dialog with no horizontal scroll and no clipped controls
- [ ] Mobile delete screen at font scale 1.3: the reasons list wraps, nothing is cut off, and the block message is announced by TalkBack and VoiceOver
- [ ] Dark and light themes: the version state pills and the danger tint on the delete block keep readable contrast

---

## Analytics (slice 3)

Shows the 8-week history seed, the Reportes page and the five CSV downloads. It takes about 20 minutes. It needs a fresh database, because the seed ends before the first live snapshot and a database that already ran for days has less room.

**Status:** written, not yet run. Run it once, record the date in `docs/spec.md` §8 M4, and tick the checklist below only for what you saw. The heatmap box in §8 is already ticked from tests, and this demo confirms it visually.

**Setup:** start a fresh compose with the seed on. The seed runs once, after the base seed, and writes 40 synthetic drivers (`history+001..040@example.invalid`, listed in Usuarios).

```bash
SEED_HISTORY_WEEKS=8 POSTGRES_PORT=5433 docker compose -f deploy/compose/docker-compose.yml up -d --build
```

Log in as in the Ops section. No scenario needs to run.

| # | Where | Do | Expect |
|---|---|---|---|
| 1 | Reportes | Open "Reportes" in the navigation. It opens on "8 semanas" | Five sections load: "Ocupación en el período", "Ocupación por día y hora", "Períodos pico", "Reservas" and "Ingresos". The history chart shows one daily point for each of the 56 days |
| 2 | "Ocupación por día y hora" | Read the heatmap, then switch to "Tabla" | Weekdays are dark from 10:00 to 14:00 and light at night. Saturday and Sunday stay lighter (about 40%). The table lists all 168 cells, and a cell with no data shows "—" |
| 3 | "Períodos pico" | Read the top five rows and "Veces lleno" | The peaks are weekday late mornings, ranked by percent. "Veces lleno" is a small number, about one per seeded week |
| 4 | Range buttons | Select "Hoy", then "7 días", then back to "8 semanas" | "Hoy" shows 5-minute points (the seed ends before today, so it may be empty). "7 días" shows hourly points. Each switch updates every section, with no reload |
| 5 | "Reservas" and "Ingresos" | Read the cards. Use "Ver por día" on the reservation card | The reservation card shows created, confirmed and both cancelled counts, "Tasa de no-show" and "Ingresos por tarifas" ("De las reservas creadas en el período"). The revenue card shows three lines and "Total neto" ("Cobrado en el período"). The per-day rows add up to the totals |
| 6 | "Descargar CSV" | Use "Descargar CSV" on each of the five sections | Five files download, named like `mypark-heatmap-<from>-<to>.csv`. The button shows "Descargando…" while it works |
| 7 | Excel | Open the revenue CSV in Excel (double click, no import wizard) | Accents read correctly (the BOM works). The DOP column reads `RD$1,500.00`. If a day has only refunds, its net is a negative number such as `RD$-15.00` and the cents column stays numeric (not prefixed with `'`) |
| 8 | Database | Run the query below (the Auditoría page in the Monitoring section shows the same rows) | Five `analytics.exported` rows, one per download, with `entity_id` the table name and `after` holding `table`, `from`, `to` and `rows`. A view you only looked at wrote none |
| 9 | Usuarios | Search `history` | The 40 synthetic drivers are listed. They cannot log in |

```bash
docker compose -f deploy/compose/docker-compose.yml exec -T postgres psql -U postgres -d mypark -c \
  "select action, entity_id, after from audit_log where action = 'analytics.exported' order by id desc limit 10;"
```

Optional: change a range six times in one minute to see the 429 message with its retry seconds (the limit is 30 requests a minute, and each page load costs 5).

### Notes (Analytics)

- **Revenue basis.** "Ingresos" is cash: money in minus refunds out in the period, so a range can show a negative net. The reservation card counts the reservations created in the period. The two cards can differ.
- **Free exits.** Revenue counts only payments above zero. Free exits and employee cards are not in it.
- **Seed limits.** Seeded rows reference the tariff in force at seed time, so a past stay may carry a version that started later. A seeded reservation sends one live update to a connected admin stream.
- **Second run.** Running the seed again does nothing. To redo it, recreate the database.

### Accessibility and device checklist (Analytics)

- [ ] NVDA on the heatmap table ("Tabla"): the column headers are weekdays or hours, each cell reads its percent, and "Sin datos" is announced for an empty cell
- [ ] NVDA on the "Descargar CSV" buttons: each one is announced with its table name, and the "Descargando…" state is heard
- [ ] Admin at 360 px wide: the page does not scroll horizontally, and the heatmap scrolls inside its panel (a real-device check of the 560 px minimum width and its small axis labels)
- [ ] Admin at 1280 px wide: the cells show their numbers, and nothing is clipped
- [ ] Web at 200 % zoom: the range buttons, the cards and the heatmap panel have no horizontal page scroll
- [ ] Dark and light themes: the five heatmap bins keep readable text, and the chart line and gaps stay visible
- [ ] Excel and LibreOffice open all five CSVs with accents intact and the money column as text with `RD$`

---

## Monitoring (slice 4)

Shows the alerts list, detail and resolve, the admin refund that settles a late charge, and the audit log. It uses the same setup as the Ops section and takes about 30 minutes, plus the 10 minutes the drift alert needs and, for the `max_attempts` alert of step 6, about 75 minutes of refund retries (skip that part and use the CI test if you do not want to wait). The worker must run, because it opens the drift alert and processes the refund.

**Status:** written, not yet run. Run it once, record the date in `docs/spec.md` §8 M4, and tick the checklist below only for what you saw. The sensor-drift box in §8 is already ticked from tests (`TestScenario_SensorDriftOpensOneAlert`, `TestScenario_LateChargeSettledByRefund`), and this demo confirms both visually.

| # | Where | Do | Expect |
|---|---|---|---|
| 1 | Console | Start the `sensor_drift` scenario and wait about 10 real minutes (the drift timer uses the real clock) | The bell count rises by one without a reload |
| 2 | Bell, then Alertas | Use the bell link. Open the drift alert | The list is one flat table (column "Tipo", newest first) with a kind filter and the Abiertas and Resueltas tabs. The detail shows the labelled fields (`occupied`, `sensor_occupied`, `since`). Resolver is the only action |
| 3 | Alert detail | Use "Resolver" with a note | The dialog label reads "Nota". After confirming, the alert reads resolved with your email and the note, and the bell count drops by one |
| 4 | Console, then bell | Keep the scenario running | A new drift alert opens no sooner than 10 minutes after the resolve (M4-36) |
| 5 | Driver web, database, then Alertas | As a driver, start a reservation and pay with the declined test card `4000 0000 0000 0002`, which leaves a `failed` payment. Then insert the alert (below) and open its `refund_failed` alert | The detail shows the reason (`duplicate_charge`), the payment, and "Reembolsar RD$150.00" |
| 6 | Alert detail | Use "Reembolsar RD$150.00" with a reason | The dialog reads "Se reembolsarán RD$150.00 a la tarjeta del pago. Las alertas abiertas de este pago se resolverán." After confirming, the alert is resolved and the audit log has the refund row. **With the SQL-inserted alert the refund cannot settle:** the payment has no simulator charge, so the worker retries the refund, it fails at the simulator, and a new `max_attempts` alert opens (its hint says to check the gateway before retrying). **That alert opens only after about 73 minutes** (10 attempts, waits of 10 s doubling to a 30 min cap: 10+20+40+80+160+320+640+1280+1800 s). Until then the detail shows "refund in progress". Use the CI test, or wait and check back after about 75 minutes The settled path (refund succeeds, the driver gets the email, the reservation detail shows the refund, the payment stays failed) is **CI test only**: `TestScenario_LateChargeSettledByRefund` |
| 7 | Database, then Alertas | Insert an alert for a seeded `hist:` payment (below) and open it | No Reembolsar button. The page says the payment comes from the seeded history and cannot be refunded |
| 8 | Configuración, Auditoría | Filter by action `alert.`, then by `payment.`, then clear and filter by the admin's email | `alert.resolved` shows for step 3. `payment.refunded_by_admin` shows for step 6 and its "Ver cambios" lists `resolved_alert_ids`. The email filter lists only that admin's rows, and the search writes at least one `admin.searched` row (one per applied value; a debounce pause while typing or a window refocus can write more) |

**Produce a late charge (step 5).** The simplest way is the CI test `TestScenario_LateChargeSettledByRefund` (`apps/server/cmd/api/scenario_monitoring_test.go`), which builds the `duplicate_charge` case and refunds it through the endpoint. To see the alert in the UI only (the refund will then fail at the simulator, because no charge exists), insert an alert for the declined `failed` payment from step 5, in dev only:

```bash
docker compose -f deploy/compose/docker-compose.yml exec -T postgres psql -U postgres -d mypark -c \
  "insert into reconciliation_alerts (lot_id, kind, details, opened_at) select r.lot_id, 'refund_failed', jsonb_build_object('reason','duplicate_charge','payment_id', public_id::text), now() from payments p join reservations r on r.id = p.reservation_id where p.status = 'failed' order by p.created_at desc, p.id desc limit 1;"
```

A full refund settlement needs a real simulator charge, so use the CI test for that. For step 7, replace the `p.status = 'failed'` filter with `p.idempotency_key like 'hist:fee:%'` (seeded fee payments are `succeeded` or `refunded`, never `failed`, and each has a reservation, so the join works). It needs `SEED_HISTORY_WEEKS=8`.

### Notes (Monitoring)

- **Refund rules.** The server decides eligibility. Every refusal has a plain-language line: a parking fee, a seeded payment, a payment still pending, a refund in progress, already refunded, already returned by the gateway, and no open alert.
- **Late-charge receipts.** The refunded payment stays "fallido" with a succeeded refund under it. Revenue and the reservation card ignore it.
- **Stay overrun.** Resolving a `stay_overrun` alert while the stay is still over reopens it. Close the stay first.
- **Retry after a failed refund.** If a `max_attempts` refund fails again, check the gateway before retrying: it allows one refund per charge.
- **Audit scope.** The log is global. An email appears only for admin actors, and a driver actor shows its public id.

### Accessibility and device checklist (Monitoring)

- [ ] NVDA on the open alerts list: the table is announced with its "Tipo" column, the Abiertas and Resueltas tabs and the kind filter are reachable, and rows read in server order (newest first)
- [ ] NVDA on the resolve and refund dialogs: the title and consequence are announced on open, the "Nota" or "Motivo" field has a label and its error is announced, and the confirm button names the action
- [ ] NVDA on Auditoría: "Ver cambios" announces its expanded state, and the filter errors are announced
- [ ] The bell is a link: reachable with Tab, named "Alertas abiertas: N", and Enter opens the list (it is no longer a live region, so a count change is not announced)
- [ ] Admin at 360 px wide: Alertas, the alert detail (with a long resolver email) and Auditoría show cards with no horizontal scroll
- [ ] Admin at 1280 px wide: the Alertas table and the audit table with no clipped text
- [ ] Web at 200 % zoom: a resolve dialog, the alert detail and the audit filters with no horizontal scroll and no clipped controls
- [ ] Dark and light themes: the Tipo column, the resolved state and the refusal banner keep readable contrast

## Admin navigation and tables (client items 1 and 2)

Shows the collapsible sidebar groups and the shared data table (rows per page, Previous and Next). It uses the same setup as the Ops section and takes about 10 minutes. Seed the 280 spaces (the default dev seed) so Espacios has more than one page.

**Status:** written, not yet run. Run it once and tick the checklist below only for what you saw.

| # | Where | Do | Expect |
|---|---|---|---|
| 1 | Sidebar | Close Usuarios and open Configuración, then reload the page | Each group opens and closes with Enter or Space, and the reload keeps the same open and closed state |
| 2 | Address bar | With Configuración closed, open `/admin/settings/audit` directly | Configuración opens on its own and the Auditoría link is visible and marked current |
| 3 | Usuarios > Conductores | Set rows per page to 10, press Siguiente, then Anterior, then type a filter | 10 rows, "Filas 11–20" after Siguiente, "Filas 1–10" after Anterior, and the filter returns to "Filas 1–10" |
| 4 | Espacios | Type `e01`, then filter by out of service, then take one space out of service through Acciones | `e01` lists E010 to E019, the status filter narrows the list, and the Acciones dialog asks for a reason and updates the row. The map keeps showing all 280 spaces |
| 5 | Auditoría at 360 px wide | Open the page | One card per row with visible labels (actor, action, entity), and no horizontal scroll |

### Notes (Navigation and tables)

- There are no totals and no page numbers. Siguiente is disabled on the last page.
- The current page is not in the URL. A reload returns to the first page, and filters stay in the URL.
- The rows-per-page choice is remembered per list and per browser.

### Accessibility and device checklist (Navigation and tables)

- [ ] NVDA on the group buttons: the name and the expanded state are announced, and focus stays on the button after a toggle
- [ ] NVDA on paging: the new range ("Filas 11–20") is announced once after Siguiente or Anterior
- [ ] NVDA on Acciones: the button reads "Acciones para" plus the row name, announces its expanded state, and Escape returns focus to it
- [ ] 360 px and 1280 px wide: every admin list shows cards or a table with no clipped text and no horizontal page scroll
- [ ] Web at 200 % zoom: the toolbar, the paging bar and the Acciones panel stay usable
- [ ] Keyboard only: the groups, the rows-per-page select, Anterior, Siguiente and Acciones are all reachable and operable
