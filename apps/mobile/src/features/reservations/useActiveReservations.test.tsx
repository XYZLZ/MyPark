import { lotQueryKeys, type Availability } from '@mypark/contracts';
import { availabilityOpenFixture, listBody, reservationCheckedInFixture, reservationConfirmedFixture } from '@mypark/contracts/fixtures';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { http } from '@/services/runtime';
import { reply } from '@/testing/response';

import { reservationKeys } from './keys';
import { useActiveReservations } from './useActiveReservations';
import { useEdgeClock } from './useEdgeClock';

const mockFocus: { effect: (() => void | (() => void)) | null } = { effect: null };
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    mockFocus.effect = effect;
  },
}));
jest.mock('@/features/lot/live/useLiveLot', () => ({ useLiveLot: jest.fn() }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));

const LOT = 'lot-1';
const STARTS = Date.parse(reservationConfirmedFixture.hold_window.starts_at);
const ENDS = Date.parse(reservationConfirmedFixture.hold_window.ends_at);
const request = jest.mocked(http.request);

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const flush = () => act(async () => void (await jest.advanceTimersByTimeAsync(0)));
const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const writeAvailability = (patch: Partial<Availability>) =>
  act(async () => void client.setQueryData(lotQueryKeys.availability(LOT), { ...availabilityOpenFixture, ...patch }));
const renderActive = (opts: Parameters<typeof useActiveReservations>[0] = {}) => renderHook(() => useActiveReservations(opts), { wrapper });
const activeList = () => reply(200, listBody([reservationConfirmedFixture], 5));

beforeEach(() => {
  jest.useFakeTimers({ now: STARTS - 60 * 60_000 });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  request.mockReset().mockResolvedValue(activeList());
});
afterEach(async () => {
  // Unmount while the fake clock is still in place, so no timer or act scope leaks into the next test.
  await cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('useActiveReservations', () => {
  test('stores the raw page under the active key and returns the list ordered, checked_in first', async () => {
    const later = { ...reservationConfirmedFixture, id: 'later', arrival_at: '2026-12-02T15:00:00Z' };
    request.mockResolvedValue(reply(200, listBody([later, reservationCheckedInFixture], 5)));
    const { result } = await renderActive();
    await flush();
    expect(result.current.list.map((r) => r.status)).toEqual(['checked_in', 'confirmed']);
    expect(client.getQueryData(reservationKeys.active)).toMatchObject({
      items: [expect.anything(), expect.anything()],
      page: { limit: 5, next_cursor: null },
    });
  });

  test('refetches at starts_at and ends_at', async () => {
    await renderActive();
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    await advance(STARTS - Date.now());
    expect(request).toHaveBeenCalledTimes(2);
    await advance(ENDS - Date.now());
    expect(request).toHaveBeenCalledTimes(3);
  });

  test('refetches on an availability change at most once per 10 s', async () => {
    await renderActive({ lotId: LOT });
    await flush();
    await writeAvailability({}); // the first frame is the baseline
    await flush();
    expect(request).toHaveBeenCalledTimes(1);

    await writeAvailability({ effective_holds: availabilityOpenFixture.effective_holds + 1 });
    await flush();
    expect(request).toHaveBeenCalledTimes(2);

    await writeAvailability({ available: availabilityOpenFixture.available - 1 });
    await advance(5_000);
    expect(request).toHaveBeenCalledTimes(2);
    await advance(5_000); // the trailing call lands once 10 s have passed
    expect(request).toHaveBeenCalledTimes(3);
  });

  test('active reservations refetch on a version change only while a window is open', async () => {
    await renderActive({ lotId: LOT });
    await flush();
    await writeAvailability({}); // baseline
    await flush();
    expect(request).toHaveBeenCalledTimes(1);

    // Before the window opens a version-only change is ignored.
    await writeAvailability({ version: availabilityOpenFixture.version + 1 });
    await advance(11_000);
    expect(request).toHaveBeenCalledTimes(1);

    // Inside the window it refetches (the edge timer already refetched once).
    await advance(STARTS - Date.now() + 1_000);
    const calls = request.mock.calls.length;
    await writeAvailability({ version: availabilityOpenFixture.version + 2 });
    await advance(11_000);
    expect(request.mock.calls.length).toBe(calls + 1);
  });

  test('an inline now neither rebuilds the subscription nor drops the throttled refetch', async () => {
    const subscribe = jest.spyOn(client.getQueryCache(), 'subscribe');
    const { rerender } = await renderHook(() => useActiveReservations({ lotId: LOT, now: () => Date.now() }), { wrapper });
    await flush();
    await writeAvailability({});
    await flush();
    const subscriptions = subscribe.mock.calls.length;
    await writeAvailability({ effective_holds: availabilityOpenFixture.effective_holds + 1 });
    await flush();
    await writeAvailability({ available: availabilityOpenFixture.available - 1 }); // queued behind the throttle
    for (let i = 0; i < 3; i++) {
      await rerender({});
      await advance(1_000);
    }
    expect(request).toHaveBeenCalledTimes(2);
    await advance(7_000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(subscribe.mock.calls.length).toBe(subscriptions);
  });

  test('refetches when the tab gains focus again, not on the first focus', async () => {
    await renderActive();
    await flush();
    const focus = () => act(async () => void mockFocus.effect?.());
    await focus();
    expect(request).toHaveBeenCalledTimes(1);
    await focus();
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
  });

  test('a disabled hook asks for nothing', async () => {
    await renderActive({ lotId: LOT, enabled: false });
    await flush();
    await advance(2 * 60 * 60_000);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('useEdgeClock', () => {
  test('moves only at the edges and when the app returns to the foreground', async () => {
    let appState: ((state: AppStateStatus) => void) | undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appState = listener as (state: AppStateStatus) => void;
      return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
    });
    const renders = jest.fn();
    const edges = ['2026-12-01T14:45:00Z', '2026-12-01T15:20:00Z'];
    const { result } = await renderHook(() => {
      renders();
      return useEdgeClock(edges);
    });
    await flush();
    const first = result.current;
    await advance(STARTS - Date.now() - 1_000);
    expect(result.current).toBe(first);
    expect(renders).toHaveBeenCalledTimes(1);
    await advance(1_000);
    expect(result.current).toBe(STARTS);
    // A suspended app: the timer did not run, the clock jumps on return.
    jest.setSystemTime(ENDS + 5_000);
    await act(async () => appState?.('active'));
    expect(result.current).toBe(ENDS + 5_000);
  });
});

describe('retry rule', () => {
  test('a client default of `retry: true` is capped at three retries, not infinite', async () => {
    client = new QueryClient({ defaultOptions: { queries: { retry: true, retryDelay: 1 } } });
    request.mockReset().mockResolvedValue(reply(500, { error: { code: 'internal.error', message: 'x', details: {}, request_id: 'r' } }));
    renderActive();
    await advance(1000);
    expect(request).toHaveBeenCalledTimes(4); // the first try and three retries
  });
});
