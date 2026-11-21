import {
  errorBody,
  receiptCashParkingFixture,
  receiptFailedFixture,
  receiptFixture,
  receiptRefundedFixture,
} from '@mypark/contracts/fixtures';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { ReceiptList } from './ReceiptList';

const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 20, next_cursor: nextCursor } } });
const rowOf = (text: string | RegExp) => screen.getByText(text).closest('tr')!;

afterEach(() => vi.unstubAllGlobals());

describe('ReceiptList', () => {
  test('refund pending and failed lines render their labels', async () => {
    const refund = receiptRefundedFixture.refund;
    stubFetch(
      page([
        { ...receiptRefundedFixture, id: 'p', receipt_no: 'MP-00000201', refund: { ...refund, status: 'pending', succeeded_at: null } },
        { ...receiptRefundedFixture, id: 'f', receipt_no: 'MP-00000202', refund: { ...refund, status: 'failed', succeeded_at: null } },
      ]),
    );
    renderWithProviders(<ReceiptList />);
    expect(await screen.findByText('Reembolso en proceso')).toBeInTheDocument();
    expect(screen.getByText('Reembolso con problema; lo estamos revisando')).toBeInTheDocument();
  });

  test('a method none receipt shows Sin pago, RD$0.00 and a dash', async () => {
    stubFetch(page([{ ...receiptFixture, id: 'n', method: 'none', amount_cents: 0, receipt_no: null, card_brand: null, card_last4: null }]));
    renderWithProviders(<ReceiptList />);
    const row = within((await screen.findByText('Sin pago')).closest('tr')!);
    expect(row.getByText(/RD\$\s?0\.00/)).toBeInTheDocument();
    expect(row.getByText('—')).toBeInTheDocument();
  });

  test('lists receipts with method, status, receipt number and refund', async () => {
    const mock = stubFetch(page([receiptFixture, receiptCashParkingFixture, { ...receiptRefundedFixture, id: 'refunded-1', receipt_no: 'MP-00000125' }]));
    renderWithProviders(<ReceiptList />);

    const paid = within(await screen.findByText('MP-00000123').then((el) => el.closest('tr')!));
    expect(paid.getByText('Tarifa de reserva')).toBeInTheDocument();
    expect(paid.getByText(/RD\$\s?150\.00/)).toBeInTheDocument();
    expect(paid.getByText('Visa ···· 4242')).toBeInTheDocument();
    expect(paid.getByText('Pagado')).toBeInTheDocument();
    expect(paid.getByText(/9:02/)).toBeInTheDocument();

    const cash = within(rowOf('MP-00000124'));
    expect(cash.getByText('Tarifa de parqueo')).toBeInTheDocument();
    expect(cash.getByText('Efectivo')).toBeInTheDocument();
    expect(cash.getByText(/RD\$\s?75\.00/)).toBeInTheDocument();

    const refunded = within(rowOf('MP-00000125'));
    expect(refunded.getByText('Reembolsado')).toBeInTheDocument(); // the pill
    expect(refunded.getByText('Reembolso completado el 30 nov')).toBeInTheDocument();

    expect(String(mock.mock.calls[0]![0])).toContain('limit=20');
    expect(String(mock.mock.calls[0]![0])).not.toContain('cursor');
  });

  test('a failed attempt has no receipt number', async () => {
    stubFetch(page([receiptFailedFixture]));
    renderWithProviders(<ReceiptList />);
    const row = within((await screen.findByText('Rechazado')).closest('tr')!);
    expect(row.getByText('—')).toBeInTheDocument();
    expect(row.queryByText(/MP-/)).toBeNull();
  });

  test('empty shows Aún no tienes pagos; error shows retry', async () => {
    stubFetch(page([]));
    const first = renderWithProviders(<ReceiptList />);
    expect(await screen.findByText('Aún no tienes pagos')).toBeInTheDocument();
    first.unmount();

    const mock = stubFetch(jsonResponse(429, errorBody('rate_limit.exceeded')), page([receiptFixture]));
    renderWithProviders(<ReceiptList />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('MP-00000123')).toBeInTheDocument();
    expect(mock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  test('Cargar más fetches the next cursor, omits an empty one and keeps the first row of a duplicate', async () => {
    const mock = stubFetch(
      page([receiptFixture], 'cur-2'),
      page([{ ...receiptFixture, amount_cents: 99900 }, receiptCashParkingFixture]),
    );
    renderWithProviders(<ReceiptList />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cargar más' }));
    expect(await screen.findByText('MP-00000124')).toBeInTheDocument();
    expect(String(mock.mock.calls[1]![0])).toContain('cursor=cur-2');
    expect(screen.getAllByText('MP-00000123')).toHaveLength(1);
    expect(screen.getByText(/RD\$\s?150\.00/)).toBeInTheDocument();
    expect(screen.queryByText(/999\.00/)).toBeNull();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cargar más' })).toBeNull());
  });
});
