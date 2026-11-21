import {
  payPendingFixture,
  reservationConfirmedFixture,
  reservationQrFixture,
} from '@mypark/contracts/fixtures';

import { reply } from '@/testing/response';

import { PAY_TIMEOUT_MS, getReservation, getReservationQr, listReservations, payReservation } from './api';
import { listPayments } from '../payments/api';

const mockRequest = jest.fn();
jest.mock('@/services/runtime', () => ({ http: { request: (...args: unknown[]) => mockRequest(...args) } }));


const env = (data: unknown) => ({ data, meta: { request_id: 'r' } });
const listEnv = (data: unknown[]) => ({ data, meta: { request_id: 'r', page: { limit: 5, next_cursor: null } } });

beforeEach(() => mockRequest.mockReset());

test('payReservation uses a 15 s timeout and the key header', async () => {
  mockRequest.mockResolvedValue(reply(200, env(reservationConfirmedFixture)));
  await payReservation('res-1', { card_number: '4242' } as never, 'abcdefgh12345678');
  expect(PAY_TIMEOUT_MS).toBe(15_000);
  expect(mockRequest).toHaveBeenCalledWith(
    expect.objectContaining({
      method: 'POST',
      path: '/v1/reservations/res-1/pay',
      auth: true,
      timeoutMs: 15_000,
      headers: { 'Idempotency-Key': 'abcdefgh12345678' },
    }),
  );
});

test('payReservation maps 200, 202 with Retry-After, and 402', async () => {
  mockRequest.mockResolvedValueOnce(reply(200, env(reservationConfirmedFixture), null, true));
  await expect(payReservation('r', {} as never, 'abcdefgh12345678')).resolves.toEqual({
    kind: 'confirmed',
    reservation: reservationConfirmedFixture,
    replayed: true,
  });

  mockRequest.mockResolvedValueOnce(reply(202, env(payPendingFixture), '2'));
  await expect(payReservation('r', {} as never, 'abcdefgh12345678')).resolves.toMatchObject({
    kind: 'pending',
    retryAfter: '2',
    replayed: false,
  });

  mockRequest.mockResolvedValueOnce(
    reply(402, { error: { code: 'payment.declined', message: 'x', details: {} }, meta: { request_id: 'r' } }),
  );
  await expect(payReservation('r', {} as never, 'abcdefgh12345678')).rejects.toMatchObject({
    code: 'payment.declined',
    status: 402,
  });
});

test('listReservations always sends scope and omits an empty cursor', async () => {
  mockRequest.mockResolvedValue(reply(200, listEnv([reservationConfirmedFixture])));
  await listReservations('active');
  expect(mockRequest.mock.calls[0][0]).toMatchObject({ path: '/v1/reservations', query: { scope: 'active', limit: '5' } });
  await listReservations('past', { cursor: '' });
  expect(mockRequest.mock.calls[1][0].query).toEqual({ scope: 'past', limit: '20' });
  await listReservations('past', { cursor: 'c1', limit: 7 });
  expect(mockRequest.mock.calls[2][0].query).toEqual({ scope: 'past', limit: '7', cursor: 'c1' });
});

test('getReservation, getReservationQr and listPayments hit the right paths', async () => {
  mockRequest.mockResolvedValueOnce(reply(200, env(reservationConfirmedFixture)));
  await getReservation('a/b');
  expect(mockRequest.mock.calls[0][0]).toMatchObject({ path: '/v1/reservations/a%2Fb', auth: true });
  mockRequest.mockResolvedValueOnce(reply(200, env(reservationQrFixture)));
  await getReservationQr('r1');
  expect(mockRequest.mock.calls[1][0].path).toBe('/v1/reservations/r1/qr');
  mockRequest.mockResolvedValueOnce(reply(200, listEnv([])));
  await listPayments({ cursor: null });
  expect(mockRequest.mock.calls[2][0]).toMatchObject({ path: '/v1/payments', query: { limit: '20' } });
});
