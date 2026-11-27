# Admin navigation and shared data tables: design

Date: 2026-11-27. Status: approach chosen by the developer's calls below (the user asked to start without a question round). Branch `feat/admin-nav-tables` from `main` (`94387e8`).

Source: client feedback after the M4 review, items 1 and 2 of 7. Items 3 to 7 (levels and numbering, incidents, assigned spaces, space CRUD with blocks, walk-in desk) are designed separately and are out of scope here.

## 1. Intent

- **Item 1.** "The side menu should feature a dropdown to display options by module; currently, everything is shown at once, which does not look good." The admin sidebar lists every group's links at once (13+ links), so the menu is long and noisy.
- **Item 2.** "Data tables should function like DataTables… a shared component that includes search, update, and delete actions as appropriate." Every admin list writes its own table; paging is "Load more" only; Espacios loads all 280 rows without paging.

Success: the admin menu shows modules, not a wall of links; every admin list looks and behaves the same, with search, page size, previous/next paging and row actions; no admin list loads an unbounded result.

## 2. Goals, non-goals, anti-goals

Goals
- G1. Collapsible module groups in the admin sidebar (desktop and the narrow-screen menu).
- G2. One shared `DataTable` used by every admin list page.
- G3. Server-side paging and search for `GET /v1/admin/spaces`, the only unbounded admin list.

Non-goals
- New delete or edit operations. Row actions are the ones that exist today (revoke, disable, rotate key, cancel, end, toggle service, links to detail pages). Space create/delete arrives with item 6.
- Total row counts and numbered pages ("page 4 of 12"). The lists stay on keyset cursors (M4 decision); a `count(*)` per list would cost a scan per request.
- Column sorting chosen by the user. Each list keeps its server order (newest first, or code order for spaces). Sorting needs an index per sortable column; out of scope.
- The driver (non-admin) web app and mobile.

Anti-goals
- A table that loads everything and pages on the client: that is the problem item 2 names.
- Losing a page's current filters, accessibility or i18n when it moves to the shared component.

## 3. Constraints

- UI copy only via i18n (es-DO default, en). Tokens-only styling (`check:tokens`). No horizontal page overflow at 360 px; wide tables scroll inside their own region or become cards.
- Lists keep the existing keyset contract: `limit` (1..100, default 50) and an opaque `cursor`; responses use `response.List` (`data` + `meta.page.next_cursor`).
- Existing filters stay server-side through the admin BFF allow-list; existing `FilterBar` behaviour (URL state, debounce, validation before send, audited email searches) is preserved.
- Contract-first for the spaces change: `openapi.yaml` → `npm run gen:contracts` → Go → web.

## 4. Approaches

- **A. Shared `DataTable` over the existing server cursors (chosen).** Paging stays on the server; the component keeps a stack of cursors so Previous works; page size is sent as `limit`. Honest about cost; no new queries except for Espacios.
- **B. Client-side paging of a full download.** Simple and gives totals, but reintroduces unbounded loads — the exact problem item 2 names. Rejected.
- **C. Offset paging with total counts on every endpoint.** Matches the classic DataTables look ("page 4 of 12"), but needs `count(*)` and `offset` on 13 endpoints and degrades on large tables (audit log). Rejected for now; can be added per list later if a client needs totals.

Item 1 has one sensible way: disclosure buttons per group. A hover flyout was rejected (fails on touch and keyboard).

## 5. Design

### 5.1 Sidebar (item 1)

- Each group (Monitoreo, Usuarios, Configuración) renders a disclosure button (`aria-expanded`, `aria-controls`) with a chevron; its links render only when open. Single links (Inicio, Reservas, Reportes) are unchanged.
- The group that contains the current route is open on load and cannot hide the active link silently: navigating into a closed group opens it.
- Open/closed state per group is remembered in `localStorage` (per browser, wrapped in try/catch; failure means "default state").
- The narrow-screen "Menú" toggle shows the same collapsible groups.
- Keyboard: Enter/Space toggles; focus stays on the button. Reduced motion: no height animation.

### 5.2 `DataTable` (item 2)

Location: `apps/web/src/components/admin/DataTable/` (presentational) plus a `usePagedList` hook (container) built on `useInfiniteQuery`-style keyset paging but showing one page at a time.

- **Columns:** typed column definitions (header i18n key, cell renderer, optional `priority` for the card layout, optional alignment).
- **Toolbar:** optional search box wired to the page's existing server filter (`q` where the endpoint has one), the page's own `FilterBar` filters, and a rows-per-page select (10, 25, 50, 100; default 25; sent as `limit`; remembered per list in `localStorage`).
- **Paging:** Previous / Next buttons and "Filas 26–50" text. Next uses `meta.page.next_cursor`; Previous pops a client-side cursor stack. Changing a filter or the page size resets to the first page. The current page is not put in the URL (cursors are opaque and short-lived); filters stay in the URL as today.
- **Row actions:** an optional per-row actions menu (button "Acciones" → menu items) for the existing actions; destructive ones keep their current confirmation and reason dialogs (`ReasonDialog`). A row may also link to its detail page.
- **States:** loading skeleton (`role="status"`), empty state (page-specific message), error state with retry, and a "next page failed" retry that keeps the current page.
- **Responsive:** a `<table>` from `md` up, scrolling inside its own region if wider; below `md`, one card per row showing the highest-priority columns with visible labels (not `aria-hidden`, fixing the audit page's card-mode labels).
- **Accessibility:** real table semantics with a caption (visually hidden), column headers with `scope="col"`, the paging region labelled, live announcement of "Filas 26–50" after a page change.

### 5.3 Pages moved to `DataTable`

Users (drivers), Admins, Reservations, Stays, Alerts, Cards, Card stays, Devices, Audit, Closures, Tariff and Policy version histories, and Spaces (list view; the map view stays as an alternate view on the same page). Each keeps its filters, links, actions and copy.

### 5.4 Espacios paging (backend)

- `GET /v1/admin/spaces` gains `limit` and `cursor` (keyset by `code`), `status` (`free|occupied|out_of_service`) and `q` (code prefix, case-insensitive). Default order: `code`.
- The admin map view needs every space; it keeps using the public lot spaces snapshot it already renders from (or a separate unpaged read if none exists — decided in the plan after checking the code).
- The out-of-service / in-service actions are unchanged.

## 6. What's left to the builder

- Exact component API names, file split, and whether `usePagedList` wraps `useInfiniteQuery` or `useQuery` with a cursor key.
- Whether a page that has no server search shows the search box (it should not; no client-side filtering of a page).
- Copy wording for the new keys, in both locales.
- Whether the spaces map keeps its own unpaged endpoint (see 5.4).

## 7. Developer calls (for the user to check)

1. Keyset paging with Previous/Next and no totals (approach A), not numbered pages.
2. Default page size 25 (server default stays 50 for other clients).
3. No new delete/update operations in this change; existing actions only.
4. No user-chosen column sorting.
5. Sidebar open state remembered per browser.
