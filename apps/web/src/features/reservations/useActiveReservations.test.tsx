import { ApiError, lotQueryKeys, reservationSchema, type Availability } from '@mypark/contracts';
import { availabilityOpenFixture, errorBody, listBody, reservationConfirmedFixture } from '@mypark/contracts/fixtures';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { reservationKeys } from './keys';
import { useActiveReservations } from './useActiveReservations';

vi.mock('@/features/lot/live/useLiveLot', () => ({ useLiveLot: vi.fn() }));

const LOT = 'lot-1';
const ORIGIN = 'http://api.test';
const confirmed = reservationSchema.parse(reservationConfirmedFixture);
const STARTS = Date.parse(confirmed.hold_window.starts_at);
const ENDS = Date.parse(confirmed.hold_window.ends_at);
const activeList = () => jsonResponse(200, listBody([reservationConfirmedFixture], 5));

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const render = (opts: Parameters<typeof useActiveReservations>[0] = {}) => renderHook(() => useActiveReservations(opts), { wrapper });
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const writeAvailability = (patch: Partial<Availability>) =>
  act(() => void client.setQueryData(lotQueryKeys.availability(LOT), { ...availabilityOpenFixture, ...patch }));

beforeEach(() => {
  vi.useFakeTimers({ now: STARTS - 60 * 60_000 });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useActiveReservations', () => {
  test('stores the raw page under the active key and returns the list ordered', async () => {
    const later = { ...reservationConfirmedFixture, id: 'later', arrival_at: '2026-12-02T15:00:00Z' };
    const inside = { ...reservationConfirmedFixture, id: 'inside', status: 'checked_in' as const };
    stubFetch(jsonResponse(200, listBody([later, inside], 5)));
    const { result } = render();
    await flush();
    expect(result.current.list.map((r) => r.id)).toEqual(['inside', 'later']);
    expect(client.getQueryData<{ items: unknown[]; page: unknown }>(reservationKeys.active)).toMatchObject({
      items: [expect.anything(), expect.anything()],
      page: { limit: 5, next_cursor: null },
    });
  });

  test('refetches at starts_at and ends_at', async () => {
    const mock = stubFetch(activeList());
    render();
    await flush();
    expect(mock).toHaveBeenCalledTimes(1);

    await advance(STARTS - Date.now());
    expect(mock).toHaveBeenCalledTimes(2);
    await advance(ENDS - Date.now());
    expect(mock).toHaveBeenCalledTimes(3);
  });

  test('refetches on an availability change at most once per 10 s', async () => {
    const mock = stubFetch(activeList());
    render({ lotId: LOT, origin: ORIGIN });
    await flush();
    writeAvailability({}); // the first frame is the baseline
    await flush();
    expect(mock).toHaveBeenCalledTimes(1);

    writeAvailability({ effective_holds: availabilityOpenFixture.effective_holds + 1 });
    await flush();
    expect(mock).toHaveBeenCalledTimes(2);

    writeAvailability({ available: availabilityOpenFixture.available - 1 });
    await advance(5_000);
    expect(mock).toHaveBeenCalledTimes(2);
    await advance(5_000); // the trailing call lands once 10 s have passed
    expect(mock).toHaveBeenCalledTimes(3);
  });

  test('an availability frame with the same numbers does not refetch', async () => {
    const mock = stubFetch(activeList());
    render({ lotId: LOT, origin: ORIGIN });
    await flush();
    writeAvailability({});
    writeAvailability({ updated_at: '2030-01-01T00:00:00Z' });
    await advance(11_000);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  test('active reservations refetch on a version change only while a window is open', async () => {
    const mock = stubFetch(activeList());
    render({ lotId: LOT, origin: ORIGIN });
    await flush();
    writeAvailability({}); // baseline
    await flush();

    // Before the window opens a version-only change is ignored.
    writeAvailability({ version: availabilityOpenFixture.version + 1 });
    await advance(11_000);
    expect(mock).toHaveBeenCalledTimes(1);

    // Inside the window it refetches (the edge timer already refetched once).
    await advance(STARTS - Date.now() + 1_000);
    const calls = mock.mock.calls.length;
    writeAvailability({ version: availabilityOpenFixture.version + 2 });
    await advance(11_000);
    expect(mock.mock.calls.length).toBe(calls + 1);
  });

  test('without lotId or origin it skips the availability trigger but keeps the timers', async () => {
    const mock = stubFetch(activeList());
    render();
    await flush();
    writeAvailability({});
    writeAvailability({ effective_holds: availabilityOpenFixture.effective_holds + 1 });
    await advance(1_000);
    expect(mock).toHaveBeenCalledTimes(1);
    await advance(STARTS - Date.now());
    expect(mock).toHaveBeenCalledTimes(2);
  });

  test('reports forbidden on 403 without retrying', async () => {
    client = new QueryClient();
    const mock = stubFetch(jsonResponse(403, errorBody('auth.forbidden')));
    const { result } = render();
    await flush();
    await advance(30_000);
    expect(result.current.forbidden).toBe(true);
    expect(result.current.error).toBeInstanceOf(ApiError);
    expect(result.current.list).toEqual([]);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  test('an inline now neither rebuilds the subscription nor drops the throttled refetch', async () => {
    const mock = stubFetch(activeList());
    const subscribe = vi.spyOn(client.getQueryCache(), 'subscribe');
    const { rerender } = renderHook(() => useActiveReservations({ lotId: LOT, origin: ORIGIN, now: () => Date.now() }), { wrapper });
    await flush();
    writeAvailability({}); // baseline
    await flush();
    const subscriptions = subscribe.mock.calls.length;
    writeAvailability({ effective_holds: availabilityOpenFixture.effective_holds + 1 });
    await flush();
    expect(mock).toHaveBeenCalledTimes(2);

    writeAvailability({ available: availabilityOpenFixture.available - 1 }); // queued behind the 10 s throttle
    for (let i = 0; i < 3; i++) {
      rerender(); // a new inline `now` every render
      await advance(1_000);
    }
    expect(mock).toHaveBeenCalledTimes(2);
    await advance(7_000);
    expect(mock).toHaveBeenCalledTimes(3);
    expect(subscribe.mock.calls.length).toBe(subscriptions);
  });

  test('a server error is not forbidden', async () => {
    stubFetch(jsonResponse(500, errorBody('internal.unexpected')));
    const { result } = render();
    await advance(10_000); // the default retries run their backoff first
    expect(result.current.status).toBe('error');
    expect(result.current.forbidden).toBe(false);
  });
});
