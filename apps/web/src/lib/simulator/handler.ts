import 'server-only';
import type { NextRequest, NextResponse } from 'next/server';
import { requireAdminSession } from '@/lib/admin-bff/require-admin';
import { verifyMutation } from '@/lib/bff/csrf';
import { bffError, passthrough, readJsonObject } from '@/lib/bff/upstream';
import { matchSimulatorRoute } from './allowlist';
import { MAX_BODY_BYTES, SIMULATOR_TIMEOUT_MS, simulatorConfig, simulatorUrl } from './upstream';

/**
 * The console BFF (design §7.1): config, allow-list, admin role, CSRF, body,
 * then the simulator call with the control token. The token is added here
 * only, never logged and never echoed; the client's cookies never go upstream.
 */
export async function handleSimulator(request: NextRequest, segments: string[]): Promise<NextResponse> {
  const config = simulatorConfig();
  if (!config) return bffError(404, 'http.not_found');

  const route = matchSimulatorRoute(request.method, segments, request.nextUrl.searchParams);
  if (!route) return bffError(404, 'http.not_found');

  const admin = await requireAdminSession(request, SIMULATOR_TIMEOUT_MS);
  if (!admin.ok) return admin.response;

  const headers: Record<string, string> = { Accept: 'application/json', 'X-Simulator-Token': config.token };
  let body: string | undefined;
  if (route.method === 'POST') {
    const csrf = verifyMutation(request);
    if (csrf) return csrf;
    const read = await readJsonObject(request, MAX_BODY_BYTES);
    if (typeof read !== 'string') return read;
    body = read;
    // The simulator answers 415 to anything else (PF1).
    headers['Content-Type'] = 'application/json';
  }

  try {
    const upstream = await fetch(simulatorUrl(config.baseUrl, route.upstreamPath), {
      method: route.method,
      headers,
      body,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(SIMULATOR_TIMEOUT_MS),
    });
    return passthrough(upstream, await upstream.text());
  } catch {
    return bffError(502, 'internal.unexpected');
  }
}
