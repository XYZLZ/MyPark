import { toArrivalIso } from '@mypark/contracts';
import { errorBody, reservationPendingFixture, successBody, vehicleFixture, quoteFixture } from '@mypark/contracts/fixtures';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { describe, expect, test } from 'vitest';
import { reservationKeys } from '../keys';
import { router } from '@/testing/navigation';
import { jsonResponse } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import esDO from '@/i18n/messages/es-DO.json';
import { ReserveForm } from './ReserveForm';
import { advance, api, echoQuote, hourSelect, installFakeClock, LOT_ID, minuteSelect, normalize, NOW, quoteAt, R, settle } from './test-utils';

installFakeClock();

const probe: { client?: QueryClient } = {};
function Probe() {
  const queryClient = useQueryClient();
  useEffect(() => {
    probe.client = queryClient;
  }, [queryClient]);
  return null;
}
const renderForm = () =>
  renderWithProviders(
    <>
      <Probe />
      <ReserveForm lotId={LOT_ID} now={() => NOW} />
    </>,
  );
const next = () => screen.getByRole('button', { name: R.continue });

async function ready() {
  renderForm();
  await settle();
}

describe('ReserveForm quote', () => {
  test('a stale quote answer never replaces a newer one', async () => {
    let releaseSecond: (response: Response) => void = () => {};
    let releaseFirst: (response: Response) => void = () => {};
    let created: Record<string, unknown> | null = null;
    const { quotes } = api({
      create: (body) => {
        created = body;
        return jsonResponse(201, successBody(reservationPendingFixture));
      },
      quote: (_body, _signal, call) => {
        if (call === 0) return jsonResponse(200, successBody(quoteAt('2026-11-30T13:35:00Z')));
        return new Promise<Response>((resolve) => (call === 1 ? (releaseFirst = resolve) : (releaseSecond = resolve)));
      },
    });
    await ready();

    fireEvent.change(minuteSelect(), { target: { value: '45' } });
    await advance(400);
    fireEvent.change(minuteSelect(), { target: { value: '50' } });
    await advance(400);
    expect(quotes()).toHaveLength(3);

    await act(async () => releaseSecond(jsonResponse(200, successBody(quoteAt('2026-11-30T13:50:00Z', 20000)))));
    await advance(0);
    // The older answer arrives last.
    await act(async () => releaseFirst(jsonResponse(200, successBody(quoteAt('2026-11-30T13:45:00Z', 11100)))));
    await advance(0);

    expect(screen.getByText(/RD\$200\.00/)).toBeInTheDocument();
    expect(screen.queryByText(/RD\$111\.00/)).not.toBeInTheDocument();
    fireEvent.click(next());
    await advance(0);
    expect(created).toEqual(expect.objectContaining({ arrival_at: toArrivalIso(Date.parse('2026-11-30T13:50:00Z')) }));
  });

  test('shows fee, window and payment timeout from the quote', async () => {
    api({ quote: () => jsonResponse(200, successBody(quoteFixture)) });
    await ready();

    expect(screen.getByText('Tarifa de reserva: RD$150.00')).toBeInTheDocument();
    const text = normalize(document.body.textContent);
    expect(text).toContain('Puedes entrar de las 10:45 a. m. a las 11:20 a. m.');
    expect(text).toContain('Tendrás 10 min para pagar');
  });

  test('a background refetch for the same key keeps the fee and Continuar', async () => {
    let release: (response: Response) => void = () => {};
    const { quotes } = api({
      quote: (body, _signal, call) =>
        call === 0 ? echoQuote(body) : new Promise<Response>((resolve) => (release = resolve)),
    });
    await ready();
    expect(next()).toBeEnabled();

    await advance(31_000); // the quote is stale now
    await act(async () => void window.dispatchEvent(new Event('visibilitychange')));
    await advance(0);

    expect(quotes()).toHaveLength(2); // the refetch is in flight
    expect(screen.getByText('Tarifa de reserva: RD$150.00')).toBeInTheDocument();
    expect(next()).toBeEnabled();
    await act(async () => release(echoQuote({ arrival_at: toArrivalIso(Date.parse('2026-11-30T13:35:00Z')) })));
  });

  test('without a quote there is no summary box', async () => {
    api({ quote: () => jsonResponse(409, errorBody('reservation.capacity_reached')) });
    await ready();

    expect(document.querySelector('.bg-brand-sky')).toBeNull();
  });

  test('follows the mockup: steps, refund line, summary column', async () => {
    api();
    await ready();

    const steps = screen.getByRole('list', { name: R.step.label });
    expect(within(steps).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1Llegada y vehículo', '2Pago']);
    expect(within(steps).getByText(R.step.arrival).closest('li')).toHaveAttribute('aria-current', 'step');
    expect(normalize(document.body.textContent)).toContain(
      'Reembolso completo si cancelas antes de las 9:35 a. m.; si no llegas antes de las 9:35 a. m., la tarifa no se devuelve.',
    );
    // Two columns from md up, one column below it; nothing scrolls sideways.
    const form = screen.getByRole('form', { name: R.step1.title });
    expect(form.className).toContain('md:grid-cols-2');
    expect(form.className.split(' ')).not.toContain('grid-cols-2'); // one column until md
    expect(form.className).not.toContain('overflow-x');
    expect(within(form).getByRole('heading', { name: R.summary })).toBeInTheDocument();
  });

  test('an adjusted arrival updates the picker', async () => {
    api({ quote: () => jsonResponse(200, successBody(quoteAt('2026-12-01T15:05:00Z'))) });
    await ready();

    expect(hourSelect().value).toBe('11');
    expect(minuteSelect().value).toBe('5');
    expect(screen.getByRole('radio', { name: /^Mañana/ })).toBeChecked();
    expect(normalize(document.body.textContent)).toContain('Ajustamos tu llegada a las 11:05 a. m.');
  });

  test('Continuar is enabled only with a fresh successful quote', async () => {
    let release: (response: Response) => void = () => {};
    api({
      quote: (body, _signal, call) =>
        call === 0 ? new Promise<Response>((resolve) => (release = resolve)) : echoQuote(body),
    });
    renderForm();
    await advance(0);
    await advance(0);
    expect(next()).toBeDisabled(); // still quoting
    await act(async () => release(echoQuote({ arrival_at: toArrivalIso(Date.parse('2026-11-30T13:35:00Z')) })));
    await advance(0);
    expect(next()).toBeEnabled();

    fireEvent.change(minuteSelect(), { target: { value: '45' } });
    expect(next()).toBeDisabled(); // the quote on screen is for another time
    await advance(400);
    await advance(0);
    expect(next()).toBeEnabled();
  });
  test('create writes the cache and goes to step 2', async () => {
    const { mock } = api({ create: () => jsonResponse(201, successBody(reservationPendingFixture)) });
    renderForm();
    await settle();

    fireEvent.click(next());
    await advance(0);
    await advance(0);

    const post = mock.mock.calls.find(([url, init]) => url === '/api/v1/reservations' && init?.method === 'POST')!;
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      lot_id: LOT_ID,
      vehicle_id: vehicleFixture.id,
      arrival_at: toArrivalIso(Date.parse('2026-11-30T13:35:00Z')),
      accessible: false,
    });
    expect(router.push).toHaveBeenCalledWith(`/reservations/${reservationPendingFixture.id}/pay`);
    expect(router.replace).not.toHaveBeenCalled();
    expect(probe.client!.getQueryData(reservationKeys.one(reservationPendingFixture.id))).toEqual(reservationPendingFixture);
    // The list query stores the raw `{items, page}` (ruling C6).
    expect(probe.client!.getQueryData(reservationKeys.active)).toEqual({
      items: [reservationPendingFixture],
      page: { limit: 5, next_cursor: null },
    });
  });

  test.each([
    ['reservation.capacity_reached', esDO.reserve.capacityReached],
    ['reservation.no_space_now', esDO.reserve.noSpaceNow],
    ['reservation.lot_closed', esDO.reserve.lotClosed],
    ['reservation.beyond_horizon', esDO.reserve.beyondHorizon],
  ])('%s shows its title and explanation', async (code, message) => {
    api({ quote: () => jsonResponse(409, errorBody(code)) });
    await ready();

    expect(screen.getByRole('alert')).toHaveTextContent(message.title);
    expect(screen.getByRole('alert')).toHaveTextContent(message.body);
    expect(screen.getByRole('alert').querySelector('strong')).toHaveTextContent(message.title);
    expect(next()).toBeDisabled();
  });

  test('a create refusal keeps Continuar disabled until the arrival changes', async () => {
    api({ create: () => jsonResponse(409, errorBody('reservation.capacity_reached')) });
    await ready();
    fireEvent.click(next());
    await advance(0);
    await advance(0);

    expect(screen.getByRole('alert')).toHaveTextContent(R.capacityReached.title);
    expect(next()).toBeDisabled();
    fireEvent.change(minuteSelect(), { target: { value: '45' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('no_space_now offers the earliest arrival and picks it', async () => {
    api({
      quote: (_body, _signal, call) =>
        call === 0 ? jsonResponse(409, errorBody('reservation.no_space_now')) : jsonResponse(200, successBody(quoteFixture)),
    });
    await ready();

    // ceil5(9:02) + 20 min
    const action = screen.getByRole('button', { name: 'Llegar a las 9:25 a. m.' });
    fireEvent.click(action);
    expect(hourSelect().value).toBe('9');
    expect(minuteSelect().value).toBe('25');
  });

  test('arrival_in_past moves the picker to the earliest time with a note', async () => {
    api({
      quote: (_body, _signal, call) =>
        call === 0 ? jsonResponse(422, errorBody('reservation.arrival_in_past')) : jsonResponse(200, successBody(quoteFixture)),
    });
    await ready();

    expect(hourSelect().value).toBe('9');
    expect(minuteSelect().value).toBe('5');
    expect(screen.getByText(R.arrivalInPast)).toBeInTheDocument();
  });
});

describe('ReserveForm accessible request', () => {
  test('reserve form sends accessible false by default', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    api({
      create: (body) => {
        bodies.push(body);
        return jsonResponse(201, successBody(reservationPendingFixture));
      },
    });
    await ready();
    expect(screen.getByRole('checkbox', { name: R.accessible })).not.toBeChecked();
    fireEvent.click(next());
    await advance(0);
    expect(bodies[0]).toEqual(expect.objectContaining({ accessible: false }));
  });

  test('reserve form sends accessible true when the checkbox is checked', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    api({
      create: (body) => {
        bodies.push(body);
        return jsonResponse(201, successBody(reservationPendingFixture));
      },
    });
    await ready();
    fireEvent.click(screen.getByRole('checkbox', { name: R.accessible }));
    fireEvent.click(next());
    await advance(0);
    expect(bodies[0]).toEqual(expect.objectContaining({ accessible: true }));
  });

  test('reserve form shows the no-accessible-space message next to the checkbox and keeps the time', async () => {
    api({ create: () => jsonResponse(409, errorBody('reservation.no_accessible_space')) });
    await ready();
    fireEvent.change(minuteSelect(), { target: { value: '45' } });
    await advance(400);
    fireEvent.click(screen.getByRole('checkbox', { name: R.accessible }));
    fireEvent.click(next());
    await advance(0);
    await advance(0);

    const message = esDO.errors.reservation.no_accessible_space;
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: R.accessible })).toHaveAccessibleDescription(message);
    expect(screen.getByRole('checkbox', { name: R.accessible })).toBeInvalid();
    expect(minuteSelect().value).toBe('45');
    expect(next()).toBeEnabled();
    // Unchecking clears the refusal.
    fireEvent.click(screen.getByRole('checkbox', { name: R.accessible }));
    expect(screen.queryByText(message)).not.toBeInTheDocument();
  });
});
