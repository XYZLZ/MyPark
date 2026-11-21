import { NextResponse, type NextRequest } from 'next/server';
import { ACCESS_COOKIE, REFRESH_COOKIE, clearSessionCookies } from '@/lib/session/cookies';
import { buildUpstreamQuery, matchBffRoute, pickForwardHeaders } from './allowlist';
import { verifyMutation } from './csrf';
import { LOGOUT_ALL_UNCONFIRMED, LOGOUT_ALL_UNCONFIRMED_STATUS } from './logout-all';
import { apiUrl, bffError, bffValidationError, forwardedHeaders, passthrough } from './upstream';

const MUTATIONS = new Set(['POST', 'PATCH', 'DELETE']);
const NO_BODY = new Set(['GET', 'HEAD']);

const noContent = () => new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

/** Logout-all that Go did not confirm: cookies cleared, and the client told so (see `./logout-all.ts`). */
function unconfirmedLogoutAll(): NextResponse {
  const res = bffError(LOGOUT_ALL_UNCONFIRMED_STATUS, LOGOUT_ALL_UNCONFIRMED);
  clearSessionCookies(res);
  return res;
}

/**
 * The BFF catch-all (spec 5.5). Allow-list, CSRF, bearer from the cookie, then
 * a pass-through of status and body. The proxy has already refreshed the
 * session, so the cookies read here are fresh.
 */
export async function handleBff(request: NextRequest, segments: string[]): Promise<NextResponse> {
  const route = matchBffRoute(request.method, segments);
  if (!route) return bffError(404, 'http.not_found');

  if (MUTATIONS.has(request.method)) {
    const denied = verifyMutation(request);
    if (denied) return denied;
  }

  const query = buildUpstreamQuery(route, request.nextUrl.searchParams);
  if (!query.ok) return bffValidationError(query.field, query.rule);
  const picked = pickForwardHeaders(route, request.headers);
  if (!picked.ok) return bffValidationError(picked.field, picked.rule);

  const headers: Record<string, string> = { Accept: 'application/json', ...forwardedHeaders(request), ...picked.headers };

  if (route.auth === 'bearer') {
    const access = request.cookies.get(ACCESS_COOKIE)?.value;
    if (!access) {
      if (route.after === 'clear-always') {
        // The user asked to leave, so a transient refresh failure must not trap them (PF4).
        // The refresh token is not revoked server-side in this case.
        if (route.signalUnconfirmed) return unconfirmedLogoutAll();
        const res = noContent();
        clearSessionCookies(res);
        return res;
      }
      return request.cookies.has(REFRESH_COOKIE) ? bffError(503, 'internal.unexpected') : bffError(401, 'auth.unauthenticated');
    }
    headers.Authorization = `Bearer ${access}`;
  }

  let body: string | undefined;
  if (!NO_BODY.has(request.method)) {
    const text = await request.text();
    if (text !== '') {
      body = text;
      headers['Content-Type'] = request.headers.get('content-type') ?? 'application/json';
    }
  }

  let response: NextResponse;
  try {
    const upstream = await fetch(query.search ? `${apiUrl(route.upstreamPath)}?${query.search}` : apiUrl(route.upstreamPath), {
      method: request.method,
      headers,
      body,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(route.timeoutMs),
    });
    if (route.signalUnconfirmed && !upstream.ok) {
      await upstream.body?.cancel();
      return unconfirmedLogoutAll();
    }
    // A logout that Go says is unauthenticated means the session is already gone: that is success.
    response =
      route.after === 'clear-always' && upstream.status === 401 ? noContent() : passthrough(upstream, await upstream.text());
    if (route.after === 'clear-always' || (route.after === 'clear-on-204' && upstream.status === 204)) {
      clearSessionCookies(response);
    }
  } catch {
    if (route.signalUnconfirmed) return unconfirmedLogoutAll();
    response = bffError(502, 'internal.unexpected');
    // Logout clears cookies whatever happened upstream (PF3).
    if (route.after === 'clear-always') clearSessionCookies(response);
  }
  return response;
}
