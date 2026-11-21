import {
  errorBody,
  listBody,
  reservationCancelledNoRefundFixture,
  reservationCancelledRefundPendingFixture,
  reservationConfirmedFixture,
  reservationQrFixture,
  successBody,
  userFixture,
} from '@mypark/contracts/fixtures';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Alert, type AlertButton } from 'react-native';

import esDO from '@/lib/i18n/locales/es-DO.json';
import { savedQr } from '@/services/savedQr';
import type { HttpRequest } from '@/services/httpClient';
import { http } from '@/services/runtime';
import { useAuthStore } from '@/store/auth';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { MyReservationsScreen } from './MyReservationsScreen';

const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useFocusEffect: jest.fn() }));
jest.mock('@/features/lot/live/useLotId', () => ({ useLotId: () => ({ lotId: null, status: 'success', refetch: jest.fn() }) }));
jest.mock('@/features/lot/live/useLiveLot', () => ({ useLiveLot: jest.fn() }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
jest.mock('./useProactiveQrSave', () => ({ ...jest.requireActual('./useProactiveQrSave'), useProactiveQrSave: jest.fn() }));
jest.mock('expo-brightness', () => ({
  getBrightnessAsync: jest.fn(async () => 0.5),
  setBrightnessAsync: jest.fn(async () => undefined),
  isUsingSystemBrightnessAsync: jest.fn(async () => false),
  restoreSystemBrightnessAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked-this-device',
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

const request = jest.mocked(http.request);
const R = esDO.reservations;
const ID = reservationConfirmedFixture.id;
const ARRIVAL = Date.parse(reservationConfirmedFixture.arrival_at);
const page = (items: unknown[]) => ({ ...listBody(items, 20), meta: { request_id: 'r', page: { limit: 20, next_cursor: null } } });

type Cancel = ReturnType<typeof reply> | (() => ReturnType<typeof reply>);

/** The active list, an empty history, the QR, and the cancel POST. */
function api(cancel: Cancel = reply(200, successBody(reservationCancelledRefundPendingFixture))) {
  request.mockImplementation(async (req: HttpRequest) => {
    if (req.method === 'POST' && req.path === `/v1/reservations/${ID}/cancel`) return typeof cancel === 'function' ? cancel() : cancel;
    if (req.path === '/v1/reservations') return reply(200, page(req.query?.scope === 'active' ? [reservationConfirmedFixture] : []));
    if (req.path.endsWith('/qr')) return reply(200, successBody(reservationQrFixture));
    return reply(404, errorBody('reservation.not_found'));
  });
}

const cancelPosts = () => request.mock.calls.filter(([req]) => req.method === 'POST');
const buttons = (alert: jest.SpyInstance): AlertButton[] => alert.mock.calls[0]![2] as AlertButton[];
/** Presses button `n` of the `call`th Alert, as the native dialog would. */
const choose = (call: number, n: number) =>
  act(async () => void (alert.mock.calls[call]![2] as AlertButton[])[n]!.onPress?.());
const cancelButton = (name: RegExp) => screen.findByRole('button', { name });

let alert: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  request.mockReset();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore.getState().setSession({ accessToken: 'access-0', user: { ...userFixture, role: 'driver' }, legalPending: false });
  // One minute into the entry window, before the arrival time.
  jest.spyOn(Date, 'now').mockReturnValue(ARRIVAL - 5 * 60_000);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('cancel', () => {
  test('the cancel label offers a refund before arrival', async () => {
    api();
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    expect(await cancelButton(/^Cancelar y recibir reembolso de RD\$150\.00/)).toBeTruthy();
    expect(screen.queryByText(R.cancel.noRefundHint)).toBeNull();
  });

  test('the cancel label offers none at arrival', async () => {
    api();
    jest.spyOn(Date, 'now').mockReturnValue(ARRIVAL);
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    expect(await cancelButton(new RegExp(`^${R.cancel.noRefund}`))).toBeTruthy();
    expect(screen.getByText(R.cancel.noRefundHint)).toBeTruthy();
  });

  test('cancel asks through Alert and calls the API only on confirm', async () => {
    api();
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    await fireEvent.press(await cancelButton(/^Cancelar y recibir reembolso/));

    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![0]).toBe(R.cancel.confirm);
    expect(alert.mock.calls[0]![1]).toContain('RD$150.00');
    const [back, confirm] = buttons(alert);
    expect(back).toMatchObject({ text: R.cancel.back, style: 'cancel' });
    expect(confirm).toMatchObject({ text: R.cancel.confirmRefund, style: 'destructive' });

    // "Volver" and a dismissal never reach the API.
    await choose(0, 0);
    await act(async () => (alert.mock.calls[0]![3] as { onDismiss: () => void }).onDismiss());
    expect(cancelPosts()).toHaveLength(0);

    // A second ask, this time confirmed.
    await fireEvent.press(await cancelButton(/^Cancelar y recibir reembolso/));
    await choose(1, 1);
    await waitFor(() => expect(cancelPosts()).toHaveLength(1));
    expect(cancelPosts()[0]![0].path).toBe(`/v1/reservations/${ID}/cancel`);
  });

  test('the result banner follows the server refund, not the label', async () => {
    // The label said refund; the server cancelled with no refund (the arrival time passed on the server's clock).
    api(reply(200, successBody(reservationCancelledNoRefundFixture)));
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    await fireEvent.press(await cancelButton(/^Cancelar y recibir reembolso/));
    await choose(0, 1);
    expect(await screen.findByText(R.cancel.done.noRefund)).toBeTruthy();
    expect(screen.queryByText(/Te reembolsaremos/)).toBeNull();
  });

  test('a refund pending answer reads the refunded amount', async () => {
    api();
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    await fireEvent.press(await cancelButton(/^Cancelar y recibir reembolso/));
    await choose(0, 1);
    expect(await screen.findByText('Reserva cancelada. Te reembolsaremos RD$150.00.')).toBeTruthy();
  });

  test('cancel removes the saved QR and refreshes the lists', async () => {
    const remove = jest.spyOn(savedQr, 'remove').mockResolvedValue(undefined);
    api();
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    await fireEvent.press(await cancelButton(/^Cancelar y recibir reembolso/));
    await choose(0, 1);
    await waitFor(() => expect(remove).toHaveBeenCalledWith(ID, userFixture.id));
    const activeGets = request.mock.calls.filter(([req]) => req.path === '/v1/reservations' && req.query?.scope === 'active');
    await waitFor(() => expect(activeGets.length).toBeGreaterThan(0));
  });

  test('a failed cancel names its reservation, can be dismissed, and keeps the card', async () => {
    api(reply(409, errorBody('payment.in_progress')));
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    await fireEvent.press(await cancelButton(/^Cancelar y recibir reembolso/));
    await choose(0, 1);
    const notice = await screen.findByText(/No se pudo cancelar la reserva del .*A123456.*Hay un pago en proceso/);
    expect(notice).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Cancelar y recibir reembolso/ })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: R.cancel.dismiss }));
    expect(screen.queryByText(/No se pudo cancelar la reserva/)).toBeNull();
  });
});
