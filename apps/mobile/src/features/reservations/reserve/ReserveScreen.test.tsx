import { toArrivalIso } from '@mypark/contracts';
import {
  listBody,
  lotSummaryFixture,
  quoteFixture,
  reservationPendingFixture,
  successBody,
  vehicleFixture,
} from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react-native';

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
    });
    expect(mockRouter.push).toHaveBeenCalledWith(`/home/reserve/${reservationPendingFixture.id}/pay`);
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(reservationKeys.one(reservationPendingFixture.id))).toEqual(reservationPendingFixture);
    // The list query stores the raw `{items, page}` (ruling C6).
    expect(queryClient.getQueryData(reservationKeys.active)).toEqual({
      items: [reservationPendingFixture],
      page: { limit: 5, next_cursor: null },
    });
  });
});
