import {
  adminRefundResultFixture,
  alertAlreadyResolvedErrorFixture,
  alertDetailDriftFixture,
  alertDetailDuplicateChargeFixture,
  alertDetailFinalizeFailedFixture,
  alertDetailOverrunFixture,
  alertResolvedFixture,
  errorBody,
  successBody,
} from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { adminKeys } from '../keys';
import { AlertDetailView } from './AlertDetail';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const detail = (value: unknown) => jsonResponse(200, successBody(value));
const ID = alertDetailDuplicateChargeFixture.id;

function fillAndConfirm(text: string, confirm: string) {
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: text } });
  fireEvent.click(within(dialog).getByRole('button', { name: confirm }));
}

describe('AlertDetailView', () => {
  test('shows labelled fields with reservation and stay links, since in lot time, and unknown keys raw', async () => {
    const alert = {
      ...alertDetailOverrunFixture,
      details: {
        reservation_id: alertDetailDuplicateChargeFixture.reservation_id!,
        stay_id: alertDetailOverrunFixture.stay_id!,
        since: '2026-11-27T12:00:00Z',
        brand_new_key: 'raw value',
      },
    };
    stubFetch(detail(alert));
    renderWithProviders(<AlertDetailView id={alert.id} />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Estadía que excedió el tiempo' })).toBeInTheDocument();
    expect(screen.getByText('Reserva').tagName).toBe('DT');
    expect(screen.getByRole('link', { name: alert.details.reservation_id })).toHaveAttribute('href', `/es-DO/admin/reservations/${alert.details.reservation_id}`);
    expect(screen.getByRole('link', { name: alert.details.stay_id })).toHaveAttribute('href', `/es-DO/admin/stays/${alert.details.stay_id}`);
    expect(screen.getByText('Desde').nextElementSibling).toHaveTextContent(/8:00/);
    expect(screen.getByText('brand_new_key').nextElementSibling).toHaveTextContent('raw value');
  });

  test('resolve sends {note}, shows the resolved state and labels the dialog field Nota', async () => {
    const fetchMock = stubFetch(detail(alertDetailDriftFixture), detail(alertResolvedFixture));
    renderWithProviders(<AlertDetailView id={alertDetailDriftFixture.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Resolver' }));
    const dialog = screen.getByRole('dialog', { name: 'Resolver alerta' });
    expect(within(dialog).getByLabelText('Nota')).toBeInTheDocument();
    expect(within(dialog).getByText('La alerta pasará a resueltas con tu nota.')).toBeInTheDocument();
    fillAndConfirm('  Sensor recalibrated  ', 'Resolver');

    expect(await screen.findByText('Alerta resuelta')).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(String(url)).toBe(`/api/admin/v1/reconciliation/${alertDetailDriftFixture.id}/resolve`);
    expect((init as RequestInit).method).toBe('POST');
    expect(sentBody(fetchMock, 1)).toEqual({ note: 'Sensor recalibrated' });
    expect(await screen.findByText(/Resuelta por admin@mypark\.example/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolver' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  test('resolve 409 already_resolved shows the error inline and refetches the alert', async () => {
    const fetchMock = stubFetch(
      detail(alertDetailDriftFixture),
      jsonResponse(409, alertAlreadyResolvedErrorFixture),
      detail({ ...alertResolvedFixture, id: alertDetailDriftFixture.id }),
    );
    renderWithProviders(<AlertDetailView id={alertDetailDriftFixture.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Resolver' }));
    fillAndConfirm('Sensor recalibrated', 'Resolver');

    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText('Otra persona ya resolvió esta alerta.')).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(await screen.findByText(/Resuelta por admin@mypark\.example/)).toBeInTheDocument();
    // The error stays readable after the refetch took the buttons away.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  test('a 429 on resolve shows the wait from the Retry-After header', async () => {
    stubFetch(
      detail(alertDetailDriftFixture),
      jsonResponse(429, errorBody('rate_limit.exceeded'), { 'Retry-After': '30' }),
    );
    renderWithProviders(<AlertDetailView id={alertDetailDriftFixture.id} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Resolver' }));
    fillAndConfirm('Sensor recalibrated', 'Resolver');

    expect(await screen.findByText(/en 30 s/)).toBeInTheDocument();
  });

  test('an eligible duplicate charge offers Reembolsar RD$150.00 and sends {reason, alert_id}', async () => {
    const fetchMock = stubFetch(detail(alertDetailDuplicateChargeFixture), jsonResponse(200, successBody(adminRefundResultFixture)));
    renderWithProviders(<AlertDetailView id={ID} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reembolsar RD$150.00' }));
    expect(
      within(screen.getByRole('dialog')).getByText('Se reembolsarán RD$150.00 a la tarjeta del pago. Las alertas abiertas de este pago se resolverán.'),
    ).toBeInTheDocument();
    fillAndConfirm('Duplicate charge', 'Reembolsar');

    expect(await screen.findByText('Reembolso en curso')).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[1]![0])).toBe(`/api/admin/v1/payments/${alertDetailDuplicateChargeFixture.payment_id}/refund`);
    expect(sentBody(fetchMock, 1)).toEqual({ reason: 'Duplicate charge', alert_id: ID });
  });

  test('a max_attempts refund says in plain words that the gateway may refuse a second refund', async () => {
    const alert = { ...alertDetailDuplicateChargeFixture, reason: 'max_attempts', details: { reason: 'max_attempts' } };
    stubFetch(detail(alert));
    renderWithProviders(<AlertDetailView id={ID} />);

    expect(await screen.findByText('Si el reembolso falla de nuevo, revisa la pasarela antes de reintentar.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reembolsar RD$150.00' }));
    expect(within(screen.getByRole('dialog')).getByText(/solo devuelve un cobro una vez/)).toBeInTheDocument();
  });

  test('another admin resolving the only alert first: 409 not_refundable no_open_alert shows its own refusal, not already_resolved', async () => {
    const fetchMock = stubFetch(
      detail(alertDetailDuplicateChargeFixture),
      jsonResponse(409, { error: { code: 'payment.not_refundable', message: 'x', details: { reason: 'no_open_alert' } }, meta: { request_id: 'r' } }),
      detail({ ...alertResolvedFixture, id: ID, refund: { ...alertDetailDuplicateChargeFixture.refund, eligible: false, reason: 'no_open_alert' } }),
    );
    renderWithProviders(<AlertDetailView id={ID} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reembolsar RD$150.00' }));
    fillAndConfirm('Duplicate charge', 'Reembolsar');

    const refusal = await screen.findByText('Ninguna alerta abierta de este pago se puede saldar con un reembolso. Puede que ya se haya resuelto.');
    expect(refusal).toBeInTheDocument();
    expect(screen.queryByText('Otra persona ya resolvió esta alerta.')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(await screen.findByText(/Resuelta por/)).toBeInTheDocument();
    expect(screen.getByText('Ninguna alerta abierta de este pago se puede saldar con un reembolso. Puede que ya se haya resuelto.')).toBeInTheDocument();
  });

  test('a refund invalidates the reservation detail of the alert (N12)', async () => {
    const spy = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    stubFetch(detail(alertDetailDuplicateChargeFixture), jsonResponse(200, successBody(adminRefundResultFixture)));
    renderWithProviders(<AlertDetailView id={ID} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reembolsar RD$150.00' }));
    fillAndConfirm('Duplicate charge', 'Reembolsar');

    await screen.findByText('Reembolso en curso');
    const keys = spy.mock.calls.map((call) => JSON.stringify((call[0] as { queryKey: unknown }).queryKey));
    expect(keys).toContain(JSON.stringify(adminKeys.reservation(alertDetailDuplicateChargeFixture.reservation_id!)));
  });

  test('a finalize_failed alert shows the already_returned text and no refund button', async () => {
    stubFetch(detail(alertDetailFinalizeFailedFixture));
    renderWithProviders(<AlertDetailView id={alertDetailFinalizeFailedFixture.id} />);

    expect(await screen.findByText('La pasarela ya devolvió este cobro. Revisa y resuelve la alerta con una nota.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reembolsar/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolver' })).toBeInTheDocument();
  });

  test('a stay_overrun alert warns and links to the stay; an apply_failed alert shows the hint', async () => {
    stubFetch(detail(alertDetailOverrunFixture));
    const first = renderWithProviders(<AlertDetailView id={alertDetailOverrunFixture.id} />);
    expect(await screen.findByText(/Cierra la estadía primero o la alerta volverá a abrirse/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver la estadía' })).toHaveAttribute('href', `/es-DO/admin/stays/${alertDetailOverrunFixture.stay_id}`);
    first.unmount();

    stubFetch(detail({ ...alertDetailDuplicateChargeFixture, reason: 'apply_failed', refund: null }));
    renderWithProviders(<AlertDetailView id={ID} />);
    expect(await screen.findByText('Revisa la reserva: si está confirmada, el cobro ya se aplicó.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reembolsar/ })).not.toBeInTheDocument();
  });

  test('a resolved alert shows the resolver, the note and no actions', async () => {
    stubFetch(detail(alertResolvedFixture));
    renderWithProviders(<AlertDetailView id={alertResolvedFixture.id} />);

    expect(await screen.findByText(/Resuelta por admin@mypark\.example/)).toBeInTheDocument();
    expect(screen.getByText('Sensor 14 recalibrated on site.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolver' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reembolsar/ })).not.toBeInTheDocument();
  });

  test.each([
    ['space_assigned', 'Se le asignó un espacio.'],
    ['reservation_closed', 'La reserva se cerró sin espacio.'],
  ])('a system resolution note %s reads as a label', async (note, label) => {
    stubFetch(detail({ ...alertResolvedFixture, resolved_by: null, automatic: true, resolution_note: note }));
    renderWithProviders(<AlertDetailView id={alertResolvedFixture.id} />);
    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  test('a typed note that names an Object.prototype member shows raw', async () => {
    stubFetch(detail({ ...alertResolvedFixture, resolution_note: 'constructor' }));
    renderWithProviders(<AlertDetailView id={alertResolvedFixture.id} />);
    expect(await screen.findByText('constructor')).toBeInTheDocument();
  });

  test('a load failure shows the translated error and a retry', async () => {
    stubFetch(jsonResponse(404, errorBody('alert.not_found')));
    renderWithProviders(<AlertDetailView id={ID} />);

    expect(await screen.findByText('No encontramos esa alerta.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });
});
