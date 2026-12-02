# M5 — Hardening + demo (design)

Status: draft for approval (2026-12-02). Milestone scope and exit criteria: `docs/spec.md` §8 "M5 — Hardening + demo". The final presentation is **2026-12-18**.

## 1. Intent

The final presentation is for the teachers and the client. **The live demo must work.** The client judges what they see working. The teachers also look at the evidence behind it: tests, accessibility, security, and traceability to the requirements.

So M5 makes the demo reliable first and builds the evidence second. It also adds one client-requested feature, per-item analytics filters, because the client asked for it at the last review and analytics is part of the primary demo.

## 2. Goals, non-goals, anti-goals

**Goals**
- G1. One consolidated final demo that runs start to finish **twice without manual DB edits**, on the review deploy and on a local compose fallback (spec §8 exit criterion).
- G2. Per-item analytics filters, with the CSV download exporting exactly what the screen shows (§5).
- G3. The critical demo flows are guarded by Playwright e2e, so a later change cannot silently break the demo.
- G4. The evidence the exit criteria need:
  - every Phase 1 FR is traced to a passing test or a demo step;
  - no open critical or high findings (WCAG 2.2 AA, ASVS L1, `npm audit`, govulncheck);
  - the NFR-PERF-1 and NFR-PERF-3 check.
- G5. CI on `main` is green.

**Non-goals**
- Occupancy per level or block. The snapshots are lot-wide, and the user confirmed that the filters below cover the client's request.
- A production deploy. The VPS work is a readiness checklist with a drafted Caddy config, not a deploy (spec §8).
- New driver features.
- A store build.

**Anti-goals** (a failure even if it technically works)
- A demo step that waits on a real timer, such as the 20-minute no-show window, during the presentation.
- A backlog fix merged so late, or so risky, that it breaks a rehearsed flow. After the first full rehearsal, only demo-blocking fixes go in.
- A CSV that holds data the screen does not show (the client's complaint).

## 3. Constraints

- Contract-first: the OpenAPI changes come first, then `npm run gen:contracts`, then the clients. Contract changes after the handoff need the second developer's approval, so list them in spec §10.2.
- The project rules in `CLAUDE.md` apply: i18n parity, `ScreenScroll`, 360 dp, conventional commits with no AI attribution, and no push or merge without the user's OK.
- Deploy order per slice, as in `docs/architecture.md` §15.
- Primary demo parts: **(1) driver** (APK and web) and **(2) admin** (web). **(3) staff desk** is secondary and runs only if time allows.
- **Human actions** (only the user can do these):
  - Move Railway `mypark-review` from Trial to Hobby **before the first rehearsal**. On 2026-12-02, $4.42 of credit was left, and the trial no longer allows a new service, so the migrate and reset jobs cannot get their own service.
  - Verify a new Brevo sender, and set it as `SMTP_FROM` on the review worker.
  - Turn on two-factor authentication on Vercel.
- Playwright's register step runs only against local compose (Mailpit). The review deploy is checked by the rehearsals, not by e2e.

## 4. Approaches

**Where the analytics filters live.**
- **A. On the server (chosen by the user).** Optional query parameters on each `/v1/admin/analytics/*` endpoint and its `.csv` twin, applied in SQL. The view and the CSV share one query, so they always match. The audit row records the filters. The 366-day range check and the `analytics_read_user` limit are unchanged.
- B. Filter in the browser and build the CSV there. Rejected: it drops the audited server export and its formula guard, and the heatmap and peaks would need raw snapshots sent to the browser.
- C. One generic report-query endpoint. Rejected: a new API style for five fixed reports, and harder to validate and test.

**M5 order (chosen by the user):** demo-ready base → analytics filters → Playwright e2e → evidence → backlog → two final rehearsals.

**Demo venue (chosen by the user):** both. Present on the review deploy (Railway, Vercel and the APK), with local compose as a rehearsed fallback. Both use the same seed, so switching changes only the URLs.

## 5. Slices

Each slice gets its own plan (`superpowers:writing-plans`) and its own branch `feat/m5-<area>`, built with the usual subagent-driven flow.

### Slice 1 — Demo-ready base

1. **CI green on `main`.**
   - The 8 mobile tests in `savedQr.test.ts` and `useProactiveQrSave.test.tsx` fail because `apps/mobile/src/services/savedQr.ts` reads the real clock and the m3 fixture expired on 2026-12-01. Inject the clock (or the current time) and pin it in the tests. Do not move the fixture dates.
   - Clear the high and critical `npm audit` advisories (`cross-spawn`, `ws` and others), with `npm audit fix` or overrides, without a major upgrade of Expo or React Native.
   - The Expo patch drift stays in slice 5. Its CI job stays red until then, which is known.
2. **One final demo script,** `docs/final-demo-script.md`, about 20 minutes:
   - **Part 1 (driver):** availability without an account → register → add a vehicle → reserve and pay → QR and assigned space on the map → the QR opens the entry gate in the simulator, the space turns occupied → exit.
     - **Paid exit (user's choice):** stays of 10 minutes or less are free (exit grace, FR-GATE-6), so the live driver's exit is shown honestly as free under the grace period. A **pre-staged car** from the seed, which entered hours earlier, shows the paid exit: the amount owed, payment at the pay station, then the exit. There is no server clock offset.
     - **Live registration (user's choice):** the review worker sends through Brevo from a **newly verified sender** (not the user's school address), to an inbox open on the presenter's laptop. If the code is slow, the script continues with the seeded driver, who is already verified and has a vehicle. The code is never shown on screen or exposed by any non-production bypass.
   - **Part 2 (admin):** live dashboard reacting → close the lot for an event, which cancels and refunds overlapping reservations → analytics over the seeded weeks with the new filters and a filtered CSV → the audit log shows each action.
   - **Part 3 (staff desk, optional):** arrival exception, walk-in ticket, overflow pass and the attendant check-in.
   - The simulator console runs on a second screen. The script names the exact accounts, plates and expected values, plus a short "if X fails, do Y" line per step.
3. **A resettable demo seed with pre-staged states.** No step waits on a timer.
   - The seed includes the history weeks, a reservation already expired as a no-show (for part 3), an overflow place and an invited attendant, a verified driver account with a vehicle, and the pre-staged car with a ticket stay that entered hours before the reset (its entry time is relative to the reset time, so the amount owed is predictable).
   - One reset command per environment: a script for local compose, and a Railway job for review.
   - The reset refuses `APP_ENV=production`. Running it twice gives the same state.
4. **First full run** on the review deploy and on local compose. Record what breaks, and fix it in this slice. Fixes too big for this slice go into a slice-specific list.
5. **Accounts and devices list:** which phone gets the APK, the admin login, and the venue network plan (a phone hotspot as backup).

### Slice 2 — Analytics filters

**Rule:** every item's CSV carries the same filters as its view, and the screen shows every column the CSV has. Filters are optional; with none, the answer is today's.

| Item | Filters (query parameters, view and CSV) | Screen change |
|---|---|---|
| Occupancy history | `bucket` = `5m`, `1h`, `1d` or `1w` (default: today's automatic choice); `weekdays`; `hour_from`, `hour_to` | Grouping select, weekday chips, hour range |
| Heatmap | `weekdays`; `hour_from`, `hour_to` (cells outside are blank, not zero) | Weekday chips, hour range |
| Peaks | `n` (5, 10 or 20 on screen; the server keeps 1 to 20); `weekdays` | Count select, weekday chips. The CSV gains the "times full" figure as a row or a column |
| Reservations | `status` (several, from the 7 statuses); `refund_reason` (several); `group` = `day`, `week` or `month` | The per-day table becomes a visible, grouped table with every column the CSV has. Totals and the no-show rate are computed from the filtered rows |
| Revenue | `source` = `reservation`, `ticket` or `desk_ticket` (several); `method` = `gateway_sim` or `cash` (several); `group` = `none`, `day`, `week` or `month` | Source and method chips, a grouping select. With a group, a table by period appears |

**Shared semantics**
- `weekdays` is a comma list of ISO days (1 is Monday). `hour_from` and `hour_to` are 0 to 24, half-open `[from, to)`. Both are in the lot's time zone.
- A list parameter with an unknown value, or `hour_from >= hour_to`, answers `422 validation.failed` with the rule name.
- A `bucket` too fine for the range answers `422 analytics.range_invalid` with `details.reason = bucket_too_fine`. The limits are `5m` up to 7 days, `1h` up to 92 days, and `1d`/`1w` for any range. The web disables the options that would be refused.
- The `analytics.exported` audit row's `after` gains `filters`, holding the normalized parameters.
- The CSV file name gains a short filter suffix only when filters are set. The builder picks the format.
- Web: each item's filters live in the URL (as the range does today), prefixed per item, so the back button and a shared link restore them. Changing an item's filters refetches only that item.
- Employee-card stays and free exits stay excluded from revenue, as today.

**Contract additions** (for the second developer's approval, recorded in spec §10.2): the new parameters on the ten routes, the `bucket_too_fine` reason, the `filters` audit field, and the grouped shapes of the reservations and revenue responses (additive fields, so an old web still parses them).

### Slice 3 — Playwright e2e

- Playwright in `apps/web`, run against local compose with the demo seed and its reset. It covers demo parts 1 and 2 on the web: the driver flow up to the QR (the gate entry through the simulator control API), the admin closure and refund, the analytics filters with a filtered CSV download (content checked), and the audit log entry.
- Accessibility checks with axe run inside the same tests, on each page they visit (feeds slice 4).
- A CI job is added only if it runs reliably within the CI time budget. Otherwise it is a documented local command, run before each rehearsal.
- Mobile is not driven by e2e. It stays covered by its unit and layout tests plus the device checklist.

### Slice 4 — Evidence

- **Accessibility:** the WCAG 2.2 AA audit of the web (the axe results from slice 3 plus a manual keyboard, zoom and NVDA pass on the demo pages); a TalkBack pass on the APK over demo part 1. Fix critical and serious findings; record the rest.
- **Security:** an ASVS L1 checklist against `policies.md` §2.7, with evidence links, in `docs/security/asvs-l1.md`. Fix any high finding. Also cover the carried items: refuse a UID-shaped card search `q` server-side, and keep the user search `q` out of the URL and the query key.
- **Performance:** NFR-PERF-1 (p95 under 2 s from `barrier.passed` to the client count) and NFR-PERF-3 (500 SSE clients and 50 device events per second on one API instance), measured on local compose with a small script. Record the numbers, and the machine, in the spec.
- **Traceability:** `docs/traceability.md` maps every Phase 1 FR to a test (file and name) or a step in the final demo script. Any gap gets a test or a demo step.
- **States:** a pass over the demo pages for missing error, empty and loading states.

### Slice 5 — Backlog (demo-safe only)

In this order, each in its own commit so it can be reverted:
- the Expo patch drift (`expo install --fix`), followed by an APK rebuild and the mobile smoke;
- non-strict zod response parsing, so a newer API does not break an older client;
- U4 (auto-resolve a transient `apply_failed` alert after a later success) and U5 (move a repeatedly failing apply to the back of the reconcile batch);
- deflake `TestReconcile_RaceWithPayTx2`;
- the plural minors ("1 reservados", "1 libres");
- the VPS-readiness checklist and the drafted Caddy config.

Anything that touches a rehearsed flow after the first full rehearsal needs the user's OK.

### Slice 6 — Final rehearsals

Two full runs of `docs/final-demo-script.md`, the second on the fallback, each from a fresh reset. Record the dates in the spec, tick the §8 exit boxes, and freeze `main` for the presentation (only demo-blocking fixes after that).

## 6. What is left to the builder

- The exact SQL for each filter, and the response shapes of the grouped reservations and revenue (additive).
- The CSV filter-suffix format, and the "times full" placement in the peaks CSV.
- The reset mechanism details on Railway (a job service or a one-off command).
- The performance script's tooling.
- Whether the Playwright CI job fits the time budget.

## 7. Calls made in this design (not discussed with the user)

- `bucket` limits (`5m` up to 7 days, `1h` up to 92 days), so a 366-day range cannot return 100,000 rows.
- The reservations table shows every CSV column, and the CSV keeps a stable column set (statuses filtered out show 0). This keeps spreadsheets that read the file stable.
- The clock fix injects time rather than moving fixture dates, so the tests do not expire again.
- No e2e for mobile. The device checklist covers it.
- A freeze after the first full rehearsal: only demo-blocking fixes, unless the user OKs more.
