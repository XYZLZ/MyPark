import {
  errorBody,
  reservationCancelledNoRefundFixture,
  reservationCompletedFixture,
  reservationConfirmedFixture,
  reservationPendingFixture,
  reservationQrFixture,
  successBody,
  userFixture,
} from '@mypark/contracts/fixtures';
import { fireEvent, screen } from '@testing-library/react-native';

import type { HttpRequest } from '@/services/httpClient';
import { http } from '@/services/runtime';
import { useAuthStore } from '@/store/auth';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { ReservationDetailScreen } from './ReservationDetailScreen';

const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useFocusEffect: jest.fn() }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));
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

/** The reservation under test, and the QR for a `/qr` call. */
function api(one: ReturnType<typeof reply>) {
  request.mockImplementation(async (req: HttpRequest) => (req.path.endsWith('/qr') ? reply(200, successBody(reservationQrFixture)) : one));
}

beforeEach(() => {
  jest.clearAllMocks();
  request.mockReset();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore.getState().setSession({ accessToken: 'access-0', user: { ...userFixture, role: 'driver' }, legalPending: false });
  jest.spyOn(Date, 'now').mockReturnValue(STARTS + 60_000);
});
afterEach(() => jest.restoreAllMocks());

test('shows a past reservation without a QR', async () => {
  api(reply(200, successBody(reservationCompletedFixture)));
  await renderScreen(<ReservationDetailScreen id={reservationCompletedFixture.id} />, { language: 'es-DO' });
  expect(await screen.findByText('Detalle de la reserva')).toBeTruthy();
  expect(screen.getByText('Completada')).toBeTruthy();
  expect(screen.queryByTestId('qr-drawing')).toBeNull();
});

test('shows the QR of a confirmed reservation', async () => {
  api(reply(200, successBody(reservationConfirmedFixture)));
  await renderScreen(<ReservationDetailScreen id={reservationConfirmedFixture.id} />, { language: 'es-DO' });
  expect(await screen.findByTestId('qr-drawing')).toBeTruthy();
});

test('shows the assigned space of a confirmed reservation', async () => {
  api(reply(200, successBody(reservationConfirmedFixture)));
  await renderScreen(<ReservationDetailScreen id={reservationConfirmedFixture.id} />, { language: 'es-DO' });
  expect((await screen.findAllByText('Tu espacio: E087 · Nivel 2 · Bloque A')).length).toBeGreaterThan(0);
  await fireEvent.press(screen.getByRole('link', { name: 'Ver en el mapa: E087' }));
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/home/map', params: { level: 'N2', space: 'E087' } });
});

test('a pending reservation offers Pagar', async () => {
  api(reply(200, successBody(reservationPendingFixture)));
  await renderScreen(<ReservationDetailScreen id={reservationPendingFixture.id} />, { language: 'es-DO' });
  await fireEvent.press(await screen.findByRole('button', { name: 'Pagar' }));
  expect(mockRouter.push).toHaveBeenCalledWith(`/home/reserve/${reservationPendingFixture.id}/pay`);
});

test('says so when the reservation does not exist', async () => {
  api(reply(404, errorBody('reservation.not_found')));
  await renderScreen(<ReservationDetailScreen id="missing" />, { language: 'es-DO' });
  expect(await screen.findByText('No encontramos esa reserva')).toBeTruthy();
});

test('a failed load offers a retry', async () => {
  api(reply(500, errorBody('internal')));
  await renderScreen(<ReservationDetailScreen id="x" />);
  expect(await screen.findByText('We could not load your reservations')).toBeTruthy();
  api(reply(200, successBody(reservationCompletedFixture)));
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Completed')).toBeTruthy();
});

test('a 409 on the QR refetches the reservation and leaves no loading state', async () => {
  const gets = [reply(200, successBody(reservationConfirmedFixture)), reply(200, successBody(reservationCancelledNoRefundFixture))];
  request.mockImplementation(async (req: HttpRequest) =>
    req.path.endsWith('/qr') ? reply(409, errorBody('reservation.invalid_state')) : (gets.shift() ?? gets[0]),
  );
  await renderScreen(<ReservationDetailScreen id={reservationConfirmedFixture.id} />, { language: 'es-DO' });
  expect(await screen.findByText('Cancelada')).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByTestId('qr-drawing')).toBeNull();
  expect(request.mock.calls.filter(([req]) => !req.path.endsWith('/qr'))).toHaveLength(2);
});

test('reservation detail shows Cancelada por el parqueo for admin', async () => {
  const byAdmin = { ...reservationCancelledNoRefundFixture, cancelled_by: 'admin' as const, refund_reason: 'admin_override' as const };
  api(reply(200, successBody(byAdmin)));
  await renderScreen(<ReservationDetailScreen id={byAdmin.id} />, { language: 'es-DO' });
  expect(await screen.findByText('Cancelada por el parqueo')).toBeTruthy();
});

test('a closure cancel shows the closure line instead', async () => {
  const closed = { ...reservationCancelledNoRefundFixture, cancelled_by: 'system' as const, refund_reason: 'facility_closed' as const };
  api(reply(200, successBody(closed)));
  await renderScreen(<ReservationDetailScreen id={closed.id} />, { language: 'es-DO' });
  expect(await screen.findByText('Cancelada por cierre del parqueo')).toBeTruthy();
  expect(screen.queryByText('Cancelada por el parqueo')).toBeNull();
});

test('a physically-full system cancel keeps the old copy, with no lot line', async () => {
  const full = { ...reservationCancelledNoRefundFixture, cancelled_by: 'system' as const, refund_reason: 'facility_unavailable' as const };
  api(reply(200, successBody(full)));
  await renderScreen(<ReservationDetailScreen id={full.id} />, { language: 'es-DO' });
  expect(await screen.findByText('Cancelada')).toBeTruthy();
  expect(screen.queryByText(/Cancelada por/)).toBeNull();
});
