# Admin Navigation and Shared Data Tables Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build client feedback items 1 and 2 on `feat/admin-nav-tables`:
- collapsible module groups in the admin sidebar;
- one shared `DataTable` with page size and Previous/Next keyset paging, used by every admin list;
- server-side paging and filtering for `GET /v1/admin/spaces`, the last unbounded admin list.

**Architecture:**
- **Contract first.** `GET /v1/admin/spaces` gains `limit`, `cursor`, `status` and `q` in `openapi.yaml`. Then `npm run gen:contracts` runs, and the admin BFF allow-list gets the query patterns. The operation is already served, so no `x-mypark-pending` marker is needed. Tasks 1 and 2 land back to back.
- **Go.**
  - `lots.Admin.ListSpaces` becomes a keyset list ordered by `code`.
  - `keyset` gains a string-key cursor, because the existing cursors are (time, uuid) and (time, int64) only.
- **Web.**
  - A container hook `usePagedList` (`features/admin/paging/`) shows one page at a time over the existing keyset cursors, with a client-side cursor stack.
  - A presentational `DataTable` (`components/admin/DataTable/`) renders the toolbar slot, the table or the cards, the states, the paging bar and the row actions.
  - Pages keep their `FilterBar`, links, dialogs and copy, and move their rendering onto `DataTable`.
  - The sidebar groups become disclosure buttons, and their open state is kept in `localStorage`.
- Mobile is out of scope.

**Tech Stack:** Go 1.27, pgx/v5, sqlc, PostgreSQL 18; Next.js 16.4, React 19.3, next-intl 4, TanStack Query 5.106, Tailwind 4, vitest 5. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-27-admin-nav-and-data-tables-design.md`, cited as "design §N".
- Also binding: `CLAUDE.md` (rules and checks), `docs/architecture.md` §12, `docs/spec.md` §10.2 items 45 to 48.
- Format model: `docs/superpowers/plans/2026-11-27-m4-monitoring-alerts-refund-audit.md`.

## Plan decisions (gaps resolved while planning)

| # | Decision | Why |
|---|---|---|
| D1 | **Spaces list contract.** `GET /v1/admin/spaces?status&q&limit&cursor`.<br>- `status` is one of `free\|occupied\|out_of_service`. Any other value is `422 validation.failed {field: status, rule: oneof, param: "free occupied out_of_service"}`.<br>- `q` is a code prefix matching `^[A-Za-z0-9-]{1,10}$`. The server upper-cases it, so `e01` matches `E010`–`E019`. Any other value is `422 {field: q, rule: pattern}`. There is no wildcard to escape, and a code is not personal data, so `q` is not audited (unlike M4-34 searches).<br>- `limit` uses `keyset.ParseAdminLimit` (default 50, 1..100).<br>- `cursor` is `keyset.EncodeKey(last.code)`. Order: `code` (the `unique (lot_id, code)` index). `ORDER BY` and the `code > @after` comparison use the same collation.<br>- The response keeps `response.List`, and `meta.page.next_cursor` is now set | Design §5.4 |
| D2 | **The Espacios map** is fed by `useAdminLive().spaces` (the admin stream's full `spaces` frame), as the dashboard already is (`Dashboard.tsx`: `live.spaces.size > 0 ? [...values] : null`, `ready={live.status === 'live'}`). There is no unpaged read. The design assumed the map rendered from a public snapshot. In the code it renders from the admin list, which is now paged | Design §5.4 and §6 leave the choice to the plan |
| D3 | **`usePagedList` uses `useQuery` keyed by the cursor, not `useInfiniteQuery`.**<br>- Key: `[...baseKey, { limit, cursor }]`. Every existing prefix (`usersAll`, `cardsAll`, `alertsAll`, …) still matches, so live and mutation invalidations reach the shown page.<br>- `placeholderData: keepPreviousData`.<br>- **Next** calls `queryClient.fetchQuery` for the next key and pushes the cursor only on success. A failure keeps the current page and sets `nextError`.<br>- **Previous** pops the stack and reads the cached page. With the global `staleTime` of 60 s it does not refetch, so an audited search writes no extra `admin.searched` row.<br>- A change of `hashKey(baseKey)` or of the page size empties the stack (first page).<br>- A non-first page that comes back with zero rows (after a mutation or a live refetch) drops back to the first page | Design §5.2 and §6 |
| D4 | **Page size.** The options are 10, 25, 50 and 100, with 25 as the default. The value is sent as `limit` and stored under `mypark.admin.pageSize.<listId>`. A stored value outside the four options is ignored. The server default stays 50 | Design §7.2 |
| D5 | **Browser storage** goes through `lib/storage/local.ts`.<br>- Every access is wrapped in try/catch.<br>- Values are read with `useSyncExternalStore`, and the server snapshot is the default value, so SSR and hydration match.<br>- A failed write keeps the value in memory for the session | Design §5.1 |
| D6 | **Card layout switch** at `md` (48rem) uses `useMediaQuery('(min-width: 48rem)')` (`useSyncExternalStore`).<br>- The server snapshot and a missing `matchMedia` (jsdom) both count as wide.<br>- Only one layout is ever in the DOM, so a screen reader never hears both, and the cards keep visible, non-hidden labels (`dl`/`dt`/`dd`).<br>- Tests use the new `testing/media.ts` `mockViewport(width)` | Design §5.2. Fixes the audit card-mode gap from item 48 |
| D7 | **Search box.** `DataTable` has no search input of its own. A page's server search stays its `FilterBar` `q` text field, which keeps the debounce, the validation and the audited-search rules. A page whose endpoint has no search shows none | Design §6 |
| D8 | **Row actions** are a disclosure, not an ARIA `menu`.<br>- The button "Acciones" has the accessible name "Acciones para {name}", plus `aria-expanded` and `aria-controls`.<br>- The panel expands inline in the cell. An absolute popup would be clipped by the table's `overflow-x-auto` region.<br>- Items are plain buttons. Escape closes the panel and focuses the trigger.<br>- Choosing an item focuses the trigger **before** calling `onSelect`, so `useModalDialog` records the trigger as the opener and gives focus back to it.<br>- Dialogs stay rendered by the page, outside the table | Design §5.2 |
| D9 | **Expandable detail rows.** `DataTable` takes `rowDetail(row)`, which renders a full-width row under the row in the table, or a section at the end of the card. It is used by the audit "Ver cambios" and the cards "Estadías". The toggle button stays in a page column, with `aria-expanded` and `aria-controls` set to the detail id from `detailId(rowKey)` | The audit and cards pages already expand rows |
| D10 | **Version history.** Each row still diffs against the next row **on the same page**. The last row of a non-final page shows "Compara con la página siguiente" instead of a diff | One page is shown at a time. Fetching across pages for one line is not worth it |
| D11 | **Closures** keeps its state tabs (`role="tablist"`) above the table. Changing the tab changes `baseKey`, so paging resets | Tabs are its filter |
| D12 | **`LoadMore` goes.** Task 8 deletes `components/admin/LoadMore.tsx` and the `admin.common.loadMore`/`loadingMore` keys once `grep -rn LoadMore apps/web/src` finds nothing else | No dead code |
| D13 | **Alerts** (pending U1): the open view becomes a flat table in server order, with a "Tipo" column and the existing kind filter. This replaces slice-4 N14's grouping by kind | One page of 25 rows grouped by kind shows counts that are not totals |

## Decisions for the user

Recommendations first. Each U-item is pending until the user answers.

U1 and U2 approved by the user as recommended (2026-11-27). U2 still needs the second developer's approval (recorded as pending in the new spec §10.2 item).

- **U1. Alert grouping** (D13). Slice-4 N14 (user-approved) grouped open alerts by kind with a count per group.
  - Recommended: a flat table with a "Tipo" column and the kind filter. The tables would then be the same everywhere, and no count would pretend to be a total.
  - Alternative: `DataTable` gains `groupBy`, with one `tbody` per kind and the heading counting only the rows on the page. That is about 60 more lines and tests.
- **U2. The spaces contract change** (D1). `GET /v1/admin/spaces` now answers 50 rows by default instead of all 280, and gains `status`, `q`, `limit` and `cursor`.
  - Recommended: the user's approval is enough to start the web tasks (slices 2–4 precedent). The second developer's approval is recorded as pending in item 49.
  - Deploy: ship the API and the web together. An old web against the new API shows only the first 50 spaces.

## Global Constraints

- **Skills.**
  - Web: `.claude/skills/{accessibility,react-best-practices,next-best-practices,tailwind-css-patterns,composition-patterns}/SKILL.md`.
  - Go: `.claude/skills/{golang-patterns,golang-pro}/SKILL.md`, `C:\Users\benja\.claude\skills\go-testing\SKILL.md`; SQL: `.claude/skills/supabase-postgres-best-practices/SKILL.md`.
  - Every task: `superpowers:test-driven-development`. The repo docs win over any skill.
- **Copy.**
  - UI copy only via i18n: es-DO is the source, en the translation.
  - New keys go under `admin.table.*`, `admin.spaces.filters.q` and `admin.versions.history.comparesNext`. All are web-only, so mobile parity is untouched.
- **Styling.**
  - Tokens only (`check:tokens`), with no new tokens. Reuse the table header classes of `UsersList` (`bg-brand-sky … text-brand-navy`).
  - No horizontal page scroll at 360 px. A wide table scrolls inside its own focusable region (`role="region"`, `tabIndex={0}`, labelled by the caption).
  - Reduced motion: no height or rotate animation (`motion-reduce:transition-none`).
- **Behavior kept per page.**
  - Filters stay in the URL through `FilterBar`, which drops `cursor`. The current page is never put in the URL.
  - Each page keeps its existing filters, links, dialogs, empty copy and i18n.
  - Each page keeps its "keep the first copy of a row" dedupe only where two pages could merge. With one page shown, that is nowhere, so the dedupe is deleted.
- **Contract.**
  - Run `npm run gen:contracts` after every `openapi.yaml` edit, and commit the generated files.
  - Admin list query parameters pass the BFF only when listed in `ADMIN_BFF_ENTRIES`. Unknown ones are dropped silently.
- **Go commands.** Run them from `apps/server` with the helper from the format model:

  ```bash
  gox() { MSYS_NO_PATHCONV=1 docker run --rm -v "$(cd ../.. && pwd -W)":/repo -w /repo/apps/server \
    -v mypark-gomod:/go/pkg/mod -v mypark-gocache:/root/.cache/go-build \
    -e TEST_DATABASE_URL='postgres://postgres:test@host.docker.internal:55432/postgres?sslmode=disable' \
    golang:1.27 "$@"; }
  ```

  - sqlc: `gox go tool sqlc generate -f internal/infrastructure/database/sqlc.yaml`.
  - The test DB: `docker run -d --name mypark-pg-test -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:18`.
- **Test scope (user rule).**
  - Each task runs only its new tests plus the tests of the code it changes.
  - The full JS suites run at the end of Task 8, the last web task.
  - Task 10 runs the CI-equivalent checks, Go included.
- **Commits.**
  - Conventional Commits, scopes `server|contracts|web|docs`.
  - **No Co-Authored-By and no AI attribution of any kind**, even if a tool reminder asks for one.
  - One work-unit commit per task, at most about 400 hand-written lines (generated files don't count).
- **Sensitive tasks.** Task 3 (the paging state machine) and Task 1 (the BFF allow-list) get an opus review.

## Review Focus

1. **A filter or page-size change while on page 3.**
   - Expected: the list returns to page 1 with no `cursor` in the request, the range text reads "Filas 1–25", and the URL filters are unchanged.
   - Tests: Task 3 `resets to the first page when the filters change`, `resets to the first page when the page size changes`.
2. **A mutation or live frame empties the page on screen.** Example: the last revocable row of page 2 is revoked under `status=active`.
   - Expected: the list falls back to page 1 instead of showing an empty table with Previous enabled.
   - Tests: Task 3 `an empty non-first page falls back to the first page`.
3. **Storage that throws or holds junk** (Safari private mode, a quota error, `pageSize: "999"`, invalid JSON in the nav state).
   - Expected: no crash, the page size is 25, the active group is open and the other groups are closed.
   - Tests: Task 3 `local storage that throws or holds junk falls back`; Task 5 `storage failure leaves the default open state`.
4. **Audited searches** (the user, reservation and card `q` searches write `admin.searched`).
   - Expected: Previous to a page seen within 60 s makes no request; Next makes exactly one; a failed Next keeps the rows on screen.
   - Tests: Task 3 `previous reads the cached page without a request`, `a failed next keeps the current page and offers retry`.
5. **Espacios at the edges.**
   - Input: a lowercase `q`; a status filter while a frame changes a shown row; the stream not yet live.
   - Expected: `e01` lists E010–E019. A frame refetches the shown page, and the map still shows all 280 from the frame. With no full frame, the map shows its waiting state while the table works.
   - Tests: Task 2 `TestAdminSpaces_Filters`; Task 8 `the map comes from the live frame and the table from the page`.

---

## File Structure

```
apps/server/
├─ api/openapi.yaml                                                 # T1
├─ cmd/api/{admin_spaces_test.go}                                   # T2
├─ internal/infrastructure/keyset/{keyset.go, keyset_test.go}       # T2 (EncodeKey, DecodeKeyField)
├─ internal/infrastructure/database/{queries/lots.sql, dbgen/}      # T2 (ListAdminSpaces replaced)
└─ internal/features/lots/{spaces.go, admin_http.go}                # T2
packages/contracts/src/{openapi.d.ts (generated), m4.types.test.ts} # T1
apps/web/src/
├─ lib/admin-bff/{allowlist.ts, allowlist.test.ts}                  # T1
├─ lib/storage/{local.ts, local.test.ts}                            # T3
├─ hooks/{useMediaQuery.ts, useMediaQuery.test.ts}                  # T4
├─ testing/media.ts                                                 # T4
├─ features/admin/paging/{usePagedList.ts, usePagedList.test.tsx}   # T3
├─ components/admin/DataTable/{DataTable.tsx, TableView.tsx, CardView.tsx, Pagination.tsx,
│                              RowActions.tsx, types.ts, index.ts, DataTable.test.tsx}   # T4
├─ components/shell/{Sidebar.tsx, NavGroup.tsx, useNavGroups.ts, AppShell.test.tsx, Sidebar.test.tsx}  # T5
├─ features/admin/{api.ts, api.test.ts, keys.ts}                    # T3 (limit), T8 (spaces)
├─ features/admin/{users,admins,cards,devices}/*                    # T6
├─ features/admin/{reservations,stays,alerts,audit}/*               # T7
├─ features/admin/{lot/Closures.tsx, tariffs/{VersionHistory,VersionsPage}.tsx, spaces/*}  # T8
├─ components/admin/LoadMore.tsx                                    # T8 (deleted)
└─ i18n/messages/{en,es-DO}.json
docs/{architecture.md, spec.md, m4-demo-script.md}, CLAUDE.md       # T9
```

---

## Task 1: Contract — spaces paging parameters and the BFF allow-list

Design §3, §5.4, D1. About 80 lines.

**Files:**
- Modify: `apps/server/api/openapi.yaml` (`listAdminSpaces`), `packages/contracts/src/{openapi.d.ts,m4.types.test.ts}`, `apps/web/src/lib/admin-bff/{allowlist.ts,allowlist.test.ts}`

**Interfaces:**
- **`listAdminSpaces` parameters,** in the `listDevices` style:
  - `status` (enum `free, occupied, out_of_service`);
  - `q` (string, pattern `^[A-Za-z0-9-]{1,10}$`, described as "Code prefix, case-insensitive");
  - `limit` (1..100, default 50);
  - `cursor` (opaque).
- **Response and errors.** `meta` becomes `ListMeta`. Add `"422": ValidationFailed`. The description is "Ordered by code, keyset-paginated (D1)" and replaces "Not paginated".
- **BFF.** The `spaces` entry becomes `{ method: 'GET', path: 'spaces', query: { status: /^(free|occupied|out_of_service)$/, q: /^[A-Za-z0-9-]{1,10}$/, ...PAGE } }`.

- [ ] **Step 1: Write the failing tests**

```ts
// allowlist.test.ts
test('spaces forwards status, q, limit and cursor and refuses a bad status or q')   // q=e0 ok; q=E%25 → 422 field q; status=busy → 422
test('every paged admin GET list accepts limit and cursor')
// iterate ADMIN_BFF_ENTRIES: each GET whose upstream answers a list (reservations, stays, lot/closures, spaces, tariffs,
// policies, devices, employee-cards, employee-cards/:id/stays, users, admins, reconciliation, audit) has query.limit and query.cursor
// m4.types.test.ts
expectTypeOf<NonNullable<paths['/v1/admin/spaces']['get']['parameters']['query']>>().toHaveProperty('q')  // and status, limit, cursor
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/lib/admin-bff && npm test -w packages/contracts` → FAIL.
- [ ] **Step 3: Implement.** Edit the yaml, run `npm run gen:contracts`, then the allow-list entry.
- [ ] **Step 4: Run** the step-2 command, plus `npm run typecheck -w packages/contracts` and `gox go test ./cmd/api/ -run OpenAPI` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(contracts): page and filter the admin spaces list"`. Ask for the U2 approval before Task 8.

---

## Task 2: Go — keyset spaces list

D1, Review Focus 5. About 200 lines.

**Files:**
- Modify: `internal/infrastructure/keyset/{keyset.go,keyset_test.go}`, `internal/infrastructure/database/queries/lots.sql` and `dbgen/*`, `internal/features/lots/{spaces.go,admin_http.go}`, `cmd/api/admin_spaces_test.go`

**Interfaces:**
- **Cursor.** `keyset.EncodeKey(key string) string` is the unpadded base64url of `"k|" + key`. `keyset.DecodeKeyField(s string, valid *regexp.Regexp) (string, error)` reverses it. An oversized cursor (over `maxCursorLen`), a missing `k|` prefix or a key failing `valid` is `FieldError("cursor", "cursor", "")`.
- **Query.** `ListAdminSpaces :many` (it replaces the unpaged query of the same name). Params `lot_id`, `status` (narg), `prefix` (narg), `after_code` (narg), `page_size`. Same columns. `order by code`, `limit @page_size`. Prefix match is `code like @prefix || '%'`.
- **Service.** `lots.SpaceFilter{Status, Q, Cursor string; Limit int}`. `(*Admin).ListSpaces(ctx, p authz.Principal, f SpaceFilter) ([]AdminSpace, string, error)` returns the rows and the next cursor ("" at the end).
  - It re-checks `admin.Require` and the limit bounds, as `devices.Admin.List` does.
  - `Q` is upper-cased after validation. It fetches `Limit+1` rows to find the next cursor.
- **Handler.** `listSpaces` reads `status`, `q`, `cursor` and `limit` (`keyset.ParseAdminLimit`) and writes `response.Page{Limit, NextCursor}`.

- [ ] **Step 1: Write the failing tests**

```go
func TestEncodeKey_RoundTrip(t *testing.T)        // "E001", "A-10" round-trip; "", oversized, "x|E001", key failing the pattern → cursor 422
func TestAdminSpaces_List(t *testing.T)           // rewritten: limit=100 walks 3 pages (100, 100, 80), codes strictly increasing, the last page has next_cursor null;
                                                  // the default page holds 50; first/second row asserts kept (E001 free, E002 sensor occupied); driver → 403
func TestAdminSpaces_Filters(t *testing.T)        // status=out_of_service after taking E010 out → only E010; q=e01 → E010..E019 (10 rows); q=E01&status=free → 9 rows
func TestAdminSpaces_BadQuery(t *testing.T)       // table: status=busy → 422 status oneof; q=E_1 → 422 q pattern; q=12345678901 → pattern; cursor=!! → cursor; limit=101 → limit max
```

- [ ] **Step 2: Run** `gox go test ./internal/infrastructure/keyset/ ./cmd/api/ -run 'EncodeKey|AdminSpaces'` → FAIL.
- [ ] **Step 3: Implement.** Run sqlc generate.
- [ ] **Step 4: Run** the step-2 command, plus `gox go test -race ./internal/infrastructure/keyset/ ./internal/features/lots/... ./cmd/api/ -run 'Keyset|Spaces|Authz|OpenAPI|AdminStream'` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(server): page the admin spaces list by code with status and code filters"`

---

## Task 3: Web — browser storage helper and `usePagedList`

**Opus review.** D3–D5, Review Focus 1–4. About 300 lines.

**Files:**
- Create: `lib/storage/{local.ts,local.test.ts}`, `features/admin/paging/{usePagedList.ts,usePagedList.test.tsx}`
- Modify: `features/admin/api.ts` (a `limit` on every list function), `features/admin/api.test.ts`

**Interfaces:**
- **`lib/storage/local.ts`:**
  - `readStored<T>(key: string, parse: (raw: unknown) => T | null): T | null`;
  - `writeStored(key: string, value: unknown): void` (JSON; a failure is swallowed and kept in memory);
  - `useStoredValue<T>(key: string, parse: (raw: unknown) => T | null, fallback: T): [T, (next: T) => void]` (D5).
- **`api.ts`:**
  - `type Cursor = { cursor?: string | null; limit?: number; signal?: AbortSignal }`.
  - The positional list functions (`listClosures`, `listTariffs`, `listPolicies`, `listCardStays`, `listAdmins`) gain a trailing `limit?: number` before `signal`. Their argument order is otherwise unchanged.
  - `limit` goes in the query string through `queryString` (`String(limit)`).
- **`features/admin/paging/usePagedList.ts`:**

```ts
export const PAGE_SIZES = [10, 25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 25;
export type Paged<T> = { items: T[]; page: { next_cursor: string | null } };
export type PageRequest = { cursor: string | null; limit: PageSize; signal: AbortSignal };
export type PagedListOptions<T> = {
  listId: string;                         // storage key part, e.g. 'users'
  baseKey: QueryKey;                      // e.g. adminKeys.users(request); the hook appends { limit, cursor }
  fetchPage: (req: PageRequest) => Promise<Paged<T>>;
};
export type PagedList<T> = {
  rows: T[];
  status: 'pending' | 'error' | 'success';
  pageIndex: number;                      // 0-based
  pageSize: PageSize;
  setPageSize: (size: PageSize) => void;
  firstRow: number; lastRow: number;      // 1-based; both 0 when rows is empty
  hasPrevious: boolean; hasNext: boolean;
  previous: () => void;
  next: () => Promise<void>;
  isFetching: boolean;                    // any fetch of the shown page or of the next one
  nextError: boolean;
  retry: () => void;                      // refetch the shown page, or retry next when nextError
};
export function usePagedList<T>(options: PagedListOptions<T>): PagedList<T>;
```

- [ ] **Step 1: Write the failing tests** (`renderHook` with the test QueryClient and `stubFetch`; pages of 3 fake rows)

```ts
test('first page requests limit=25 and no cursor; range is 1–25')
test('next pushes the cursor and shows rows 26–50; previous goes back')
test('previous reads the cached page without a request')                 // fetch count unchanged after previous
test('a failed next keeps the current page and offers retry')            // nextError true, rows unchanged; retry() fetches next again
test('resets to the first page when the filters change')                 // rerender with a new baseKey → request has no cursor
test('resets to the first page when the page size changes')              // setPageSize(50) → limit=50, no cursor, stored
test('an empty non-first page falls back to the first page')             // page 2 refetch answers [] → pageIndex 0
test('the stored page size is used; junk falls back to 25')              // '50' → 50; '999', 'x', invalid JSON → 25
test('local storage that throws or holds junk falls back')               // getItem/setItem throw: no crash, size 25, setPageSize still works in memory
test('the server snapshot is the default size')                          // renderToString with a stored 100 renders 25
test('an error on the first page has status error and retry refetches')
test('the page key keeps the base prefix')                               // invalidateQueries(baseKey prefix) refetches the shown page
// api.test.ts
test('list functions send limit when given')                             // listUsers({limit: 25}) → ?limit=25; listTariffs(null, 10) → ?limit=10
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/lib/storage src/features/admin/paging src/features/admin/api.test.ts` → FAIL.
- [ ] **Step 3: Implement** the helper, the `api.ts` `limit` and the hook (D3).
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the keyset paged list hook and the safe storage helper"`

---

## Task 4: Web — the `DataTable` component

D6–D9, design §5.2. About 380 lines.

**Files:**
- Create: `hooks/{useMediaQuery.ts,useMediaQuery.test.ts}`, `testing/media.ts`, `components/admin/DataTable/{types.ts,DataTable.tsx,TableView.tsx,CardView.tsx,Pagination.tsx,RowActions.tsx,index.ts,DataTable.test.tsx}`
- Modify: `i18n/messages/{en,es-DO}.json` (`admin.table.*`)

**Interfaces:**
- **`useMediaQuery`.** `useMediaQuery(query: string, serverValue = true): boolean`. `mockViewport(width: number): void` stubs `window.matchMedia` for `(min-width: Nrem)` queries, at 16 px per rem.
- **`types.ts`:**

```ts
export type Column<T> = {
  id: string;
  header: string;                 // already translated by the page
  cell: (row: T) => ReactNode;
  rowHeader?: boolean;            // exactly one column: <th scope="row">, and the card title
  priority?: 1 | 2 | 3;           // card layout: 1 title, 2 shown (default), 3 table only
  align?: 'start' | 'end';
  nowrap?: boolean;
};
export type RowAction = { id: string; label: string; onSelect: () => void; tone?: 'danger' };
export type DataTableProps<T> = {
  caption: string;
  columns: readonly Column<T>[];
  rowKey: (row: T) => string;
  list: PagedList<T>;
  empty: ReactNode;
  errorText?: string;             // default admin.table.error
  toolbar?: ReactNode;            // the page's FilterBar, tabs or buttons
  actions?: (row: T) => readonly RowAction[];
  actionsLabel?: (row: T) => string;        // "Acciones para {name}"; required when actions is set
  rowDetail?: (row: T) => ReactNode | null;
  minWidth?: string;              // the table min width class, default 'min-w-170'
};
export function detailId(listId: string, key: string): string;
```

- **Layout.**
  - The toolbar row holds the `toolbar` slot and, at the end, the "Filas por página" select (a label plus a `select`, `PAGE_SIZES`).
  - Below `md` (D6), `CardView` renders a `ul` with one `li` per row: a title from the `rowHeader` column, then a `dl` of the priority-2 columns with visible `dt` labels, the actions, and the detail.
  - Otherwise `TableView` renders a scroll region holding a `table` with a `sr-only` caption and `th scope="col"`, plus an "Acciones" column when `actions` is set.
- **`Pagination`.**
  - A `nav` with `aria-label` `admin.table.pagination {caption}`.
  - Previous and Next buttons, disabled at the ends, with Next showing `loading` while fetching.
  - The text "Filas {from}–{to}".
  - A `sr-only` `aria-live="polite"` region that announces the range only after a paging action.
- **States.**
  - `pending`: a skeleton in `role="status"` with `aria-label` `admin.table.loading`.
  - `error` with no rows: a `Banner` with `errorText` plus Retry.
  - Empty: `empty`, in `role="status"`.
  - `nextError`: an inline Banner `admin.table.nextError` plus Retry above the rows, with the rows kept.
- **`RowActions`:** D8.
- **Copy.** Pin the es-DO / en strings:
  - `admin.table.rowsPerPage` "Filas por página" / "Rows per page"
  - `range` "Filas {from}–{to}" / "Rows {from}–{to}"
  - `previous` "Anterior" / "Previous"
  - `next` "Siguiente" / "Next"
  - `pagination` "Paginación: {caption}" / "Pagination: {caption}"
  - `actions` "Acciones" / "Actions"
  - `loading` "Cargando…" / "Loading…"
  - `error` "No pudimos cargar esta lista." / "We couldn't load this list."
  - `nextError` "No pudimos cargar la página siguiente." / "We couldn't load the next page."
  - `retry` "Reintentar" / "Try again"

- [ ] **Step 1: Write the failing tests** (a fake `PagedList` object, except one test with the real hook)

```ts
test('renders a captioned table with column headers scoped col and one row header per row')
test('the scroll region is focusable and labelled by the caption; the page itself never scrolls')   // region tabIndex 0; class assertions
test('below md each row is a card whose labels are visible and not aria-hidden')                   // mockViewport(360): no table; dt texts present, no aria-hidden
test('priority 3 columns are table only; priority 1 is the card title')
test('Previous is disabled on the first page and Next on the last; the range reads Filas 26–50')
test('paging announces the new range in a polite live region, not on first render')
test('rows per page lists 10, 25, 50, 100 and calls setPageSize')
test('loading, empty, error with retry, and next-page error keeping the rows')
test('row actions: Acciones para E010 expands the items, Escape closes and refocuses the trigger')
test('choosing an action focuses the trigger before onSelect')                                       // document.activeElement inside onSelect is the trigger
test('rowDetail renders a full-width row in the table and a section in the card')
test('with the real hook: Next then a filter change returns to Filas 1–25')
// useMediaQuery.test.ts
test('true without matchMedia and on the server; follows a change event')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/components/admin/DataTable src/hooks` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command, plus `npm run check:i18n && npm run check:tokens` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): add the shared admin data table"`

---

## Task 5: Web — collapsible sidebar groups

Design §5.1, D5, Review Focus 3. About 200 lines.

**Files:**
- Create: `components/shell/{NavGroup.tsx,useNavGroups.ts,Sidebar.test.tsx}`
- Modify: `components/shell/{Sidebar.tsx,AppShell.test.tsx}`

**Interfaces:**
- **`useNavGroups`.** `useNavGroups(groups: readonly NavKey[], activeGroup: NavKey | null): { isOpen(key: NavKey): boolean; toggle(key: NavKey): void }`.
  - Stored under `mypark.admin.navGroups` as `Partial<Record<NavKey, boolean>>`, through `useStoredValue` (Task 3). Unknown keys and non-boolean values are ignored.
  - A group with no stored value is open only when it is the active group.
  - When `activeGroup` changes to a group stored as closed, the hook stores it open. That is "navigating into a closed group opens it".
- **`NavGroup({ item, open, onToggle, active, children })`.**
  - A `button` with `SIDEBAR_ITEM_CLASS`, `aria-expanded={open}`, `aria-controls={listId}`, `data-active`, the `NavIcon`, the label and a chevron (`aria-hidden`, rotated when open, `motion-reduce:transition-none`).
  - Then `<div id={listId} role="group" aria-labelledby={buttonId} hidden={!open}>` with the child links.
- **`Sidebar`** renders groups through `NavGroup`. Leaves, the narrow "Menú" toggle, Escape and "a link click closes the menu" are unchanged. The narrow menu shows the same groups.

- [ ] **Step 1: Write the failing tests**

```ts
test('each admin group is a button with aria-expanded and aria-controls; its links are hidden when closed')
test('on /admin/stays/123 Monitoreo is open, Estadías is the current page, Usuarios and Configuración are closed')
test('Enter and Space toggle a group; focus stays on the button')
test('the open state survives a remount from localStorage')
test('navigating into a closed group opens it')                    // usePathname '/admin' → '/admin/settings/audit' with settings stored closed
test('storage failure leaves the default open state')              // getItem/setItem throw; toggling still works in memory
test('the narrow menu lists the same collapsible groups')          // open Menú: the group buttons are inside the nav
test('the driver sidebar has no group buttons')
// AppShell.test.tsx: 'admin shows the section links and the grouped children' now expands Usuarios before asserting its children
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/components/shell` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(web): collapse the admin sidebar into module groups"`

---

## Task 6: Web — migrate Users, Admins, Cards (with card stays) and Devices

Design §5.3. About 350 lines (mostly deletions).

**Files:**
- Modify: `features/admin/users/UsersList.tsx`, `admins/AdminsPage.tsx`, `cards/{CardsPage.tsx,CardStays.tsx}`, `devices/DevicesPage.tsx`, and their tests `users.test.tsx`, `admins.test.tsx`, `cards.test.tsx`, `devices.test.tsx`

**Interfaces:**
- Each page calls `usePagedList({ listId, baseKey, fetchPage })` with these values:
  - `listId`: `users`, `admins`, `cards`, `cardStays`, `devices`;
  - `baseKey`: the existing `adminKeys.*(request)` key, or `cardStays(id)`;
  - `fetchPage`: the `api.ts` call with `{ cursor, limit, signal }`.
- Each page renders `<DataTable toolbar={<FilterBar …/>} …/>`, with the columns of today and `rowHeader` on the name column.
- **Actions** move into `actions(row)`:
  - cards: Revocar (danger, hidden for a revoked card). The stays toggle stays a column button with `aria-expanded` and `aria-controls={detailId('cards', id)}`, and `rowDetail` renders `CardStays` (D9);
  - devices: Rotar clave and Desactivar (danger), only on active devices;
  - admins: none. The list has no row actions today, and invitations stay in `InviteAdminForm`.
- The existing `ReasonDialog` and `OnceSecretDialog` stay page-owned. Their consequences and focus are unchanged.
- `CardStays` is a nested `DataTable` with its own caption, `listId: 'cardStays'`, and the page size of that list.
- The page-specific `Loading`, `LoadError` and table components are deleted.

- [ ] **Step 1: Update the tests first.**
  - Every existing assertion stays. Assertions that clicked a row button now open "Acciones para {name}" first. "Cargar más appends" becomes "Siguiente shows the next page and Anterior goes back".
  - Add these tests:

```ts
test('users: changing a filter on page 2 requests the first page with the filter')
test('cards: the search that looks like a UID is still refused before any request')   // existing, now through DataTable
test('devices: Acciones para Podio 1 lists Rotar clave and Desactivar; the dialog returns focus to the trigger')
test('cards: Estadías expands a nested table with its own paging')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/users src/features/admin/admins src/features/admin/cards src/features/admin/devices` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command → PASS.
- [ ] **Step 5: Commit** `git commit -m "refactor(web): move the user, admin, card and device lists to the data table"`

---

## Task 7: Web — migrate Reservations, Stays, Alerts and Audit

Design §5.3, D9, D13 (U1). About 380 lines.

**Files:**
- Modify: `features/admin/reservations/ReservationsList.tsx`, `stays/StaysList.tsx`, `alerts/AlertsList.tsx`, `audit/AuditList.tsx` (`AuditFilters.tsx` unchanged), and their tests `reservations.test.tsx`, `stays.test.tsx`, `alerts.test.tsx`, `audit.test.tsx`
- Modify: `i18n/messages/{en,es-DO}.json` (`admin.alerts.columns.*`, if U1 is approved as recommended)

**Interfaces:**
- **Common.** Same pattern as Task 6. `listId`: `reservations`, `stays`, `alerts`, `audit`.
- **Reservations and stays.** Keep their date and status filters and their links to the detail pages. They have no row actions (cancel and end live on the detail pages).
- **Alerts.**
  - The Abiertas/Resueltas toggle and the kind `FilterBar` go in `toolbar`.
  - Columns: Tipo, Motivo, Abierta, the subject links and, in the resolved view, Resuelta.
  - The alert link is the `rowHeader`. If U1 picks grouping, stop and re-plan this page.
- **Audit.**
  - Columns as today. "Ver cambios" stays a column button with `aria-expanded`, and `aria-controls={detailId('audit', id)}`. `rowDetail` renders `Changes`.
  - The `sm` card layout and its `aria-hidden` labels are deleted. Cards now come from `DataTable` at `md` (D6).

- [ ] **Step 1: Update the tests first.**
  - Every existing assertion stays.
  - In the audit test, 'rows stack as cards below 640 px' becomes `below md the rows are cards with visible labels; at 1280 px a table` (`mockViewport(360)` / `mockViewport(1280)`). It also asserts that no `dt` or label is `aria-hidden`.
  - "Cargar más" assertions become Siguiente/Anterior.
  - Add these tests:

```ts
test('reservations: page size 10 is sent as limit=10 and remembered on remount')
test('stays: the URL filters seed the first request and survive paging')
test('alerts: the open view is a table with a Tipo column in server order; the kind filter resets paging')
test('audit: Ver cambios on a card shows before and after inside the card')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/reservations src/features/admin/stays src/features/admin/alerts src/features/admin/audit` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the step-2 command, plus `npm run check:i18n` → PASS.
- [ ] **Step 5: Commit** `git commit -m "refactor(web): move the reservation, stay, alert and audit lists to the data table"`

---

## Task 8: Web — migrate Closures, version histories and Espacios; the client full suite

D2, D10–D12, design §5.4, Review Focus 5. About 380 lines.

**Files:**
- Modify:
  - `features/admin/lot/{Closures.tsx,lot.test.tsx}`, `tariffs/{VersionHistory.tsx,VersionsPage.tsx,tariffs.test.tsx}`, `policies/policies.test.tsx`;
  - `spaces/{SpacesAdmin.tsx,SpacesAdmin.test.tsx}`, `features/admin/{api.ts,api.test.ts,keys.ts}`;
  - `i18n/messages/{en,es-DO}.json`.
- Delete: `components/admin/LoadMore.tsx` (D12).

**Interfaces:**
- **`api.ts`.** `SpaceFilters = { status?: AdminSpace['status']; q?: string }`. `listSpaces(params: SpaceFilters & Cursor = {}): Promise<Paged<AdminSpace>>` uses `parseListEnvelope(adminSpaceSchema)`.
- **`keys.ts`.** `spacesAll: ['admin','spaces']` and `spaces: (f: SpaceFilters) => ['admin','spaces',f]`. Every `adminKeys.spaces` invalidation becomes `spacesAll`.
- **`SpacesAdmin`.**
  - `SpaceMap spaces={live.spaces.size > 0 ? [...live.spaces.values()] : null} ready={live.status === 'live'}` (D2).
  - Below the map, a `DataTable` (`listId: 'spaces'`) with the `FilterBar` fields `q` (text, label `admin.spaces.filters.q` "Código" / "Code") and `status`.
  - A client-side `reject` refuses a `q` that fails `^[A-Za-z0-9-]{0,10}$`, with no request.
  - The rows keep the `withLive` overlay, and each frame still invalidates `spacesAll`.
  - The action is the take-out or back-in toggle as a `RowAction`, with the same `ServiceDialog`.
- **`Closures`.** The tabs go in `toolbar` (D11). Cancel is a `RowAction` on upcoming rows. Reabrir stays where it is today.
- **`VersionsPage`/`VersionHistory`.**
  - `VersionHistory` becomes a `DataTable`. Columns: state pill, effective from, created by, changes.
  - The changes cell diffs against `rows[index + 1]` on the page. The last row of a non-final page shows `admin.versions.history.comparesNext` "Compara con la página siguiente" / "Compare with the next page" (D10). The last row of the final page keeps "initial".
  - `VersionsPage` passes `usePagedList` (`listId: 'tariffs'` or `'policies'`).

- [ ] **Step 1: Update the tests first.**
  - In `SpacesAdmin.test.tsx`, 'lists 280 spaces; filter by status' becomes `the table pages 25 at a time and filters by status on the server`. The stub answers from `adminSpacesFixture` by `status`, `q`, `limit` and `cursor` (cursor = the last code).
  - The other three Espacios tests stay.
  - Add these tests:

```ts
test('spaces: the map comes from the live frame and the table from the page')  // no frame: map waiting, table rows E001..E025; full frame: map 280 cells
test('spaces: q=e01 is sent as q=e01 and an invalid code is refused without a request')
test('closures: switching tabs resets paging; Cancelar is in the row actions')
test('versions: the last row of a non-final page says Compara con la página siguiente')
test('api: listSpaces sends status, q, limit and cursor and parses the list envelope')
```

- [ ] **Step 2: Run** `npm test -w apps/web -- src/features/admin/spaces src/features/admin/lot src/features/admin/tariffs src/features/admin/policies src/features/admin/api.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Delete `LoadMore.tsx` and its keys once `grep -rn "LoadMore\|loadMore\|loadingMore" apps/web/src` finds nothing else.
- [ ] **Step 4: Run** the step-2 command → PASS. Then run the **client full suite** → PASS:
  - `npm run check:react && npm run check:i18n && npm run check:layout && npm run check:tokens && npm run test:scripts`;
  - `npm run typecheck -w packages/contracts && npm run typecheck -w apps/web`;
  - `npm run lint -w apps/web`;
  - `npm test -w packages/contracts && npm test -w apps/web`.
- [ ] **Step 5: Commit** `git commit -m "refactor(web): move closures, version histories and spaces to the data table"`

---

## Task 9: Docs

About 120 lines.

**Files:**
- Modify:
  - `docs/architecture.md` §12: a "Shell (admin groups)" sentence, and a new "Admin lists" bullet (`usePagedList` + `DataTable`, D3–D9, storage keys, no page in the URL); the §4.4 admin spaces row (D1).
  - `docs/spec.md` §10.2: a new **item 49**, "Admin navigation and shared tables (client feedback items 1 and 2)", in the item-48 layout. It holds the design §7 calls 1–5, D1–D13 one sentence each, the U1/U2 answers (or "pending"), the contract change with the second developer's approval pending, and these known limits:
    - no totals or numbered pages;
    - no user-chosen sorting;
    - the version diff stops at a page boundary (D10);
    - the card layout appears after hydration on phones (D6).
  - `docs/m4-demo-script.md`: a new "Admin navigation and tables" section, marked "written, not yet run", with these steps:
    1. Groups open and close, and the state survives a reload.
    2. Opening `/admin/settings/audit` directly opens Configuración.
    3. Users: page size 10, then Siguiente/Anterior, and a filter returns to Filas 1–10.
    4. Espacios: `q=e01`, the out-of-service filter, and a take-out through Acciones.
    5. Audit at 360 px: cards with labels.
    - Plus a checklist: NVDA on the group buttons, the paging announcement and Acciones; 360 px and 1280 px; 200% zoom; keyboard only.
  - `CLAUDE.md`: a "Where we are" line for this branch (not merged).
- [ ] **Step 1:** Write the docs, using the `cognitive-doc-design` skill.
- [ ] **Step 2: Commit** `git commit -m "docs: record the admin navigation and data table decisions and demo"`

---

## Task 10: CI-equivalent run

- [ ] **Step 1: Go checks** (`apps/server` changed). All of these pass:
  - `gox go vet ./...` and `gox go test -race -timeout 20m ./...`;
  - `gox go tool sqlc diff -f internal/infrastructure/database/sqlc.yaml`;
  - `gox go run golang.org/x/vuln/cmd/govulncheck@latest ./...`;
  - golangci-lint v2.15.0 (the CLAUDE.md command);
  - `scripts/covergate.sh` (statement coverage ≥ 90%).
- [ ] **Step 2: JS checks.** Every command in CLAUDE.md "Checks (CI-equivalent)" passes, including mobile typecheck, lint and tests, `npm run build -w apps/web` and `npm audit --omit=dev --audit-level=high`.
  - `(cd apps/mobile && npx expo install --check)` is known to drift, and the user deferred it to M5. Report the drift and do not change Expo versions.
- [ ] **Step 3:** If a check needed a fix, commit it as `fix(<scope>): …`. Otherwise there is nothing to commit.
- [ ] **Step 4: Stop.** Report to the user and ask about merge and push. Both need their explicit OK. Deploy the API and the web together (U2).

---

## Task dependencies

```
1 → 2 (Go) ─────────────┐
1 → 3 → 4 → 6 → 7 → 8 ──┴→ 9 → 10
    3 → 5
```

Task 8 needs Task 2 only for a live check. Its tests stub fetch.

## Self-review notes

- **Spec coverage.**
  - G1 / §5.1: Task 5 (disclosure, active group, storage, narrow menu, keyboard, reduced motion).
  - G2 / §5.2: Tasks 3 and 4 (columns, toolbar, page size, paging, actions, states, responsive, a11y).
  - §5.3: Tasks 6–8 cover every listed page: Users, Admins, Reservations, Stays, Alerts, Cards, Card stays, Devices, Audit, Closures, the Tariff and Policy histories, and Spaces.
  - G3 / §5.4: Tasks 1, 2, 8.
  - §3 constraints: Global Constraints.
  - §7 calls 1–5: D3/D4 (1, 2), the non-goals (3, 4) and D5 (5). They are recorded in item 49 (Task 9).
- **Types.** These names are used with the same signatures in every task that consumes them:
  - `PagedList<T>`, `usePagedList`, `PAGE_SIZES` and `PageSize` (Task 3), used in Tasks 4 and 6–8;
  - `useStoredValue` (Task 3), used in Task 5;
  - `Column`, `RowAction`, `DataTableProps` and `detailId` (Task 4), used in Tasks 6–8;
  - `keyset.EncodeKey`/`DecodeKeyField` and `lots.SpaceFilter` (Task 2);
  - `SpaceFilters`, `spacesAll` and `spaces(f)` (Task 8).
- **Design vs code.**
  - The map source (D2).
  - Alert grouping (D13/U1).
  - The audit cards switched at `sm`, not `md` (Task 7).
  - Version diffs at page edges (D10).
  - `GET /v1/admin/spaces` already answered the list envelope with `meta.page`, so the change is the default size and the parameters.
- **Proportion.** The plan holds signatures, pinned values, copy and test names. Markup, SQL bodies and the hook body are left to the builder (design §6).
