import { IDEMPOTENCY_KEY_PATTERN, type ValidationRule } from '@mypark/contracts';

export type BffRoute = {
  upstreamPath: string;
  auth: 'public' | 'bearer';
  timeoutMs: number;
  /** What happens to the session cookies after the upstream answers. */
  after: 'none' | 'clear-always' | 'clear-on-204';
  /** Answer the "not confirmed" signal of `./logout-all.ts` unless Go answered 2xx. Logout-all only. */
  signalUnconfirmed: boolean;
  /** Query parameters forwarded upstream, each with the pattern its single value must match. Others are dropped. */
  query?: Readonly<Record<string, RegExp>>;
  /** Request headers forwarded upstream, each with the pattern its value must match. Others are dropped. */
  forwardHeaders?: Readonly<Record<string, RegExp>>;
};

export const ARGON2_TIMEOUT_MS = 20_000;
/** The BFF's upstream timeout for a card payment: the gateway deadline plus margin. */
export const PAY_TIMEOUT_MS = 15_000;
export const DEFAULT_TIMEOUT_MS = 5_000;

const ID = ':id';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Entry = {
  method: string;
  path: string;
  auth: BffRoute['auth'];
  timeoutMs?: number;
  after?: BffRoute['after'];
  signalUnconfirmed?: boolean;
  query?: Readonly<Record<string, RegExp>>;
  forwardHeaders?: Readonly<Record<string, RegExp>>;
};

const LIST_QUERY = {
  limit: /^([1-9]|[1-4][0-9]|50)$/,
  // The server encodes cursors as unpadded base64url, decoded at most 128 bytes.
  cursor: /^[A-Za-z0-9_-]{1,172}$/,
} as const;

/** The validation rule reported when a query parameter or header fails its pattern. */
const RULE_BY_FIELD: Readonly<Record<string, ValidationRule>> = {
  scope: 'oneof',
  limit: 'numeric',
  cursor: 'cursor',
  'Idempotency-Key': 'idempotency_key',
};

// Spec 5.5. Paths are relative to /api/v1. Login and session/end have their own handlers.
/** The allow-list itself, exported so tests can iterate every route. */
export const BFF_ENTRIES: readonly Entry[] = [
  { method: 'POST', path: 'auth/register', auth: 'public', timeoutMs: ARGON2_TIMEOUT_MS },
  { method: 'POST', path: 'auth/verify', auth: 'public' },
  { method: 'POST', path: 'auth/verify/resend', auth: 'public' },
  { method: 'POST', path: 'auth/password/forgot', auth: 'public' },
  { method: 'POST', path: 'auth/password/reset', auth: 'public', timeoutMs: ARGON2_TIMEOUT_MS },
  { method: 'POST', path: 'auth/invitations/accept', auth: 'public', timeoutMs: ARGON2_TIMEOUT_MS },
  { method: 'POST', path: 'auth/logout', auth: 'bearer', after: 'clear-always' },
  { method: 'POST', path: 'auth/logout-all', auth: 'bearer', after: 'clear-always', signalUnconfirmed: true },
  { method: 'GET', path: 'legal/current', auth: 'public' },
  { method: 'GET', path: 'me', auth: 'bearer' },
  { method: 'PATCH', path: 'me', auth: 'bearer' },
  { method: 'DELETE', path: 'me', auth: 'bearer', timeoutMs: ARGON2_TIMEOUT_MS, after: 'clear-on-204' },
  { method: 'POST', path: 'me/legal-acceptance', auth: 'bearer' },
  { method: 'GET', path: 'vehicles', auth: 'bearer' },
  { method: 'POST', path: 'vehicles', auth: 'bearer' },
  { method: 'GET', path: `vehicles/${ID}`, auth: 'bearer' },
  { method: 'PATCH', path: `vehicles/${ID}`, auth: 'bearer' },
  { method: 'DELETE', path: `vehicles/${ID}`, auth: 'bearer' },
  // M2B-18: REST fallback while the live stream is down. Anonymous reads; the bearer is never sent.
  { method: 'GET', path: `lots/${ID}/availability`, auth: 'public' },
  { method: 'GET', path: `lots/${ID}/spaces`, auth: 'public' },
  // M3: reservations and payments.
  { method: 'POST', path: 'reservations/quote', auth: 'bearer' },
  { method: 'POST', path: 'reservations', auth: 'bearer' },
  { method: 'GET', path: 'reservations', auth: 'bearer', query: { scope: /^(active|past)$/, ...LIST_QUERY } },
  { method: 'GET', path: `reservations/${ID}`, auth: 'bearer' },
  { method: 'PATCH', path: `reservations/${ID}`, auth: 'bearer' },
  {
    method: 'POST',
    path: `reservations/${ID}/pay`,
    auth: 'bearer',
    timeoutMs: PAY_TIMEOUT_MS,
    forwardHeaders: { 'Idempotency-Key': IDEMPOTENCY_KEY_PATTERN },
  },
  { method: 'GET', path: `reservations/${ID}/qr`, auth: 'bearer' },
  { method: 'POST', path: `reservations/${ID}/cancel`, auth: 'bearer' },
  { method: 'GET', path: 'payments', auth: 'bearer', query: LIST_QUERY },
];

type Rejected = { ok: false; field: string; rule: ValidationRule };

/**
 * The query string to send upstream: only the route's listed parameters, each
 * once and matching its pattern. Unknown parameters are dropped. The caller
 * answers a failure with a 422 naming the field and rule, and never the value.
 */
export function buildUpstreamQuery(route: Pick<BffRoute, 'query'>, params: URLSearchParams): { ok: true; search: string } | Rejected {
  const out = new URLSearchParams();
  for (const [name, pattern] of Object.entries(route.query ?? {})) {
    const values = params.getAll(name);
    if (values.length === 0) continue;
    if (values.length > 1 || !pattern.test(values[0]!)) return { ok: false, field: name, rule: RULE_BY_FIELD[name] ?? 'pattern' };
    out.set(name, values[0]!);
  }
  return { ok: true, search: out.toString() };
}

/** The request headers to copy upstream. An absent header is allowed; the API answers 422 for a required one. */
export function pickForwardHeaders(route: BffRoute, headers: Headers): { ok: true; headers: Record<string, string> } | Rejected {
  const out: Record<string, string> = {};
  for (const [name, pattern] of Object.entries(route.forwardHeaders ?? {})) {
    const value = headers.get(name);
    if (value === null) continue;
    if (!pattern.test(value)) return { ok: false, field: name, rule: RULE_BY_FIELD[name] ?? 'pattern' };
    out[name] = value;
  }
  return { ok: true, headers: out };
}

/**
 * Finds the allow-list entry for a request, or null. A literal segment must
 * equal the pattern exactly, and an id must be a UUID, so no segment can carry
 * a separator, a dot-dot or anything else that reshapes the upstream path.
 */
export function matchBffRoute(method: string, segments: string[]): BffRoute | null {
  for (const entry of BFF_ENTRIES) {
    if (entry.method !== method) continue;
    const pattern = entry.path.split('/');
    if (pattern.length !== segments.length) continue;
    if (!pattern.every((part, i) => (part === ID ? UUID.test(segments[i]!) : part === segments[i]))) continue;
    return {
      upstreamPath: `/v1/${segments.join('/')}`,
      auth: entry.auth,
      timeoutMs: entry.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      after: entry.after ?? 'none',
      signalUnconfirmed: entry.signalUnconfirmed ?? false,
      query: entry.query,
      forwardHeaders: entry.forwardHeaders,
    };
  }
  return null;
}
