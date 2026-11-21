import {
  listBody,
  payDeclinedErrorFixture,
  payPendingFixture,
  reservationConfirmedFixture,
  reservationPendingFixture,
  successBody,
} from '@mypark/contracts/fixtures';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { listReservations, payReservation } from './api';

const card = { card_number: '4242424242424242', exp_month: 12, exp_year: 2030, cvc: '123' };
const KEY = 'key-12345678';

afterEach(() => vi.unstubAllGlobals());

describe('listReservations', () => {
  test('always sends scope and limit', async () => {
    const fetchMock = stubFetch(jsonResponse(200, listBody([reservationPendingFixture], 5)));

    const result = await listReservations('active');

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/v1/reservations?scope=active&limit=5');
    expect(result.items).toHaveLength(1);
  });

  test('past uses limit 20 and carries the cursor', async () => {
    const fetchMock = stubFetch(jsonResponse(200, listBody([reservationPendingFixture], 20)));

    await listReservations('past', { cursor: 'abc' });

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/v1/reservations?scope=past&limit=20&cursor=abc');
  });
});

describe('payReservation', () => {
  test('reads 200, 202 with Retry-After and Idempotent-Replayed', async () => {
    stubFetch(
      jsonResponse(200, successBody(reservationConfirmedFixture), { 'Idempotent-Replayed': 'true' }),
      jsonResponse(202, successBody(payPendingFixture), { 'Retry-After': '2' }),
      jsonResponse(200, successBody(reservationConfirmedFixture)),
    );

    await expect(payReservation('r1', card, KEY)).resolves.toMatchObject({ kind: 'confirmed', replayed: true });
    await expect(payReservation('r1', card, KEY)).resolves.toMatchObject({
      kind: 'pending',
      retryAfter: '2',
      replayed: false,
      reservation: { id: payPendingFixture.reservation.id },
    });
    await expect(payReservation('r1', card, KEY)).resolves.toMatchObject({ kind: 'confirmed', replayed: false });
  });

  test('turns a 402 into payment.declined with details', async () => {
    stubFetch(jsonResponse(402, payDeclinedErrorFixture));

    await expect(payReservation('r1', card, KEY)).rejects.toMatchObject({
      code: 'payment.declined',
      details: { failure_code: 'card_declined' },
    });
  });

  test('sends the key as a header and never puts the card in the URL', async () => {
    const fetchMock = stubFetch(jsonResponse(200, successBody(reservationConfirmedFixture)));

    await payReservation('r1', card, KEY);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/reservations/r1/pay');
    expect(String(url)).not.toMatch(/4242/);
    expect(new Headers(init!.headers).get('idempotency-key')).toBe(KEY);
    expect(sentBody(fetchMock)).toEqual(card);
  });
});
