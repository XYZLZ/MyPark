// Stages what the seed cannot create, through the live API and the simulator
// control API (plan D8, R2):
//   - the event driver's reservation for tomorrow 10:00 lot time, paid with the
//     test card;
//   - the seed's pre-staged ticket car, parked inside the simulator.
// Run after a reset (see reset.mjs). Both steps are idempotent.
import { createHash, randomUUID } from 'node:crypto';

// Mirrors apps/server/internal/demo: EventDriver and TicketCode. They are
// dev-only constants (only a hash of the ticket code is stored).
export const EVENT_DRIVER_EMAIL = 'carla.demo@mypark.test';
export const EVENT_DRIVER_PLATE = 'A100003';
export const DEMO_TICKET_CODE = 'DEM0PA1DEX1T0001';
export const DEFAULT_DEMO_PASSWORD = 'mypark-demo-2026';

const LOT_UTC_OFFSET_HOURS = -4; // America/Santo_Domingo has no DST
const TEST_CARD = '4242 4242 4242 4242';
const HOUR_MS = 3_600_000;

/** UTC ISO time of 10:00 lot time on the next lot day (UTC-4). */
export function tomorrowAt10Lot(now) {
  const lot = new Date(now.getTime() + LOT_UTC_OFFSET_HOURS * HOUR_MS);
  const arrivalUtcMs = Date.UTC(lot.getUTCFullYear(), lot.getUTCMonth(), lot.getUTCDate() + 1, 10) - LOT_UTC_OFFSET_HOURS * HOUR_MS;
  return new Date(arrivalUtcMs).toISOString();
}

/** The event log's stand-in for a token: sha256:<12 hex> (simulator car.go tokenRef). */
export function ticketRef(code) {
  return `sha256:${createHash('sha256').update(code).digest('hex').slice(0, 12)}`;
}

/** A failed step. It names the step, the status and the API error code, never a body. */
async function fail(step, res) {
  let code = '';
  try {
    code = (await res.json())?.error?.code ?? '';
  } catch {
    // not JSON
  }
  throw new Error(`prestage: ${step} failed (HTTP ${res.status}${code ? ` ${code}` : ''})`);
}

function makeCall(fetch, base, defaultHeaders) {
  return async (step, method, path, { body, headers, ok = [200] } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { accept: 'application/json', ...defaultHeaders, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!ok.includes(res.status)) await fail(step, res);
    return (await res.json()).data;
  };
}

/** Places the seed's ticket car through the simulator control API unless it is already there. */
async function placeTicketCar({ simulator, ticketCode, fetch, log }) {
  const call = makeCall(fetch, simulator.url.replace(/\/+$/, ''), { 'x-simulator-token': simulator.token });
  const ref = ticketRef(ticketCode);
  let after = 0;
  for (;;) {
    const entries = await call('read the simulator events', 'GET', `/control/events?after=${after}`);
    if (entries.some((e) => e.credential_ref === ref)) {
      log('prestage: ticket car already held, skipped');
      return 'held';
    }
    if (entries.length < 500) break;
    after = entries.at(-1).seq;
  }
  const car = await call('place the ticket car', 'POST', '/control/cars', {
    body: { credential: 'ticket', ticket_code: ticketCode, hold: true },
    ok: [202],
  });
  log(`prestage: ticket car placed (${car.car_id})`);
  return 'placed';
}

/**
 * @param {{ api: string, password: string, fetch: typeof fetch, now: () => Date, log: (line: string) => void,
 *   simulator?: { url: string, token: string }, ticketCode?: string }} deps
 * @returns {Promise<{ skipped: boolean, reservationId?: string, ticketCar?: 'placed' | 'held' }>}
 */
export async function prestage({ api, password, fetch, now, log, simulator, ticketCode = DEMO_TICKET_CODE }) {
  const ticketCar = simulator ? await placeTicketCar({ simulator, ticketCode, fetch, log }) : undefined;

  const anon = makeCall(fetch, api.replace(/\/+$/, ''), {});
  const session = await anon('sign in', 'POST', '/v1/auth/login', {
    body: { email: EVENT_DRIVER_EMAIL, password, client_kind: 'web' },
  });
  const call = makeCall(fetch, api.replace(/\/+$/, ''), { authorization: `Bearer ${session.access_token}` });

  const active = await call('list the active reservations', 'GET', '/v1/reservations?scope=active&limit=5');
  if (active.length > 0) {
    log(`prestage: skipped, ${EVENT_DRIVER_EMAIL} already has an active reservation (${active[0].id})`);
    return { skipped: true, reservationId: active[0].id, ticketCar };
  }

  const lots = await call('list the lots', 'GET', '/v1/lots');
  const vehicles = await call('list the vehicles', 'GET', '/v1/vehicles');
  const vehicle = vehicles.find((v) => v.plate_normalized === EVENT_DRIVER_PLATE);
  if (!lots[0] || !vehicle) throw new Error(`prestage: no lot or no vehicle ${EVENT_DRIVER_PLATE} (was the demo seeded?)`);

  const arrivalAt = tomorrowAt10Lot(now());
  const created = await call('create the reservation', 'POST', '/v1/reservations', {
    body: { lot_id: lots[0].id, vehicle_id: vehicle.id, arrival_at: arrivalAt },
    headers: { 'idempotency-key': `demo-create-${randomUUID()}` },
    ok: [201],
  });
  // PayRequest has no holder field (additionalProperties: false), so none is sent.
  await call('pay the reservation', 'POST', `/v1/reservations/${created.id}/pay`, {
    body: { card_number: TEST_CARD, exp_month: 12, exp_year: now().getUTCFullYear() + 1, cvc: '123' },
    headers: { 'idempotency-key': `demo-pay-${randomUUID()}` },
    ok: [200, 202],
  });
  log(`prestage: reserved ${created.id} for ${arrivalAt}`);
  return { skipped: false, reservationId: created.id, ticketCar };
}
