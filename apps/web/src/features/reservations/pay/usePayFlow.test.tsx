import { type PayRequest, type Reservation, reservationSchema } from '@mypark/contracts';
import {
  errorBody,
  payDeclinedErrorFixture,
  reservationConfirmedFixture,
  reservationPendingFixture,
  successBody,
} from '@mypark/contracts/fixtures';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { usePayFlow } from './usePayFlow';

const NOW = Date.parse('2026-11-30T13:02:00Z');
const BODY: PayRequest = { card_number: '4242424242424242', exp_month: 12, exp_year: 2030, cvc: '123' };

const pending = reservationSchema.parse(reservationPendingFixture);
const confirmed = () => jsonResponse(200, successBody(reservationConfirmedFixture));
const offline = () => Promise.reject(new TypeError('offline'));

type Reply = Response | (() => Response | Promise<Response>);

/** POSTs take the `pay` replies in order and GETs the `get` replies; the last one repeats. */
function api({ pay = [], get = [] }: { pay?: Reply[]; get?: Reply[] }) {
  const queues = { POST: [...pay], GET: [...get] };
  const mock = stubFetch(async (url, init) => {
    const queue = queues[(init.method ?? 'GET') as 'POST' | 'GET'];
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (!next) throw new Error(`unexpected ${init.method} ${url}`);
    return typeof next === 'function' ? next() : next.clone();
  });
  const calls = (method: string) => mock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === method);
  return {
    posts: () => calls('POST'),
    gets: () => calls('GET'),
    keyOf: (n: number) => new Headers(calls('POST')[n]![1]!.headers).get('Idempotency-Key'),
  };
}

function setup(reservation: Reservation = pending) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let minted = 0;
  const newKey = () => `test-key-${++minted}`;
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(() => usePayFlow(reservation, { now: () => Date.now(), newKey }), { wrapper });
  return { ...hook, client };
}

const submit = (result: { current: ReturnType<typeof usePayFlow> }) => act(() => result.current.submit(BODY));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('usePayFlow key lifecycle', () => {
  test('a network failure, then Reintentar, sends the same key', async () => {
    const { keyOf } = api({ pay: [offline, confirmed()] });
    const { result } = setup();
    await submit(result);
    expect(result.current.state.phase).toBe('network');
    await submit(result);
    expect(keyOf(1)).toBe(keyOf(0));
    expect(result.current.state.phase).toBe('confirmed');
  });

  test('a BFF 502, then Reintentar, sends the same key', async () => {
    const { keyOf } = api({ pay: [jsonResponse(502, errorBody('internal.unexpected')), confirmed()] });
    const { result } = setup();
    await submit(result);
    expect(result.current.state.phase).toBe('network');
    await submit(result);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  test('a 503 is an answer, so the next press sends a new key', async () => {
    const { keyOf } = api({ pay: [jsonResponse(503, errorBody('internal.unexpected')), confirmed()] });
    const { result } = setup();
    await submit(result);
    expect(result.current.state.phase).toBe('ready');
    await submit(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  test('a 402 keeps the countdown and the next press sends a new key', async () => {
    const { keyOf } = api({ pay: [jsonResponse(402, payDeclinedErrorFixture), confirmed()] });
    const { result } = setup();
    await submit(result);
    expect(result.current.state).toMatchObject({ phase: 'declined', failureCode: 'card_declined' });
    await submit(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  test('a card change after a network failure sends a new key', async () => {
    const { keyOf } = api({ pay: [offline, confirmed()] });
    const { result } = setup();
    await submit(result);
    act(() => result.current.fieldsChanged());
    await submit(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  test('a second submit while one is in flight sends nothing', async () => {
    let release: (response: Response) => void = () => {};
    const { posts } = api({ pay: [() => new Promise<Response>((resolve) => (release = resolve))] });
    const { result } = setup();
    await act(async () => {
      void result.current.submit(BODY);
      void result.current.submit(BODY);
    });
    expect(posts()).toHaveLength(1);
    await act(async () => release(confirmed()));
  });
});

describe('usePayFlow invalid state', () => {
  test('409 reservation.invalid_state refetches and follows the server', async () => {
    const { gets } = api({ pay: [jsonResponse(409, errorBody('reservation.invalid_state'))], get: [confirmed()] });
    const { result } = setup();
    await submit(result);
    expect(gets()).toHaveLength(1);
    expect(result.current.state.phase).toBe('confirmed');
  });

  test('a failed refetch after invalid_state does not leave the flow submitting', async () => {
    api({ pay: [jsonResponse(409, errorBody('reservation.invalid_state'))], get: [offline] });
    const { result } = setup();
    await submit(result);
    expect(result.current.state.phase).toBe('network');
  });

  test('a refetch that shows nothing new after invalid_state does not leave the flow submitting', async () => {
    api({ pay: [jsonResponse(409, errorBody('reservation.invalid_state'))], get: [jsonResponse(200, successBody(reservationPendingFixture))] });
    const { result } = setup();
    await submit(result);
    expect(result.current.state.phase).not.toBe('submitting');
  });
});
