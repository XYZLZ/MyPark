// @vitest-environment node
import { attendantMeFixture, errorBody, passScanOkFixture, successBody, userFixture } from '@mypark/contracts/fixtures';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { bffRequest } from '@/testing/bff-request';
import { handleAttendantBff } from './handler';

const SESSION = { mp_access: 'access-1', mp_refresh: 'refresh-1' };
const ID = '019a3f00-0000-7000-8000-000000000001';
const fetchMock = vi.fn<typeof fetch>();
let me: () => Response;
let upstream: () => Response;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ME_URL = 'http://api.test/v1/attendant/me';

beforeEach(() => {
  fetchMock.mockReset();
  me = () => json(successBody(attendantMeFixture));
  upstream = () => json(successBody(passScanOkFixture));
  fetchMock.mockImplementation(async (input) => (String(input) === ME_URL ? me() : upstream()));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('API_INTERNAL_URL', 'http://api.test');
  vi.stubEnv('WEB_ALLOWED_ORIGINS', 'http://localhost:3000');
});

const call = (method: string, path: string, options: Parameters<typeof bffRequest>[1] = {}) => {
  const body = method === 'GET' ? undefined : { code: 'MP-1' };
  return handleAttendantBff(
    bffRequest(`/api/attendant/v1/${path}`, { method, body, cookies: SESSION, ...options }),
    path.split('/'),
  ).then(async (res) => ({ res, text: await res.text() }));
};
const goCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) !== ME_URL);
const code = (text: string) => JSON.parse(text).error.code;

describe('handleAttendantBff', () => {
  test.each([
    ['GET', 'me'],
    ['POST', 'passes/scan'],
    ['POST', `passes/${ID}/check-in`],
    ['POST', `passes/${ID}/check-out`],
  ])('forwards %s %s to Go with the bearer', async (method, path) => {
    const { res } = await call(method, path, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    expect(res.status).toBe(200);
    const calls = method === 'GET' ? fetchMock.mock.calls.filter(([u]) => String(u) === ME_URL) : goCalls();
    const [url, init] = calls.at(-1)!;
    expect(String(url)).toBe(`http://api.test/v1/attendant/${path}`);
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer access-1');
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.9');
    expect(headers.get('cookie')).toBeNull();
    if (method === 'POST') expect(init?.body).toBe(JSON.stringify({ code: 'MP-1' }));
  });

  test.each([
    ['GET', 'dashboard'],
    ['GET', 'reservations'],
    ['POST', 'passes'],
    ['POST', 'passes/not-a-uuid/check-in'],
    ['DELETE', 'me'],
  ])('unknown and admin paths are 404 without upstream: %s %s', async (method, path) => {
    const { res, text } = await call(method, path);
    expect([res.status, code(text)]).toEqual([404, 'http.not_found']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a POST without the CSRF header is 403 and nothing is forwarded', async () => {
    for (const override of [{ csrf: null }, { csrf: 'wrong' }, { origin: 'http://evil.example' }]) {
      const { res, text } = await call('POST', 'passes/scan', override);
      expect([res.status, code(text)]).toEqual([403, 'auth.forbidden']);
    }
    expect(goCalls()).toHaveLength(0);
  });

  test('a body over 16 KiB is 413 and a non-object body is 400', async () => {
    const big = await call('POST', 'passes/scan', { rawBody: JSON.stringify({ code: 'x'.repeat(16 * 1024) }) });
    expect(big.res.status).toBe(413);
    const arr = await call('POST', 'passes/scan', { rawBody: '[]' });
    expect(arr.res.status).toBe(400);
    expect(goCalls()).toHaveLength(0);
  });

  test('a driver or admin token is denied by /v1/attendant/me and nothing is forwarded', async () => {
    me = () => json(errorBody('auth.forbidden'), 403);
    const { res, text } = await call('POST', 'passes/scan');
    expect([res.status, code(text)]).toEqual([403, 'auth.forbidden']);
    expect(goCalls()).toHaveLength(0);
  });

  test('a 403 attendant.place_unavailable passes through unchanged', async () => {
    me = () => json(errorBody('attendant.place_unavailable'), 403);
    const { res, text } = await call('GET', 'me');
    expect([res.status, code(text)]).toEqual([403, 'attendant.place_unavailable']);
  });

  test('a body that is not an attendant profile is denied', async () => {
    me = () => json(successBody(userFixture));
    const { res } = await call('POST', 'passes/scan');
    expect(res.status).toBe(502);
    expect(goCalls()).toHaveLength(0);
  });

  test.each([
    ['no session is 401', {}, 401, 'auth.unauthenticated'],
    ['a refresh cookie alone is 503', { mp_refresh: 'refresh-1' }, 503, 'internal.unexpected'],
  ])('%s', async (_name, cookies, status, errorCode) => {
    const { res, text } = await call('GET', 'me', { cookies });
    expect([res.status, code(text)]).toEqual([status, errorCode]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('an upstream failure is 502', async () => {
    upstream = () => {
      throw new Error('down');
    };
    const { res } = await call('POST', 'passes/scan');
    expect(res.status).toBe(502);
  });
});
