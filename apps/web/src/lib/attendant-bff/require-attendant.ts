import 'server-only';
import { attendantMeSchema, parseEnvelope } from '@mypark/contracts';
import type { NextRequest, NextResponse } from 'next/server';
import { apiUrl, bffError, forwardedHeaders, passthrough } from '@/lib/bff/upstream';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '@/lib/session/cookies';

const parseMe = parseEnvelope(attendantMeSchema);

/**
 * The session's access token when it belongs to an attendant whose place is live,
 * otherwise the error to send. Asked of Go (`GET /v1/attendant/me`) on every request,
 * so a suspended attendant or a retired place stops the desk at once. A driver or
 * admin token gets Go's own 403, which passes through unchanged, as does
 * `attendant.place_unavailable`. Anything but a parsed attendant profile is a denial.
 */
export async function requireAttendantSession(
  request: NextRequest,
  timeoutMs: number,
): Promise<{ ok: true; access: string } | { ok: false; response: NextResponse }> {
  const deny = (status: number, code: string) => ({ ok: false as const, response: bffError(status, code) });
  const access = request.cookies.get(ACCESS_COOKIE)?.value;
  if (!access) {
    return request.cookies.get(REFRESH_COOKIE)?.value ? deny(503, 'internal.unexpected') : deny(401, 'auth.unauthenticated');
  }
  let res: Response;
  let text: string;
  try {
    res = await fetch(apiUrl('/v1/attendant/me'), {
      headers: { Accept: 'application/json', Authorization: `Bearer ${access}`, ...forwardedHeaders(request) },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch {
    return deny(502, 'internal.unexpected');
  }
  if (res.status === 401) return deny(401, 'auth.unauthenticated');
  if (res.status === 403) return { ok: false, response: passthrough(res, text) };
  try {
    parseMe(JSON.parse(text), res.status);
    return { ok: true, access };
  } catch {
    return deny(502, 'internal.unexpected');
  }
}
