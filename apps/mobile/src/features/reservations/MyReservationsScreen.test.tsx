import { errorBody, listBody, reservationConfirmedFixture } from '@mypark/contracts/fixtures';
import { fireEvent, screen } from '@testing-library/react-native';

import { http } from '@/services/runtime';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { MyReservationsScreen } from './MyReservationsScreen';

const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));

const request = jest.mocked(http.request);

beforeEach(() => {
  mockRouter.push.mockReset();
  request.mockReset();
});

test('loading shows a skeleton', async () => {
  request.mockReturnValue(new Promise(() => undefined));
  await renderScreen(<MyReservationsScreen />);
  expect(screen.getByLabelText('Loading your reservations')).toBeTruthy();
});

test('Mis reservas with no active reservation offers Reservar', async () => {
  request.mockResolvedValue(reply(200, listBody([], 5)));
  await renderScreen(<MyReservationsScreen />, { language: 'es-DO' });

  expect(await screen.findByText('Reserva tu espacio')).toBeTruthy();
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', path: '/v1/reservations', auth: true }));
  await fireEvent.press(screen.getByRole('button', { name: 'Reservar' }));
  expect(mockRouter.push).toHaveBeenCalledWith('/home/reserve');
});

test('an error offers a retry that asks again', async () => {
  request.mockResolvedValueOnce(reply(500, errorBody('internal')));
  await renderScreen(<MyReservationsScreen />);

  expect(await screen.findByText('We could not load your reservations')).toBeTruthy();
  request.mockResolvedValueOnce(reply(200, listBody([reservationConfirmedFixture], 5)));
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(request).toHaveBeenCalledTimes(2);
});
