import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import { DEFAULT_TIMEOUT_MS, buildUpstreamQuery } from '@/lib/bff/allowlist';
import { verifyMutation } from '@/lib/bff/csrf';
import { apiUrl, bffError, bffValidationError, forwardedHeaders, passthrough, readJsonObject } from '@/lib/bff/upstream';
import { matchAdminRoute } from './allowlist';
import { requireAdminSession } from './require-admin';

/**
 * A CSV answer keeps its bytes, so the UTF-8 BOM survives (`Response.text()` would drop it),
 * and its `Content-Disposition` filename. Error statuses stay JSON envelopes through `passthrough`.
 */
async function csvAnswer(upstream: Response): Promise<NextResponse> {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': upstream.headers.get('content-type') ?? 'text/csv; charset=utf-8',
  });
  const disposition = upstream.headers.get('content-disposition');
  if (disposition) headers.set('Content-Disposition', disposition);
  const requestId = upstream.headers.get('x-request-id');
  if (requestId) headers.set('X-Request-Id', requestId);
  return new NextResponse(await upstream.arrayBuffer(), { status: upstream.status, headers });
}

export const MAX_ADMIN_BODY_BYTES = 16 * 1024;

/**
 * The admin BFF (M4-8, design §9.2): allow-list, admin role asked of Go,
 * CSRF and a JSON object body on mutations, then the call with the session
 * bearer. Every answer, including the ones built here, is `no-store`.
 */
export async function handleAdminBff(request: NextRequest, segments: string[]): Promise<NextResponse> {
  const route = matchAdminRoute(request.method, segments);
  if (!route) return bffError(404, 'http.not_found');

  const admin = await requireAdminSession(request, DEFAULT_TIMEOUT_MS);
  if (!admin.ok) return admin.response;

  const headers: Record<string, string> = {
    Accept: route.csv ? 'text/csv' : 'application/json',
    Authorization: `Bearer ${admin.access}`,
    ...forwardedHeaders(request),
  };
  let body: string | undefined;
  if (request.method !== 'GET') {
    const denied = verifyMutation(request);
    if (denied) return denied;
    const read = await readJsonObject(request, MAX_ADMIN_BODY_BYTES);
    if (typeof read !== 'string') return read;
    body = read;
    headers['Content-Type'] = 'application/json';
  }

  const query = buildUpstreamQuery(route, request.nextUrl.searchParams);
  if (!query.ok) return bffValidationError(query.field, query.rule);

  try {
    const upstream = await fetch(query.search ? `${apiUrl(route.upstreamPath)}?${query.search}` : apiUrl(route.upstreamPath), {
      method: request.method,
      headers,
      body,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    if (route.csv && upstream.ok) return await csvAnswer(upstream);
    return passthrough(upstream, await upstream.text());
  } catch {
    return bffError(502, 'internal.unexpected');
  }
}
