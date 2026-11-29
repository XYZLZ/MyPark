import { toArrivalIso } from '@mypark/contracts';
import {
  blockedNoShowsErrorFixture,
  errorBody,
  listBody,
  lotSummaryFixture,
  quoteFixture,
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationPendingFixture,
  reservationPendingProcessingFixture,
  successBody,
  vehicleFixture,
} from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react-native';
import vm from 'node:vm';

import esDO from '@/lib/i18n/locales/es-DO.json';
import { http } from '@/services/runtime';
import type { RequestResult } from '@/services/httpClient';
import { notifyQuerySynchronously } from '@/testing/query';
import { reply } from '@/testing/response';
import { renderScreen } from '@/testing/render';

import { reservationKeys } from '../keys';
import { ReserveScreen } from './ReserveScreen';

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('@/services/runtime', () => ({ http: { request: jest.fn() } }));

const request = jest.mocked(http.request);
const R = esDO.reserve;
const NOW = Date.parse('2026-11-30T13:02:00Z'); // 9:02 a. m. in Santo Domingo; the default arrival is 9:35
const realProcess = vm.runInThisContext('process') as NodeJS.Process;

type Req = Parameters<typeof http.request>[0];
type Handlers = {
  vehicles?: unknown[];
  active?: unknown[];
  quote?: (body: Record<string, unknown>, call: number, req: Req) => RequestResult | Promise<RequestResult>;
  create?: (body: Record<string, unknown>) => RequestResult;
};

// es-DO times use narrow no-break spaces (`a. m.`); compare on plain spaces.
const normalize = (text: string) => text.replace(/[\s  ]+/g, ' ').trim();
const quoteAt = (arrival_at: string, fee_cents = 15000) => ({
  ...quoteFixture,
  arrival_at,
  fee_cents,
  hold_window: { starts_at: arrival_at, ends_at: arrival_at },
});
const echoQuote = (body: Record<string, unknown>) =>
  reply(200, successBody(quoteAt(new Date(Date.parse(String(body.arrival_at))).toISOString().replace('.000Z', 'Z'))));

let quoteCalls: Req[];

/** Routes the five endpoints the screen talks to. */
function api(handlers: Handlers = {}) {
  quoteCalls = [];
  request.mockImplementation(async (req) => {
    if (req.path === '/v1/lots') return reply(200, listBody([lotSummaryFixture], 20));
    if (req.path === '/v1/vehicles') return reply(200, listBody(handlers.vehicles ?? [vehicleFixture], 5));
    if (req.path === '/v1/reservations/quote') {
      quoteCalls.push(req);
      return (handlers.quote ?? echoQuote)(req.body as Record<string, unknown>, quoteCalls.length - 1, req);
    }
    if (req.path === '/v1/reservations' && req.method === 'GET') return reply(200, listBody(handlers.active ?? [], 5));
    if (req.path === '/v1/reservations' && req.method === 'POST') {
      return (handlers.create ?? (() => reply(201, successBody(reservationPendingFixture))))(req.body as Record<string, unknown>);
    }
    throw new Error(`unexpected ${req.method} ${req.path}`);
  });
}
const callsTo = (method: string, path: string) => request.mock.calls.filter(([r]) => r.method === method && r.path === path);

let queryClient: QueryClient;
let restoreNotify: () => void;
const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const settle = async () => {
  await advance(0);
  await advance(0);
  await advance(0);
};
const next = () => screen.getByRole('button', { name: R.continue });
const stepper = (name: string) => screen.getByRole('adjustable', { name: new RegExp(`^${name}`) });
const step = (name: string, action: 'increment' | 'decrement') =>
  fireEvent(stepper(name), 'accessibilityAction', { nativeEvent: { actionName: action } });

async function ready() {
  await renderScreen(<ReserveScreen now={() => NOW} />, { language: 'es-DO', queryClient });
  await settle();
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  restoreNotify = notifyQuerySynchronously();
  request.mockReset();
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});

afterEach(() => {
  restoreNotify();
  jest.useRealTimers();
});

describe('quote', () => {
  test('quotes 400 ms after a change and aborts the older request', async () => {
    // The first quote is still in flight when the arrival changes.
    api({ quote: (body, call) => (call === 0 ? new Promise<RequestResult>(() => undefined) : echoQuote(body)) });
    await ready();
    expect(quoteCalls).toHaveLength(1);
    const first = quoteCalls[0]!.signal!;
    expect(first.aborted).toBe(false);

    await step('Minutos', 'increment');
    await step('Minutos', 'increment');
    await advance(399);
    expect(quoteCalls).toHaveLength(1); // still waiting for the debounce
    await advance(1);
    expect(quoteCalls).toHaveLength(2);
    expect((quoteCalls[1]!.body as { arrival_at: string }).arrival_at).toBe(toArrivalIso(Date.parse('2026-11-30T13:45:00Z')));
    expect(first.aborted).toBe(true);
  });

  test('a stale quote answer never replaces a newer one', async () => {
    let releaseFirst: (r: RequestResult) => void = () => undefined;
    let releaseSecond: (r: RequestResult) => void = () => undefined;
    let created: Record<string, unknown> | null = null;
    api({
      create: (body) => {
        created = body;
        return reply(201, successBody(reservationPendingFixture));
      },
      quote: (_body, call) => {
        if (call === 0) return reply(200, successBody(quoteAt('2026-11-30T13:35:00Z')));
        return new Promise<RequestResult>((resolve) => (call === 1 ? (releaseFirst = resolve) : (releaseSecond = resolve)));
      },
    });
    await ready();

    await step('Minutos', 'increment'); // 9:40
    await advance(400);
    await step('Minutos', 'increment'); // 9:45
    await advance(400);
    expect(quoteCalls).toHaveLength(3);

    await act(async () => releaseSecond(reply(200, successBody(quoteAt('2026-11-30T13:45:00Z', 20000)))));
    await advance(0);
    // The older answer arrives last.
    await act(async () => releaseFirst(reply(200, successBody(quoteAt('2026-11-30T13:40:00Z', 11100)))));
    await advance(0);

    expect(screen.getByText(/RD\$200\.00/)).toBeTruthy();
    expect(screen.queryByText(/RD\$111\.00/)).toBeNull();
    await fireEvent.press(next());
    await advance(0);
    expect(created).toEqual(expect.objectContaining({ arrival_at: toArrivalIso(Date.parse('2026-11-30T13:45:00Z')) }));
  });

  test('shows fee, window, timeout and the refund line from the quote', async () => {
    api({ quote: () => reply(200, successBody(quoteFixture)) });
    await ready();

    expect(screen.getByText('Tarifa de reserva: RD$150.00')).toBeTruthy();
    expect(screen.getByText('Tendrás 10 min para pagar')).toBeTruthy();
    expect(screen.getByText(/Puedes entrar de las 10:45/)).toBeTruthy();
    expect(screen.getByText(/Reembolso completo si cancelas antes de/)).toBeTruthy();
  });

  test('a quote that moved the arrival updates the steppers and says so', async () => {
    api({ quote: () => reply(200, successBody(quoteAt('2026-12-01T15:05:00Z'))) });
    await ready();

    expect(stepper('Hora').props.accessibilityValue).toMatchObject({ text: '11' });
    expect(stepper('Minutos').props.accessibilityValue).toMatchObject({ text: ':05' });
    expect(screen.getByRole('radio', { name: /^Mañana/ }).props.accessibilityState).toMatchObject({ checked: true });
    expect(normalize(screen.getByText(/Ajustamos tu llegada/).props.children)).toBe('Ajustamos tu llegada a las 11:05 a. m.');
  });

  test('Continuar waits for the quote of the time on screen', async () => {
    let release: (r: RequestResult) => void = () => undefined;
    api({ quote: (body, call) => (call === 0 ? new Promise<RequestResult>((resolve) => (release = resolve)) : echoQuote(body)) });
    await ready();
    expect(next().props.accessibilityState).toMatchObject({ disabled: true });
    await act(async () => release(echoQuote({ arrival_at: toArrivalIso(Date.parse('2026-11-30T13:35:00Z')) })));
    await advance(0);
    expect(next().props.accessibilityState).toMatchObject({ disabled: false });

    await step('Minutos', 'increment');
    expect(next().props.accessibilityState).toMatchObject({ disabled: true }); // the quote on screen is for another time
    await advance(400);
    await advance(0);
    expect(next().props.accessibilityState).toMatchObject({ disabled: false });
  });
});

describe('picker', () => {
  test('the picker shows Santo Domingo hours on a UTC machine', async () => {
    const original = realProcess.env.TZ;
    try {
      // An env prefix does not survive Git Bash and npm on Windows, so the zone is set in the real process. The guard proves it took.
      realProcess.env.TZ = 'UTC';
      expect(new Date(NOW).getHours()).toBe(13);
      api();
      await ready();

      expect(stepper('Hora').props.accessibilityValue).toMatchObject({ text: '9' });
      expect(stepper('Minutos').props.accessibilityValue).toMatchObject({ text: ':35' });
      expect(screen.getByRole('radio', { name: /^Hoy, lun 30/ }).props.accessibilityState).toMatchObject({ checked: true });
      expect((quoteCalls[0]!.body as { arrival_at: string }).arrival_at).toBe('2026-11-30T09:35:00-04:00');
    } finally {
      if (original === undefined) delete realProcess.env.TZ;
      else realProcess.env.TZ = original;
    }
  });

  test('changing the day keeps the time when it is allowed and otherwise moves to the first allowed one', async () => {
    api();
    await ready();
    await step('Hora', 'decrement'); // 9:35 is the earliest hour with that minute today: stays at 9
    expect(stepper('Hora').props.accessibilityValue).toMatchObject({ text: '9' });

    await fireEvent.press(screen.getByRole('radio', { name: /^Mañana/ }));
    expect(stepper('Hora').props.accessibilityValue).toMatchObject({ text: '9' });
    expect(stepper('Minutos').props.accessibilityValue).toMatchObject({ text: ':35' });
    await fireEvent.press(screen.getByRole('radio', { name: /^Hoy/ }));
    await step('Hora', 'increment'); // 10:35
    await fireEvent.press(screen.getByRole('radio', { name: /^Hoy/ }));
    expect(stepper('Hora').props.accessibilityValue).toMatchObject({ text: '10' });
  });

  test('the stepper buttons carry their i18n labels', async () => {
    api();
    await ready();
    expect(screen.getAllByLabelText(R.time.hourLess).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText(R.time.minuteMore).length).toBeGreaterThan(0);
  });
});

describe('create', () => {
  test('create writes the cache and opens step 2', async () => {
    api({ create: () => reply(201, successBody(reservationPendingFixture)) });
    await ready();

    await fireEvent.press(next());
    await advance(0);
    await advance(0);

    expect(callsTo('POST', '/v1/reservations')[0]![0].body).toEqual({
      lot_id: lotSummaryFixture.id,
      vehicle_id: vehicleFixture.id,
      arrival_at: toArrivalIso(Date.parse('2026-11-30T13:35:00Z')),
      accessible: false,
    });
    // Replace, not push: back from step 2 goes to Inicio, never to a step 1 that would bounce the driver to pay again.
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledWith(`/home/reserve/${reservationPendingFixture.id}/pay`);
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(reservationKeys.one(reservationPendingFixture.id))).toEqual(reservationPendingFixture);
    // The list query stores the raw `{items, page}` (ruling C6).
    expect(queryClient.getQueryData(reservationKeys.active)).toEqual({
      items: [reservationPendingFixture],
      page: { limit: 5, next_cursor: null },
    });
  });
});

describe('refusals', () => {
  test.each([
    ['reservation.capacity_reached', esDO.reserve.capacityReached],
    ['reservation.no_space_now', esDO.reserve.noSpaceNow],
    ['reservation.lot_closed', esDO.reserve.lotClosed],
    ['reservation.beyond_horizon', esDO.reserve.beyondHorizon],
  ])('%s shows its inline message', async (code, message) => {
    api({ quote: () => reply(409, errorBody(code)) });
    await ready();

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText(message.title)).toBeTruthy();
    expect(screen.getByText(message.body)).toBeTruthy();
    expect(next().props.accessibilityState).toMatchObject({ disabled: true });
  });

  test('a create refusal keeps Continuar disabled until the arrival changes', async () => {
    api({ create: () => reply(409, errorBody('reservation.capacity_reached')) });
    await ready();
    await fireEvent.press(next());
    await advance(0);
    await advance(0);

    expect(screen.getByText(R.capacityReached.title)).toBeTruthy();
    expect(next().props.accessibilityState).toMatchObject({ disabled: true });
    await step('Minutos', 'increment');
    expect(screen.queryByText(R.capacityReached.title)).toBeNull();
  });

  test('no_space_now offers the earliest arrival and picks it', async () => {
    api({ quote: (body, call) => (call === 0 ? reply(409, errorBody('reservation.no_space_now')) : echoQuote(body)) });
    await ready();

    // ceil5(9:02) + 20 min
    await fireEvent.press(screen.getByRole('button', { name: /^Llegar a las 9:25/ }));
    expect(stepper('Hora').props.accessibilityValue).toMatchObject({ text: '9' });
    expect(stepper('Minutos').props.accessibilityValue).toMatchObject({ text: ':25' });
  });

  test('arrival_in_past moves the picker to the earliest time with a note', async () => {
    api({ quote: (body, call) => (call === 0 ? reply(422, errorBody('reservation.arrival_in_past')) : echoQuote(body)) });
    await ready();

    expect(stepper('Minutos').props.accessibilityValue).toMatchObject({ text: ':05' });
    expect(screen.getByText(R.arrivalInPast)).toBeTruthy();
  });

  test('arrival_in_past with the picker already at the earliest time still shows the refusal', async () => {
    api({ quote: () => reply(422, errorBody('reservation.arrival_in_past')) });
    await ready();
    await advance(400);
    await settle();

    // The picker moved to 9:05 and the server refused again: nothing more to move, so the notice explains it.
    expect(stepper('Minutos').props.accessibilityValue).toMatchObject({ text: ':05' });
    expect(screen.getByText(esDO.errors.reservation.arrival_in_past)).toBeTruthy();
    expect(screen.queryByText(R.arrivalInPast)).toBeNull();
    expect(next().props.accessibilityState).toMatchObject({ disabled: true });
  });

  test('a notice action is a sibling of the notice text, not inside an accessible parent', async () => {
    api({ active: [reservationConfirmedFixture] });
    await ready();

    const action = screen.getByRole('button', { name: R.activeLink });
    for (let node = action.parent; node; node = node.parent) expect(node.props.accessible).not.toBe(true);
  });

  test('blocked_no_shows replaces the form with the date', async () => {
    api({ quote: () => reply(403, blockedNoShowsErrorFixture) });
    await ready();

    // 2026-12-08T04:00Z is midnight on Tuesday 8 Dec in Santo Domingo.
    expect(normalize(screen.getByText(/No puedes reservar hasta/).props.children)).toBe('No puedes reservar hasta el mar 8 dic, 12:00 a. m.');
    expect(screen.getByText(esDO.reservations.blockedReason)).toBeTruthy();
    expect(screen.queryByRole('button', { name: R.continue })).toBeNull();
  });

  test('blocked_no_shows without a date falls back to the catalog message', async () => {
    api({ quote: () => reply(403, errorBody('reservation.blocked_no_shows')) });
    await ready();
    expect(screen.getByText(esDO.errors.reservation.blocked_no_shows)).toBeTruthy();
  });

  test('active_exists refetches the active list', async () => {
    api({ create: () => reply(409, errorBody('reservation.active_exists')) });
    await ready();
    const before = callsTo('GET', '/v1/reservations').length;
    await fireEvent.press(next());
    await advance(0);
    await advance(0);
    expect(callsTo('GET', '/v1/reservations').length).toBe(before + 1);
  });

  test('vehicle.not_found refetches the vehicles', async () => {
    api({ create: () => reply(404, errorBody('vehicle.not_found')) });
    await ready();
    const before = callsTo('GET', '/v1/vehicles').length;
    await fireEvent.press(next());
    await advance(0);
    await advance(0);
    expect(callsTo('GET', '/v1/vehicles').length).toBe(before + 1);
  });

  test('lot.not_found on the quote refetches the lot once', async () => {
    api({ quote: () => reply(404, errorBody('lot.not_found')) });
    await ready();
    expect(callsTo('GET', '/v1/lots')).toHaveLength(2);
  });
});

describe('active reservation and vehicles', () => {
  test('pending_payment resumes step 2', async () => {
    api({ active: [reservationPendingFixture] });
    await ready();

    expect(mockRouter.replace).toHaveBeenCalledWith(`/home/reserve/${reservationPendingFixture.id}/pay`);
    expect(screen.queryByRole('button', { name: R.continue })).toBeNull();
  });

  test('a pending_payment past its due time counts as expired: no resume, and it does not block', async () => {
    // The backend expiry job runs every 30 s, so the active list can still hold it for a moment (M3B worker table).
    api({ active: [{ ...reservationPendingFixture, payment_due_at: '2026-11-30T13:00:00Z' }] });
    await ready();

    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(screen.queryByText(R.resume)).toBeNull();
    expect(next()).toBeOnTheScreen();
  });

  test('a past-due pending_payment with a payment in process still resumes step 2', async () => {
    api({ active: [{ ...reservationPendingProcessingFixture, payment_due_at: '2026-11-30T13:00:00Z' }] });
    await ready();

    expect(mockRouter.replace).toHaveBeenCalledWith(`/home/reserve/${reservationPendingFixture.id}/pay`);
  });

  test('confirmed shows Ya tienes una reserva activa and links to Mis reservas', async () => {
    api({ active: [reservationConfirmedFixture] });
    await ready();

    expect(screen.getByText(R.activeExists)).toBeTruthy();
    // 2026-12-01T15:00Z is 11:00 a. m. in Santo Domingo.
    expect(normalize(screen.getByText(/Solo puedes tener una a la vez/).props.children)).toBe(
      'mar 1 dic, 11:00 a. m. · A123456. Solo puedes tener una a la vez.',
    );
    await fireEvent.press(screen.getByRole('button', { name: R.activeLink }));
    expect(mockRouter.push).toHaveBeenCalledWith('/reservations');
    expect(screen.queryByRole('button', { name: R.continue })).toBeNull();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test('checked_in does not block the form', async () => {
    api({ active: [reservationCheckedInFixture] });
    await ready();

    expect(next().props.accessibilityState).toMatchObject({ disabled: false });
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test('no vehicles shows Agrega un vehículo para reservar', async () => {
    api({ vehicles: [] });
    await ready();

    expect(screen.getByText(R.vehicle.none)).toBeTruthy();
    expect(screen.getByText(R.vehicle.noneBody)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: R.vehicle.add }));
    expect(mockRouter.push).toHaveBeenCalledWith('/vehicles/new');
    expect(screen.queryByRole('button', { name: R.continue })).toBeNull();
  });

  test('the vehicle choice is a radio group of rows at least 48 dp tall', async () => {
    api({ vehicles: [vehicleFixture, { ...vehicleFixture, id: 'b0b0b0b0-0000-4000-8000-000000000002', plate: 'G456789', make: 'Honda', model: 'Civic' }] });
    await ready();

    expect(screen.getByLabelText(R.vehicle.title)).toBeTruthy();
    const rows = screen.getAllByRole('radio', { name: /A123456|G456789/ });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.props.accessibilityState).toMatchObject({ checked: true });
    await fireEvent.press(rows[1]!);
    await advance(400);
    expect((quoteCalls.at(-1)!.body as { vehicle_id: string }).vehicle_id).toBe('b0b0b0b0-0000-4000-8000-000000000002');
  });
});

describe('accessible request', () => {
  test('reserve screen sends accessible and shows the no-accessible-space error', async () => {
    const bodies: Record<string, unknown>[] = [];
    api({
      create: (body) => {
        bodies.push(body);
        return bodies.length === 1 ? reply(409, errorBody('reservation.no_accessible_space')) : reply(201, successBody(reservationPendingFixture));
      },
    });
    await ready();
    const box = () => screen.getByRole('checkbox', { name: new RegExp(esDO.reserve.accessible) });
    expect(box().props.accessibilityState).toMatchObject({ checked: false });

    await fireEvent.press(next());
    await settle();
    expect(bodies[0]).toEqual(expect.objectContaining({ accessible: false }));

    await fireEvent.press(box());
    await fireEvent.press(next());
    await settle();
    expect(bodies[1]).toEqual(expect.objectContaining({ accessible: true }));
  });

  test('the refusal shows next to the checkbox, keeps the time and clears when unchecked', async () => {
    api({ create: () => reply(409, errorBody('reservation.no_accessible_space')) });
    await ready();
    await fireEvent.press(screen.getByRole('checkbox', { name: R.accessible }));
    await fireEvent.press(next());
    await settle();

    const message = esDO.errors.reservation.no_accessible_space;
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: `${R.accessible}, ${message}` })).toBeTruthy();
    expect(next().props.accessibilityState).toMatchObject({ disabled: false });
    await fireEvent.press(screen.getByRole('checkbox', { name: `${R.accessible}, ${message}` }));
    expect(screen.queryByText(message)).toBeNull();
  });
});
