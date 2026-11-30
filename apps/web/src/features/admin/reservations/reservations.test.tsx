import type { AdminReservationDetail } from '@mypark/contracts';
import {
  adminReservationDetailFixture,
  adminReservationFixture,
  arrivalExceptionFixture,
  errorBody,
  reopenableReservationDetailFixture,
  successBody,
} from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { router, usePathname } from '@/testing/navigation';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { adminKeys } from '../keys';
import { AdminCancel } from './AdminCancel';
import { ReservationDetail } from './ReservationDetail';
import { ReservationsList } from './ReservationsList';

let search = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 50, next_cursor: nextCursor } } });

const row = (n: number) => ({
  ...adminReservationFixture,
  id: `0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a${String(n).padStart(2, '0')}`,
  plate_display: `A00000${n}`,
});

// The fixture books 2026-12-01 15:00Z. Before it a cancel preselects the refund, from it on nothing.
const BEFORE = new Date('2026-12-01T12:00:00Z');
const AFTER = new Date('2026-12-01T16:00:00Z');

const confirmed: AdminReservationDetail = {
  ...adminReservationDetailFixture,
  status: 'confirmed',
  cancelled_by: null,
  refund_reason: null,
  refunds: [],
};

beforeEach(() => {
  search = '';
  window.localStorage.clear();
  usePathname.mockReturnValue('/admin/reservations');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ReservationsList', () => {
  test('filters come from the URL, go to the request, and Siguiente shows the next page', async () => {
    search = 'status=confirmed&plate=A-123&cursor=old';
    const fetchMock = stubFetch(page([row(1)], 'next-1'), page([row(2)]));
    renderWithProviders(<ReservationsList />);

    expect(await screen.findByText('0191a2b3')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/reservations?status=confirmed&plate=A-123&limit=25');
    expect(screen.getByLabelText('Placa')).toHaveValue('A-123');
    expect(screen.getByText('A000001')).toBeInTheDocument();
    expect(screen.getByText('maria.perez@example.com')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: '0191a2b3' })[0]).toHaveAttribute(
      'href',
      `/es-DO/admin/reservations/${row(1).id}`,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));

    expect(await screen.findByText('A000002')).toBeInTheDocument();
    expect(screen.queryByText('A000001')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/admin/v1/reservations?status=confirmed&plate=A-123&cursor=next-1&limit=25');
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    expect(await screen.findByText('A000001')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('page size 10 is sent as limit=10 and remembered on remount', async () => {
    const fetchMock = stubFetch(page([row(1)]), page([row(1)]), page([row(1)]));
    const first = renderWithProviders(<ReservationsList />);
    await screen.findByText('A000001');

    fireEvent.change(screen.getByLabelText('Filas por página'), { target: { value: '10' } });

    await waitFor(() => expect(fetchMock.mock.calls.at(-1)![0]).toBe('/api/admin/v1/reservations?limit=10'));
    first.unmount();

    renderWithProviders(<ReservationsList />);
    await screen.findByText('A000001');
    expect(fetchMock.mock.calls.at(-1)![0]).toBe('/api/admin/v1/reservations?limit=10');
    expect(screen.getByLabelText('Filas por página')).toHaveValue('10');
  });

  test('typing a code writes it to the URL, and an empty q is no filter', async () => {
    const fetchMock = stubFetch(page([row(1)]));
    renderWithProviders(<ReservationsList />);
    await screen.findByText('A000001');

    const input = screen.getByLabelText('Código o correo');
    fireEvent.change(input, { target: { value: 'cafe' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(router.replace).toHaveBeenLastCalledWith('/admin/reservations?q=cafe');
    await waitFor(() => expect(fetchMock.mock.calls.at(-1)![0]).toBe('/api/admin/v1/reservations?q=cafe&limit=25'));

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    // Clearing the box drops the parameter from the URL: no empty q reaches the API.
    expect(router.replace).toHaveBeenLastCalledWith('/admin/reservations');
    expect(fetchMock.mock.calls.every(([url]) => !/[?&]q=(&|$)/.test(String(url)))).toBe(true);
  });

  test('empty state', async () => {
    stubFetch(page([]));
    renderWithProviders(<ReservationsList />);
    expect(screen.getByRole('status', { name: 'Cargando reservas…' })).toBeInTheDocument();
    expect(await screen.findByText('No hay reservas con estos filtros.')).toBeInTheDocument();
  });

  test('error state with retry', async () => {
    stubFetch(jsonResponse(422, errorBody('validation.failed')), page([row(1)]));
    renderWithProviders(<ReservationsList />);
    expect(await screen.findByText('No se pudieron cargar las reservas.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('A000001')).toBeInTheDocument();
  });
});

describe('ReservationDetail', () => {
  test('timeline in order, payments and refunds with their status', async () => {
    stubFetch(jsonResponse(200, successBody(adminReservationDetailFixture)));
    renderWithProviders(<ReservationDetail id={adminReservationDetailFixture.id} />);

    expect(await screen.findByRole('heading', { level: 1, name: /Reserva 0191a2b3/ })).toBeInTheDocument();
    const events = within(screen.getByRole('region', { name: 'Historial' })).getAllByRole('listitem');
    expect(events.map((li) => li.textContent)).toEqual([
      expect.stringContaining('Reserva creada'),
      expect.stringContaining('Intento de pago'),
      expect.stringContaining('Pago aprobado'),
      expect.stringContaining('Reserva confirmada'),
      expect.stringContaining('Reserva cancelada'),
      expect.stringContaining('Reembolso en cola'),
    ]);
    const refunds = within(screen.getByRole('region', { name: 'Reembolsos' })).getByRole('listitem');
    expect(refunds).toHaveTextContent('RD$150.00');
    expect(refunds).toHaveTextContent('En proceso');
    expect(refunds).toHaveTextContent('Decisión del administrador');
    expect(within(screen.getByRole('region', { name: 'Pagos' })).getByText(/MP-00000123/)).toBeInTheDocument();
    // A cancelled reservation cannot be cancelled again.
    expect(screen.queryByRole('button', { name: 'Cancelar reserva' })).not.toBeInTheDocument();
  });

  test('detail shows the assigned space and the history oldest first', async () => {
    const detail: AdminReservationDetail = {
      ...adminReservationDetailFixture,
      accessible: true,
      space_history: [
        { at: '2026-11-30T14:00:00Z', from: 'E117', to: 'E121', reason: 'occupied' },
        { at: '2026-11-30T15:00:00Z', from: 'E121', to: 'E130', reason: 'kind_changed' },
      ],
    };
    stubFetch(jsonResponse(200, successBody(detail)));
    renderWithProviders(<ReservationDetail id={detail.id} />);

    await screen.findByRole('heading', { level: 1, name: /Reserva 0191a2b3/ });
    expect(screen.getByText('Espacio asignado').nextElementSibling).toHaveTextContent('E121 · Nivel 2 · Bloque B');
    expect(screen.getByText('Accesible solicitado')).toBeInTheDocument();
    const region = screen.getByRole('region', { name: 'Cambios de espacio' });
    const rows = within(region).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('E117 → E121');
    expect(rows[0]).toHaveTextContent('Ocupado por otro vehículo');
    expect(rows[1]).toHaveTextContent('E121 → E130');
    expect(rows[1]).toHaveTextContent('Cambió el tipo del espacio');
    expect(within(region).getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Hora', 'Cambio', 'Motivo']);
    expect(within(region).getByRole('table', { name: 'Cambios de espacio' })).toBeInTheDocument();
    expect(rows[0]!.querySelector('time')).toHaveAttribute('datetime', '2026-11-30T14:00:00Z');
  });

  test('detail shows Sin espacio for a waiting reservation and Sin cambios for an empty history', async () => {
    const detail: AdminReservationDetail = { ...confirmed, space: null, accessible: false, space_history: [] };
    stubFetch(jsonResponse(200, successBody(detail)));
    renderWithProviders(<ReservationDetail id={detail.id} />);

    await screen.findByRole('heading', { level: 1, name: /Reserva 0191a2b3/ });
    expect(screen.getByText('Espacio asignado').nextElementSibling).toHaveTextContent('Sin espacio');
    expect(screen.queryByText('Accesible solicitado')).not.toBeInTheDocument();
    const region = screen.getByRole('region', { name: 'Cambios de espacio' });
    expect(within(region).getByText('Sin cambios')).toBeInTheDocument();
    expect(within(region).queryByRole('table')).not.toBeInTheDocument();
  });

  test('a history entry without a space reads a dash', async () => {
    const detail: AdminReservationDetail = {
      ...confirmed,
      space: null,
      space_history: [{ at: '2026-11-30T14:00:00Z', from: 'E117', to: null, reason: 'retired' }],
    };
    stubFetch(jsonResponse(200, successBody(detail)));
    renderWithProviders(<ReservationDetail id={detail.id} />);
    await screen.findByRole('heading', { level: 1, name: /Reserva 0191a2b3/ });
    expect(screen.getByRole('row', { name: /E117 → sin espacio/ })).toHaveTextContent('Espacio retirado');
  });

  test('a missing reservation shows the translated error', async () => {
    stubFetch(jsonResponse(404, errorBody('reservation.not_found')));
    renderWithProviders(<ReservationDetail id="nope" />);
    expect(await screen.findByText('No encontramos esa reserva.')).toBeInTheDocument();
  });
});

describe('AdminCancel', () => {
  function open(reservation: AdminReservationDetail, now: Date) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    renderWithProviders(<AdminCancel reservation={reservation} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar reserva' }));
    return { invalidate };
  }

  test('before arrival it preselects the refund and names the amount', () => {
    open(confirmed, BEFORE);
    expect(screen.getByRole('radio', { name: 'Con reembolso' })).toBeChecked();
    expect(screen.getByText('Se reembolsarán RD$150.00')).toBeInTheDocument();
    expect(screen.queryByText('Esto se registra como excepción del administrador')).not.toBeInTheDocument();
  });

  test('at or after arrival it preselects no refund; switching shows the exception note', () => {
    open(confirmed, AFTER);
    expect(screen.getByRole('radio', { name: 'Sin reembolso' })).toBeChecked();
    expect(screen.getByText('No se reembolsará')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Con reembolso' }));

    expect(screen.getByText('Se reembolsarán RD$150.00')).toBeInTheDocument();
    expect(screen.getByText('Esto se registra como excepción del administrador')).toBeInTheDocument();
  });

  test('sends the reason and the choice, then invalidates reservation, reservations and dashboard', async () => {
    const fetchMock = stubFetch(jsonResponse(200, successBody(adminReservationDetailFixture)));
    const { invalidate } = open(confirmed, BEFORE);
    fireEvent.click(screen.getByRole('radio', { name: 'Sin reembolso' }));
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: '  Barrera averiada ' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar reserva' }));

    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(3));
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/admin/v1/reservations/${confirmed.id}/cancel`);
    expect(sentBody(fetchMock)).toEqual({ reason: 'Barrera averiada', refund: 'none' });
    const keys = invalidate.mock.calls.map(([filter]) => filter?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([adminKeys.reservation(confirmed.id), adminKeys.reservationsAll, adminKeys.dashboard]),
    );
  });

  test('pending_payment shows no refund choice', () => {
    open({ ...confirmed, status: 'pending_payment' }, BEFORE);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getByText('La reserva aún no está pagada: no hay nada que reembolsar.')).toBeInTheDocument();
  });

  test('a completed reservation has no cancel button', () => {
    renderWithProviders(<AdminCancel reservation={{ ...confirmed, status: 'completed' }} />);
    expect(screen.queryByRole('button', { name: 'Cancelar reserva' })).not.toBeInTheDocument();
  });

  test('409 payment.in_progress is shown in the dialog', async () => {
    stubFetch(jsonResponse(409, errorBody('payment.in_progress')));
    open(confirmed, BEFORE);
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Barrera averiada' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar reserva' }));

    expect(await within(screen.getByRole('dialog')).findByText('Hay un pago en proceso; espera a que termine.')).toBeInTheDocument();
  });
});

describe('ArrivalExceptionAction', () => {
  const reopenable: AdminReservationDetail = reopenableReservationDetailFixture;
  const reopened: AdminReservationDetail = {
    ...reopenable,
    status: 'confirmed',
    reopenable_until: null,
    arrival_exception: arrivalExceptionFixture,
  };
  const openDialog = async () => {
    renderWithProviders(<ReservationDetail id={reopenable.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar excepción de llegada' }));
    return within(screen.getByRole('dialog'));
  };
  const submit = (dialog: ReturnType<typeof within>, reason = '  Fila en la entrada ') => {
    fireEvent.change(dialog.getByLabelText('Motivo'), { target: { value: reason } });
    fireEvent.click(dialog.getByRole('button', { name: 'Registrar excepción de llegada' }));
  };

  test('the action shows when reopenable_until is set and posts reason and reopen_minutes', async () => {
    const fetchMock = stubFetch(
      jsonResponse(200, successBody(reopenable)),
      jsonResponse(200, successBody(reopened)),
      jsonResponse(200, successBody(reopened)),
    );
    const dialog = await openDialog();
    expect(dialog.getByLabelText('Minutos')).toHaveValue('15');
    expect(dialog.getByText('La reserva vuelve a confirmarse y su código QR funciona por 15 minutos. La tarifa no se reembolsa.')).toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Minutos'), { target: { value: '10' } });
    expect(dialog.getByText(/funciona por 10 minutos/)).toBeInTheDocument();
    submit(dialog);

    await waitFor(() => expect(fetchMock.mock.calls[1]![0]).toBe(`/api/admin/v1/reservations/${reopenable.id}/arrival-exceptions`));
    expect(sentBody(fetchMock, 1)).toEqual({ reason: 'Fila en la entrada', reopen_minutes: 10 });
  });

  test('without reopenable_until there is no action', async () => {
    stubFetch(jsonResponse(200, successBody({ ...reopenable, reopenable_until: null })));
    renderWithProviders(<ReservationDetail id={reopenable.id} />);
    await screen.findByRole('heading', { level: 1, name: /Reserva 0191a2b3/ });
    expect(screen.queryByRole('button', { name: 'Registrar excepción de llegada' })).not.toBeInTheDocument();
  });

  test('after success the detail shows the exception section and hides the action', async () => {
    stubFetch(jsonResponse(200, successBody(reopenable)), jsonResponse(200, successBody(reopened)));
    const dialog = await openDialog();
    submit(dialog);

    const section = await screen.findByRole('region', { name: 'Excepción de llegada' });
    expect(within(section).getByText('Fila en la entrada')).toBeInTheDocument();
    expect(within(section).getByText('Ana Admin')).toBeInTheDocument();
    expect(within(section).getByText(/Reabierta hasta las/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Registrar excepción de llegada' })).not.toBeInTheDocument();
  });

  test('not_eligible too_late shows the reason line', async () => {
    stubFetch(jsonResponse(200, successBody(reopenable)), jsonResponse(409, errorBody('arrival_exception.not_eligible', { reason: 'too_late' })));
    const dialog = await openDialog();
    submit(dialog);
    expect(await dialog.findByText('Pasaron más de 2 horas desde la llegada.')).toBeInTheDocument();
  });

  test.each([
    [409, 'arrival_exception.exists', {}, 'Esta reserva ya tuvo una excepción de llegada.'],
    [409, 'reservation.capacity_reached', {}, 'No quedan espacios en la ventana reabierta.'],
    [409, 'reservation.active_exists', {}, 'El conductor ya tiene una reserva activa.'],
    [409, 'arrival_exception.not_eligible', { reason: 'too_late' }, 'Pasaron más de 2 horas desde la llegada.'],
    [409, 'arrival_exception.not_eligible', { reason: 'window_open' }, 'La ventana de llegada sigue abierta. Aún no hace falta una excepción.'],
    [409, 'arrival_exception.not_eligible', { reason: 'status' }, 'El estado de la reserva no permite reabrirla.'],
    [409, 'arrival_exception.not_eligible', { reason: 'account' }, 'La cuenta del conductor no está activa.'],
    [422, 'validation.failed', {}, 'Revisa los campos marcados.'],
  ])('%i %s %j is shown in the dialog', async (status, code, details, text) => {
    stubFetch(jsonResponse(200, successBody(reopenable)), jsonResponse(status, errorBody(code, details)));
    const dialog = await openDialog();
    submit(dialog);
    expect(await dialog.findByText(text)).toBeInTheDocument();
  });

  test('the submit is disabled while the request is in flight', async () => {
    let release: (r: Response) => void = () => {};
    const fetchMock = stubFetch(
      jsonResponse(200, successBody(reopenable)),
      () => new Promise<Response>((resolve) => (release = resolve)),
    );
    const dialog = await openDialog();
    submit(dialog);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(dialog.getAllByRole('button').filter((b) => b.getAttribute('aria-busy') === 'true')).toHaveLength(1);
    fireEvent.click(dialog.getAllByRole('button').find((b) => b.getAttribute('aria-busy') === 'true')!);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    release(jsonResponse(200, successBody(reopened)));
    await screen.findByRole('region', { name: 'Excepción de llegada' });
  });
});
