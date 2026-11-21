import {
  errorBody,
  listBody,
  reservationCancelledNoRefundFixture,
  reservationCancelledRefundPendingFixture,
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationLaterConfirmedFixture,
  reservationPendingFixture,
  reservationPendingProcessingFixture,
  reservationQrFixture,
  successBody,
  vehicleFixture,
} from '@mypark/contracts/fixtures';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { router } from '@/testing/navigation';
import { notifyQuerySynchronously } from '@/testing/query';
import { renderWithProviders } from '@/testing/render';
import { CancelControl } from './CancelControl';
import { ChangeVehicleForm } from './ChangeVehicleForm';
import { MyReservations } from './MyReservations';
import { PayForm } from './pay/PayForm';

vi.mock('@/features/lot/live/useLiveLot', () => ({ useLiveLot: vi.fn() }));

const ARRIVAL = Date.parse(reservationConfirmedFixture.arrival_at); // 11:00 a. m. in Santo Domingo
const ID = reservationConfirmedFixture.id;
const OWN = { ...vehicleFixture, id: reservationConfirmedFixture.vehicle.id };
const OTHER = {
  ...vehicleFixture,
  id: '0191a2b3-0000-7000-8000-000000000002',
  plate: 'G456789',
  plate_normalized: 'G456789',
  make: 'Honda',
  model: 'Civic',
};
const page = (items: unknown[]) => jsonResponse(200, listBody(items, 5));
const normalize = (text: string | null) => (text ?? '').replace(/[\s  ]+/g, ' ').trim();

const probe: { client?: QueryClient } = {};
function Probe() {
  const queryClient = useQueryClient();
  useEffect(() => {
    probe.client = queryClient;
  }, [queryClient]);
  return null;
}

type Routes = {
  /** One answer, or several taken in order (the last repeats). */
  cancel?: Response | Array<Response | (() => Promise<Response>)>;
  patch?: Response;
  active?: unknown[];
  reservation?: unknown;
  vehicles?: unknown[];
  /** What the active list answers after a cancel (default: the reservation is gone). */
  after?: unknown[];
  pay?: () => Promise<Response>;
};

/** Routes by method and path; every call is recorded on the mock. */
function api({
  cancel,
  patch,
  active = [],
  after = [],
  pay,
  reservation = reservationConfirmedFixture,
  vehicles = [OWN, OTHER],
}: Routes = {}) {
  const queue = Array.isArray(cancel) ? [...cancel] : cancel ? [cancel] : [];
  let done = false; // once cancelled, the reservation is no longer in the active list
  return stubFetch(async (url, init) => {
    const method = init.method ?? 'GET';
    if (method === 'POST' && url.endsWith('/cancel')) {
      done = true;
      const next = queue.length > 1 ? queue.shift()! : queue[0];
      if (!next) return jsonResponse(200, successBody(reservationCancelledRefundPendingFixture));
      return typeof next === 'function' ? next() : next.clone();
    }
    if (method === 'POST' && url.endsWith('/pay')) return (pay ?? (() => new Promise<Response>(() => {})))();
    if (method === 'PATCH') return patch ?? jsonResponse(200, successBody(reservationConfirmedFixture));
    if (url.includes('/qr')) return jsonResponse(200, successBody(reservationQrFixture));
    if (url.startsWith('/api/v1/vehicles')) return page(vehicles);
    if (url.includes('scope=active')) return page(done ? after : active);
    if (url.includes('scope=past')) return page([]);
    if (url.startsWith('/api/v1/reservations/')) return jsonResponse(200, successBody(reservation));
    throw new Error(`unexpected ${method} ${url}`);
  });
}

const calls = (mock: ReturnType<typeof stubFetch>, method: string) =>
  mock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === method);
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await flush();
};

let restore: () => void;
beforeEach(() => {
  vi.useFakeTimers({ now: ARRIVAL - 3_600_000 });
  restore = notifyQuerySynchronously();
  router.push.mockClear();
  router.replace.mockClear();
});
afterEach(() => {
  restore();
  vi.useRealTimers();
});

describe('CancelControl', () => {
  test('the cancel label offers a refund before arrival and none at arrival', () => {
    const view = renderWithProviders(<CancelControl reservation={reservationConfirmedFixture} now={ARRIVAL - 1} />);
    expect(normalize(screen.getByRole('button', { name: /Cancelar/ }).textContent)).toBe('Cancelar y recibir reembolso de RD$150.00');
    view.unmount();
    renderWithProviders(<CancelControl reservation={reservationConfirmedFixture} now={ARRIVAL} />);
    expect(screen.getByRole('button', { name: 'Cancelar sin reembolso' })).toBeInTheDocument();
    expect(screen.getByText('Ya pasó la hora de llegada')).toBeInTheDocument();
  });

  test('a pending_payment reservation shows Cancelar reserva with No se ha cobrado nada', () => {
    renderWithProviders(<CancelControl reservation={reservationPendingFixture} now={ARRIVAL - 1} />);
    expect(screen.getByRole('button', { name: 'Cancelar reserva' })).toBeInTheDocument();
    expect(screen.getByText('No se ha cobrado nada')).toBeInTheDocument();
  });

  test('a reservation that cannot be cancelled shows nothing', () => {
    const { container } = renderWithProviders(
      <CancelControl reservation={{ ...reservationConfirmedFixture, status: 'checked_in' }} now={ARRIVAL - 1} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  test('the confirmation is a labelled group, starts on Volver and Escape closes it', async () => {
    api();
    renderWithProviders(<CancelControl reservation={reservationConfirmedFixture} now={ARRIVAL - 1} />);
    const trigger = screen.getByRole('button', { name: /^Cancelar y recibir/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const group = screen.getByRole('group', {
      name: '¿Cancelar esta reserva?',
    });
    expect(group).toHaveTextContent('te devolvemos RD$150.00');
    expect(screen.getByRole('button', { name: 'Volver' })).toHaveFocus();
    fireEvent.keyDown(group, { key: 'Escape' });
    expect(screen.queryByRole('group')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  test('the result banner follows the server refund, not the label', async () => {
    const mock = api({
      cancel: jsonResponse(200, successBody(reservationCancelledNoRefundFixture)),
    });
    renderWithProviders(<CancelControl reservation={reservationConfirmedFixture} now={ARRIVAL - 1} />);
    fireEvent.click(screen.getByRole('button', { name: /^Cancelar y recibir/ }));
    await click('Sí, cancelar y reembolsar');
    expect(calls(mock, 'POST')[0]![0]).toBe(`/api/v1/reservations/${ID}/cancel`);
    expect(screen.getByText('Reserva cancelada sin reembolso.')).toBeInTheDocument();
    expect(screen.queryByText(/Te reembolsaremos/)).toBeNull();
  });

  test('a server refund reads the amount the server answered', async () => {
    api();
    renderWithProviders(<CancelControl reservation={reservationConfirmedFixture} now={ARRIVAL - 1} />);
    fireEvent.click(screen.getByRole('button', { name: /^Cancelar y recibir/ }));
    await click('Sí, cancelar y reembolsar');
    expect(normalize(screen.getByText(/Te reembolsaremos/).textContent)).toBe('Reserva cancelada. Te reembolsaremos RD$150.00.');
  });

  test('cancelling invalidates the lists, the reservation and the payments, and drops the QR', async () => {
    api();
    renderWithProviders(
      <>
        <Probe />
        <CancelControl reservation={reservationConfirmedFixture} now={ARRIVAL - 1} />
      </>,
    );
    const invalidate = vi.spyOn(probe.client!, 'invalidateQueries');
    const remove = vi.spyOn(probe.client!, 'removeQueries');
    fireEvent.click(screen.getByRole('button', { name: /^Cancelar y recibir/ }));
    await click('Sí, cancelar y reembolsar');
    for (const queryKey of [['reservations', 'active'], ['reservations', 'past'], ['reservation', ID], ['payments']]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey });
    }
    expect(remove).toHaveBeenCalledWith({
      queryKey: ['reservation', ID, 'qr'],
    });
  });

  test('cancel during a pending payment shows the in-progress message', async () => {
    api({ cancel: jsonResponse(409, errorBody('payment.in_progress')) });
    renderWithProviders(<CancelControl reservation={reservationPendingFixture} now={ARRIVAL - 1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar reserva' }));
    await click('Sí, cancelar');
    expect(screen.getByRole('alert')).toHaveTextContent('Hay un pago en proceso; espera a que termine');
  });

  test('after a failure focus goes back to the trigger', async () => {
    api({ cancel: jsonResponse(409, errorBody('payment.in_progress')) });
    renderWithProviders(<CancelControl reservation={reservationPendingFixture} now={ARRIVAL - 1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar reserva' }));
    await click('Sí, cancelar');
    expect(screen.getByRole('button', { name: 'Cancelar reserva' })).toHaveFocus();
  });

  test('invalid_state refetches the reservation and the list', async () => {
    api({ cancel: jsonResponse(409, errorBody('reservation.invalid_state')) });
    renderWithProviders(
      <>
        <Probe />
        <CancelControl reservation={reservationConfirmedFixture} now={ARRIVAL - 1} />
      </>,
    );
    const invalidate = vi.spyOn(probe.client!, 'invalidateQueries');
    fireEvent.click(screen.getByRole('button', { name: /^Cancelar y recibir/ }));
    await click('Sí, cancelar y reembolsar');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['reservation', ID] });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['reservations', 'active'],
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Esta reserva no se puede modificar en este estado.');
  });

  test('a disabled control keeps its label and explains why', () => {
    renderWithProviders(<CancelControl reservation={reservationPendingFixture} now={ARRIVAL - 1} disabled />);
    expect(screen.getByRole('button', { name: 'Cancelar reserva' })).toBeDisabled();
    expect(screen.getByText('Hay un pago en proceso; espera a que termine')).toBeInTheDocument();
  });
});

describe('Mis reservas actions', () => {
  test('offers Cambiar vehículo and cancel, and keeps the cancel result after the block leaves', async () => {
    const mock = api({ active: [reservationConfirmedFixture] });
    renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
    await flush();
    expect(screen.getByRole('link', { name: 'Cambiar vehículo' })).toHaveAttribute('href', `/es-DO/reservations/${ID}/vehicle`);
    // The cancelled reservation leaves the active list on the refetch.
    mock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Cancelar y recibir/ }));
    await click('Sí, cancelar y reembolsar');
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.getByText(/Te reembolsaremos/)).toBeInTheDocument();
  });

  test('an invalid_state error stays visible when the refetch removes the cancel control', async () => {
    api({
      cancel: jsonResponse(409, errorBody('reservation.invalid_state')),
      active: [reservationConfirmedFixture],
      after: [reservationCheckedInFixture],
    });
    renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /^Cancelar y recibir/ }));
    await click('Sí, cancelar y reembolsar');
    await flush();
    // The refetch now says checked_in: nothing to cancel, but the driver still reads why.
    expect(screen.getByText('En el parqueo')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Cancelar/ })).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Esta reserva no se puede modificar en este estado.');
  });

  describe('a failed cancel notice', () => {
    const inProgress = () => jsonResponse(409, errorBody('payment.in_progress'));
    const cancelFirst = async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /^Cancelar y recibir/ })[0]!);
      await click('Sí, cancelar y reembolsar');
    };

    test('names its reservation and returns focus to the trigger', async () => {
      api({ cancel: inProgress(), active: [reservationConfirmedFixture], after: [reservationConfirmedFixture] });
      renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
      await flush();
      await cancelFirst();
      expect(normalize(screen.getByRole('alert').textContent)).toMatch(
        /No se pudo cancelar la reserva del .*11:00.* \(A123456\): Hay un pago en proceso/,
      );
      expect(screen.getByRole('button', { name: /^Cancelar y recibir/ })).toHaveFocus();
    });

    test('can be dismissed', async () => {
      api({ cancel: inProgress(), active: [reservationConfirmedFixture], after: [reservationConfirmedFixture] });
      renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
      await flush();
      await cancelFirst();
      await click('Cerrar aviso');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    test('is cleared when a new attempt starts', async () => {
      api({
        cancel: [inProgress(), () => new Promise<Response>(() => {})],
        active: [reservationConfirmedFixture],
        after: [reservationConfirmedFixture],
      });
      renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
      await flush();
      await cancelFirst();
      expect(screen.getByRole('alert')).toBeInTheDocument();
      await cancelFirst();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    test('two failures for two reservations show two labelled notices', async () => {
      api({
        cancel: inProgress(),
        active: [reservationConfirmedFixture, reservationLaterConfirmedFixture],
        after: [reservationConfirmedFixture, reservationLaterConfirmedFixture],
      });
      renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
      await flush();
      await cancelFirst();
      fireEvent.click(screen.getAllByRole('button', { name: /^Cancelar y recibir/ })[1]!);
      await click('Sí, cancelar y reembolsar');
      const alerts = screen.getAllByRole('alert').map((a) => normalize(a.textContent));
      expect(alerts).toHaveLength(2);
      expect(alerts[0]).toMatch(/1 dic/);
      expect(alerts[1]).toMatch(/2 dic/);
    });
  });

  test('an open confirmation switches to the no-refund copy when the clock passes the arrival time', async () => {
    api({ active: [reservationConfirmedFixture] });
    renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /^Cancelar y recibir/ }));
    expect(screen.getByRole('group')).toHaveTextContent('te devolvemos RD$150.00');
    await act(async () => void (await vi.advanceTimersByTimeAsync(3_600_000)));
    const group = screen.getByRole('group');
    expect(group).toHaveTextContent('Ya pasó la hora de llegada');
    expect(group).not.toHaveTextContent('te devolvemos');
    expect(screen.getAllByRole('button', { name: 'Cancelar sin reembolso' })).toHaveLength(2); // the trigger and the confirm
    expect(screen.queryByRole('button', { name: 'Sí, cancelar y reembolsar' })).toBeNull();
  });

  test('change vehicle is not offered after arrival', async () => {
    vi.setSystemTime(ARRIVAL);
    api({ active: [reservationConfirmedFixture] });
    renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
    await flush();
    expect(screen.queryByRole('link', { name: 'Cambiar vehículo' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancelar sin reembolso' })).toBeInTheDocument();
  });

  test('the vehicle_change_closed notice shows a banner', async () => {
    api();
    renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" notice="vehicle_change_closed" />);
    await flush();
    expect(screen.getByText('Ya no puedes cambiar el vehículo de esta reserva.')).toBeInTheDocument();
  });
});

describe('ChangeVehicleForm', () => {
  const open = async (routes: Routes = {}) => {
    const mock = api(routes);
    renderWithProviders(
      <>
        <Probe />
        <ChangeVehicleForm id={ID} />
      </>,
    );
    await flush();
    await flush();
    return mock;
  };

  test('lists the vehicles with the current one checked and the QR note', async () => {
    await open();
    expect(screen.getByRole('radio', { name: /A123456/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /G456789/ })).not.toBeChecked();
    expect(screen.getByText('Tu QR sigue siendo el mismo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar cambio' })).toBeDisabled();
  });

  test('change vehicle saves, refreshes the QR and returns', async () => {
    const mock = await open();
    const invalidate = vi.spyOn(probe.client!, 'invalidateQueries');
    fireEvent.click(screen.getByRole('radio', { name: /G456789/ }));
    await click('Guardar cambio');
    expect(calls(mock, 'PATCH')[0]![0]).toBe(`/api/v1/reservations/${ID}`);
    expect(
      sentBody(
        mock,
        mock.mock.calls.findIndex(([, init]) => init?.method === 'PATCH'),
      ),
    ).toEqual({ vehicle_id: OTHER.id });
    // The server rotates the QR nonce, so a mounted panel must fetch the new token.
    for (const queryKey of [
      ['reservation', ID, 'qr'],
      ['reservation', ID],
      ['reservations', 'active'],
    ]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey });
    }
    expect(router.push).toHaveBeenCalledWith('/reservations');
  });

  test('vehicle_change_closed goes back to Mis reservas with the notice', async () => {
    await open({
      patch: jsonResponse(409, errorBody('reservation.vehicle_change_closed')),
    });
    fireEvent.click(screen.getByRole('radio', { name: /G456789/ }));
    await click('Guardar cambio');
    expect(router.push).toHaveBeenCalledWith('/reservations?notice=vehicle_change_closed');
  });

  test('vehicle.not_found refetches the vehicles and shows the message inline', async () => {
    const mock = await open({
      patch: jsonResponse(404, errorBody('vehicle.not_found')),
    });
    const before = mock.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/vehicles')).length;
    fireEvent.click(screen.getByRole('radio', { name: /G456789/ }));
    await click('Guardar cambio');
    expect(screen.getByRole('alert')).toHaveTextContent('No encontramos ese vehículo.');
    expect(mock.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/vehicles')).length).toBeGreaterThan(before);
    expect(router.push).not.toHaveBeenCalled();
  });

  test('change vehicle is not offered after arrival: it goes back with the notice', async () => {
    vi.setSystemTime(ARRIVAL);
    await open();
    expect(router.replace).toHaveBeenCalledWith('/reservations?notice=vehicle_change_closed');
    expect(screen.queryByRole('button', { name: 'Guardar cambio' })).toBeNull();
  });
});

describe('Pay step 2 cancel', () => {
  const openPay = async (reservation: unknown, routes: Routes = {}, now: () => number = () => Date.parse('2026-11-30T13:02:00Z')) => {
    const mock = api({ ...routes, reservation });
    renderWithProviders(<PayForm id={ID} now={now} />);
    await flush();
    await flush();
    return mock;
  };

  test('Cancelar reserva is enabled while the form is ready and refunds nothing', async () => {
    const mock = await openPay(reservationPendingFixture, {
      cancel: jsonResponse(
        200,
        successBody({
          ...reservationCancelledNoRefundFixture,
          refund_reason: null,
        }),
      ),
    });
    expect(screen.getByRole('button', { name: 'Cancelar reserva' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar reserva' }));
    await click('Sí, cancelar');
    expect(calls(mock, 'POST')).toHaveLength(1);
    expect(router.replace).toHaveBeenCalledWith('/reservations');
    expect(screen.getByText('Reserva cancelada. No se cobró nada.')).toBeInTheDocument();
  });

  test('Cancelar reserva is disabled while a payment is processing', async () => {
    await openPay(reservationPendingProcessingFixture);
    expect(screen.getByRole('button', { name: 'Cancelar reserva' })).toBeDisabled();
  });

  test('Cancelar reserva is disabled while the payment is being submitted', async () => {
    await openPay(reservationPendingFixture);
    fireEvent.click(screen.getByRole('button', { name: /4242 4242 4242 4242/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Pagar/ }));
    await flush();
    expect(screen.getByRole('button', { name: 'Cancelar reserva' })).toBeDisabled();
  });

  test('Cancelar reserva is disabled while the payment is still processing at 0:00', async () => {
    vi.setSystemTime(Date.parse(reservationPendingFixture.payment_due_at) - 3000);
    await openPay(reservationPendingProcessingFixture, {}, Date.now);
    await act(async () => void (await vi.advanceTimersByTimeAsync(4000)));
    expect(screen.getAllByText('Seguimos procesando tu pago').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Cancelar reserva' })).toBeDisabled();
  });
});
