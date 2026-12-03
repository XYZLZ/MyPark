import {
  ALERT_KINDS,
  ANALYTICS_BUCKETS,
  DEVICE_KINDS,
  ISO_WEEKDAYS,
  REFUND_REASONS,
  RESERVATION_GROUPS,
  RESERVATION_STATUSES,
  REVENUE_GROUPS,
  REVENUE_METHODS,
  REVENUE_SOURCES,
} from '@mypark/contracts';

export type AdminRoute = { upstreamPath: string; query?: Readonly<Record<string, RegExp>>; csv?: true };

export type AdminEntry = {
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  query?: Readonly<Record<string, RegExp>>;
  /** The answer is a CSV file: its bytes and filename pass through unchanged (A15). */
  csv?: true;
};

const ID = ':id';
const CODE = ':code';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SPACE_CODE = /^[A-Z0-9-]{1,10}$/;
const SPACE_PREFIX = /^[A-Za-z0-9-]{1,10}$/;

const PAGE = {
  limit: /^([1-9]|[1-9][0-9]|100)$/,
  // The server encodes cursors as unpadded base64url, decoded at most 128 bytes.
  cursor: /^[A-Za-z0-9_-]{1,172}$/,
} as const;
const SEARCH = /^[^\u0000-\u001f]{0,100}$/;
const ACTIVE_OR_REVOKED = /^(active|revoked)$/;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
// Stays filter `accepted_at` by instant: Go parses RFC 3339 (openapi `date-time`).
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

const RANGE = { from: LOCAL_DATE, to: LOCAL_DATE } as const;
const PEAKS = { ...RANGE, n: /^([1-9]|1[0-9]|20)$/ } as const;

const oneOf = (values: readonly (string | number)[]) => new RegExp(`^(${values.join('|')})$`);
/** One comma-separated value, never an empty item or an empty list: the server keeps only the first of a repeated key (D2). */
const listOf = (values: readonly (string | number)[]) => {
  const item = `(?:${values.join('|')})`;
  return new RegExp(`^${item}(?:,${item}){0,${values.length - 1}}$`);
};
const WEEKDAYS = listOf(ISO_WEEKDAYS);
const HOUR_FROM = /^([0-9]|1[0-9]|2[0-3])$/;
const HOUR_TO = /^([1-9]|1[0-9]|2[0-4])$/;

// The filters of each analytics table, the same for the view and its .csv twin so a download never carries fewer (D13).
const OCCUPANCY = { ...RANGE, bucket: oneOf(ANALYTICS_BUCKETS), weekdays: WEEKDAYS, hour_from: HOUR_FROM, hour_to: HOUR_TO } as const;
const HEATMAP = { ...RANGE, weekdays: WEEKDAYS, hour_from: HOUR_FROM, hour_to: HOUR_TO } as const;
const PEAKS_FILTERED = { ...PEAKS, weekdays: WEEKDAYS } as const;
const RESERVATIONS = {
  ...RANGE,
  status: listOf(RESERVATION_STATUSES),
  refund_reason: listOf(REFUND_REASONS),
  group: oneOf(RESERVATION_GROUPS),
} as const;
const REVENUE = { ...RANGE, source: listOf(REVENUE_SOURCES), method: listOf(REVENUE_METHODS), group: oneOf(REVENUE_GROUPS) } as const;

// Design §9.2 "Admin BFF". Paths are relative to /api/admin/v1 and to /v1/admin upstream.
// The stream has its own route (`./stream.ts`). Empty `q` and `plate` reach Go as "no filter".
export const ADMIN_BFF_ENTRIES: readonly AdminEntry[] = [
  { method: 'GET', path: 'dashboard' },
  {
    method: 'GET',
    path: 'reservations',
    query: {
      status: new RegExp(`^(${RESERVATION_STATUSES.join('|')})$`),
      from: LOCAL_DATE,
      to: LOCAL_DATE,
      plate: /^[A-Za-z0-9 -]{0,15}$/,
      q: SEARCH,
      ...PAGE,
    },
  },
  { method: 'GET', path: `reservations/${ID}` },
  { method: 'POST', path: `reservations/${ID}/cancel` },
  // Staff desk (slice 3): the late-arrival exception. `reopen_minutes` is a body field, never a query value.
  { method: 'POST', path: `reservations/${ID}/arrival-exceptions` },
  { method: 'GET', path: 'arrival-exceptions', query: { ...RANGE, ...PAGE } },
  // Staff desk: the codes come back once in the answer, so both are POST only.
  { method: 'POST', path: 'desk/tickets' },
  { method: 'POST', path: 'desk/overflow-passes' },
  { method: 'GET', path: 'desk/history', query: { kind: /^(ticket|pass)$/, ...PAGE } },
  { method: 'GET', path: `overflow-places/${ID}/passes`, query: { status: /^(issued|inside|exited|void)$/, ...PAGE } },
  { method: 'POST', path: `overflow-passes/${ID}/void` },
  { method: 'GET', path: `overflow-places/${ID}/attendants` },
  { method: 'POST', path: `overflow-places/${ID}/attendants` },
  { method: 'POST', path: `attendants/${ID}/revoke` },
  {
    method: 'GET',
    path: 'stays',
    query: {
      status: /^(entry_pending|active|paid|exited|voided)$/,
      credential: /^(ticket|reservation|employee_card)$/,
      from: INSTANT,
      to: INSTANT,
      ...PAGE,
    },
  },
  { method: 'GET', path: `stays/${ID}` },
  { method: 'POST', path: `stays/${ID}/lost-ticket` },
  { method: 'POST', path: `stays/${ID}/force-close` },
  { method: 'GET', path: 'lot' },
  { method: 'PATCH', path: 'lot' },
  { method: 'GET', path: 'lot/closures', query: { state: /^(upcoming|active|past)$/, ...PAGE } },
  { method: 'POST', path: 'lot/closures' },
  { method: 'POST', path: `lot/closures/${ID}/end` },
  { method: 'POST', path: `lot/closures/${ID}/cancel` },
  {
    method: 'GET',
    path: 'spaces',
    query: { status: /^(free|occupied|out_of_service|retired)$/, q: SPACE_PREFIX, level: UUID, block: UUID, ...PAGE },
  },
  { method: 'POST', path: 'spaces' },
  { method: 'PATCH', path: `spaces/${CODE}` },
  { method: 'POST', path: `spaces/${CODE}/retire` },
  { method: 'POST', path: `spaces/${CODE}/out-of-service` },
  { method: 'POST', path: `spaces/${CODE}/in-service` },
  // Client changes slice 1: levels, blocks and overflow places.
  { method: 'GET', path: 'levels' },
  { method: 'POST', path: 'levels' },
  { method: 'PATCH', path: `levels/${ID}` },
  { method: 'POST', path: `levels/${ID}/retire` },
  { method: 'POST', path: 'blocks' },
  { method: 'PATCH', path: `blocks/${ID}` },
  { method: 'POST', path: `blocks/${ID}/retire` },
  { method: 'GET', path: 'overflow-places', query: { state: /^(live|retired)$/, ...PAGE } },
  { method: 'POST', path: 'overflow-places' },
  { method: 'PATCH', path: `overflow-places/${ID}` },
  { method: 'POST', path: `overflow-places/${ID}/retire` },
  // Slice 2 (config): tariffs, policies, devices, employee cards, users, admins.
  { method: 'GET', path: 'tariffs', query: PAGE },
  { method: 'POST', path: 'tariffs' },
  { method: 'GET', path: 'policies', query: PAGE },
  { method: 'POST', path: 'policies' },
  { method: 'GET', path: 'devices', query: { kind: new RegExp(`^(${DEVICE_KINDS.join('|')})$`), status: ACTIVE_OR_REVOKED, ...PAGE } },
  { method: 'POST', path: 'devices' },
  { method: 'POST', path: `devices/${ID}/rotate-key` },
  { method: 'POST', path: `devices/${ID}/disable` },
  { method: 'GET', path: 'employee-cards', query: { status: ACTIVE_OR_REVOKED, q: SEARCH, ...PAGE } },
  { method: 'POST', path: 'employee-cards' },
  { method: 'POST', path: `employee-cards/${ID}/revoke` },
  { method: 'GET', path: `employee-cards/${ID}/stays`, query: PAGE },
  {
    method: 'GET',
    path: 'users',
    query: { q: SEARCH, status: /^(pending_verification|active|suspended|deleted)$/, role: /^(driver|admin)$/, ...PAGE },
  },
  { method: 'GET', path: `users/${ID}` },
  { method: 'POST', path: `users/${ID}/suspend` },
  { method: 'POST', path: `users/${ID}/reactivate` },
  { method: 'GET', path: 'admins', query: PAGE },
  { method: 'POST', path: 'admins' },
  // Slice 3 (analytics): the five reads and their CSV twins. The dotted segment matches literally.
  { method: 'GET', path: 'analytics/occupancy', query: OCCUPANCY },
  { method: 'GET', path: 'analytics/heatmap', query: HEATMAP },
  { method: 'GET', path: 'analytics/peaks', query: PEAKS_FILTERED },
  { method: 'GET', path: 'analytics/reservations', query: RESERVATIONS },
  { method: 'GET', path: 'analytics/revenue', query: REVENUE },
  { method: 'GET', path: 'analytics/occupancy.csv', query: OCCUPANCY, csv: true },
  { method: 'GET', path: 'analytics/heatmap.csv', query: HEATMAP, csv: true },
  { method: 'GET', path: 'analytics/peaks.csv', query: PEAKS_FILTERED, csv: true },
  { method: 'GET', path: 'analytics/reservations.csv', query: RESERVATIONS, csv: true },
  { method: 'GET', path: 'analytics/revenue.csv', query: REVENUE, csv: true },
  // Slice 4 (monitoring): alerts, the admin refund and the audit log. There is no `GET payments/:id`.
  { method: 'GET', path: 'reconciliation', query: { state: /^(open|resolved)$/, kind: new RegExp(`^(${ALERT_KINDS.join('|')})$`), ...PAGE } },
  { method: 'GET', path: `reconciliation/${ID}` },
  { method: 'POST', path: `reconciliation/${ID}/resolve` },
  { method: 'POST', path: `payments/${ID}/refund` },
  {
    method: 'GET',
    path: 'audit',
    query: {
      // A user id or an admin email. An empty value fails: the client drops empty filters.
      actor: /^([0-9a-f-]{36}|[^\s@\u0000-\u001f]{1,64}@[^\s@\u0000-\u001f]{1,189})$/i,
      // The lookahead carries the 60-character cap, which a per-param regex cannot otherwise express (F18).
      action: /^(?=.{1,60}$)[a-z_]+(\.[a-z_]*)?$/,
      entity_type: /^[a-z_]{1,40}$/,
      entity_id: /^[A-Za-z0-9_.:-]{1,100}$/,
      ...RANGE,
      ...PAGE,
    },
  },
];

function partMatches(part: string, segment: string): boolean {
  if (part === ID) return UUID.test(segment);
  if (part === CODE) return SPACE_CODE.test(segment);
  return part === segment;
}

/**
 * The upstream call for an admin request, or null. Literal segments must be
 * equal, ids must be UUIDs and space codes must match their anchored pattern,
 * so no segment can carry a separator or a dot-dot.
 */
export function matchAdminRoute(method: string, segments: string[]): AdminRoute | null {
  for (const entry of ADMIN_BFF_ENTRIES) {
    if (entry.method !== method) continue;
    const pattern = entry.path.split('/');
    if (pattern.length !== segments.length || !pattern.every((part, i) => partMatches(part, segments[i]!))) continue;
    return { upstreamPath: `/v1/admin/${segments.join('/')}`, query: entry.query, ...(entry.csv ? { csv: true as const } : {}) };
  }
  return null;
}
