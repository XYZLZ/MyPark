import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEMO_TICKET_CODE, prestage, ticketRef, tomorrowAt10Lot } from './prestage.mjs';

const NOW = new Date('2026-12-10T15:00:00Z');
const json = (status, data) => new Response(JSON.stringify({ data, meta: {} }), { status, headers: { 'content-type': 'application/json' } });

/** A fake API + simulator. `routes` maps "METHOD path" (query included) to a handler. */
function fakeFetch(overrides = {}) {
  const calls = [];
  const routes = {
    'POST http://api/v1/auth/login': () => json(200, { access_token: 'tok-carla' }),
    'GET http://api/v1/reservations?scope=active&limit=5': () => json(200, []),
    'GET http://api/v1/lots': () => json(200, [{ id: 'lot-1' }]),
    'GET http://api/v1/vehicles': () => json(200, [{ id: 'veh-9', plate_normalized: 'A100003' }]),
    'POST http://api/v1/reservations': () => json(201, { id: 'res-1' }),
    'POST http://api/v1/reservations/res-1/pay': () => json(200, { id: 'res-1' }),
    'GET http://sim/control/events?after=0': () => json(200, []),
    'POST http://sim/control/cars': () => json(202, { car_id: 'car-000001' }),
    ...overrides,
  };
  const fetch = async (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${url}`;
    calls.push({ key, init, body: init.body ? JSON.parse(init.body) : undefined });
    const handler = routes[key];
    assert.ok(handler, `unexpected request ${key}`);
    return handler();
  };
  return { fetch, calls };
}

const deps = (fake, extra = {}) => ({
  api: 'http://api',
  password: 'demo-pass-123',
  fetch: fake.fetch,
  now: () => NOW,
  log: (l) => deps.logs.push(l),
  simulator: { url: 'http://sim', token: 'sim-token' },
  ...extra,
});
deps.logs = [];

test('tomorrowAt10Lot: 2026-12-18T03:30Z (23:30 lot, Dec 17) -> 2026-12-18T14:00:00.000Z', () => {
  assert.equal(tomorrowAt10Lot(new Date('2026-12-18T03:30:00Z')), '2026-12-18T14:00:00.000Z');
  assert.equal(tomorrowAt10Lot(new Date('2026-12-18T04:30:00Z')), '2026-12-19T14:00:00.000Z');
});

test('prestage signs in as carla, reserves A100003 for tomorrow 10:00 and pays with 4242', async () => {
  deps.logs = [];
  const fake = fakeFetch();
  const out = await prestage(deps(fake));
  assert.deepEqual(out, { skipped: false, reservationId: 'res-1', ticketCar: 'placed' });

  const byKey = Object.fromEntries(fake.calls.map((c) => [c.key, c]));
  assert.deepEqual(byKey['POST http://api/v1/auth/login'].body, { email: 'carla.demo@mypark.test', password: 'demo-pass-123', client_kind: 'web' });
  const create = byKey['POST http://api/v1/reservations'];
  assert.deepEqual(create.body, { lot_id: 'lot-1', vehicle_id: 'veh-9', arrival_at: '2026-12-11T14:00:00.000Z' });
  assert.equal(create.init.headers.authorization, 'Bearer tok-carla');
  assert.match(create.init.headers['idempotency-key'], /^[A-Za-z0-9_-]{8,64}$/);
  const pay = byKey['POST http://api/v1/reservations/res-1/pay'];
  assert.deepEqual(pay.body, { card_number: '4242 4242 4242 4242', exp_month: 12, exp_year: 2027, cvc: '123' });
  assert.match(pay.init.headers['idempotency-key'], /^[A-Za-z0-9_-]{8,64}$/);
  assert.match(deps.logs.at(-1), /^prestage: reserved res-1 for 2026-12-11T14:00:00.000Z$/);
});

test('prestage places the seed ticket car through the simulator control API', async () => {
  deps.logs = [];
  const fake = fakeFetch();
  await prestage(deps(fake));
  const inject = fake.calls.find((c) => c.key === 'POST http://sim/control/cars');
  assert.deepEqual(inject.body, { credential: 'ticket', ticket_code: DEMO_TICKET_CODE, hold: true });
  assert.equal(inject.init.headers['x-simulator-token'], 'sim-token');
  assert.ok(deps.logs.some((l) => l.startsWith('prestage: ticket car placed')));
});

test('prestage skips the ticket car, and says so, when the simulator already holds it', async () => {
  deps.logs = [];
  const fake = fakeFetch({
    'GET http://sim/control/events?after=0': () => json(200, [{ seq: 4, credential_ref: ticketRef(DEMO_TICKET_CODE) }]),
  });
  const out = await prestage(deps(fake));
  assert.equal(out.ticketCar, 'held');
  assert.ok(!fake.calls.some((c) => c.key === 'POST http://sim/control/cars'));
  assert.ok(deps.logs.includes('prestage: ticket car already held, skipped'));
});

test('prestage skips when carla already has an active reservation, but still places the ticket car', async () => {
  deps.logs = [];
  const fake = fakeFetch({
    'GET http://api/v1/reservations?scope=active&limit=5': () => json(200, [{ id: 'res-7' }]),
  });
  const out = await prestage(deps(fake));
  assert.deepEqual(out, { skipped: true, reservationId: 'res-7', ticketCar: 'placed' });
  assert.ok(!fake.calls.some((c) => c.key === 'POST http://api/v1/reservations'));
  assert.ok(fake.calls.some((c) => c.key === 'POST http://sim/control/cars'));
  assert.match(deps.logs.at(-1), /^prestage: skipped/);
});

test('prestage fails loudly on a non-2xx and never prints the card number', async () => {
  deps.logs = [];
  const fake = fakeFetch({
    'POST http://api/v1/reservations/res-1/pay': () =>
      new Response(JSON.stringify({ error: { code: 'payment.declined', message: 'card 4242 4242 4242 4242 declined' } }), { status: 402 }),
  });
  await assert.rejects(prestage(deps(fake)), (err) => {
    assert.match(err.message, /pay the reservation failed \(HTTP 402 payment\.declined\)/);
    assert.ok(!err.message.includes('4242'));
    return true;
  });
  assert.ok(deps.logs.every((l) => !l.includes('4242')));
});

test('prestage without a simulator config only does the reservation', async () => {
  deps.logs = [];
  const fake = fakeFetch();
  const out = await prestage(deps(fake, { simulator: undefined }));
  assert.equal(out.ticketCar, undefined);
  assert.ok(!fake.calls.some((c) => c.key.includes('/control/')));
});
