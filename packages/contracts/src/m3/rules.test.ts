import { afterEach, expect, test } from 'vitest';
import {
  reservationCheckedInFixture,
  reservationCompletedFixture,
  reservationConfirmedFixture,
  reservationLaterConfirmedFixture,
  reservationPendingFixture,
} from '../fixtures/m3';
import { qrPhase } from './qr';
import {
  arrivalBounds,
  assignedSpace,
  holdWindowOpen,
  spaceMapQuery,
  arrivalOptions,
  blocksCreate,
  canChangeVehicle,
  cancelOutcome,
  ceil5,
  crossedThreshold,
  dayChips,
  defaultArrival,
  formatCountdown,
  lotDayKey,
  lotInstant,
  orderActive,
  pollDelayMs,
  secondsLeft,
  suggestNoSpaceArrival,
  toArrivalIso,
} from './rules';

const z = Date.parse;
const originalTz = process.env.TZ;
afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

test('ceil5 keeps a boundary and rounds anything else up', () => {
  expect(ceil5(z('2026-11-30T15:00:00.000Z'))).toBe(z('2026-11-30T15:00:00.000Z'));
  expect(ceil5(z('2026-11-30T15:00:00.001Z'))).toBe(z('2026-11-30T15:05:00Z'));
  expect(ceil5(z('2026-11-30T14:57:00Z'))).toBe(z('2026-11-30T15:00:00Z'));
});

test('arrival rules ignore the machine time zone', () => {
  for (const tz of ['Europe/Madrid', 'Pacific/Auckland', 'America/Los_Angeles']) {
    process.env.TZ = tz;
    expect(lotDayKey(z('2026-12-01T03:30:00Z'))).toBe('2026-11-30');
    expect(toArrivalIso(z('2026-12-01T15:00:00Z'))).toBe('2026-12-01T11:00:00-04:00');
    expect(toArrivalIso(z('2026-12-01T03:30:00Z'))).toBe('2026-11-30T23:30:00-04:00');
    expect(lotInstant('2026-12-01', 11, 0)).toBe(z('2026-12-01T15:00:00Z'));
    expect(dayChips(z('2026-12-01T02:00:00Z'))[0]).toBe('2026-11-30');
  }
});

test('arrivalBounds stops at 7 days', () => {
  const b = arrivalBounds(z('2026-11-30T13:02:00Z'));
  expect(b.earliest).toBe(z('2026-11-30T13:05:00Z'));
  expect(b.latest).toBe(z('2026-12-07T13:00:00Z'));
});

test('dayChips lists today and the next 7 lot days', () => {
  const chips = dayChips(z('2026-12-01T02:00:00Z'));
  expect(chips).toHaveLength(8);
  expect(chips[0]).toBe('2026-11-30');
  expect(chips[7]).toBe('2026-12-07');
});

test('arrivalOptions drops past marks today and marks beyond the horizon', () => {
  const now = z('2026-11-30T13:02:00Z'); // 09:02 local
  const today = arrivalOptions('2026-11-30', now);
  expect(today[0]).toEqual({ hour: 9, minutes: [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55] });
  expect(today.at(-1)?.hour).toBe(23);
  const last = arrivalOptions('2026-12-07', now); // latest is 09:00 local
  expect(last).toEqual([...Array(9).keys()].map((hour) => ({ hour, minutes: [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55] })).concat([{ hour: 9, minutes: [0] }]));
  expect(arrivalOptions('2026-12-08', now)).toEqual([]);
});

test('defaultArrival is ceil5(now + 30 min)', () => {
  expect(defaultArrival(z('2026-11-30T13:02:00Z'))).toBe(z('2026-11-30T13:35:00Z'));
  expect(suggestNoSpaceArrival(z('2026-11-30T13:02:00Z'))).toBe(z('2026-11-30T13:25:00Z'));
});

test('formatCountdown pads seconds', () => {
  expect(formatCountdown(545)).toBe('9:05');
  expect(formatCountdown(0)).toBe('0:00');
  expect(formatCountdown(600)).toBe('10:00');
});

test('secondsLeft never goes negative and rounds up', () => {
  const due = '2026-11-30T13:10:00Z';
  expect(secondsLeft(due, z(due) - 1)).toBe(1);
  expect(secondsLeft(due, z(due) + 5000)).toBe(0);
  expect(secondsLeft(due, z(due) - 600_000)).toBe(600);
});

test('crossedThreshold fires once per threshold', () => {
  expect(crossedThreshold(301, 300)).toBe(300);
  expect(crossedThreshold(300, 299)).toBeNull();
  expect(crossedThreshold(61, 59)).toBe(60);
  expect(crossedThreshold(1, 0)).toBe(0);
});

test('crossedThreshold announces the smallest threshold of a jump', () => {
  expect(crossedThreshold(301, 59)).toBe(60);
  expect(crossedThreshold(301, 0)).toBe(0);
  expect(crossedThreshold(61, 0)).toBe(0);
});

test('dayChips skips a day with no bookable mark', () => {
  const now = z('2026-12-01T03:58:00Z'); // 23:58 lot time on 11-30: ceil5 is already 00:00 on 12-01
  const chips = dayChips(now);
  expect(chips[0]).toBe('2026-12-01');
  expect(chips).not.toContain('2026-11-30');
  expect(chips.every((d) => arrivalOptions(d, now).length > 0)).toBe(true);
});

test('pollDelayMs defaults and clamps', () => {
  for (const v of [null, 'soon', '-5', '1e3', '']) expect(pollDelayMs(v)).toBe(2000);
  expect(pollDelayMs('0')).toBe(1000);
  expect(pollDelayMs('2')).toBe(2000);
  expect(pollDelayMs('120')).toBe(10000);
});

test('qrPhase at the window edges', () => {
  const from = z('2026-12-01T14:45:00Z');
  const until = z('2026-12-01T15:20:00Z');
  const w = { entry_valid_from: '2026-12-01T14:45:00Z', entry_valid_until: '2026-12-01T15:20:00Z' };
  const confirmed = { status: 'confirmed', ...w } as const;
  expect(qrPhase(confirmed, from - 1)).toBe('before');
  expect(qrPhase(confirmed, from)).toBe('open');
  expect(qrPhase(confirmed, until - 1)).toBe('open');
  expect(qrPhase(confirmed, until)).toBe('closed');
  expect(qrPhase({ status: 'checked_in', ...w }, until + 60_000)).toBe('inside');
  expect(qrPhase({ status: 'cancelled', ...w }, from)).toBeNull();
});

test('cancelOutcome at arrival - 1 ms and at arrival', () => {
  const arrival = z(reservationConfirmedFixture.arrival_at);
  expect(cancelOutcome(reservationConfirmedFixture, arrival - 1)).toBe('refund');
  expect(cancelOutcome(reservationConfirmedFixture, arrival)).toBe('no_refund');
  expect(cancelOutcome(reservationPendingFixture, arrival + 1)).toBe('no_charge');
  expect(cancelOutcome(reservationCompletedFixture, arrival - 1)).toBe('not_allowed');
  expect(cancelOutcome(reservationCheckedInFixture, arrival - 1)).toBe('not_allowed');
});

test('canChangeVehicle only while confirmed and before arrival', () => {
  const arrival = z(reservationConfirmedFixture.arrival_at);
  expect(canChangeVehicle(reservationConfirmedFixture, arrival - 1)).toBe(true);
  expect(canChangeVehicle(reservationConfirmedFixture, arrival)).toBe(false);
  expect(canChangeVehicle(reservationPendingFixture, arrival - 1)).toBe(false);
  expect(canChangeVehicle(reservationCheckedInFixture, arrival - 1)).toBe(false);
});

test('orderActive puts checked_in first and does not mutate', () => {
  const input = [reservationLaterConfirmedFixture, reservationCheckedInFixture];
  expect(orderActive(input).map((r) => r.status)).toEqual(['checked_in', 'confirmed']);
  expect(input[0]).toBe(reservationLaterConfirmedFixture);
  expect(orderActive([reservationLaterConfirmedFixture, reservationConfirmedFixture])[0]).toBe(reservationConfirmedFixture);
});

test('blocksCreate is true only for pending_payment and confirmed', () => {
  expect(blocksCreate(reservationPendingFixture)).toBe(true);
  expect(blocksCreate(reservationConfirmedFixture)).toBe(true);
  expect(blocksCreate(reservationCheckedInFixture)).toBe(false);
});

const e087 = { code: 'E087', kind: 'standard', level: { code: 'N2', name: 'Nivel 2' }, block: { code: 'A', name: 'Bloque A' } } as const;

test('assignedSpace: confirmed with a space is assigned; confirmed without is assigning; the rest are null', () => {
  expect(assignedSpace({ status: 'confirmed', space: e087 })).toEqual({ state: 'assigned', space: e087 });
  expect(assignedSpace({ status: 'confirmed', space: null })).toEqual({ state: 'assigning' });
  for (const status of ['pending_payment', 'checked_in', 'completed', 'cancelled', 'expired_unpaid', 'expired_no_show'] as const) {
    expect(assignedSpace({ status, space: e087 })).toBeNull();
    expect(assignedSpace({ status, space: null })).toBeNull();
  }
});

test('spaceMapQuery gives level and space codes', () => {
  expect(spaceMapQuery(e087)).toEqual({ level: 'N2', space: 'E087' });
});

test('holdWindowOpen is half-open: open at the start, closed at the end', () => {
  const w = { hold_window: { starts_at: '2026-12-01T14:45:00Z', ends_at: '2026-12-01T15:20:00Z' } };
  const start = Date.parse(w.hold_window.starts_at);
  const end = Date.parse(w.hold_window.ends_at);
  expect(holdWindowOpen(w, start - 1)).toBe(false);
  expect(holdWindowOpen(w, start)).toBe(true);
  expect(holdWindowOpen(w, end - 1)).toBe(true);
  expect(holdWindowOpen(w, end)).toBe(false);
});
