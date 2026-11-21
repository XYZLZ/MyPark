import {
  errorBody,
  listBody,
  reservationCancelledRefundedFixture,
  reservationCheckedInFixture,
  reservationCompletedFixture,
  reservationConfirmedFixture,
  reservationExpiredUnpaidFixture,
  reservationLaterConfirmedFixture,
  reservationNoShowFixture,
  reservationPendingFixture,
  reservationQrFixture,
  successBody,
  userFixture,
} from '@mypark/contracts/fixtures';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import type { HttpRequest } from '@/services/httpClient';
import { http } from '@/services/runtime';
import { useAuthStore } from '@/store/auth';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { MyReservationsScreen } from './MyReservationsScreen';
import { useProactiveQrSave } from './useProactiveQrSave';

const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useFocusEffect: jest.fn(), useLocalSearchParams: () => ({}) }));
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
const STARTS = Date.parse(reservationConfirmedFixture.hold_window.starts_at);
const page = (items: unknown[], next: string | null = null) => ({ ...listBody(items, 20), meta: { request_id: 'r', page: { limit: 20, next_cursor: next } } });
const past = (fixture: object, id: string) => ({ ...fixture, id, arrival_at: '2026-11-20T15:00:00Z' });

/** Routes by path and scope: the active list, the past pages by cursor, one reservation, and the QR. */
function api(opts: { active?: unknown[]; past?: Record<string, unknown>; one?: ReturnType<typeof reply> } = {}) {
  request.mockImplementation(async (req: HttpRequest) => {
    if (req.path === '/v1/reservations') {
      if (req.query?.scope === 'active') return reply(200, page(opts.active ?? []));
      return reply(200, (opts.past ?? { '': page([]) })[req.query?.cursor ?? ''] ?? page([]));
    }
    if (req.path.endsWith('/qr')) return reply(200, successBody(reservationQrFixture));
    return opts.one ?? reply(404, errorBody('reservation.not_found'));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  request.mockReset();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore.getState().setSession({ accessToken: 'access-0', user: { ...userFixture, role: 'driver' }, legalPending: false });
  jest.spyOn(Date, 'now').mockReturnValue(STARTS + 60_000);
});
afterEach(() => jest.restoreAllMocks());

describe('Mis reservas states', () => {
  test('loading shows a skeleton', async () => {
    request.mockReturnValue(new Promise(() => undefined));
    await renderScreen(<MyReservationsScreen />);
    expect(screen.getByLabelText('Loading your reservations')).toBeTruthy();
  });

  test('with no active reservation it offers Reservar and still shows the history', async () => {
    api({ past: { '': page([past(reservationCompletedFixture, 'p1')]) } });
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    expect(await screen.findByText('Reserva tu espacio')).toBeTruthy();
    expect(screen.getByText('Reserva un espacio antes de llegar y muestra tu QR en la barrera.')).toBeTruthy();
    expect(await screen.findByText('Completada')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Reservar' }));
    expect(mockRouter.push).toHaveBeenCalledWith('/home/reserve');
  });

  test('an error offers a retry that asks again', async () => {
    request.mockResolvedValueOnce(reply(500, errorBody('internal')));
    await renderScreen(<MyReservationsScreen />);
    expect(await screen.findByText('We could not load your reservations')).toBeTruthy();
    api({ active: [reservationConfirmedFixture] });
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Active reservation')).toBeTruthy();
  });
});

describe('active reservations', () => {
  test('a checked_in reservation and a later one each get a block, checked_in first', async () => {
    api({ active: [reservationLaterConfirmedFixture, reservationCheckedInFixture] });
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    const pills = await screen.findAllByText(/^(En el parqueo|Confirmada)$/);
    expect(pills.map((p) => p.props.children)).toEqual(['En el parqueo', 'Confirmada']);
    expect(await screen.findAllByTestId('qr-drawing')).toHaveLength(2);
    expect(screen.getByText(/Estás en el parqueo/)).toBeTruthy();
    expect(screen.getAllByText(/Toyota Corolla Gris A123456/)).toHaveLength(2);
  });

  test('passes the loaded list to the proactive QR save', async () => {
    api({ active: [reservationConfirmedFixture] });
    await renderScreen(<MyReservationsScreen />);
    await screen.findByText('Active reservation');
    expect(jest.mocked(useProactiveQrSave)).toHaveBeenLastCalledWith([expect.objectContaining({ id: reservationConfirmedFixture.id })]);
  });

  test('a pending reservation offers Pagar and draws no QR', async () => {
    api({ active: [reservationPendingFixture] });
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    await fireEvent.press(await screen.findByRole('button', { name: 'Pagar' }));
    expect(mockRouter.push).toHaveBeenCalledWith(`/home/reserve/${reservationPendingFixture.id}/pay`);
    expect(screen.queryByTestId('qr-drawing')).toBeNull();
  });
});

describe('history', () => {
  test('renders each status and loads more', async () => {
    api({
      past: {
        '': page(
          [
            past(reservationCompletedFixture, 'p1'),
            past(reservationCancelledRefundedFixture, 'p2'),
            past(reservationNoShowFixture, 'p3'),
            past(reservationExpiredUnpaidFixture, 'p4'),
          ],
          'c1',
        ),
        c1: page([past(reservationCompletedFixture, 'p5')]),
      },
    });
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    for (const status of ['Completada', 'Cancelada', 'No llegaste', 'No pagada']) expect(await screen.findByText(status)).toBeTruthy();
    expect(screen.getByText(/Reembolsado el/)).toBeTruthy();
    expect(screen.getAllByText('Completada')).toHaveLength(1);

    await fireEvent.press(screen.getByRole('button', { name: 'Cargar más' }));
    await waitFor(() => expect(screen.getAllByText('Completada')).toHaveLength(2));
    expect(screen.queryByRole('button', { name: 'Cargar más' })).toBeNull();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ query: expect.objectContaining({ scope: 'past', cursor: 'c1' }) }));
  });

  test('each card is one focusable group that opens its detail', async () => {
    api({ past: { '': page([past(reservationCompletedFixture, 'p1')]) } });
    await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });
    const card = await screen.findByRole('button', { name: /Completada, A123456/ });
    await fireEvent.press(card);
    expect(mockRouter.push).toHaveBeenCalledWith('/reservations/p1');
  });

  test('an error with nothing loaded offers a retry', async () => {
    request.mockImplementation(async (req: HttpRequest) =>
      req.query?.scope === 'active' ? reply(200, page([])) : reply(500, errorBody('internal')),
    );
    await renderScreen(<MyReservationsScreen />);
    expect(await screen.findAllByText('We could not load your reservations')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
