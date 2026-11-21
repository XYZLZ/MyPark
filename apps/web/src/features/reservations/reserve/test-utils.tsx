import { listBody, quoteFixture, reservationPendingFixture, successBody, vehicleFixture } from '@mypark/contracts/fixtures';
import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import esDO from '@/i18n/messages/es-DO.json';
import { notifyQuerySynchronously } from '@/testing/query';
import { jsonResponse, stubFetch } from '@/testing/fetch';

export const NOW = Date.parse('2026-11-30T13:02:00Z'); // 9:02 a. m. in Santo Domingo
export const LOT_ID = quoteFixture.lot_id;
export const R = esDO.reserve;

export const normalize = (text: string | null) => (text ?? '').replace(/[\s  ]+/g, ' ').trim();
export const quoteAt = (arrival_at: string, fee_cents = 15000) => ({
  ...quoteFixture,
  arrival_at,
  fee_cents,
  hold_window: { starts_at: arrival_at, ends_at: arrival_at },
});

/** The default answer: the arrival that was asked for, unchanged. */
export const echoQuote = (body: Record<string, unknown>) =>
  jsonResponse(200, successBody(quoteAt(new Date(Date.parse(String(body.arrival_at))).toISOString().replace('.000Z', 'Z'))));
export type Handlers = {
  vehicles?: Array<typeof vehicleFixture>;
  active?: unknown[];
  quote?: (body: Record<string, unknown>, signal: AbortSignal | null | undefined, call: number) => Response | Promise<Response>;
  create?: (body: Record<string, unknown>) => Response;
};

/** Routes the four endpoints the form talks to. */
export function api(handlers: Handlers = {}) {
  let quoteCalls = 0;
  const mock = stubFetch(async (url, init) => {
    const method = init.method ?? 'GET';
    if (url.startsWith('/api/v1/vehicles')) return jsonResponse(200, listBody(handlers.vehicles ?? [vehicleFixture], 5));
    if (url.startsWith('/api/v1/reservations/quote')) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return (handlers.quote ?? echoQuote)(body, init.signal, quoteCalls++);
    }
    if (url.startsWith('/api/v1/reservations?')) return jsonResponse(200, listBody(handlers.active ?? [], 5));
    if (method === 'POST' && url === '/api/v1/reservations') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return (handlers.create ?? (() => jsonResponse(201, successBody(reservationPendingFixture))))(body);
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
  const quotes = () => mock.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/reservations/quote'));
  return { mock, quotes };
}

export const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
export const hourSelect = () => screen.getByLabelText(R.time.hour) as HTMLSelectElement;
export const minuteSelect = () => screen.getByLabelText(R.time.minute) as HTMLSelectElement;

/** Fake timers, with query notifications delivered synchronously. Call once at the top of a test file. */
export function installFakeClock() {
  let restore: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    restore = notifyQuerySynchronously();
  });
  afterEach(() => {
    restore();
    vi.useRealTimers();
  });
}

/** Lets the mount queries and the first quote settle. */
export async function settle() {
  await advance(0);
  await advance(0);
}
