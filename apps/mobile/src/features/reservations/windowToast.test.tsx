import {
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationPendingFixture,
  listBody,
  userFixture,
} from '@mypark/contracts/fixtures';
import { act, cleanup } from '@testing-library/react-native';

import { http } from '@/services/runtime';
import { useAuthStore } from '@/store/auth';
import { useToastStore } from '@/store/toast';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { resetWindowToastForTests, useDriverWindowToast } from './useWindowToast';

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }), useFocusEffect: jest.fn() }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));

const request = jest.mocked(http.request);
const STARTS = Date.parse(reservationConfirmedFixture.hold_window.starts_at); // 10:45 a. m. in Santo Domingo
const ENDS = Date.parse(reservationConfirmedFixture.hold_window.ends_at);
const page = (...items: unknown[]) => listBody(items as never[], 5);
const flush = () => act(async () => void (await jest.advanceTimersByTimeAsync(0)));
const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const activeRequests = () => request.mock.calls.filter(([req]) => req.query?.scope === 'active').length;

beforeEach(() => {
  jest.useFakeTimers({ now: STARTS - 60 * 60_000 });
  request.mockReset();
  resetWindowToastForTests();
  useToastStore.getState().dismiss();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore.getState().setSession({ accessToken: 'access-0', user: { ...userFixture, role: 'driver' }, legalPending: false });
});
afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
});

describe('window toast', () => {
  function Watch() {
    useDriverWindowToast();
    return null;
  }
  const reservation = (id: string) => ({ ...reservationConfirmedFixture, id });
  async function watch(items: unknown[], now: number) {
    jest.setSystemTime(now);
    request.mockImplementation(async () => reply(200, page(...items)));
    await renderScreen(<Watch />, { language: 'es-DO' });
    await flush();
  }

  test('fires at starts_at once per reservation per session, with Ver QR', async () => {
    await watch([reservation('toast-at-start')], STARTS - 5 * 60_000);
    expect(useToastStore.getState().current).toBeNull();

    await advance(5 * 60_000);
    expect(useToastStore.getState().current).toEqual({
      id: 'window-open-toast-at-start',
      message: 'Tu ventana está abierta. Muestra tu QR en la entrada.',
      action: { label: 'Ver QR', href: '/reservations' },
    });

    // The toast went away and the screen remounted inside the same window: not shown again.
    useToastStore.getState().dismiss();
    await cleanup();
    await renderScreen(<Watch />, { language: 'es-DO' });
    await flush();
    expect(useToastStore.getState().current).toBeNull();
  });

  test('fires on app open inside the window, and refetches the active list', async () => {
    await watch([reservation('toast-on-mount')], STARTS + 60_000);
    expect(useToastStore.getState().current?.id).toBe('window-open-toast-on-mount');
    expect(activeRequests()).toBeGreaterThanOrEqual(2);
  });

  test('stays silent after the window, for checked in and for pending reservations', async () => {
    await watch(
      [
        { ...reservationCheckedInFixture, id: 'toast-inside' },
        { ...reservationPendingFixture, id: 'toast-pending' },
        reservation('toast-late'),
      ],
      ENDS + 60_000,
    );
    expect(useToastStore.getState().current).toBeNull();
  });

  test('is silent for an admin session: no request, no toast', async () => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore.getState().setSession({ accessToken: 'access-0', user: { ...userFixture, role: 'admin' }, legalPending: false });
    await watch([reservation('toast-admin')], STARTS + 60_000);
    expect(useToastStore.getState().current).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
});
