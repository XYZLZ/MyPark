# M4 demo script

## Ops (slice 1)

Shows the live admin dashboard and the ops controls (space service, lot closures, stays, reservation cancel) against the real backend. Run it from the repository root. It takes about 25 minutes. Analytics, tariffs and the alert view come with later M4 slices and are not part of this script.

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
