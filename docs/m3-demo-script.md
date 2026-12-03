# M3 demo script

For the final presentation, use `docs/final-demo-script.md`. This file stays as the milestone record.

Shows reserve, pay, QR and cancel on the phone and the web, against the real backend. Run it from the repository root. It takes about 20 minutes. The no-show wait (step 8 note) is optional and takes up to 25 real minutes.

**Status:** written, not yet run end to end. Clients done; demo pending. Run it once, record the date in `docs/spec.md` §8 M3, tick the UI part of the decline/timeout criterion, and tick the checklists at the bottom only for what you saw.

## Setup

```bash
POSTGRES_PORT=5433 docker compose -f deploy/compose/docker-compose.yml up -d --build
cd apps/mobile && EXPO_PUBLIC_API_URL=http://<LAN-IP>:8080 npx expo start
```

| Piece | Where |
|---|---|
| Web | `http://localhost:3000` |
| API | `http://localhost:8080` |
| Console | `http://localhost:3000/es-DO/admin/simulator` (admin sidebar, Simulador) |
| Phone | Expo Go on the same network. Allow port 8080 through the firewall |
| Admin | `admin@mypark.local` / `mypark-dev-admin-2026` at `/es-DO/admin/login` |
| Driver | A verified account with one vehicle, signed in on the phone and on the web |
| Dev copy button | The web service needs the dev flag on (M3C-42). It is never shown in a production build |

The worker must run: it confirms the timeout payment (`202`) and expires unpaid reservations.

## Steps

| # | Where | Do | Expect |
|---|---|---|---|
| 1 | Web home, phone Inicio (signed in) | Open both | "Reserva tu espacio" card, the upcoming-reservations count line, and the reservation fee in the rates |
| 2 | Phone | Reserve for `ceil5(now)` + 5 min on a vehicle | Step 1 shows the fee RD$150.00 and the hold window; "Continuar" opens step 2 with a 10 minute countdown |
| 3 | Phone | Pay with `4000 0000 0000 0002` | A decline banner (`402`); the countdown keeps running; the form stays editable |
| 4 | Phone | Pay with `4000 0000 0000 9995` | "Procesando tu pago…", then confirmed within about 30 s; the "¡Reserva confirmada!" toast appears |
| 5 | Phone, web | Open Mis reservas | The phone shows the full QR with raised brightness; the web shows the same QR in the side panel. A toast appears when the window opens |
| 6 | Phone | Airplane mode, kill and reopen the app | The restore fails and "Ver mi QR guardado" shows the saved QR |
| 7 | Web, console | With the dev flag on, press "Copiar código QR" on the reservation. In the console inject a car with the "QR de reserva" credential and paste the token | The barrier opens; the status becomes `checked_in`; the QR stays visible for the exit |
| 8 | Phone | Reserve again for tomorrow, then cancel | "Cancelar y recibir reembolso"; Perfil > Recibos shows the refund line |

Optional: start the console scenario "Reservas sin llegada". A live no-show takes up to 25 real minutes (design R1), so start it first or use a CI run.

## Notes

- **Test cards.** `4000 0000 0000 0002` declines (`402`), `4000 0000 0000 9995` times out with `202` and the worker settles it, `4242 4242 4242 4242` confirms at once. The pay screen lists all three.
- **Late confirm.** Polling stops at `payment_due_at` (M3C-4). A payment that confirms later inside the hold window shows up through "Actualizar" and the refetch on focus.
- **Token secrecy.** The QR token is never shown as text, logged or put in a URL. Only the dev copy button hands it out, and only with the flag on.
- **Clock.** Countdowns and the window toast use the device clock. The server stays authoritative.

## Accessibility and device checklist

- [ ] TalkBack on the phone: the pay step (countdown announcements at 5 min, 1 min and 0), the new Mis reservas tab, the arrival picker and its steppers
- [ ] NVDA on the web: reserve step 1, the pay step, the QR side panel and Mis reservas; keyboard only on the pay step
- [ ] 360 dp phone at font scale 1.0 and 1.3, and 430 x 932: every reservation screen with no horizontal scroll and no clipped text. Compare with the mockup
- [ ] Web at 200 % zoom and at 360 px wide: reserve, pay, Mis reservas, receipts with no horizontal scroll (no web layout test enforces it)
- [ ] Hermes `Intl` with `America/Santo_Domingo` formats dates and times on a real device
- [ ] Android: the keyboard does not cover the card fields at 360 dp (`ScreenScroll` now sets `automaticallyAdjustKeyboardInsets` on every screen)
- [ ] Toast above the tab bar on the phone
- [ ] iOS: the countdown announces 0:00 once, not twice
- [ ] Confirm on another tab: pay on Inicio, switch to Mis reservas before the answer. Inicio reopens on the live lot and the driver stays on their tab
- [ ] Brightness raises on the QR and restores on leave, on iOS and Android
- [ ] iPhone with a notch: reservation screens under the status bar
- [ ] Reanimated 4.8.0 and worklets 0.14.0 (transitive minor bumps): a native build smoke before release
