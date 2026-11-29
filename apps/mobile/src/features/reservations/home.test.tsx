import {
  errorBody,
  listBody,
  reservationAssigningFixture,
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationLaterConfirmedFixture,
  reservationPendingFixture,
  reservationQrFixture,
  successBody,
  tariffFixture,
  userFixture,
} from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, screen } from '@testing-library/react-native';

import { LotHomeScreen } from '@/features/lot/LotHomeScreen';
import type { HttpRequest } from '@/services/httpClient';
import { http } from '@/services/runtime';
import { savedQr } from '@/services/savedQr';
import { useAuthStore } from '@/store/auth';
import { useToastStore } from '@/store/toast';
import { stubLotApi } from '@/testing/lot-api';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { reservationKeys } from './keys';

import { useDriverWindowToast, resetWindowToastForTests } from './useWindowToast';

const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useFocusEffect: jest.fn() }));
jest.mock('@/features/lot/live/useLiveLot', () => ({ useLiveLot: jest.fn(() => ({ status: 'live', lastFrameAt: 0, spacesReady: true })) }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
jest.mock('@/services/savedQr', () => ({
  savedQr: { write: jest.fn(async () => true), sync: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

const request = jest.mocked(http.request);
const STARTS = Date.parse(reservationConfirmedFixture.hold_window.starts_at); // 10:45 a. m. in Santo Domingo
const ENDS = Date.parse(reservationConfirmedFixture.hold_window.ends_at);
const DUE = Date.parse(reservationPendingFixture.payment_due_at);
const page = (...items: unknown[]) => listBody(items as never[], 5);
const isActiveList = ({ path, query }: HttpRequest) => path === '/v1/reservations' && query?.scope === 'active';
const activeRequests = () => request.mock.calls.filter(([req]) => isActiveList(req)).length;
const flush = () => act(async () => void (await jest.advanceTimersByTimeAsync(0)));
const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const normalize = (text: string) => text.replace(/[\s  ]+/g, ' ');

/** The lot GETs from the shared stub, the active list from `active`, and the QR for the proactive save. */
function api(active: ReturnType<typeof reply>) {
  stubLotApi(request, undefined, { ...tariffFixture, reservation_fee_cents: 15000 });
  const lots = request.getMockImplementation()!;
  request.mockImplementation(async (req: HttpRequest) => {
    if (isActiveList(req)) return active;
    if (req.path.endsWith('/qr')) return reply(200, successBody(reservationQrFixture));
    return lots(req);
  });
}

async function home(active: ReturnType<typeof reply>, now: number) {
  jest.setSystemTime(now);
  api(active);
  await renderScreen(<LotHomeScreen />, { language: 'es-DO' });
  await flush();
}

beforeEach(() => {
  jest.useFakeTimers({ now: STARTS - 60 * 60_000 });
  jest.clearAllMocks();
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

describe('Inicio reservation card', () => {
  test('none: invites to reserve, with the fee from the lot block', async () => {
    await home(reply(200, page()), STARTS);
    await advance(50); // the tariff lands after the lot id
    expect(screen.getByText('Sin reserva activa')).toBeOnTheScreen();
    expect(screen.getByText('Reserva tu espacio')).toBeOnTheScreen();
    expect(
      screen.getByText('Llega con tu espacio asegurado. Tarifa RD$150.00, reembolsable si cancelas antes de tu hora de llegada.'),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Reservar' }));
    expect(mockRouter.push).toHaveBeenCalledWith('/home/reserve');
  });

  test('the card and the proactive save share one request for the active list', async () => {
    await home(reply(200, page(reservationConfirmedFixture)), STARTS - 60 * 60_000);
    expect(activeRequests()).toBe(1);
  });

  test('pending: the countdown and Pagar with the fee', async () => {
    await home(reply(200, page(reservationPendingFixture)), DUE - 331_000);
    expect(screen.getByText('Pago pendiente')).toBeOnTheScreen();
    expect(screen.getByRole('timer').props.accessibilityLabel).toContain('5 min 31 s');
    await fireEvent.press(screen.getByRole('button', { name: 'Pagar RD$150.00' }));
    expect(mockRouter.push).toHaveBeenCalledWith(`/home/reserve/${reservationPendingFixture.id}/pay`);
  });

  test('before the window: the arrival, the window and a link to the reservation', async () => {
    await home(reply(200, page(reservationConfirmedFixture)), STARTS - 60 * 60_000);
    expect(screen.getByText('Confirmada')).toBeOnTheScreen();
    expect(normalize(screen.getByText(/Llegada/).props.children)).toBe('Llegada 11:00 a. m.');
    expect(normalize(screen.getByText(/Puedes entrar/).props.children)).toBe('Puedes entrar de las 10:45 a. m. a las 11:20 a. m.');
    expect(screen.queryByRole('button', { name: 'Ver QR' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Ver mi reserva' }));
    expect(mockRouter.push).toHaveBeenCalledWith('/reservations');
  });

  test('card shows Tu espacio with level and block and a map link to /home/map?level=N2&space=E087', async () => {
    await home(reply(200, page(reservationConfirmedFixture)), STARTS - 60 * 60_000);
    expect(screen.getByText('Tu espacio: E087 · Nivel 2 · Bloque A')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('link', { name: 'Ver en el mapa: E087' }));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/home/map', params: { level: 'N2', space: 'E087' } });
  });

  test('card shows Asignando espacio… for a confirmed reservation without a space', async () => {
    await home(reply(200, page(reservationAssigningFixture)), STARTS - 60 * 60_000);
    expect(screen.getByText('Asignando espacio…')).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: /Ver en el mapa/ })).toBeNull();
  });

  test('checked-in and pending reservations show no space line', async () => {
    await home(reply(200, page(reservationCheckedInFixture)), STARTS + 60_000);
    expect(screen.queryByText(/Tu espacio:|Asignando espacio/)).toBeNull();
    await cleanup();
    await home(reply(200, page(reservationPendingFixture)), DUE - 331_000);
    expect(screen.queryByText(/Tu espacio:|Asignando espacio/)).toBeNull();
  });

  test('a confirmed reservation whose window has closed shows no space line', async () => {
    await home(reply(200, page(reservationConfirmedFixture)), ENDS + 60_000);
    expect(screen.queryByText(/Tu espacio:|Asignando espacio/)).toBeNull();
  });

  test('window open: Ver QR, and the card moves there by the clock', async () => {
    await home(reply(200, page(reservationConfirmedFixture)), STARTS - 60_000);
    expect(screen.queryByRole('button', { name: 'Ver QR' })).toBeNull();

    await advance(60_000);
    expect(screen.getByText('Tu ventana está abierta')).toBeOnTheScreen();
    expect(normalize(screen.getByText(/^hasta/).props.children)).toBe('hasta las 11:20 a. m.');
    await fireEvent.press(screen.getByRole('button', { name: 'Ver QR' }));
    expect(mockRouter.push).toHaveBeenCalledWith('/reservations');
  });

  test('checked in: inside since the entry time, no next line without a later reservation', async () => {
    await home(reply(200, page(reservationCheckedInFixture)), ENDS);
    expect(screen.getByText('En el parqueo')).toBeOnTheScreen();
    expect(normalize(screen.getByText(/^Dentro desde/).props.children)).toBe('Dentro desde las 11:02 a. m.');
    expect(screen.getByRole('button', { name: 'Ver QR' })).toBeOnTheScreen();
    expect(screen.queryByText(/Próxima reserva/)).toBeNull();
  });

  test('checked in + later: the next reservation is named', async () => {
    await home(reply(200, page(reservationLaterConfirmedFixture, reservationCheckedInFixture)), ENDS);
    expect(normalize(screen.getByText(/^Dentro desde/).props.children)).toBe('Dentro desde las 11:02 a. m.');
    expect(normalize(screen.getByText(/Próxima reserva/).props.children)).toBe('Próxima reserva: mié 2 dic, 11:00 a. m.');
  });

  test('an error shows a card with retry', async () => {
    await home(reply(500, errorBody('internal.error' as never)), STARTS);
    await advance(10_000); // the retries back off
    expect(screen.getByText('No pudimos cargar tus reservas')).toBeOnTheScreen();
    api(reply(200, page()));
    await fireEvent.press(screen.getByRole('button', { name: 'Reintentar' }));
    await flush();
    expect(screen.getByText('Reserva tu espacio')).toBeOnTheScreen();
  });

  test('a failed refetch keeps the card and the saved QRs: the error applies only without data', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    jest.setSystemTime(STARTS - 60 * 60_000);
    api(reply(200, page(reservationConfirmedFixture)));
    await renderScreen(<LotHomeScreen />, { language: 'es-DO', queryClient: client });
    await flush();
    expect(screen.getByText('Confirmada')).toBeOnTheScreen();
    expect(savedQr.sync).toHaveBeenCalledTimes(1);

    api(reply(500, errorBody('internal.error' as never)));
    await act(async () => void (await client.invalidateQueries({ queryKey: reservationKeys.active })));
    await flush();
    expect(client.getQueryState(reservationKeys.active)?.status).toBe('error');
    expect(screen.getByText('Confirmada')).toBeOnTheScreen();
    expect(screen.queryByText('No pudimos cargar tus reservas')).toBeNull();
    // A failed list deletes nothing: no sync ran for it, and no record was removed.
    expect(savedQr.sync).toHaveBeenCalledTimes(1);
    expect(savedQr.remove).not.toHaveBeenCalled();
  });

  test('an admin 403 hides the card and the toast silently, and is not retried', async () => {
    function Probe() {
      useDriverWindowToast();
      return null;
    }
    jest.setSystemTime(STARTS + 60_000);
    api(reply(403, errorBody('auth.forbidden')));
    await renderScreen(
      <>
        <LotHomeScreen />
        <Probe />
      </>,
      { language: 'es-DO' },
    );
    await advance(10_000);
    expect(screen.queryByText('Reserva tu espacio')).toBeNull();
    expect(screen.queryByText('No pudimos cargar tus reservas')).toBeNull();
    expect(useToastStore.getState().current).toBeNull();
  });
});
