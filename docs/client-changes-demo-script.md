# Client changes demo script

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
- The overflow place shows no "inside" count until slice 3.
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
