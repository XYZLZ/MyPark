import 'server-only';
import type { NextRequest } from 'next/server';
import { DEFAULT_TIMEOUT_MS } from '@/lib/bff/allowlist';
import { apiUrl, bffError, forwardedHeaders, passthrough } from '@/lib/bff/upstream';
import { requireAdminSession } from './require-admin';

const CONNECT_TIMEOUT_MS = 5_000;

/**
 * The admin live stream (design §7 "BFF route"). The role is asked of Go at
 * every connect, so a demoted admin's reconnect is a 403 (Review Focus 5).
 * The body is piped as it arrives, never buffered; the connect timeout covers
 * the wait for headers only, and the browser closing the tab aborts upstream.
 */
export async function handleAdminStream(request: NextRequest): Promise<Response> {
  const admin = await requireAdminSession(request, DEFAULT_TIMEOUT_MS);
  if (!admin.ok) return admin.response;

  const connect = new AbortController();
  const timer = setTimeout(() => connect.abort(), CONNECT_TIMEOUT_MS);
  let upstream: Response;
  try {
    upstream = await fetch(apiUrl('/v1/admin/stream'), {
      headers: { Accept: 'text/event-stream', Authorization: `Bearer ${admin.access}`, ...forwardedHeaders(request) },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.any([request.signal, connect.signal]),
    });
  } catch {
    return bffError(502, 'internal.unexpected');
  } finally {
    clearTimeout(timer);
  }

  if (upstream.status !== 200) return passthrough(upstream, await upstream.text());
  return new Response(upstream.body, {
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' },
  });
}
