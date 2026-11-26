# M4 demo script

## Ops (slice 1)

Shows the live admin dashboard and the ops controls (space service, lot closures, stays, reservation cancel) against the real backend. Run it from the repository root. It takes about 25 minutes. Analytics and the alert view come with later M4 slices and are not part of this script. Tariffs, devices, cards and drivers are in the Config section further down.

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
| 9 | Console, then dashboard | Start the `sensor_drift` scenario and wait about 10 real minutes (the drift timer uses the real clock, spec §5.2 rule 6) | One alert opens. The bell shows one open alert without a reload. The alert list and the resolve flow are slice 4, so the bell is only a count here |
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

Shows versioned tariffs, device and card management, driver suspension and the account deletion block. It uses the same setup as the Ops section above and takes about 30 minutes. Analytics and the alert view are still later slices.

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
- **Late charge after deletion.** A late gateway charge can still queue a refund for an already-deleted account (U6a). Staff settle it in slice 4. This is a known limit, not a step.
- **Card search.** A search for an 8 to 20 character hex-looking text is not sent, to keep a pasted UID out of the URL. It also blocks an all-digit employee code of that length (spec §10.2 item 46, open for the user).

### Accessibility and device checklist (Config)

- [ ] NVDA on `OnceSecretDialog` (device create and rotate): the title is announced, the secret is readable once, and after closing it cannot be found in the page
- [ ] NVDA on the tariff, policy, device, card and suspend forms: every field has a label, errors are announced, and the submit button names the action
- [ ] Admin at 360 px wide: Tarifas, Políticas, Dispositivos, Tarjetas, Conductores and the driver detail with no horizontal scroll and the new navigation reachable
- [ ] Admin at 1280 px wide: the same pages with no clipped text and the history table readable
- [ ] Web at 200 % zoom: a tariff form, the history table and a dialog with no horizontal scroll and no clipped controls
- [ ] Mobile delete screen at font scale 1.3: the reasons list wraps, nothing is cut off, and the block message is announced by TalkBack and VoiceOver
- [ ] Dark and light themes: the version state pills and the danger tint on the delete block keep readable contrast
