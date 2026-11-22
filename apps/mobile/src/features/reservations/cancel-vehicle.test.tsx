import {
  errorBody,
  listBody,
  reservationCancelledNoRefundFixture,
  reservationCancelledRefundPendingFixture,
  reservationConfirmedFixture,
  reservationQrFixture,
  savedQrPayloadFixture,
  successBody,
  userFixture,
  vehicleFixture,
} from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Alert, type AlertButton } from 'react-native';

import esDO from '@/lib/i18n/locales/es-DO.json';
import { savedQr } from '@/services/savedQr';
import type { HttpRequest } from '@/services/httpClient';
import { http } from '@/services/runtime';
import { useAuthStore } from '@/store/auth';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { ChangeVehicleScreen } from './ChangeVehicleScreen';
import { MyReservationsScreen } from './MyReservationsScreen';
import { QrBlock } from './qr/QrBlock';
import { fetchAndRememberQr, resetProactiveQrForTests } from './useProactiveQrSave';

const mockRouter = { push: jest.fn(), dismissTo: jest.fn() };
const mockParams: { notice?: string } = {};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useFocusEffect: jest.fn(),
  useLocalSearchParams: () => mockParams,
}));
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
/** The token each QR drawing was given, so a test can tell which token is on screen without putting it in the tree. */
const mockDrawn = jest.fn();
jest.mock('react-native-qrcode-svg', () => ({
  __esModule: true,
  default: ({ value }: { value: string }) => (mockDrawn(value), null),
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
  delete mockParams.notice;
  resetProactiveQrForTests();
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
    const activeGets = () => request.mock.calls.filter(([req]) => req.path === '/v1/reservations' && req.query?.scope === 'active').length;
    const before = activeGets();
    await choose(0, 1);
    await waitFor(() => expect(remove).toHaveBeenCalledWith(ID, userFixture.id));
    await waitFor(() => expect(activeGets()).toBeGreaterThan(before));
  });

  test('two quick taps ask once and send one cancel', async () => {
    api();
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    const button = await cancelButton(/^Cancelar y recibir reembolso/);
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(alert).toHaveBeenCalledTimes(1);
    await choose(0, 1);
    await waitFor(() => expect(cancelPosts()).toHaveLength(1));
    expect(alert).toHaveBeenCalledTimes(1);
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

/** A token in the format the schema accepts (86 URL-safe characters), different from the fixture's. */
const ROTATED = 'R'.repeat(86);
const OTHER = { ...vehicleFixture, id: '0191a2b3-0000-7000-8000-000000000002', plate: 'G456789', make: 'Honda', model: 'Civic', color: 'Azul' };
const CURRENT = { ...vehicleFixture, id: reservationConfirmedFixture.vehicle.id, plate: 'A123456', make: 'Toyota', model: 'Corolla', color: 'Gris' };
const switched = { ...reservationConfirmedFixture, vehicle: { ...reservationConfirmedFixture.vehicle, id: OTHER.id, plate_display: 'G456789', make: 'Honda', model: 'Civic', color: 'Azul' } };

type Patch = ReturnType<typeof reply> | (() => ReturnType<typeof reply>);
function vehicleApi(patch: Patch = reply(200, successBody(switched)), qr: () => Promise<ReturnType<typeof reply>> | ReturnType<typeof reply> = () => reply(200, successBody({ ...reservationQrFixture, token: ROTATED }))) {
  request.mockImplementation(async (req: HttpRequest) => {
    if (req.method === 'PATCH') return typeof patch === 'function' ? patch() : patch;
    if (req.path === '/v1/vehicles') return reply(200, listBody([CURRENT, OTHER], 20));
    if (req.path.endsWith('/qr')) return qr();
    if (req.path === `/v1/reservations/${ID}`) return reply(200, successBody(reservationConfirmedFixture));
    return reply(404, errorBody('reservation.not_found'));
  });
}
const patches = () => request.mock.calls.filter(([req]) => req.method === 'PATCH').map(([req]) => req);
const save = () => screen.getByRole('button', { name: R.changeVehicleSave });

describe('change vehicle', () => {
  test('lists the vehicles as radios with the current one marked, and saves only a different choice', async () => {
    vehicleApi();
    await renderScreen(<ChangeVehicleScreen id={ID} />, { language: 'es-DO' });
    const current = await screen.findByRole('radio', { name: /A123456.*actual/ });
    expect(current).toBeChecked();
    expect(screen.getByText(R.changeVehicleNote)).toBeOnTheScreen();
    expect(save()).toBeDisabled();
    await fireEvent.press(screen.getByRole('radio', { name: /G456789/ }));
    expect(screen.getByRole('radio', { name: /G456789/ })).toBeChecked();
    expect(save()).toBeEnabled();
  });

  test('change vehicle saves, updates the saved plate and returns', async () => {
    const write = jest.spyOn(savedQr, 'write').mockResolvedValue(true);
    vehicleApi();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    queryClient.setQueryData(['reservations', 'active'], { items: [reservationConfirmedFixture], page: { limit: 5, next_cursor: null } });
    await renderScreen(<ChangeVehicleScreen id={ID} />, { language: 'es-DO', queryClient });
    await fireEvent.press(await screen.findByRole('radio', { name: /G456789/ }));
    await fireEvent.press(save());

    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith('/reservations'));
    expect(patches()).toHaveLength(1);
    expect(patches()[0]).toMatchObject({ path: `/v1/reservations/${ID}`, body: { vehicle_id: OTHER.id } });
    // The saved record takes the new plate and the rotated token.
    await waitFor(() => expect(write).toHaveBeenCalledWith(userFixture.id, expect.objectContaining({ reservation_id: ID, plate_display: 'G456789', token: ROTATED })));
    // The active cache keeps its raw {items, page} shape with the updated reservation.
    expect(queryClient.getQueryData(['reservations', 'active'])).toMatchObject({ items: [{ id: ID, vehicle: { plate_display: 'G456789' } }], page: { limit: 5 } });
  });

  async function saveOther(queryClient?: QueryClient) {
    await renderScreen(<ChangeVehicleScreen id={ID} />, { language: 'es-DO', queryClient });
    await fireEvent.press(await screen.findByRole('radio', { name: /G456789/ }));
    await fireEvent.press(save());
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith('/reservations'));
  }

  test('the old saved QR goes before the refresh, and stays gone when the refresh stores nothing', async () => {
    const order: string[] = [];
    const remove = jest.spyOn(savedQr, 'remove').mockImplementation(async () => void order.push('remove'));
    const write = jest.spyOn(savedQr, 'write').mockImplementation(async () => (order.push('write'), false));
    vehicleApi();
    await saveOther();
    await waitFor(() => expect(write).toHaveBeenCalled());
    // Not marked gone: no user id, the reservation is still active.
    expect(remove).toHaveBeenCalledWith(ID);
    expect(order).toEqual(['remove', 'write']);
  });

  test('a failing /qr leaves no saved record behind', async () => {
    const remove = jest.spyOn(savedQr, 'remove').mockResolvedValue(undefined);
    const write = jest.spyOn(savedQr, 'write').mockResolvedValue(true);
    vehicleApi(undefined, () => reply(500, errorBody('internal')));
    await saveOther();
    await waitFor(() => expect(remove).toHaveBeenCalledWith(ID));
    expect(write).not.toHaveBeenCalled();
  });

  test('a /qr request started before the change cannot write its old token over the new one', async () => {
    jest.spyOn(savedQr, 'remove').mockResolvedValue(undefined);
    const write = jest.spyOn(savedQr, 'write').mockResolvedValue(true);
    let late: () => void = () => undefined;
    let calls = 0;
    vehicleApi(undefined, () => {
      calls += 1;
      if (calls > 1) return reply(200, successBody({ ...reservationQrFixture, token: ROTATED }));
      return new Promise((resolve) => (late = () => resolve(reply(200, successBody(reservationQrFixture)))));
    });
    // The block's save started before the PATCH and is still waiting.
    const old = fetchAndRememberQr(userFixture.id, reservationConfirmedFixture);
    await saveOther();
    await waitFor(() => expect(write).toHaveBeenCalledWith(userFixture.id, expect.objectContaining({ token: ROTATED })));
    late();
    await old;
    expect(write.mock.calls.map(([, record]) => record.token)).toEqual([ROTATED]);
  });

  test('an old token answering while the saved QR is being removed is not saved, even when the fresh /qr fails', async () => {
    let removed: () => void = () => undefined;
    jest.spyOn(savedQr, 'remove').mockImplementation(() => new Promise<void>((resolve) => (removed = resolve)));
    const write = jest.spyOn(savedQr, 'write').mockResolvedValue(true);
    let late: () => void = () => undefined;
    let calls = 0;
    vehicleApi(undefined, () => {
      calls += 1;
      if (calls > 1) return reply(500, errorBody('internal'));
      return new Promise((resolve) => (late = () => resolve(reply(200, successBody(reservationQrFixture)))));
    });
    const old = fetchAndRememberQr(userFixture.id, reservationConfirmedFixture);
    await saveOther();
    // The pre-PATCH request answers while the remove is still running, then the fresh fetch fails (offline).
    late();
    await old;
    await act(async () => removed());
    await waitFor(() => expect(calls).toBe(2));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
    expect(write).not.toHaveBeenCalled();
  });

  test('a QR block on screen during the change draws the new token, not a request started before it', async () => {
    jest.spyOn(savedQr, 'remove').mockResolvedValue(undefined);
    jest.spyOn(savedQr, 'write').mockResolvedValue(true);
    let late: () => void = () => undefined;
    let calls = 0;
    vehicleApi(undefined, () => {
      calls += 1;
      if (calls === 1) return reply(200, successBody(reservationQrFixture));
      if (calls === 2) return new Promise((resolve) => (late = () => resolve(reply(200, successBody(reservationQrFixture)))));
      return reply(200, successBody({ ...reservationQrFixture, token: ROTATED }));
    });
    // The detail screen's QR block stays mounted under the change-vehicle screen.
    await renderScreen(
      <>
        <QrBlock reservation={reservationConfirmedFixture} now={Date.now()} />
        <ChangeVehicleScreen id={ID} />
      </>,
      { language: 'es-DO' },
    );
    await waitFor(() => expect(mockDrawn).toHaveBeenLastCalledWith(reservationQrFixture.token));
    // A proactive save (foreground) is in flight with the old token when the vehicle changes.
    const old = fetchAndRememberQr(userFixture.id, reservationConfirmedFixture);
    await fireEvent.press(await screen.findByRole('radio', { name: /G456789/ }));
    await fireEvent.press(save());
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith('/reservations'));
    await waitFor(() => expect(mockDrawn).toHaveBeenLastCalledWith(ROTATED));
    late();
    await act(async () => void (await old));
    expect(mockDrawn).toHaveBeenLastCalledWith(ROTATED);
    expect(calls).toBe(3);
  });

  test('a QR block still loading its first /qr during the change drops that request and draws the new token', async () => {
    jest.spyOn(savedQr, 'remove').mockResolvedValue(undefined);
    jest.spyOn(savedQr, 'write').mockResolvedValue(true);
    let late: () => void = () => undefined;
    let calls = 0;
    vehicleApi(undefined, () => {
      calls += 1;
      if (calls === 1) return new Promise((resolve) => (late = () => resolve(reply(200, successBody(reservationQrFixture)))));
      return reply(200, successBody({ ...reservationQrFixture, token: ROTATED }));
    });
    await renderScreen(
      <>
        <QrBlock reservation={reservationConfirmedFixture} now={Date.now()} />
        <ChangeVehicleScreen id={ID} />
      </>,
      { language: 'es-DO' },
    );
    // The block's first /qr (sent before the PATCH) has not answered yet.
    await waitFor(() => expect(calls).toBe(1));
    await fireEvent.press(await screen.findByRole('radio', { name: /G456789/ }));
    await fireEvent.press(save());
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith('/reservations'));
    await waitFor(() => expect(mockDrawn).toHaveBeenLastCalledWith(ROTATED));
    await act(async () => late());
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
    expect(mockDrawn).toHaveBeenLastCalledWith(ROTATED);
    expect(mockDrawn).not.toHaveBeenCalledWith(reservationQrFixture.token);
    expect(calls).toBe(2);
  });

  test.each([
    ['drawn from /qr', false],
    ['drawn from the saved copy', true],
  ])('a QR block with the old token %s stops drawing it when the fresh /qr fails', async (_, offline) => {
    jest.spyOn(savedQr, 'write').mockResolvedValue(true);
    // The saved copy holds the old token until the remove; afterwards it is gone.
    let stored = true;
    jest.spyOn(savedQr, 'remove').mockImplementation(async () => void (stored = false));
    jest.spyOn(savedQr, 'read').mockImplementation(async () => (stored ? [{ ...savedQrPayloadFixture.records[0], reservation_id: ID }] : []));
    let calls = 0;
    vehicleApi(undefined, () => {
      calls += 1;
      return calls === 1 && !offline ? reply(200, successBody(reservationQrFixture)) : reply(500, errorBody('internal'));
    });
    await renderScreen(
      <>
        <QrBlock reservation={reservationConfirmedFixture} now={Date.now()} />
        <ChangeVehicleScreen id={ID} />
      </>,
      { language: 'es-DO' },
    );
    expect(await screen.findByTestId('qr-drawing')).toBeOnTheScreen();
    await fireEvent.press(await screen.findByRole('radio', { name: /G456789/ }));
    await fireEvent.press(save());
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalledWith('/reservations'));
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(screen.queryByTestId('qr-drawing')).toBeNull());
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
    expect(screen.queryByTestId('qr-drawing')).toBeNull();
  });

  test('vehicle_change_closed returns with the banner', async () => {
    vehicleApi(reply(409, errorBody('reservation.vehicle_change_closed')));
    await renderScreen(<ChangeVehicleScreen id={ID} />, { language: 'es-DO' });
    await fireEvent.press(await screen.findByRole('radio', { name: /G456789/ }));
    await fireEvent.press(save());
    await waitFor(() =>
      expect(mockRouter.dismissTo).toHaveBeenCalledWith({ pathname: '/reservations', params: { notice: 'vehicle_change_closed' } }),
    );
  });

  test('a reservation past its arrival time leaves with the banner', async () => {
    vehicleApi();
    jest.spyOn(Date, 'now').mockReturnValue(ARRIVAL);
    await renderScreen(<ChangeVehicleScreen id={ID} />, { language: 'es-DO' });
    await waitFor(() =>
      expect(mockRouter.dismissTo).toHaveBeenCalledWith({ pathname: '/reservations', params: { notice: 'vehicle_change_closed' } }),
    );
  });

  test('Mis reservas offers Cambiar vehículo before arrival only, and shows the banner for the notice', async () => {
    api();
    mockParams.notice = 'vehicle_change_closed';
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    await fireEvent.press(await screen.findByRole('button', { name: R.changeVehicle }));
    expect(mockRouter.push).toHaveBeenCalledWith(`/reservations/${ID}/vehicle`);
    expect(screen.getByText(R.changeVehicleClosed)).toBeOnTheScreen();
  });

  test('Mis reservas hides Cambiar vehículo at the arrival time', async () => {
    api();
    jest.spyOn(Date, 'now').mockReturnValue(ARRIVAL);
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    await screen.findByRole('button', { name: new RegExp(`^${R.cancel.noRefund}`) });
    expect(screen.queryByRole('button', { name: R.changeVehicle })).toBeNull();
    expect(screen.queryByText(R.changeVehicleClosed)).toBeNull();
  });
});
