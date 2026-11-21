import { reservationSchema, type PayRequest, type Reservation } from '@mypark/contracts';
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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { reply } from '@/testing/response';

import { advance, DUE, NOW, offline, payApi as api, timedOut } from './test-utils';
import { usePayFlow } from './usePayFlow';

jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));

const BODY: PayRequest = { card_number: '4242424242424242', exp_month: 12, exp_year: 2030, cvc: '123' };

const pending = reservationSchema.parse(reservationPendingFixture);
const confirmed = () => reply(200, successBody(reservationConfirmedFixture));

async function setup(reservation: Reservation = pending) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let minted = 0;
  const newKey = () => `test-key-${++minted}`;
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = await renderHook(() => usePayFlow(reservation, { now: () => Date.now(), newKey }), { wrapper });
  return { ...hook, client };
}

type Hook = { current: ReturnType<typeof usePayFlow> };
const submit = (result: Hook) => act(() => result.current.submit(BODY));

const processing = reservationSchema.parse(reservationPendingProcessingFixture);
const stillPending = () => reply(200, successBody(reservationPendingProcessingFixture));

// The mocked AppState has no real state; the hook reads this one.
let appState: AppStateStatus = 'active';
let onAppState: ((state: AppStateStatus) => void) | undefined;
async function setAppState(next: AppStateStatus) {
  appState = next;
  await act(async () => onAppState?.(next));
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  appState = 'active';
  Object.defineProperty(AppState, 'currentState', { configurable: true, get: () => appState });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    onAppState = listener as (state: AppStateStatus) => void;
    return { remove: () => (onAppState = undefined) } as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('usePayFlow key lifecycle', () => {
  test('a network failure, then Reintentar, sends the same key', async () => {
    const { keyOf } = api({ pay: [offline, confirmed()] });
    const { result } = await setup();
    await submit(result);
    expect(result.current.state.phase).toBe('network');
    await submit(result);
    expect(keyOf(1)).toBe(keyOf(0));
    expect(result.current.state.phase).toBe('confirmed');
  });

  test('a timeout, then Reintentar, sends the same key', async () => {
    const { keyOf } = api({ pay: [timedOut, confirmed()] });
    const { result } = await setup();
    await submit(result);
    expect(result.current.state.phase).toBe('network');
    await submit(result);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  test.each([
    ['an error body', errorBody('internal.unexpected')],
    ['a body that is not JSON', undefined],
  ])('a 502 with %s, then Reintentar, sends the same key', async (_name, body) => {
    const { keyOf } = api({ pay: [reply(502, body), confirmed()] });
    const { result } = await setup();
    await submit(result);
    expect(result.current.state.phase).toBe('network');
    await submit(result);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  test('a 503 is an answer, so the next press sends a new key', async () => {
    const { keyOf } = api({ pay: [reply(503, errorBody('internal.unexpected')), confirmed()] });
    const { result } = await setup();
    await submit(result);
    expect(result.current.state.phase).toBe('ready');
    await submit(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  test('a 402 keeps the countdown and the next press sends a new key', async () => {
    const { keyOf } = api({ pay: [reply(402, payDeclinedErrorFixture), confirmed()] });
    const { result } = await setup();
    await submit(result);
    expect(result.current.state).toMatchObject({ phase: 'declined', failureCode: 'card_declined' });
    await submit(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  test('a card change after a network failure sends a new key', async () => {
    const { keyOf } = api({ pay: [offline, confirmed()] });
    const { result } = await setup();
    await submit(result);
    await act(async () => result.current.fieldsChanged());
    await submit(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  test('a second submit while one is in flight sends nothing', async () => {
    let release: () => void = () => {};
    const { posts } = api({ pay: [() => new Promise((resolve) => (release = () => resolve(confirmed())))] });
    const { result } = await setup();
    await act(async () => {
      void result.current.submit(BODY);
      void result.current.submit(BODY);
    });
    expect(posts()).toHaveLength(1);
    await act(async () => release());
  });

  test('a 200 stores the confirmed reservation in the cache', async () => {
    api({ pay: [confirmed()] });
    const { result, client } = await setup();
    await submit(result);
    expect(result.current.state.phase).toBe('confirmed');
    expect(client.getQueryData(['reservation', pending.id])).toMatchObject({ status: 'confirmed' });
    expect(result.current.confirmed).toMatchObject({ id: pending.id, status: 'confirmed' });
  });
});

describe('usePayFlow invalid state', () => {
  test('409 reservation.invalid_state refetches and follows the server', async () => {
    const { gets } = api({ pay: [reply(409, errorBody('reservation.invalid_state'))], get: [confirmed()] });
    const { result } = await setup();
    await submit(result);
    expect(gets()).toHaveLength(1);
    expect(result.current.state.phase).toBe('confirmed');
  });

  test('a failed refetch after invalid_state does not leave the flow submitting', async () => {
    api({ pay: [reply(409, errorBody('reservation.invalid_state'))], get: [offline] });
    const { result } = await setup();
    await submit(result);
    expect(result.current.state.phase).toBe('network');
  });
});

describe('usePayFlow polling after a 202', () => {
  test('a 202 polls after Retry-After and stops on confirmed', async () => {
    const { gets } = api({ pay: [reply(202, successBody(payPendingFixture), '2')], get: [confirmed()] });
    const { result, client } = await setup();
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
    const { gets } = api({ pay: [reply(202, successBody(payPendingFixture), 'soon')], get: [stillPending()] });
    const { result } = await setup();
    await submit(result);
    await advance(1999);
    expect(gets()).toHaveLength(0);
    await advance(1);
    expect(gets()).toHaveLength(1);
    await advance(2000);
    expect(gets()).toHaveLength(2);
  });

  test('polling stops at payment_due_at with still_processing', async () => {
    jest.setSystemTime(DUE - 5000);
    const { gets } = api({ get: [stillPending()] });
    const { result } = await setup(processing);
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
    const { result } = await setup(processing);
    await advance(2000);
    expect(result.current.state.phase).toBe('processing');
    await advance(2000);
    expect(gets()).toHaveLength(2);
    expect(result.current.state.phase).toBe('confirmed');
  });

  test('polling pauses in the background and settles on foreground after the due time', async () => {
    jest.setSystemTime(DUE - 5000);
    const { gets } = api({ get: [stillPending()] });
    const { result } = await setup(processing);
    await setAppState('background');
    await advance(10_000);
    expect(gets()).toHaveLength(0);
    expect(result.current.state.phase).toBe('processing');
    await setAppState('active');
    await advance(0);
    expect(gets()).toHaveLength(1);
    expect(result.current.state.phase).toBe('still_processing');
    await advance(10_000);
    expect(gets()).toHaveLength(1);
  });

  test('coming back from inactive (not background) resumes the normal poll without an extra refetch', async () => {
    const { gets } = api({ get: [stillPending()] });
    await setup(processing);
    await setAppState('inactive');
    await advance(5000);
    expect(gets()).toHaveLength(0);
    await setAppState('active');
    await advance(0);
    expect(gets()).toHaveLength(0);
    await advance(2000);
    expect(gets()).toHaveLength(1);
  });

  test('not_submitted after a 202 asks to retry with a new key', async () => {
    const { keyOf } = api({
      pay: [reply(202, successBody(payPendingFixture)), confirmed()],
      get: [reply(200, successBody(reservationNotSubmittedFixture))],
    });
    const { result } = await setup();
    await submit(result);
    await advance(2000);
    expect(result.current.state.phase).toBe('not_submitted');
    await submit(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  test('409 payment.in_progress just before the due time ends in still_processing, never expired', async () => {
    jest.setSystemTime(DUE - 5000);
    api({ pay: [reply(409, errorBody('payment.in_progress'), '10')] });
    const { result } = await setup();
    await submit(result);
    expect(result.current.state.phase).toBe('processing');
    await advance(5000);
    expect(result.current.state.phase).toBe('still_processing');
  });

  test('a confirmation found by polling is returned', async () => {
    api({ pay: [reply(202, successBody(payPendingFixture))], get: [confirmed()] });
    const { result } = await setup();
    await submit(result);
    expect(result.current.confirmed).toBeNull();
    await advance(2000);
    expect(result.current.confirmed).toMatchObject({ status: 'confirmed' });
  });
});

describe('usePayFlow at the due time after no answer', () => {
  test('asks the server once and follows a pending payment', async () => {
    jest.setSystemTime(DUE - 5000);
    const { gets } = api({ pay: [offline], get: [stillPending()] });
    const { result } = await setup();
    await submit(result);
    expect(result.current.state.phase).toBe('network');
    await advance(4999);
    expect(gets()).toHaveLength(0);
    await advance(1);
    expect(gets()).toHaveLength(1);
    expect(result.current.state.phase).toBe('still_processing');
  });

  test('no payment on the server ends expired', async () => {
    jest.setSystemTime(DUE - 5000);
    api({ pay: [offline], get: [reply(200, successBody(reservationPendingFixture))] });
    const { result } = await setup();
    await submit(result);
    await advance(5000);
    expect(result.current.state.phase).toBe('expired');
  });

  test('a failed check stays still_processing, and Actualizar follows the server', async () => {
    jest.setSystemTime(DUE - 5000);
    api({ pay: [offline], get: [offline, confirmed()] });
    const { result } = await setup();
    await submit(result);
    await advance(5000);
    expect(result.current.state.phase).toBe('still_processing');
    await act(() => result.current.refresh());
    expect(result.current.state.phase).toBe('confirmed');
  });

  test('a junk payment_due_at still waits Retry-After before polling', async () => {
    const junk = { ...payPendingFixture, reservation: { ...payPendingFixture.reservation, payment_due_at: 'junk' } };
    const { gets } = api({
      pay: [reply(202, successBody(junk))],
      get: [reply(200, successBody({ ...reservationPendingProcessingFixture, payment_due_at: 'junk' }))],
    });
    const { result } = await setup();
    await submit(result);
    await advance(1999);
    expect(gets()).toHaveLength(0);
    await advance(1);
    expect(gets()).toHaveLength(1);
  });
});
