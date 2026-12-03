# Final demo script (2026-12-18)

About 20 minutes for the teachers and the client: part 1 driver (about 10), part 2 admin (about 7), part 3 staff desk (about 5, optional, only if time allows). Parts 1 and 2 are the demo. Run everything from the repository root.

**Status:** written, not yet run. Task 11 records the rehearsal runs here.

Quoted labels are the es-DO strings of the web and mobile apps. The UI language of the demo is es-DO.

## Timing rules

- Run the reset **no more than 60 minutes before** the presentation, and **on the same lot calendar day** (Santo Domingo, UTC-4). Carla's reservation and the closure in part 2 both mean "tomorrow".
- Part 3 step 1 (the arrival exception for Luis) works until about **90 minutes after the reset** (D6). After that the server answers that more than 2 hours passed since the arrival.
- The pre-staged ticket car owes **RD$400.00** until **8 hours after the reset** (D7). The stay is above 14 h old (the daily cap applies above 14 h, not at exactly 14 h).
- The reset takes about **3 minutes locally** (it rebuilds images) and about **10 minutes on review** (builds, redeploys, readiness polling). If it ran too early, run it again and budget those times.
- A reset that fails after the truncate leaves the database empty. Run the reset again.
- Review reset: run it from a clean `main`, or add `--allow-branch`. If it is interrupted, or a service is left in seed mode, the command prints the exact recovery commands; allow up to about 10 minutes for the cleanup.

## Accounts and devices

| Who | Role | Email | Password | Plate | Used in |
|---|---|---|---|---|---|
| Admin | admin | local `admin@mypark.local`; review: the presenter's password manager | local `mypark-dev-admin-2026`; review: password manager | none | Part 2, part 3 |
| Live driver | driver (registered live) | the presenter's own inbox | chosen at sign-up, at least 10 characters | `A200001` | Part 1 |
| Ana | driver (fallback for the live driver) | `ana.demo@mypark.test` | demo password | `A100001` | Part 1 fallback |
| Carla | driver, event reservation | `carla.demo@mypark.test` | demo password | `A100003` | Part 2 (she is never signed in) |
| Luis | driver, expired no-show | `luis.demo@mypark.test` | demo password | `A100002` | Part 3 |
| Pedro | attendant, bound to "Parqueo Plaza Colonial" | `encargado.demo@mypark.test` | demo password | none | Part 3 (web only: the mobile app refuses attendants) |

- **Demo password:** `mypark-demo-2026` locally; the `SEED_DEMO_PASSWORD` in `deploy/review/.env.demo` on review.
- **Pre-staged ticket:** `DEM0-PA1D-EX1T-0001` (the letter O variants are accepted). Test data only.
- **Walk-in plates (part 3):** `A300001` (desk ticket) and `A300002` (pass to the alternate place).
- **Test card:** `4242 4242 4242 4242`, any future expiry, CVC `123`.

| Device | Shows | Notes |
|---|---|---|
| Projector laptop | Admin web (signed in as admin) | Everything on it is projected |
| Second screen (not projected) | Simulator console at `/es-DO/admin/simulator` ("Consola del simulador"), plus the driver web window | The QR token is copied and pasted here, never projected |
| Android phone | The review APK (driver app) | Stays signed out until part 1 step 2 |
| Attendant phone | Browser at `/es-DO/attendant/login` | Only for part 3 step 4 |
| Presenter's inbox | The verification email | On the laptop screen that is **not** projected. Local: Mailpit |
| Phone hotspot | Backup network | Ready and tested before the room fills up |

| | Local (compose) | Review |
|---|---|---|
| Web | `http://localhost:3000` | `https://mypark-web.vercel.app` |
| API | `http://localhost:8080` | `https://api-production-ac3df15b.up.railway.app` |
| Console | `http://localhost:3000/es-DO/admin/simulator` | `https://mypark-web.vercel.app/es-DO/admin/simulator` |
| Admin login | `/es-DO/admin/login` | same path |
| Inbox | Mailpit `http://localhost:8025` | the presenter's inbox (a newly verified Brevo sender, a human action) |
| Reset | `npm run demo:reset -- local` | `npm run demo:reset -- review` |

## Pre-flight

Do this 30 to 60 minutes before the presentation.

| # | Where | Do | Expect | If it fails |
|---|---|---|---|---|
| 1 | Terminal | Local: `export POSTGRES_PORT=5433`, then `npm run demo:reset -- local` (it rebuilds web with `NEXT_PUBLIC_DEV_QR_COPY=true` unless you set the variable yourself). Review: `npm run demo:reset -- review` (clean `main`) | The log ends with `prestage: ticket car placed (car-...)` and `prestage: reserved ... for ...` | Local: run it again (3 min). Review: use the recovery commands it prints, then run it again (10 min). Still failing: switch to local compose |
| 2 | Web, local only | Confirm the button shows: a driver's reservation page has "Copiar código QR" (confirm it in the rehearsal of part 1 step 5) | The button is there | Without the button, steps part 1.5 and part 3.1 cannot open the gate with a live QR. Reset again; if it is still missing, fall back to the walk-in ticket path (part 1 step 7, part 3 step 2) and say so |
| 3 | Review only | Check that the review project's Vercel Production deployment carries `NEXT_PUBLIC_DEV_QR_COPY=true` (a human sets it and redeploys); no other project or VPS build does | Same button | Use local compose for the demo |
| 4 | Every web tab, the console, the APK | Reload every web tab and the console. Kill and reopen the APK | Fresh pages, no stale session | Clear the site data of the tab |
| 5 | Projector laptop | Before the projector is switched on, sign in as admin at `/es-DO/admin/login` | The dashboard "Mapa del parqueo" loads. The APK stays signed out | Wrong password on review: take it from the password manager, not from `.env.demo` |
| 6 | Console (second screen) | In "Iniciar escenario" pick "Inactivo", set "Velocidad" to 120, press "Iniciar". Then ALWAYS "Agregar carro": "Credencial" "Ticket", "Código del ticket (opcional)" `DEM0-PA1D-EX1T-0001`, check "Mantener dentro hasta liberarlo", "Agregar carro" | Status reads "En ejecución". "Carros retenidos" lists the pre-staged car with the same id the reset logged (`car-…`): a code already inside returns that car, so no second car enters | A different id: the pre-staged car was gone and this one replaces it; go on |
| 7 | Dashboard | Compare "Ocupados" with the map | They agree: the pre-staged car takes a space and its sensor shows occupied (to confirm in the first rehearsal) | The count is one above the occupied spaces on the map: check that "Carros retenidos" lists the ticket car; if not, redo step 6. The map shows MORE occupied spaces than the count: reset |
| 8 | Second screen | Open the presenter's inbox. Keep the phone hotspot ready | Inbox open, hotspot tested | Local: open Mailpit |

Never use "Detener ahora" in the console: it leaves stays and sensors stuck (this caused a review incident). To stop, use "Detener cuando salgan los carros".

## Part 1: driver (about 10 minutes)

| # | Where | Do | Expect | If it fails |
|---|---|---|---|---|
| 1 | APK and the web, no account | Show the home and "Disponibilidad": "Espacios disponibles", "de {total} espacios", "En tiempo real", the map | The count matches the dashboard. The map and the count agree. Then show the same on the projector web | The APK cannot reach the API: run all of part 1 on the web |
| 2 | APK | "Crear una cuenta": "Nombre", "Apellido", "Correo electrónico" (the presenter's inbox), "Contraseña" (at least 10 characters), accept the terms, "Crear cuenta". The 6-digit code arrives in the off-screen inbox: type it in "Código de verificación" and press "Verificar". Do not mirror the phone while typing the code | Signed in as the new driver. Never read the code aloud or show it | No email within 60 seconds (Brevo slow): sign in as Ana (`ana.demo@mypark.test`, demo password) and skip step 3. Local: the email is in Mailpit |
| 3 | APK, "Vehículos" tab | "Agregar vehículo", "Placa" `A200001`, "Marca", "Modelo", "Color", "Guardar vehículo" | `A200001` appears under "Mis vehículos" | Plate refused: use Ana's `A100001` and go on as Ana |
| 4 | APK | "Reservar": "Hora de llegada" the next 5-minute slot about 10 minutes ahead, select `A200001` (Ana: `A100001`), "Continuar al pago". Pay: "Número de tarjeta" `4242 4242 4242 4242`, "Vence (MM/AA)" a future month, "CVC" `123`, "Pagar" | "Tarifa de reserva: RD$150.00". Payment succeeds, the reservation reads "Confirmada", the QR "QR de tu reserva" shows with "Tu espacio: {code} · {level} · {block}" and the assigned space on the map. The 15-minute early window is already open, so the QR works at once | Declined or stuck: "Usar esta tarjeta" under "Pago simulado · tarjetas de prueba" ("Aprobada"). Timer at 0:00 ("Se acabó el tiempo para pagar"): "Reservar de nuevo". APK dead: do steps 2 to 4 on the web |
| 5 | Web (second screen), same driver in a private window | Open the reservation and press "Copiar código QR" ("Código copiado"). Console, "Agregar carro": "Credencial" "QR de reserva", paste in "Código QR", "Espacio (opcional)" = the assigned space code, check "Mantener dentro hasta liberarlo", "Agregar carro" | Toast "Carro {id} agregado.". The barrier opens, the reservation reads "En el parqueo" (`checked_in`), the space turns occupied on the map, the dashboard "Ocupados" rises by one | Paste fails or the car is refused: copy again and re-inject. No "Copiar código QR" button: the web build lacks the flag, use step 7 as the gate demo. The QR must not be on the projector |
| 6 | Console, "Carros retenidos" | Press "Salir {id}" for that car within 10 minutes of the entry | It exits for RD$0.00: the 10-minute exit grace (FR-GATE-6). Say it out loud. The space frees and the count drops | Over 10 minutes: it owes a normal fee instead of RD$0.00; say so, and carry on to step 7 |
| 7 | Console | Press "Salir {id}" for the pre-staged ticket car in "Carros retenidos" (pre-flight step 6 listed it). If it is not listed, add it again as in pre-flight step 6 (safe: a code already inside returns that car), then "Salir" | Before pressing: admin "Estadías", the ticket stay, "Monto a pagar ahora" **RD$400.00** (daily cap, 8 hours). It pays at the pay station and exits. "Estadías" shows it exited, with the payment in "Pagos" | Amount not RD$400.00: more than 8 hours since the reset, reset again. Car refused: "422 unknown_field" means an old simulator image, reset locally with the build |

## Part 2: admin (about 7 minutes)

The projector laptop, signed in as admin.

| # | Where | Do | Expect | If it fails |
|---|---|---|---|---|
| 1 | Dashboard (`/es-DO/admin`) | Watch it react during part 1. If part 1 was skipped, add one ticket car in the console | "Ocupados", "Disponibles" and "Mapa del parqueo" update with no reload. "Reservas recientes" lists the new reservation | No updates: reload the tab. Stream down: say it is live data and reload |
| 2 | "Configuración", "Parqueo", "Cierres" | "Programar un cierre": "Inicio" tomorrow 09:00, "Fin (opcional)" tomorrow 12:00, "Motivo" `Evento`, press "Programar cierre", then confirm with "Programar cierre" in the "Programar el cierre" dialog | Toast "1 reserva cancelada". In "Reservas", Carla's 10:00 reservation (`A100003`) reads "Cancelada" with a full RD$150.00 refund ("Reembolsado"). On review her email bounces (D17): do not open "Alertas" | Toast says 0: Carla's reservation is missing (the reset ran on another day or the prestage skipped). Show the closure and say so. Closure wrong: "Cancelar" in "Próximos" |
| 3 | "Reportes" | Pick "8 semanas". Show "Ocupación por día y hora" (heatmap), "Períodos pico", "Reservas", "Ingresos". Press "Descargar CSV" on one table | The seeded 8 weeks of history. The CSV downloads | Empty charts: the seed history is missing, reset. CSV error ("No pudimos descargar el archivo."): skip it, step 4 loses `analytics.exported` |
| 3b | "Reportes" (with the range still on "8 semanas") | In "Ocupación por día y hora", press the "Días" chips "Lun", "Mar", "Mié", "Jue", "Vie", then set "Horario" "Desde" `08:00` and "Hasta" `18:00`. In "Reservas", press the "Estado" chip "Completada" and set "Agrupar por" to "Semana". Press "Descargar CSV" in "Reservas". Then open "Configuración", "Auditoría" and find the new `analytics.exported` row | Each section changes by itself, about half a second after the last click. The "Reservas" table shows one row per week with "Completadas" above 0. The file is named `mypark-reservations-<from>-<to>-f<8 hex>.csv` (the suffix means a filter was applied; without one the name has no suffix), and its rows match the "Reservas" table on screen. The "Auditoría" row, via "Ver cambios", shows `filters` under "Después" with `status` and `group` | A section shows the rate-limit message ("Demasiados intentos. Inténtalo de nuevo en N s."): wait the seconds shown, then press "Reintentar" once. Do not click repeatedly, the 30 requests a minute are shared by all five sections. CSV error ("No pudimos descargar el archivo."): wait, then press the button once more. The chips show no data: "Reintentar", or reload the tab, because the filters are kept in the address |
| 4 | "Configuración", "Auditoría" | Show the rows `lot.closure_scheduled` and `analytics.exported` | The actions with the "Motivo" `Evento`. "Ver cambios" opens before and after | Rows missing: reload, then filter "Acción" by name |

## Part 3: staff desk (optional, about 5 minutes)

Run it only if time remains. Skip it silently otherwise.

| # | Where | Do | Expect | If it fails |
|---|---|---|---|---|
| 1 | "Reservas", Luis (`A100002`), "No llegaste" | "Registrar excepción de llegada", "Motivo" `Fila en la entrada`, "Minutos" 15. Then Luis on the web (private window, `luis.demo@mypark.test`): "Copiar código QR". Console: "QR de reserva", paste, "Mantener dentro hasta liberarlo", "Agregar carro", within the 15 minutes | The reservation is "Confirmada" again. The gate opens with the same QR and it reads "En el parqueo" | "Pasaron más de 2 horas desde la llegada.": more than about 90 minutes since the reset, skip to step 2. Over 15 minutes: register the exception again. No copy button: skip to step 2 |
| 2 | "Mostrador", "Admitir aquí" | "Placa" `A300001`, "Entrega" "Imprimir", "Emitir ticket". The code shows once in "Ticket emitido" | The code appears once (demo-only, fine on the projector); type it in the console, then "Listo" | "El parqueo está lleno." ("Enviar a un lugar alterno"): do step 3. The code is lost: "Marcar ticket perdido" in "Estadías" |
| 2b | Console | "Agregar carro", "Ticket", paste the code, "Agregar carro", then "Salir {id}" within 10 minutes | RD$0.00 (grace), the car exits | Code refused: check the code, try again once |
| 3 | "Mostrador", "Enviar a un lugar alterno" | "Placa" `A300002`, "Lugar" "Parqueo Plaza Colonial", "Entrega" "Imprimir", "Emitir pase" | "Pase emitido" with the QR and the code (demo-only, fine on the projector), valid until midnight | "No hay lugares alternos activos.": the place was removed, reset |
| 4 | Attendant phone, `/es-DO/attendant/login` | Sign in as Pedro (`encargado.demo@mypark.test`). "Escribir el código" the pass code, "Buscar pase", "Registrar entrada" | "Entrada registrada: A300002". The header reads "Parqueo Plaza Colonial · Adentro: 1 de 2" | Mobile app refuses attendants: use the phone browser, not the APK. Camera denied: it is typed, so no camera is needed |

## If the venue goes wrong

| Problem | Do |
|---|---|
| Venue network fails | Switch the laptop and phones to the phone hotspot, reload every tab, reopen the APK |
| The review deploy is down | Switch to local compose. Only the URLs change. On the phone use Expo Go on the hotspot LAN, or run part 1 on the web |
| Brevo is slow | Use Ana |
| The token paste fails | Copy the QR again and re-inject it |
| The APK cannot reach the API | Run part 1 on the web |
| The reset ran too early | Run it again (3 minutes locally, 10 on review) |
| Map and count disagree | Pre-flight step 7: re-add the held ticket car if missing; if the map shows more occupied than the count, reset |
| A held car is stuck after "Detener ahora" | Reset. Never use "Detener ahora" |

## Security notes

- Never on the projector: the reservation QR token, no password or verification code is ever shown in clear (a masked password field is acceptable). The phone is not mirrored while you type the code, and the driver web window stays on the second screen.
- Fine on the projector: the desk ticket code, the pass QR and its code. They are demo-only, throwaway values.
- The copy button exists only in a demo build (`NEXT_PUBLIC_DEV_QR_COPY=true`): the local reset's web and the review project's Vercel Production deployment. No other project or VPS build shows it.
- No real card is used. Every account here is test data. Passwords come from the password manager or `.env.demo`, never from a slide.
- The review project's Vercel Production deployment carries `NEXT_PUBLIC_DEV_QR_COPY=true` (a human sets it); no other project or VPS build does.
