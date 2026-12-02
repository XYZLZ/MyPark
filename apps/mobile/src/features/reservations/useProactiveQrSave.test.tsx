import type { Reservation, SavedQrPayload } from '@mypark/contracts';
import {
  errorBody,
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationLaterConfirmedFixture,
  reservationQrFixture,
  savedQrPayloadFixture,
  userFixture,
} from '@mypark/contracts/fixtures';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import type { ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import type { HttpRequest } from '@/services/httpClient';
import { clock } from '@/services/clock';
import { SAVED_QR_KEY, savedQr } from '@/services/savedQr';
import { useAuthStore } from '@/store/auth';
import { reply } from '@/testing/response';

import { resetProactiveQrForTests, saveConfirmedQr, useForegroundQrSave, useProactiveQrSave } from './useProactiveQrSave';

const mockRequest = jest.fn<Promise<unknown>, [HttpRequest]>();
jest.mock('@/services/runtime', () => ({ http: { request: (req: HttpRequest) => mockRequest(req) } }));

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

const memory = (SecureStore as unknown as { memory: Map<string, string> }).memory;
const TOKEN = reservationQrFixture.token;
const FIXED_NOW = Date.parse('2026-11-30T14:05:00Z');
const QR_PATH = `/v1/reservations/${reservationConfirmedFixture.id}/qr`;
const env = (data: unknown) => ({ data, meta: { request_id: 'r' } });
const listEnv = (data: unknown[]) => ({ data, meta: { request_id: 'r', page: { limit: 5, next_cursor: null } } });
const stored = () => JSON.parse(memory.get(SAVED_QR_KEY) ?? 'null') as SavedQrPayload | null;
const calls = (path: string) => mockRequest.mock.calls.filter(([req]) => req.path === path).length;

let appStateListener: ((state: AppStateStatus) => void) | undefined;

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(async () => {
  await savedQr.clear();
  memory.clear();
  jest.clearAllMocks();
  mockRequest.mockReset();
  resetProactiveQrForTests();
  jest.spyOn(clock, 'now').mockReturnValue(FIXED_NOW);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore.getState().setSession({ accessToken: 'access-0', user: userFixture, legalPending: false });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListener = listener as (state: AppStateStatus) => void;
    return { remove: () => (appStateListener = undefined) } as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => jest.restoreAllMocks());

test('saves the QR once per reservation per session on Inicio load', async () => {
  mockRequest.mockResolvedValue(reply(200, env(reservationQrFixture)));
  const { rerender } = await renderHook(({ active }: { active: Reservation[] }) => useProactiveQrSave(active), {
    wrapper,
    initialProps: { active: [reservationConfirmedFixture] },
  });
  await rerender({ active: [{ ...reservationConfirmedFixture }] });
  await waitFor(() => expect(stored()).toEqual({ ...savedQrPayloadFixture, records: [expect.objectContaining({ token: TOKEN })] }));
  expect(calls(QR_PATH)).toBe(1);
  expect(stored()?.records[0]).toMatchObject({ ...savedQrPayloadFixture.records[0], saved_at: new Date(FIXED_NOW).toISOString() });
});

test('saves the QR on foreground', async () => {
  mockRequest.mockImplementation(async (req) =>
    req.path === '/v1/reservations'
      ? reply(200, listEnv([reservationCheckedInFixture, { ...reservationLaterConfirmedFixture }]))
      : reply(200, env(reservationQrFixture)),
  );
  await renderHook(() => useForegroundQrSave(), { wrapper });
  appStateListener?.('active');
  await waitFor(() => expect(stored()?.records).toHaveLength(2));
  expect(mockRequest).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', path: '/v1/reservations', query: { scope: 'active', limit: '5' } }));
  expect(calls(QR_PATH)).toBe(1);
  expect(calls(`/v1/reservations/${reservationLaterConfirmedFixture.id}/qr`)).toBe(1);
  expect(stored()?.records.map((r) => r.status)).toEqual(['checked_in', 'confirmed']);
  expect(SecureStore.setItemAsync).toHaveBeenCalled();
});

test('a failed or offline active list deletes nothing', async () => {
  memory.set(SAVED_QR_KEY, JSON.stringify(savedQrPayloadFixture));
  mockRequest.mockRejectedValue(new Error('offline'));
  await renderHook(() => useForegroundQrSave(), { wrapper });
  appStateListener?.('active');
  await waitFor(() => expect(mockRequest).toHaveBeenCalled());
  await new Promise((resolve) => setImmediate(resolve));
  expect(stored()).toEqual(savedQrPayloadFixture);
  expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
});

test('a 409 invalid_state on /qr removes the record', async () => {
  memory.set(SAVED_QR_KEY, JSON.stringify(savedQrPayloadFixture));
  mockRequest.mockResolvedValue(reply(409, errorBody('reservation.invalid_state')));
  await renderHook(() => useProactiveQrSave([reservationConfirmedFixture]), { wrapper });
  await waitFor(() => expect(memory.has(SAVED_QR_KEY)).toBe(false));
});

test('a QR that arrives after sign-out is not saved, and the next sign-in fetches again', async () => {
  let answer!: (value: unknown) => void;
  mockRequest.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await renderHook(() => useProactiveQrSave([reservationConfirmedFixture]), { wrapper });
  await waitFor(() => expect(calls(QR_PATH)).toBe(1));
  await act(() => useAuthStore.getState().clearSession());
  answer(reply(200, env(reservationQrFixture)));
  await new Promise((resolve) => setImmediate(resolve));
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();

  // The still-mounted hook sees the user again; the cleared session set lets it fetch once more.
  mockRequest.mockResolvedValue(reply(200, env(reservationQrFixture)));
  await act(() => useAuthStore.getState().setSession({ accessToken: 'access-1', user: userFixture, legalPending: false }));
  await waitFor(() => expect(stored()?.records).toHaveLength(1));
  expect(calls(QR_PATH)).toBe(2);
});

test('a network failure on /qr retries on the next load', async () => {
  mockRequest.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(reply(200, env(reservationQrFixture)));
  const { rerender } = await renderHook(({ active }: { active: Reservation[] }) => useProactiveQrSave(active), {
    wrapper,
    initialProps: { active: [reservationConfirmedFixture] },
  });
  await waitFor(() => expect(calls(QR_PATH)).toBe(1));
  await new Promise((resolve) => setImmediate(resolve));
  await rerender({ active: [{ ...reservationConfirmedFixture }] });
  await waitFor(() => expect(stored()?.records).toHaveLength(1));
  expect(calls(QR_PATH)).toBe(2);
});

/** A request that answers when the test says so. */
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

test("user A's late active list never touches user B's saved QR and sends no /qr", async () => {
  const list = deferred();
  mockRequest.mockReturnValueOnce(list.promise).mockResolvedValue(reply(200, env(reservationQrFixture)));
  await renderHook(() => useForegroundQrSave(), { wrapper });
  appStateListener?.('active');
  await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));
  const payloadB = { ...savedQrPayloadFixture, user_id: 'user-b' };
  await act(() => useAuthStore.getState().clearSession());
  await act(() => useAuthStore.getState().setSession({ accessToken: 'b', user: { ...userFixture, id: 'user-b' }, legalPending: false }));
  memory.set(SAVED_QR_KEY, JSON.stringify(payloadB));
  list.resolve(reply(200, listEnv([reservationLaterConfirmedFixture])));
  await new Promise((resolve) => setImmediate(resolve));
  expect(stored()).toEqual(payloadB);
  expect(calls(`/v1/reservations/${reservationLaterConfirmedFixture.id}/qr`)).toBe(0);
});

test('no /qr is sent while signed out', async () => {
  const list = deferred();
  mockRequest.mockReturnValueOnce(list.promise);
  await renderHook(() => useForegroundQrSave(), { wrapper });
  appStateListener?.('active');
  await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));
  await act(() => useAuthStore.getState().clearSession());
  list.resolve(reply(200, listEnv([reservationConfirmedFixture])));
  await new Promise((resolve) => setImmediate(resolve));
  expect(mockRequest).toHaveBeenCalledTimes(1);
});

test('a /qr answer that lands after the reservation left the active list is not saved', async () => {
  const qr = deferred();
  mockRequest.mockReturnValueOnce(qr.promise);
  const { rerender } = await renderHook(({ active }: { active: Reservation[] }) => useProactiveQrSave(active), {
    wrapper,
    initialProps: { active: [reservationConfirmedFixture] },
  });
  await waitFor(() => expect(calls(QR_PATH)).toBe(1));
  await rerender({ active: [{ ...reservationConfirmedFixture, status: 'cancelled' }] });
  await new Promise((resolve) => setImmediate(resolve));
  qr.resolve(reply(200, env(reservationQrFixture)));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  expect(memory.has(SAVED_QR_KEY)).toBe(false);
  expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
});

test('a skipped write allows a later fetch once the reservation is active again', async () => {
  const qr = deferred();
  mockRequest.mockReturnValueOnce(qr.promise).mockResolvedValue(reply(200, env(reservationQrFixture)));
  const { rerender } = await renderHook(({ active }: { active: Reservation[] }) => useProactiveQrSave(active), {
    wrapper,
    initialProps: { active: [reservationConfirmedFixture] },
  });
  await waitFor(() => expect(calls(QR_PATH)).toBe(1));
  // A list missing the reservation (for example a short page) lands while /qr is in flight.
  await rerender({ active: [] });
  await new Promise((resolve) => setImmediate(resolve));
  qr.resolve(reply(200, env(reservationQrFixture)));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  expect(memory.has(SAVED_QR_KEY)).toBe(false);

  await rerender({ active: [{ ...reservationConfirmedFixture }] });
  await waitFor(() => expect(stored()?.records).toHaveLength(1));
  expect(calls(QR_PATH)).toBe(2);
});

test('the token never reaches console', async () => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => undefined));
  jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error(`cannot store ${TOKEN}`));
  mockRequest.mockResolvedValue(reply(200, env(reservationQrFixture)));
  await renderHook(() => useProactiveQrSave([reservationConfirmedFixture]), { wrapper });
  await waitFor(() => expect(SecureStore.setItemAsync).toHaveBeenCalled());
  await new Promise((resolve) => setImmediate(resolve));
  const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
  expect(logged).toContain('saved_qr.write_failed');
  expect(logged).not.toContain(TOKEN);
});

test('the pay step saves the new QR and keeps the other saved record', async () => {
  mockRequest.mockResolvedValue(reply(200, env(reservationQrFixture)));
  await saveConfirmedQr(reservationCheckedInFixture);
  await saveConfirmedQr({ ...reservationLaterConfirmedFixture, status: 'pending_payment' });
  expect(stored()?.records).toHaveLength(1);
  await saveConfirmedQr(reservationLaterConfirmedFixture);
  expect(stored()?.records.map((r) => r.reservation_id).sort()).toEqual([reservationCheckedInFixture.id, reservationLaterConfirmedFixture.id].sort());
  expect(calls(`/v1/reservations/${reservationLaterConfirmedFixture.id}/qr`)).toBe(1);
});
