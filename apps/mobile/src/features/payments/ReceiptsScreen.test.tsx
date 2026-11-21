import {
  errorBody,
  listBody,
  receiptCashParkingFixture,
  receiptFailedFixture,
  receiptFixture,
  receiptRefundedFixture,
} from '@mypark/contracts/fixtures';
import { act, fireEvent, screen } from '@testing-library/react-native';

import { connectivity } from '@/services/connectivity';
import type { HttpRequest } from '@/services/httpClient';
import { http } from '@/services/runtime';
import { renderScreen } from '@/testing/render';
import { reply } from '@/testing/response';

import { ReceiptsScreen } from './ReceiptsScreen';

jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));

const request = jest.mocked(http.request);
const page = (items: unknown[], next: string | null = null) => ({ ...listBody(items, 20), meta: { request_id: 'r', page: { limit: 20, next_cursor: next } } });

beforeEach(() => {
  request.mockReset();
  connectivity.reportSuccess();
});

test('lists receipts with method, status, receipt number and refund', async () => {
  request.mockResolvedValue(reply(200, page([receiptFixture, receiptCashParkingFixture, { ...receiptRefundedFixture, id: 'refunded-1', receipt_no: 'MP-00000111' }])));
  await renderScreen(<ReceiptsScreen />);

  expect(await screen.findByText(/Visa ···· 4242 · MP-00000123/)).toBeTruthy();
  expect(screen.getByText(/Visa ···· 4242 · MP-00000111/)).toBeTruthy();
  expect(screen.getAllByText('RD$150.00')).toHaveLength(2);
  expect(screen.getByText('RD$75.00')).toBeTruthy();
  expect(screen.getByText(/· Cash/)).toBeTruthy();
  expect(screen.getAllByText('Paid')).toHaveLength(2);
  expect(screen.getByText('Refunded')).toBeTruthy();
  // The refund line carries the date through the shared key.
  expect(screen.getByText(/^Refund completed on /)).toBeTruthy();
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ method: 'GET', path: '/v1/payments', auth: true, query: { limit: '20' } }));
});

test('a failed attempt has no receipt number', async () => {
  request.mockResolvedValue(reply(200, page([receiptFailedFixture])));
  await renderScreen(<ReceiptsScreen />);

  expect(await screen.findByText('Failed')).toBeTruthy();
  expect(screen.queryByText(/MP-/)).toBeNull();
});

test('empty and error states', async () => {
  request.mockResolvedValueOnce(reply(200, page([])));
  await renderScreen(<ReceiptsScreen />);
  expect(await screen.findByText('You have no payments yet')).toBeTruthy();
});

test('an error offers retry, which loads the list', async () => {
  request.mockResolvedValueOnce(reply(500, errorBody('server.internal')));
  await renderScreen(<ReceiptsScreen />);
  expect(await screen.findByText('We could not load your payments')).toBeTruthy();

  request.mockResolvedValueOnce(reply(200, page([receiptFixture])));
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText(/Visa ···· 4242/)).toBeTruthy();
});

test('Cargar más fetches the next cursor and drops a repeated row', async () => {
  request.mockImplementation(async (req: HttpRequest) => {
    if (req.query?.cursor === 'c2') return reply(200, page([receiptFixture, { ...receiptCashParkingFixture, id: 'later-1' }]));
    return reply(200, page([receiptFixture], 'c2'));
  });
  await renderScreen(<ReceiptsScreen />);
  await screen.findByText(/Visa ···· 4242/);
  // The first request leaves the cursor out.
  expect(request.mock.calls[0][0].query).toEqual({ limit: '20' });

  await fireEvent.press(screen.getByRole('button', { name: 'Load more' }));
  expect(await screen.findByText(/· Cash/)).toBeTruthy();
  expect(screen.getAllByText(/Visa ···· 4242/)).toHaveLength(1);
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ query: { limit: '20', cursor: 'c2' } }));
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
});

test('offline shows the note and requests nothing', async () => {
  await act(async () => connectivity.reportFailure());
  await renderScreen(<ReceiptsScreen />);
  expect(await screen.findByText('Your payments need a connection. They come back when you are online.')).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});
