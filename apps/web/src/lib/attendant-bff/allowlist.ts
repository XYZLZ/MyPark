import type { AdminEntry, AdminRoute } from '@/lib/admin-bff/allowlist';

const ID = ':id';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Design §9.2 "Attendant BFF". Paths are relative to /api/attendant/v1 and to /v1/attendant upstream.
// No entry takes a query: the desk reads one profile and posts three small bodies.
export const ATTENDANT_BFF_ENTRIES: readonly AdminEntry[] = [
  { method: 'GET', path: 'me' },
  { method: 'POST', path: 'passes/scan' },
  { method: 'POST', path: `passes/${ID}/check-in` },
  { method: 'POST', path: `passes/${ID}/check-out` },
];

function partMatches(part: string, segment: string): boolean {
  return part === ID ? UUID.test(segment) : part === segment;
}

/**
 * The upstream call for an attendant request, or null. Literal segments must be
 * equal and ids must be UUIDs, so no segment can carry a separator or a dot-dot.
 * Nothing under /v1/admin or /v1/me is reachable from here.
 */
export function matchAttendantRoute(method: string, segments: string[]): AdminRoute | null {
  for (const entry of ATTENDANT_BFF_ENTRIES) {
    if (entry.method !== method) continue;
    const pattern = entry.path.split('/');
    if (pattern.length !== segments.length || !pattern.every((part, i) => partMatches(part, segments[i]!))) continue;
    return { upstreamPath: `/v1/attendant/${segments.join('/')}` };
  }
  return null;
}
