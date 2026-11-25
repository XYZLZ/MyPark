// @vitest-environment node
import { adminFixture, errorBody, successBody, userFixture } from '@mypark/contracts/fixtures';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { bffRequest } from '@/testing/bff-request';
import { handleAdminStream } from './stream';

const SESSION = { mp_access: 'access-1', mp_refresh: 'refresh-1' };
const fetchMock = vi.fn<typeof fetch>();
let me: () => Response;
let upstream: (init: RequestInit) => Response | Promise<Response>;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

beforeEach(() => {
  fetchMock.mockReset();
  me = () => json(successBody(adminFixture));
  fetchMock.mockImplementation(async (input, init) =>
    String(input) === 'http://api.test/v1/me' ? me() : upstream(init ?? {}),
  );
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('API_INTERNAL_URL', 'http://api.test');
});
afterEach(() => vi.useRealTimers());

const open = (cookies: Record<string, string> = SESSION) =>
  handleAdminStream(bffRequest('/api/admin/v1/stream', { cookies, headers: { 'x-forwarded-for': '203.0.113.9' } }));
const streamCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) === 'http://api.test/v1/admin/stream');
const code = async (res: Response) => (await res.json()).error.code;

describe('handleAdminStream', () => {
  test('stream route pipes the upstream body without buffering', { timeout: 2_000 }, async () => {
    const encoder = new TextEncoder();
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    upstream = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode('retry: 3000\n\n'));
            await released;
            controller.enqueue(encoder.encode('event: heartbeat\ndata: {}\n\n'));
            controller.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream', 'set-cookie': 'x=1' } },
      );

    const res = await open();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(res.headers.get('set-cookie')).toBeNull();

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    // The first frame arrives while upstream still holds the second one back.
    expect(decoder.decode((await reader.read()).value)).toBe('retry: 3000\n\n');
    release();
    expect(decoder.decode((await reader.read()).value)).toBe('event: heartbeat\ndata: {}\n\n');
    expect((await reader.read()).done).toBe(true);

    const headers = new Headers(streamCalls()[0]![1]?.headers);
    expect(headers.get('authorization')).toBe('Bearer access-1');
    expect(headers.get('accept')).toBe('text/event-stream');
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.9');
  });

  test('stream route answers 403 for a demoted admin', async () => {
    me = () => json(successBody(userFixture));
    const res = await open();
    expect([res.status, await code(res)]).toEqual([403, 'auth.forbidden']);
    expect(streamCalls()).toHaveLength(0);
  });

  test('no session is 401 and never opens the stream', async () => {
    const res = await open({});
    expect([res.status, await code(res)]).toEqual([401, 'auth.unauthenticated']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a non-200 from Go passes through with Retry-After', async () => {
    upstream = () => json(errorBody('rate_limit.exceeded'), 429, { 'retry-after': '30' });
    const res = await open();
    expect([res.status, res.headers.get('retry-after'), res.headers.get('cache-control')]).toEqual([429, '30', 'no-store']);
    expect(await code(res)).toBe('rate_limit.exceeded');
  });

  test('the connect timeout aborts a silent upstream, and never a stream that answered', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    upstream = (init) =>
      new Promise((_resolve, reject) => {
        signal = init.signal ?? undefined;
        signal?.addEventListener('abort', () => reject(signal!.reason));
      });
    const pending = open();
    await vi.advanceTimersByTimeAsync(5_000);
    const res = await pending;
    expect([res.status, await code(res)]).toEqual([502, 'internal.unexpected']);
    expect(signal?.aborted).toBe(true);

    upstream = (init) => {
      signal = init.signal ?? undefined;
      return new Response(new ReadableStream(), { status: 200 });
    };
    expect((await open()).status).toBe(200);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signal?.aborted).toBe(false);
  });
});
