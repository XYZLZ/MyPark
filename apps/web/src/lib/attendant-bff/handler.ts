import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import { DEFAULT_TIMEOUT_MS } from '@/lib/bff/allowlist';
import { verifyMutation } from '@/lib/bff/csrf';
import { apiUrl, bffError, forwardedHeaders, passthrough, readJsonObject } from '@/lib/bff/upstream';
import { matchAttendantRoute } from './allowlist';
import { requireAttendantSession } from './require-attendant';

export const MAX_ATTENDANT_BODY_BYTES = 16 * 1024;

/**
 * The attendant BFF (D14, design §9.2): allow-list, the attendant profile asked of Go,
 * CSRF and a JSON object body on mutations, then the call with the session bearer. It
 * shares no route with the admin BFF, so an attendant token never reaches an admin path
 * and an admin token is refused here by Go. Every answer is `no-store`.
 */
export async function handleAttendantBff(request: NextRequest, segments: string[]): Promise<NextResponse> {
  const route = matchAttendantRoute(request.method, segments);
  if (!route) return bffError(404, 'http.not_found');

  const attendant = await requireAttendantSession(request, DEFAULT_TIMEOUT_MS);
  if (!attendant.ok) return attendant.response;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${attendant.access}`,
    ...forwardedHeaders(request),
  };
  let body: string | undefined;
  if (request.method !== 'GET') {
    const denied = verifyMutation(request);
    if (denied) return denied;
    const read = await readJsonObject(request, MAX_ATTENDANT_BODY_BYTES);
    if (typeof read !== 'string') return read;
    body = read;
    headers['Content-Type'] = 'application/json';
  }

  try {
    const upstream = await fetch(apiUrl(route.upstreamPath), {
      method: request.method,
      headers,
      body,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    return passthrough(upstream, await upstream.text());
  } catch {
    return bffError(502, 'internal.unexpected');
  }
}
