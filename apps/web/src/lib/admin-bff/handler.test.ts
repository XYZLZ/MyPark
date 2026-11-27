// @vitest-environment node
import { adminFixture, adminLotFixture, errorBody, heatmapFixture, successBody, userFixture } from '@mypark/contracts/fixtures';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { bffRequest } from '@/testing/bff-request';
import { ADMIN_BFF_ENTRIES } from './allowlist';
import { handleAdminBff } from './handler';

const SESSION = { mp_access: 'access-1', mp_refresh: 'refresh-1' };
const ID = '019a3f00-0000-7000-8000-000000000001';
const REASON = { reason: 'Cliente pidió cancelar' };
const fetchMock = vi.fn<typeof fetch>();
let me: () => Response;
let upstream: () => Response;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

beforeEach(() => {
  fetchMock.mockReset();
  me = () => json(successBody(adminFixture));
  upstream = () => json(successBody(adminLotFixture));
  fetchMock.mockImplementation(async (input) => (String(input) === 'http://api.test/v1/me' ? me() : upstream()));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('API_INTERNAL_URL', 'http://api.test');
  vi.stubEnv('WEB_ALLOWED_ORIGINS', 'http://localhost:3000');
});

const call = (method: string, path: string, options: Parameters<typeof bffRequest>[1] = {}) => {
  const [pathname] = path.split('?');
  const body = method === 'GET' ? undefined : REASON;
  return handleAdminBff(
    bffRequest(`/api/admin/v1/${path}`, { method, body, cookies: SESSION, ...options }),
    pathname!.split('/'),
  ).then(async (res) => ({ res, text: await res.text() }));
};
const goCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) !== 'http://api.test/v1/me');
const code = (text: string) => JSON.parse(text).error.code;

describe('handleAdminBff', () => {
  const routes = ADMIN_BFF_ENTRIES.map((e) => [e.method, e.path.replace(':id', ID).replace(':code', 'E001')] as const);

  test.each(routes)('each allow-listed admin route reaches Go with the bearer: %s %s', async (method, path) => {
    const { res } = await call(method, path, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    expect(res.status).toBe(200);
    const [url, init] = goCalls()[0]!;
    expect(String(url)).toBe(`http://api.test/v1/admin/${path}`);
    expect(init?.method).toBe(method);
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer access-1');
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.9');
    expect(headers.get('cookie')).toBeNull();
    if (method === 'GET') expect(init?.body).toBeUndefined();
    else expect([headers.get('content-type'), init?.body]).toEqual(['application/json', JSON.stringify(REASON)]);
  });

  test.each([
    ['GET', 'reservations/not-a-uuid'],
    ['POST', 'spaces/e001/out-of-service'],
    ['DELETE', 'lot'],
    ['GET', 'stream'],
    ['POST', 'devices/not-a-uuid/rotate-key'],
    ['POST', `devices/${ID}/delete`],
    ['DELETE', `users/${ID}`],
  ])('unknown paths, crafted ids and wrong methods are 404 without upstream: %s %s', async (method, path) => {
    const { res, text } = await call(method, path);
    expect([res.status, code(text)]).toEqual([404, 'http.not_found']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a driver session is 403 and nothing is forwarded', async () => {
    me = () => json(successBody(userFixture));
    for (const [method, path] of [['GET', 'dashboard'], ['POST', `reservations/${ID}/cancel`]] as const) {
      const { res, text } = await call(method, path);
      expect([res.status, code(text)]).toEqual([403, 'auth.forbidden']);
    }
    expect(goCalls()).toHaveLength(0);
  });

  test.each([
    ['no session is 401', {}, 401, 'auth.unauthenticated'],
    ['a refresh cookie alone is 503', { mp_refresh: 'refresh-1' }, 503, 'internal.unexpected'],
  ])('%s', async (_name, cookies, status, errorCode) => {
    const { res, text } = await call('GET', 'dashboard', { cookies });
    expect([res.status, code(text)]).toEqual([status, errorCode]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('mutations need the CSRF header', async () => {
    for (const override of [{ csrf: null }, { csrf: 'wrong' }, { origin: 'http://evil.example' }]) {
      const { res, text } = await call('POST', `reservations/${ID}/cancel`, override);
      expect([res.status, code(text)]).toEqual([403, 'auth.forbidden']);
    }
    const patch = await call('PATCH', 'lot', { csrf: null });
    expect(patch.res.status).toBe(403);
    expect(goCalls()).toHaveLength(0);
  });

  test.each([
    ['a body over 16 KiB is 413', JSON.stringify({ reason: 'x'.repeat(16 * 1024) }), 413, 'http.payload_too_large'],
    ['a non-JSON body is 400', 'reason=x', 400, 'http.invalid_json'],
    ['a JSON array is 400', '[]', 400, 'http.invalid_json'],
    ['an empty body is 400', '', 400, 'http.invalid_json'],
  ])('%s', async (_name, rawBody, status, errorCode) => {
    const { res, text } = await call('POST', `stays/${ID}/force-close`, { rawBody });
    expect([res.status, code(text)]).toEqual([status, errorCode]);
    expect(goCalls()).toHaveLength(0);
  });

  test('query allow-list: unknown dropped, bad value 422 with field and rule', async () => {
    await call('GET', 'reservations?status=confirmed&user_id=7&q=');
    expect(String(goCalls()[0]![0])).toBe('http://api.test/v1/admin/reservations?status=confirmed&q=');
    for (const [search, field, rule] of [['limit=101', 'limit', 'numeric'], ['from=2026-1-1', 'from', 'pattern']]) {
      const { res, text } = await call('GET', `reservations?${search}`);
      expect(res.status).toBe(422);
      expect(JSON.parse(text).error).toMatchObject({ code: 'validation.failed', details: { fields: [{ field, rule }] } });
    }
    expect(goCalls()).toHaveLength(1);
  });

  test('users query: role=root is 422 on field role (pattern); an unknown param is dropped', async () => {
    await call('GET', 'users?role=admin&email=a%40b.c');
    expect(String(goCalls()[0]![0])).toBe('http://api.test/v1/admin/users?role=admin');
    const { res, text } = await call('GET', 'users?role=root');
    expect(res.status).toBe(422);
    expect(JSON.parse(text).error).toMatchObject({ code: 'validation.failed', details: { fields: [{ field: 'role', rule: 'pattern' }] } });
    expect(goCalls()).toHaveLength(1);
  });

  test('device create and rotate answers carry no-store even when Go says public', async () => {
    upstream = () => json(successBody({ secret: 'S3cret' }), 201, { 'cache-control': 'public, max-age=60' });
    for (const path of ['devices', `devices/${ID}/rotate-key`]) {
      const { res, text } = await call('POST', path);
      expect([res.status, res.headers.get('cache-control')]).toEqual([201, 'no-store']);
      expect(text).toContain('S3cret');
    }
  });

  test('answers carry Cache-Control no-store', async () => {
    upstream = () => json(successBody({ ticket_code: 'ABCD-2345' }), 200, { 'cache-control': 'public, max-age=60', 'x-request-id': 'r-1' });
    const ok = await call('POST', `stays/${ID}/lost-ticket`);
    expect([ok.res.status, ok.res.headers.get('cache-control'), ok.res.headers.get('x-request-id')]).toEqual([200, 'no-store', 'r-1']);
    upstream = () => json(errorBody('stay.not_ticket'), 409);
    const conflict = await call('POST', `stays/${ID}/lost-ticket`);
    expect([conflict.res.status, conflict.res.headers.get('cache-control'), code(conflict.text)]).toEqual([409, 'no-store', 'stay.not_ticket']);
    const notFound = await call('GET', 'nope');
    expect(notFound.res.headers.get('cache-control')).toBe('no-store');
  });

  test('an unreachable API is 502', async () => {
    upstream = () => {
      throw new TypeError('fetch failed');
    };
    const { res, text } = await call('GET', 'dashboard');
    expect([res.status, code(text)]).toEqual([502, 'internal.unexpected']);
  });
});


describe('analytics through the admin bff', () => {
  const RANGE = 'from=2026-11-01&to=2026-11-30';
  const BOM_CSV = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('Día,Ocupación\r\n2026-11-01,0.5\r\n')]);
  const csvUpstream = () =>
    new Response(BOM_CSV, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="mypark-heatmap-2026-11-01-2026-11-30.csv"',
        'content-length': String(BOM_CSV.length),
        'set-cookie': 'x=1',
      },
    });

  test.each([
    ['occupancy', RANGE, RANGE],
    ['heatmap', `${RANGE}&junk=1`, RANGE],
    ['peaks', `${RANGE}&n=7&junk=1`, `${RANGE}&n=7`],
    ['reservations', RANGE, RANGE],
    ['revenue', RANGE, RANGE],
  ])('analytics/%s reaches Go with the bearer and only its params', async (table, search, forwarded) => {
    upstream = () => json(successBody(heatmapFixture));
    const { res } = await call('GET', `analytics/${table}?${search}`);
    expect(res.status).toBe(200);
    const [url, init] = goCalls()[0]!;
    expect(String(url)).toBe(`http://api.test/v1/admin/analytics/${table}?${forwarded}`);
    const headers = new Headers(init?.headers);
    expect([headers.get('authorization'), headers.get('accept')]).toEqual(['Bearer access-1', 'application/json']);
  });

  test('from=2026-1-1 is 422 on from and n=21 on n, with no upstream call', async () => {
    for (const [path, field] of [
      ['analytics/heatmap?from=2026-1-1&to=2026-11-30', 'from'],
      ['analytics/peaks.csv?from=2026-11-01&to=2026-11-30&n=21', 'n'],
    ]) {
      const { res, text } = await call('GET', path!);
      expect(res.status).toBe(422);
      expect(JSON.parse(text).error).toMatchObject({ code: 'validation.failed', details: { fields: [{ field, rule: 'pattern' }] } });
    }
    expect(goCalls()).toHaveLength(0);
  });

  test('csv passes through with the BOM, the filename and no-store', async () => {
    upstream = csvUpstream;
    const res = await handleAdminBff(
      bffRequest(`/api/admin/v1/analytics/heatmap.csv?${RANGE}`, { method: 'GET', cookies: SESSION }),
      ['analytics', 'heatmap.csv'],
    );
    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(bytes)).toEqual(Array.from(BOM_CSV));
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="mypark-heatmap-2026-11-01-2026-11-30.csv"');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('set-cookie')).toBeNull();
    const [url, init] = goCalls()[0]!;
    expect(String(url)).toBe(`http://api.test/v1/admin/analytics/heatmap.csv?${RANGE}`);
    expect(new Headers(init?.headers).get('accept')).toBe('text/csv');
  });

  test('csv error answers stay JSON envelopes', async () => {
    upstream = () => json(errorBody('rate_limit.exceeded'), 429, { 'retry-after': '30' });
    const { res, text } = await call('GET', `analytics/revenue.csv?${RANGE}`);
    expect([res.status, res.headers.get('retry-after'), res.headers.get('content-type'), code(text)]).toEqual([
      429,
      '30',
      'application/json',
      'rate_limit.exceeded',
    ]);
  });

  test.each([
    ['POST', 'analytics/heatmap.csv'],
    ['POST', 'analytics/heatmap'],
    ['GET', 'analytics/heatmap.xlsx'],
    ['GET', 'analytics/heatmap.csv.csv'],
  ])('%s %s is 404 without upstream', async (method, path) => {
    const { res, text } = await call(method, path);
    expect([res.status, code(text)]).toEqual([404, 'http.not_found']);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('monitoring through the admin bff', () => {
  test('GET payments/:id is 404 without an upstream call', async () => {
    const { res, text } = await call('GET', `payments/${ID}`);
    expect([res.status, code(text)]).toEqual([404, 'http.not_found']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([
    ['POST', `reconciliation/${ID}/resolve`],
    ['POST', `payments/${ID}/refund`],
  ])('%s %s needs the CSRF header', async (method, path) => {
    const { res, text } = await call(method, path, { csrf: null });
    expect([res.status, code(text)]).toEqual([403, 'auth.forbidden']);
    expect(goCalls()).toHaveLength(0);
  });

  test.each([
    ['reconciliation?state=x', 'state'],
    ['reconciliation?kind=x', 'kind'],
    ['audit?actor=abc', 'actor'],
  ])('%s is 422 on field %s without an upstream call', async (path, field) => {
    const { res, text } = await call('GET', path);
    expect(res.status).toBe(422);
    expect(JSON.parse(text).error.details.fields[0].field).toBe(field);
    expect(goCalls()).toHaveLength(0);
  });

  test('a 429 keeps its Retry-After', async () => {
    upstream = () => json(errorBody('rate_limit.exceeded'), 429, { 'retry-after': '30' });
    const { res } = await call('POST', `payments/${ID}/refund`);
    expect([res.status, res.headers.get('retry-after')]).toEqual([429, '30']);
  });
});
