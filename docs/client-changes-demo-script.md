# Client changes demo script

For the final presentation, use `docs/final-demo-script.md`. This file stays as the milestone record.

## Slice 1 - Spaces and places

Shows the new driver map (levels, blocks and visible codes) on web and mobile, and the admin screens that change it: Niveles y bloques, Espacios and Lugares alternos. Run it from the repository root. It takes about 30 minutes.

**Status:** written, not yet run. Run it once, then record the date and replace the "not yet run" Demo line in `docs/spec.md` §10.2 item 50.8 with what you saw. Tick the checklist at the bottom only for what you saw.

Exit criterion (design §11): an admin creates `S001` in a new block, it appears on the driver map under its level, and retiring it hides it and keeps its history.

## Setup

```bash
POSTGRES_PORT=5433 docker compose -f deploy/compose/docker-compose.yml up -d --build
```

The stack applies migration 00014 and the seed (the U-14 layout: Nivel 1 to 4, Bloque A and B, `E001` to `E280`). Use the new images: the old seed aborts after 00014.

| Piece | Where |
|---|---|
| Web | `http://localhost:3000` |
| API | `http://localhost:8080` |
| Admin | `admin@mypark.local` / `mypark-dev-admin-2026` at `/es-DO/admin/login` |
| Console | `http://localhost:3000/es-DO/admin/simulator` (Simulador) |
| Phone | the `preview` APK rebuilt after this slice, or `cd apps/mobile && EXPO_PUBLIC_API_URL=http://<LAN-IP>:8080 npx expo start` |

Keep the driver map open on web and on the phone while you work as admin.

## Steps

| # | Where | Do | Expect |
|---|---|---|---|
| 1 | Web and phone | Open the lot page and the full map ("Ver mapa completo" on the phone) | Level tabs "Nivel 1 · E001–E070" to "Nivel 4 · E211–E280". Under the selected level, two sections: "Bloque A · E001–E035" and "Bloque B · E036–E070". Every cell shows its code. The phone home card shows the first level only |
| 2 | Web admin | Settings, "Niveles y bloques". In Nivel 1 choose "Nuevo bloque": code `C`, name "Bloque C", order 3, a reason. Confirm "Crear bloque" | Bloque C appears under Nivel 1 with "Sin espacios". An audit row `block.created` exists (step 8) |
| 3 | Web admin | Settings, "Espacios", "Nuevo espacio": code `s001` (lower case), block Nivel 1 / Bloque C, kind Estándar, a reason. Confirm "Crear espacio" | The row shows `S001` (upper-cased by the server), Nivel 1, Bloque C |
| 4 | Web and phone | Watch the driver map, without reloading | Within a few seconds Nivel 1 shows "Bloque C · S001–S001" with `S001` free. The Nivel 1 count and the lot total each grow by one. No reload was needed (a full frame arrives) |
| 5 | Console | Start `weekday` at speed 30 (the simulator picks up the new space within 30 s) and wait until `S001` shows as occupied on the map, then until it is free again | The cell changes state on both clients. The console log shows sensor events for `S001`, not rejections |
| 6 | Web admin | In "Espacios" retire `S001`: while it is occupied, first try "Retirar S001" | The refusal reads "El espacio está ocupado." Wait until it is free and retry |
| 7 | Web admin | Retire `S001` with a reason ("Retirar S001", confirm "Retirar") | `S001` is gone from the table. On both clients it disappears from the map and the Nivel 1 block C section goes away. The totals drop by one |
| 8 | Web admin | Espacios with the filter "Retirado" on; then "Auditoría" | The filter lists `S001` as "Retirado", read only. Auditoría shows `space.created`, `space.retired` and `block.created` with their reasons. A sensor event for `S001` is now rejected |
| 9 | Web admin | Try to create `S001` again | "Ese código ya existe (también cuenta un espacio retirado)." Codes are never reused |
| 10 | Web admin | Retire refusals. (a) Try to retire Bloque A of Nivel 1 in "Niveles y bloques" | Refused: a block with live spaces cannot be retired ("No se puede retirar: el bloque todavía tiene espacios."). (b) Retire `C` (now empty) | It succeeds. Turn on "Mostrar retirados" to see it |
| 11 | Web admin | Retire cap. In Config, set the policy so the reservable percentage is high and book slots until `held` is close to the cap (or use the M3 demo data); then retire a free space | When the new cap would fall below the held count for a future slot, the dialog shows the first slot, held and the new limit ("No se puede retirar: reservas en el tramo de …"). If you cannot reach the cap in the demo, cover it with `TestRetireSpace_OverCap` and say so |
| 12 | Web admin | Settings, "Lugares alternos", "Nuevo lugar". Name "Parqueo San José", an address, capacity 40, Google Maps link from the Maps Share button (a `maps.app.goo.gl` link), a reason. Confirm "Crear lugar" | The row shows Activo, and an "Abrir en mapas" link that opens the place in a new tab |
| 13 | Web admin | Edit the place and paste `https://example.com/maps` as the link | The field is refused (server rule `map_url`). A plain `https://maps.google.com` with no path is also refused |
| 14 | Web admin | Retire the place; open the tab "Retirados" | It is listed there, read only |

## Notes

- Use the Maps Share link (`maps.app.goo.gl`). Desktop `google.com/maps/...` place links are accepted too; links with raw or odd escapes are re-copied from Maps if refused.
- Since slice 3 the overflow places list shows "Adentro" and "Emitidos hoy" (zero until a pass is issued).
- Old web bundles and the old APK cannot parse the new spaces shape (plan U1). Deploy the web right after the API and rebuild the APK.
- Step 5 needs the simulator to refresh (every 30 s). If `S001` stays free for a minute, check the simulator logs.

## Accessibility and device checklist

Tick only what you saw. Only behaviour the code has is listed.

- [ ] Web: the level tabs are a `tablist`, move with the arrow keys, and wrap at 360 px and at 200% zoom without horizontal page scroll. Home and End jump to the first and last tab.
- [ ] Web: with a screen reader (NVDA), the grid is skipped and the per-level summary ("Nivel 1: N libres de M") and the free-space list carry the same facts, with accessible spaces named in the text ("E001 (accesible)").
- [ ] Web: Niveles y bloques, Espacios and Lugares alternos dialogs return focus to their trigger; after a successful retire in Espacios, focus moves to the page heading.
- [ ] Web: the "Abrir en mapas" link announces that it opens in a new tab.
- [ ] Mobile, 360 dp: no horizontal overflow on the full map and the home preview, with a 10-character code and a 40-character level name.
- [ ] Mobile, font scale 1.3: codes in cells wrap and stay readable (device check; may clip, known risk).
- [ ] Mobile, TalkBack: the level tabs read as tabs with the selected state, and the level summary reads the free count.
- [ ] Web at 320 px: the map and the admin tables show no page-level horizontal scroll.
- [ ] Two clients: a space created or retired on one admin screen appears or disappears on the other and on the driver map without reload.

## Slice 2 - Assigned space

Shows the space held for a reservation (card, QR and map), the replacement when a car parks in it, the email and the admin history, and an accessible booking. Run it from the repository root, on the same stack as slice 1. It takes about 25 minutes.

**Status:** written, not yet run. Run it once, then record the date and replace the "not yet run" Demo line in `docs/spec.md` §10.2 item 51.8 with what you saw. Tick the checklist at the bottom only for what you saw.

Exit criterion (design §11): a driver sees the space held for their reservation, and when a car parks in it the driver is moved to another space and told.

## Setup

Rebuild the stack so it runs migration 00015 and the new images: `POSTGRES_PORT=5433 docker compose -f deploy/compose/docker-compose.yml up -d --build`. Mailpit shows the emails at `http://localhost:8025`. Set `WEB_PUBLIC_URL=http://localhost:3000` for the worker (compose passes it through; `APP_ENV` stays `development`) to get the "Ver en el mapa" link in the emails. Without it the emails have no link, which is also valid.

You need four driver accounts, each with a vehicle: drivers A, B, C and D (the accessible steps use all of them, because `max_active_per_user = 1`; register them as in `docs/m3-demo-script.md`). Pay with the card `4242 4242 4242 4242`. The seed has no accessible space (plan D21), so step 1 creates them.

## Steps

| # | Where | Do | Expect |
|---|---|---|---|
| 1 | Web admin | Settings, "Espacios". Edit `E001` ("Editar espacio"), set kind Accesible, a reason, confirm. Repeat for `E002` | Both rows show kind Accesible. The audit shows two `space.updated` rows. Standard bookings never get these two spaces |
| 2 | Driver A, web and phone | Book a reservation about 10 minutes ahead (the window is already open) and pay | The confirmation shows the card and the QR with "Tu espacio: E003 · Nivel 1 · Bloque A", a "Ver en el mapa" link and the note "Si alguien lo ocupa, te asignamos otro y te avisamos". The confirmation email names the same space |
| 3 | Driver A | Choose "Ver en el mapa" | The map opens on Nivel 1 with `E003` ringed and "Tu espacio" in the legend. Other spaces held by confirmed reservations show "Reservado" (a symbol and the word, not only a color). The level summary reads "N libres · M reservados de 70" (with a single held booking it reads "1 reservados": the known ICU plural limit, spec §10.2 item 51.6). On the web the page scrolls to the map |
| 4 | Console | Open the console, choose the inject form, credential "ticket", field "Espacio" `E003`, inject the car | The car parks in `E003` (the log shows the sensor event; if the space was taken, the car parks in a random one and the log says so). `E003` turns occupied on the map |
| 5 | Driver A and admin | Wait. The 30 s debounce, the 60 s gap since the confirmation, a guard tick of up to 30 s, the simulated car's 20 to 60 s to park and the card refresh of up to 10 s add up | Within about two minutes the card shows "Tu espacio: E004 · Nivel 1 · Bloque A" and the email "Tu espacio cambió: E004" arrives in Mailpit. In the admin, the reservation detail shows the current space `E004` and one history row (`E003` to `E004`, reason "Ocupado por otro vehículo"), and the map highlight follows E004 |
| 6 | Driver B | Book about 10 minutes ahead (the window is already open, as in step 2) with "Necesito un espacio accesible" checked, and pay | The card shows `E001`. A standard driver never got `E001`. The admin detail shows the accessible request |
| 7 | Drivers C and D | Edge case. Driver C books an accessible reservation for the same window and pays: it succeeds and holds `E002`, so both accessible spaces are now held. Driver D then books another accessible reservation for the same window | Driver C gets `E002`. Driver D's booking is refused: "No queda un espacio accesible libre para esa hora. Prueba otra hora." (`reservation.no_accessible_space`), and nothing is charged |
| 8 | Web admin | Waiting state. Put `E001` out of service while driver B's accessible reservation is confirmed (window open) and `E002` is held by driver C | Within about 30 s driver B sees "Asignando espacio…" and "Tu espacio se asignará al liberarse uno", gets the email "Tu espacio se asignará al liberarse uno", and the admin alerts list shows "Reserva accesible sin espacio". Return `E001` to service: the card shows `E001`, the alert resolves itself (automatic) and the "Ya tienes espacio" email arrives |

## Notes

- A standard booking made when every standard space is held gets no space and waits (the physical-full case). Cover it with the guard tests if you cannot fill the lot.
- Step 5 depends on the car parking: if the card has not changed after three minutes, check the simulator and worker logs for the `assigned_space_guard` job.
- Old web bundles and the old APK cannot parse the reservation reads (plan U1). Deploy the web right after the API and rebuild the APK.
- The saved offline QR does not show the space. The confirm-time assignment is not in the admin history (history lists changes only).

## Accessibility and device checklist

Tick only what you saw. Only behaviour the code has is listed.

- [ ] Web, NVDA: the card announces "Asignando espacio…" and then the assigned space when the reassignment arrives, and the map legend lists "Reservado" and "Tu espacio" as text.
- [ ] Mobile, TalkBack and VoiceOver on a device: the assigning to assigned change is announced (jest only covers the live-region call, not the real screen reader).
- [ ] Mobile, 360 dp and font scale 1.3: the space line on the card, the QR panel and the detail wraps without horizontal overflow.
- [ ] Mobile: "Ver en el mapa" opens the map on the right level with the space ringed; Back returns to Inicio (the cross-tab push does not return to the reservation).
- [ ] Mobile: the "Tu espacio" line in navy against the body text color; revisit when `fix/mobile-tabs-and-contrast` merges.
- [ ] Mobile, Android: the star glyph on the driver's own space renders (the glyph depends on the device font).
- [ ] Web at 200% zoom: the card, the map and the legend (with "Reservado" and "Tu espacio") show no page-level horizontal scroll.
- [ ] Web: arriving by the in-app "Ver en el mapa" link or the email link (`/es-DO?level=N1&space=E003#lot-map`) scrolls to the map with the level selected and the space ringed.
- [ ] Web and mobile: the reserved legend shows a symbol next to its label, and the reserved fill passes for a color-blind viewer (the outline and symbol carry it).
- [ ] The email link: with `WEB_PUBLIC_URL` set, "Ver en el mapa" in the space email opens the map; without it, the email has no link.

## Slice 3 - Staff desk

Shows an admin excusing a late arrival, the desk admitting a walk-in with a ticket, the desk sending a driver to an overflow place with a pass, and a partner attendant checking that pass in and out on a phone. Run it from the repository root, on the same stack as slices 1 and 2. It takes about 40 minutes.

**Status:** written, not yet run. Run it once, then record the date and replace the "not yet run" Demo line in `docs/spec.md` §10.2 item 52.8 with what you saw. Tick the checklist at the bottom only for what you saw.

Exit criterion (design §11): a late driver is excused and admitted with the same QR; a walk-in is admitted at the desk and pays with the emailed ticket; a pass is checked in and out at an overflow place. The console cannot pay a typed ticket code, so the "pays" part is covered by a test (step 3).

## Setup

Rebuild the stack so it runs migration 00016 and the new images: `POSTGRES_PORT=5433 docker compose -f deploy/compose/docker-compose.yml up -d --build`. Mailpit shows the emails at `http://localhost:8025`. This slice needs no APK rebuild.

You need one driver account with a vehicle (as in `docs/m3-demo-script.md`), the admin, and a phone for the attendant that reaches the web at `http://<LAN-IP>:3000`. The camera needs a secure origin, so over plain http on the LAN use manual entry, or reach the web through an https tunnel.

Slice 1 retires "Parqueo San José" and the seed has no overflow place, so create one first: Settings, "Lugares alternos", "Nuevo lugar", name "Parqueo Plaza Colonial", an address, capacity 2, a Maps link and a reason.

## Steps

| # | Where | Do | Expect |
|---|---|---|---|
| 1 | Driver, web | Book a reservation for 10:00 (or the next arrival a few minutes ahead) and pay. Do not arrive. The window closes 20 minutes after the arrival, and the no-show job expires it within 30 s. There is no shortcut: the `no_show` console scenario books as the simulator's own drivers (no known password, so step 2's same-QR check cannot be done), and the live stack has no clock to move. Run steps 3 to 5 while you wait, then come back to step 2 | The reservation shows as a no-show, and the no-show email arrives |
| 2 | Web admin | "Reservas", open that reservation. Choose "Registrar excepción de llegada", reason "Fila en la entrada", 15 minutes, confirm | The detail shows the section "Excepción de llegada" with "Reabierta hasta las …" (a 5-minute bound, for example 10:45), and the reservation is confirmed again with a space. The action is gone (one exception per reservation). The email "Tu reserva fue reabierta hasta las …" arrives. The same QR opens the gate: press "Copiar código QR" on the reservation (dev flag on), then in the console inject a car with the credential "QR de reserva" and paste the token, as in `docs/m3-demo-script.md` step 7. "Excepciones de llegada" lists the row |
| 3 | Web admin | "Mostrador", "Admitir aquí": plate `A123456`, delivery "Por correo", an email address, a reason. Choose "Emitir ticket" | The dialog "Ticket emitido" shows the 16-character code in groups of four, once. The email "Tu ticket de MyPark" reads "Tu ticket: … — paga en la estación de pago antes de salir". The occupancy count rises by one, "Estadías" lists the stay with plate `A123456`, and the desk history lists the ticket. The console has no form to pay a typed ticket code, so the pay and the exit are covered by `TestDeskAdmit_PaysAndExitsAtPayStation` (`apps/server/cmd/api/desk_test.go`); say so when you record the run |
| 4 | Web admin | "Mostrador", "Enviar a un lugar alterno": place "Parqueo Plaza Colonial", plate `B654321`, delivery "Imprimir", a reason. Choose "Emitir pase", then "Imprimir" | The dialog "Pase emitido" shows the QR, the grouped code, the place, its address and the plate. The print view shows the QR, the code, the place and its address, the map link as text, the plate and "Válido hasta" with the next lot midnight and its date (for example "Válido hasta 3 dic 2026, 12:00 a. m."). The email says "válido hasta las 23:59 de hoy" instead. The place picker now reads "1 de 2 ocupados". Issue a second pass (any plate), then try a third: it is refused, "Ese lugar alterno está lleno (2 espacios)." |
| 5 | Web admin | Settings, "Lugares alternos", open "Parqueo Plaza Colonial". Under "Encargados" choose "Invitar encargado" with a new email address, a name and a reason | The email "Te invitaron como encargado de Parqueo Plaza Colonial…" arrives with a code. Accept it at `/es-DO/accept-invitation` with that code and a password. The place page lists the attendant. Inviting the driver's address answers that the email is taken |
| 6 | Phone (attendant) | Open `/es-DO/attendant/login` and sign in as the attendant. Choose "Escanear pase" and scan the printed QR (on iOS Safari, or without the camera, use "Escribir el código" with the code from the sheet). Choose "Registrar entrada" | The scan shows the plate and "Registrar entrada". After it, "Entrada registrada: B654321" shows, and the place line reads "Parqueo Plaza Colonial · Adentro: 1 de 2" |
| 7 | Phone (attendant) | Scan the same pass again and choose "Registrar salida". Then scan it once more, and type a made-up 16-character code | "Salida registrada: B654321" shows and the inside count drops to 0. The next scan answers "Este pase ya registró su salida." The made-up code answers "Ese código no es un pase de MyPark.", with no plate |
| 8 | Mobile app | Sign in with the attendant's email and password | Refused: the app has no attendant screen |
| 9 | Web admin | "Lugares alternos" and the place page. Void the second pass with "Anular pase" and a reason. Then "Auditoría" | Before the void the list shows "Adentro" 0 and "Emitidos hoy" 1 (the unused second pass), and 0 after it. Auditoría shows `reservation.arrival_exception`, `stay.desk_admitted`, `overflow_pass.issued`, `overflow_pass.scanned`, `overflow_pass.checked_in`, `overflow_pass.checked_out`, `overflow_pass.voided`, `attendant.invited` and `attendant.invitation_accepted`, with the admin reasons |
| 10 | Web admin, then phone | "Revocar acceso" for the attendant on the place page, with a reason. On the phone, scan again | The request is refused, because the account is now suspended, and the attendant can no longer record entries or exits |

## Notes

- The reopened window is aligned to 5 minutes, so the email says "hasta las 10:45", not the minute the admin clicked. The driver's card still shows the original arrival time; only the email and the admin detail show the new bound (spec §10.2 item 52.6).
- An exception is allowed until 2 hours after the arrival, once per reservation. After that the server refuses it ("Pasaron más de 2 horas desde la llegada.").
- A pass's 23:59 expiry limits the check-in only. A car inside after midnight can still be checked out.
- In Brevo mode (the review deployment) the pass email carries the QR as an attachment and says so. In SMTP mode (Mailpit) it is inline.
- Old admin web bundles fail on the reservation detail and on "Lugares alternos" until the web is deployed (strict schemas). Deploy the web right after the API.

## Accessibility and device checklist

Tick only what you saw. Only behaviour the code has is listed.

- [ ] Attendant, Android Chrome: "Escanear pase" asks for the camera, reads the printed QR, and the camera turns off after the hit and when you leave the screen (only a mock was tested).
- [ ] Attendant, iOS Safari: there is no camera scan (`BarcodeDetector` is missing), and "Escribir el código" works with the grouped code.
- [ ] Attendant, 360 px: the check-in screen (scan, result, "Registrar entrada" and "Registrar salida") shows no horizontal page scroll.
- [ ] Desk, real browser: the ticket and pass print views print alone (the rest of the page is hidden), with the QR fully drawn, through the browser's print dialog.
- [ ] Desk, 360 px: the "Admitir aquí" and "Enviar a un lugar alterno" dialogs and the once-dialogs show no horizontal page scroll.
- [ ] Desk, NVDA: the desk form fields, the delivery choice and the errors are announced, the once-dialog announces the code, and focus returns to the trigger when it closes.
- [ ] Admin, NVDA: "Registrar excepción de llegada" announces its consequence line and the refusal reasons.
