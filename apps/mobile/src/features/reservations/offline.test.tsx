import { ApiError, type SavedQrRecord } from '@mypark/contracts';
import { listBody, savedQrPayloadFixture, userFixture } from '@mypark/contracts/fixtures';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';

import { connectivity } from '@/services/connectivity';
import { http } from '@/services/runtime';
import { SAVED_QR_KEY, savedQr } from '@/services/savedQr';
import { createSessionService } from '@/services/session';
import { tokenStorage } from '@/services/tokenStorage';
import { useAuthStore } from '@/store/auth';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { MyReservationsScreen } from './MyReservationsScreen';
import { SavedQrScreen } from './SavedQrScreen';
import { useOfflineProbe } from './useOfflineProbe';

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useFocusEffect: jest.fn(), useLocalSearchParams: () => ({}) }));
jest.mock('@/features/lot/live/useLotId', () => ({ useLotId: () => ({ lotId: null, status: 'success', refetch: jest.fn() }) }));
jest.mock('@/features/lot/live/useLiveLot', () => ({ useLiveLot: jest.fn() }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
jest.mock('expo-brightness', () => ({
  getBrightnessAsync: jest.fn(async () => 0.5),
  setBrightnessAsync: jest.fn(async () => undefined),
  isUsingSystemBrightnessAsync: jest.fn(async () => false),
  restoreSystemBrightnessAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => {
  const memory = new Map<string, string>();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked-this-device',
    memory,
    getItemAsync: jest.fn(async (key: string) => memory.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => void memory.set(key, value)),
    deleteItemAsync: jest.fn(async (key: string) => void memory.delete(key)),
  };
});

const request = jest.mocked(http.request);
const networkDown = () => Promise.reject(new ApiError({ code: 'client.network', message: 'client.network' }));
const activePage = () => reply(200, { ...listBody([], 1), meta: { request_id: 'r', page: { limit: 1, next_cursor: null } } });

const memory = (SecureStore as unknown as { memory: Map<string, string> }).memory;
const record: SavedQrRecord = savedQrPayloadFixture.records[0];
const TOKEN = record.token;
const FROM = Date.parse(record.entry_valid_from);
const seed = (value: unknown) => memory.set(SAVED_QR_KEY, typeof value === 'string' ? value : JSON.stringify(value));
const signIn = () => useAuthStore.getState().setSession({ accessToken: 'a', user: { ...userFixture, role: 'driver' }, legalPending: false });

beforeEach(async () => {
  await savedQr.clear();
  memory.clear();
  jest.clearAllMocks();
  request.mockReset();
  connectivity.reportSuccess();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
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

describe('offline Mis reservas', () => {
  beforeEach(() => {
    signIn();
    connectivity.reportFailure();
    jest.spyOn(Date, 'now').mockReturnValue(FROM + 60_000);
  });

  test('offline Mis reservas shows the saved QR and hides history and actions', async () => {
    seed(savedQrPayloadFixture);
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    expect(await screen.findByTestId('qr-drawing')).toBeTruthy();
    expect(screen.getByText('Sin conexión · QR guardado')).toBeTruthy();
    expect(screen.getByText('Muéstralo en la barrera de entrada')).toBeTruthy();
    expect(screen.getByText(record.plate_display)).toBeTruthy();
    expect(screen.getByText('Confirmada')).toBeTruthy();
    expect(screen.getByText('El historial, los cambios y las cancelaciones vuelven cuando tengas conexión.')).toBeTruthy();
    for (const hidden of ['Reservas anteriores', 'Reservar', 'Cambiar vehículo', 'Pagar']) expect(screen.queryByText(hidden)).toBeNull();
    expect(screen.queryByText(/^Cancelar/)).toBeNull();
    // No request storm: the active list, the history and /qr all wait for the connection.
    expect(request).not.toHaveBeenCalled();
  });

  test('offline with no record shows Sin conexión and Reintentar', async () => {
    request.mockResolvedValue(reply(200, { ...listBody([], 1), meta: { request_id: 'r', page: { limit: 1, next_cursor: null } } }));
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    expect(await screen.findByText('Sin conexión y sin un QR guardado.')).toBeTruthy();
    expect(screen.queryByTestId('qr-drawing')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(connectivity.get()).toBe('online'));
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ path: '/v1/reservations', query: { scope: 'active', limit: '1' } }));
  });

  test.each<[string, unknown]>([
    ['not json', 'not json'],
    ['v 2', { ...savedQrPayloadFixture, v: 2 }],
    ['an 85-character token', { ...savedQrPayloadFixture, records: [{ ...record, token: TOKEN.slice(1) }] }],
    ['another user_id', { ...savedQrPayloadFixture, user_id: 'other' }],
    ['three records', { ...savedQrPayloadFixture, records: [record, { ...record, reservation_id: 'b' }, { ...record, reservation_id: 'c' }] }],
  ])('a %s payload is deleted and never drawn', async (_name, value) => {
    seed(value);
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    expect(await screen.findByText('Sin conexión y sin un QR guardado.')).toBeTruthy();
    expect(screen.queryByTestId('qr-drawing')).toBeNull();
    expect(memory.has(SAVED_QR_KEY)).toBe(false);
  });

  test('a saved QR before its window opens on time by the device clock', async () => {
    jest.restoreAllMocks();
    jest.useFakeTimers({ now: FROM - 60_000 });
    seed(savedQrPayloadFixture);
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    expect(await screen.findByText(/^Abre a/)).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(screen.queryByText(/^Abre a/)).toBeNull();
    expect(screen.getByText('Muéstralo en la barrera de entrada')).toBeTruthy();
  });
});

describe('SavedQrScreen', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(FROM + 60_000));

  /** A cold start that could not reach the server, with the stored refresh token of `owner`. */
  const coldStart = async (owner: string) => {
    await tokenStorage.set('refresh-0', owner);
    useAuthStore.getState().setStatus('restoreFailed');
  };

  test('SavedQrScreen renders the QR from the record and goes back without one', async () => {
    // Cold start: no session yet, so the token owner's payload is read (ruling C12, R1).
    await coldStart('last-user');
    seed({ ...savedQrPayloadFixture, user_id: 'last-user' });
    await renderScreen(<SavedQrScreen />, { language: 'es-DO' });
    expect(await screen.findByTestId('qr-drawing')).toBeTruthy();
    expect(screen.getByText('Sin conexión · QR guardado')).toBeTruthy();
    expect(screen.queryByText('Reservas anteriores')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Volver' }));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);

    memory.clear();
    mockRouter.back.mockClear();
    await renderScreen(<SavedQrScreen />, { language: 'es-DO' });
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
  });

  test("A's record with B's stored token draws nothing (R1)", async () => {
    await coldStart('user-b');
    seed(savedQrPayloadFixture);
    await renderScreen(<SavedQrScreen />, { language: 'es-DO' });
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('qr-drawing')).toBeNull();
    expect(memory.has(SAVED_QR_KEY)).toBe(false);
  });

  test('a session known to be over hides the QR, deletes it and leaves', async () => {
    await coldStart(userFixture.id);
    seed(savedQrPayloadFixture);
    // The real session service: a definitive 401 on the retried restore ends the session through signOutLocal (T17).
    const session = createSessionService({ http, storage: tokenStorage, store: useAuthStore, queryClient: new QueryClient(), savedQr, onUserLocale: jest.fn() });
    await renderScreen(<SavedQrScreen />, { language: 'es-DO' });
    expect(await screen.findByTestId('qr-drawing')).toBeTruthy();
    await act(async () => session.signOutLocal('session_ended'));
    expect(screen.queryByTestId('qr-drawing')).toBeNull();
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
    expect(memory.has(SAVED_QR_KEY)).toBe(false);
  });
});

test('the token never reaches console', async () => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined));
  jest.spyOn(Date, 'now').mockReturnValue(FROM + 60_000);
  signIn();
  connectivity.reportFailure();
  seed(savedQrPayloadFixture);
  jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error(TOKEN));
  await renderScreen(<MyReservationsScreen />);
  expect(await screen.findByTestId('qr-drawing')).toBeTruthy();
  await savedQr.write(userFixture.id, { ...record, status: 'checked_in' });
  await tokenStorage.set('refresh-0', userFixture.id);
  await act(async () => useAuthStore.getState().setStatus('restoreFailed'));
  await renderScreen(<SavedQrScreen />);
  expect(await screen.findByTestId('qr-drawing')).toBeTruthy();
  expect(screen.queryByText(TOKEN)).toBeNull();
  expect(screen.queryByLabelText(TOKEN)).toBeNull();
  const logged = spies.flatMap((spy) => spy.mock.calls.flat()).map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : String(arg)));
  expect(logged.join('\n')).not.toContain(TOKEN);
});
