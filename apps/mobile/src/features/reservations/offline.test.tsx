import { ApiError } from '@mypark/contracts';
import { listBody } from '@mypark/contracts/fixtures';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';

import { connectivity } from '@/services/connectivity';
import { http } from '@/services/runtime';
import { reply } from '@/testing/response';

import { useOfflineProbe } from './useOfflineProbe';

jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));

const request = jest.mocked(http.request);
const networkDown = () => Promise.reject(new ApiError({ code: 'client.network', message: 'client.network' }));
const activePage = () => reply(200, { ...listBody([], 1), meta: { request_id: 'r', page: { limit: 1, next_cursor: null } } });

beforeEach(() => {
  jest.clearAllMocks();
  request.mockReset();
  connectivity.reportSuccess();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('useOfflineProbe', () => {
  async function mountProbe() {
    const queryClient = new QueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    await renderHook(() => useOfflineProbe(), { wrapper });
    return { invalidate };
  }

  test('the probe runs every 15 s while offline and restores online', async () => {
    jest.useFakeTimers();
    request.mockImplementationOnce(networkDown).mockResolvedValueOnce(activePage());
    const { invalidate } = await mountProbe();

    // Online: nothing is probed.
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(request).not.toHaveBeenCalled();

    await act(async () => connectivity.reportFailure());
    await act(async () => jest.advanceTimersByTime(14_999));
    expect(request).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTime(1));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'GET', path: '/v1/reservations', query: { scope: 'active', limit: '1' }, auth: true }),
    );
    expect(connectivity.get()).toBe('offline');
    expect(invalidate).not.toHaveBeenCalled();

    await act(async () => jest.advanceTimersByTime(15_000));
    expect(request).toHaveBeenCalledTimes(2);
    expect(connectivity.get()).toBe('online');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['reservations'] });

    // Back online: the probe stops.
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(request).toHaveBeenCalledTimes(2);
  });

  test('no probe runs while the app is in the background', async () => {
    jest.useFakeTimers();
    let onChange: (state: string) => void = () => undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      onChange = listener as (state: string) => void;
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
    request.mockImplementation(networkDown);
    await mountProbe();
    await act(async () => connectivity.reportFailure());
    await act(async () => onChange('background'));
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(request).not.toHaveBeenCalled();
    await act(async () => onChange('active'));
    await act(async () => jest.advanceTimersByTime(15_000));
    expect(request).toHaveBeenCalledTimes(1);
  });

  test('a slow probe is never overlapped by the next one', async () => {
    jest.useFakeTimers();
    request.mockReturnValue(new Promise(() => undefined));
    await mountProbe();
    await act(async () => connectivity.reportFailure());
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(request).toHaveBeenCalledTimes(1);
  });
});
