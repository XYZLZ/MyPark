import { type PayRequest, type Reservation, reservationSchema } from '@mypark/contracts';
import {
  errorBody,
  payDeclinedErrorFixture,
  payPendingFixture,
  reservationConfirmedFixture,
  reservationNotSubmittedFixture,
  reservationPendingFixture,
  reservationPendingProcessingFixture,
  successBody,
} from '@mypark/contracts/fixtures';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { usePayFlow } from './usePayFlow';

const NOW = Date.parse('2026-11-30T13:02:00Z');
const DUE = Date.parse(reservationPendingFixture.payment_due_at);
const BODY: PayRequest = { card_number: '4242424242424242', exp_month: 12, exp_year: 2030, cvc: '123' };

const pending = reservationSchema.parse(reservationPendingFixture);
const processing = reservationSchema.parse(reservationPendingProcessingFixture);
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

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const submit = (result: { current: ReturnType<typeof usePayFlow> }) => act(() => result.current.submit(BODY));

let visibility: DocumentVisibilityState = 'visible';
function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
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

describe('usePayFlow polling after a 202', () => {
  test('a 202 polls after Retry-After and stops on confirmed', async () => {
    const { gets } = api({
      pay: [jsonResponse(202, successBody(payPendingFixture), { 'Retry-After': '2' })],
      get: [confirmed()],
    });
    const { result, client } = setup();
    await submit(result);
    expect(result.current.state.phase).toBe('processing');
    expect(client.getQueryData(['reservation', pending.id])).toMatchObject({ latest_payment: { status: 'pending' } });
    await advance(1999);
    expect(gets()).toHaveLength(0);
    await advance(1);
    expect(gets()).toHaveLength(1);
    expect(result.current.state.phase).toBe('confirmed');
    await advance(10_000);
    expect(gets()).toHaveLength(1);
  });

  test('a 202 with Retry-After soon polls after 2 s', async () => {
    const { gets } = api({
      pay: [jsonResponse(202, successBody(payPendingFixture), { 'Retry-After': 'soon' })],
      get: [jsonResponse(200, successBody(reservationPendingProcessingFixture))],
    });
    const { result } = setup();
    await submit(result);
    await advance(1999);
    expect(gets()).toHaveLength(0);
    await advance(1);
    expect(gets()).toHaveLength(1);
    await advance(2000);
    expect(gets()).toHaveLength(2);
  });

  test('polling stops at payment_due_at with still_processing', async () => {
    vi.setSystemTime(DUE - 5000);
    const { gets } = api({ get: [jsonResponse(200, successBody(reservationPendingProcessingFixture))] });
    const { result } = setup(processing);
    expect(result.current.state.phase).toBe('processing');
    await advance(4000);
    expect(gets()).toHaveLength(2);
    await advance(1000);
    expect(result.current.state.phase).toBe('still_processing');
    await advance(20_000);
    expect(gets()).toHaveLength(2);
  });

  test('a network error while polling waits for the next tick', async () => {
    const { gets } = api({ get: [offline, confirmed()] });
    const { result } = setup(processing);
    await advance(2000);
    expect(result.current.state.phase).toBe('processing');
    await advance(2000);
    expect(gets()).toHaveLength(2);
    expect(result.current.state.phase).toBe('confirmed');
  });

  test('polling pauses while the page is hidden and settles on return after the due time', async () => {
    vi.setSystemTime(DUE - 5000);
    const { gets } = api({ get: [jsonResponse(200, successBody(reservationPendingProcessingFixture))] });
    const { result } = setup(processing);
    setVisibility('hidden');
    await advance(10_000);
    expect(gets()).toHaveLength(0);
    expect(result.current.state.phase).toBe('processing');
    setVisibility('visible');
    await advance(0);
    expect(gets()).toHaveLength(1);
    expect(result.current.state.phase).toBe('still_processing');
    await advance(10_000);
    expect(gets()).toHaveLength(1);
  });

  test('not_submitted after a 202 asks to retry with a new key', async () => {
    const { keyOf } = api({
      pay: [jsonResponse(202, successBody(payPendingFixture)), confirmed()],
      get: [jsonResponse(200, successBody(reservationNotSubmittedFixture))],
    });
    const { result } = setup();
    await submit(result);
    await advance(2000);
    expect(result.current.state.phase).toBe('not_submitted');
    await submit(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  test('409 payment.in_progress goes to processing and polls', async () => {
    const { gets } = api({
      pay: [jsonResponse(409, errorBody('payment.in_progress'), { 'Retry-After': '3' })],
      get: [confirmed()],
    });
    const { result } = setup();
    await submit(result);
    expect(result.current.state.phase).toBe('processing');
    await advance(2999);
    expect(gets()).toHaveLength(0);
    await advance(1);
    expect(result.current.state.phase).toBe('confirmed');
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
