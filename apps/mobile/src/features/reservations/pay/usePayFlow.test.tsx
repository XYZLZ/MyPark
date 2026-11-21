import { reservationSchema, type PayRequest, type Reservation } from '@mypark/contracts';
import {
  errorBody,
  payDeclinedErrorFixture,
  reservationConfirmedFixture,
  reservationPendingFixture,
  successBody,
} from '@mypark/contracts/fixtures';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { reply } from '@/testing/response';

import { NOW, offline, payApi as api, timedOut } from './test-utils';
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

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});
afterEach(() => {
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
