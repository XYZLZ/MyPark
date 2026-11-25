import 'server-only';
import { parseEnvelope, userSchema } from '@mypark/contracts';
import type { NextRequest, NextResponse } from 'next/server';
import { apiUrl, bffError, forwardedHeaders } from '@/lib/bff/upstream';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '@/lib/session/cookies';

const parseMe = parseEnvelope(userSchema);

/**
 * The session's access token when it belongs to an admin, otherwise the error
 * to send. Asked of Go on every request (M2B-27), so a demoted or revoked admin
 * loses the admin area and the console at once. Anything but a parsed admin
 * user is a denial.
 */
export async function requireAdminSession(
  request: NextRequest,
  timeoutMs: number,
): Promise<{ ok: true; access: string } | { ok: false; response: NextResponse }> {
  const deny = (status: number, code: string) => ({ ok: false as const, response: bffError(status, code) });
  const access = request.cookies.get(ACCESS_COOKIE)?.value;
  if (!access) {
    return request.cookies.get(REFRESH_COOKIE)?.value ? deny(503, 'internal.unexpected') : deny(401, 'auth.unauthenticated');
  }
  let res: Response;
  let body: unknown;
  try {
    res = await fetch(apiUrl('/v1/me'), {
      headers: { Accept: 'application/json', Authorization: `Bearer ${access}`, ...forwardedHeaders(request) },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    body = await res.json().catch(() => null);
  } catch {
    return deny(502, 'internal.unexpected');
  }
  if (res.status === 401) return deny(401, 'auth.unauthenticated');
  if (res.status === 403) return deny(403, 'auth.forbidden');
  try {
    return parseMe(body, res.status).role === 'admin' ? { ok: true, access } : deny(403, 'auth.forbidden');
  } catch {
    return deny(502, 'internal.unexpected');
  }
}
