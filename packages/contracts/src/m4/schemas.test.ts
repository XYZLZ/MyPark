import { expect, test } from 'vitest';
import type { ZodType } from 'zod';
import { lotFixture } from '../fixtures/m2';
import {
  adminDashboardFixture,
  adminLotFixture,
  adminReservationDetailFixture,
  adminReservationFixture,
  adminSpacesFixture,
  adminStayDetailFixture,
  adminStayFixture,
  lotClosureFixture,
} from '../fixtures/m4';
import { lotSchema } from '../m2/lot';
import {
  adminAlertsEventSchema,
  adminCancelRequestSchema,
  adminDashboardSchema,
  adminLotSchema,
  adminReservationDetailSchema,
  adminReservationEventSchema,
  adminReservationSchema,
  adminSpaceSchema,
  adminStayDetailSchema,
  adminStaySchema,
  lostTicketResultSchema,
  lotClosureSchema,
  reasonSchema,
  scheduleClosureRequestSchema,
  scheduleClosureResultSchema,
  systemStatusSchema,
  updateLotRequestSchema,
} from './admin';
import { WEEKDAYS, isAfter, openingHoursSchema } from './hours';

function issues(result: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  return result.error?.issues.map((i) => [i.path.join('.'), i.message]);
}

const day = { open: '08:00', close: '22:00' };
const weekly = Object.fromEntries(WEEKDAYS.map((d) => [d, day]));

const table: [string, unknown, ZodType][] = [
  ['adminReservation', adminReservationFixture, adminReservationSchema],
  ['adminReservationDetail', adminReservationDetailFixture, adminReservationDetailSchema],
  ['adminStay', adminStayFixture, adminStaySchema],
  ['adminStayDetail', adminStayDetailFixture, adminStayDetailSchema],
  ['lostTicketResult', { stay: adminStayDetailFixture, ticket_code: 'TK-7Q2M9X4K' }, lostTicketResultSchema],
  ['adminLot', adminLotFixture, adminLotSchema],
  ['lotClosure', lotClosureFixture, lotClosureSchema],
  ['scheduleClosureResult', { closure: lotClosureFixture, cancelled_confirmed: 2, cancelled_pending: 1 }, scheduleClosureResultSchema],
  ['adminDashboard', adminDashboardFixture, adminDashboardSchema],
  ['systemStatus', adminDashboardFixture.system, systemStatusSchema],
  ['adminAlertsEvent', { open_count: 1, latest: { id: adminReservationFixture.id, kind: 'refund_failed', opened_at: '2026-11-24T13:58:00Z' } }, adminAlertsEventSchema],
  ['adminAlertsEvent empty', { open_count: 0, latest: null }, adminAlertsEventSchema],
  ['adminReservationEvent', { id: adminReservationFixture.id, status: 'confirmed' }, adminReservationEventSchema],
];

test('every m4 fixture parses with its schema', () => {
  for (const [name, fixture, schema] of table) {
    const result = schema.safeParse(fixture);
    expect(result.success, name).toBe(true);
  }
  for (const space of adminSpacesFixture) {
    expect(adminSpaceSchema.safeParse(space).success, space.code).toBe(true);
  }
  expect(adminSpacesFixture).toHaveLength(280);
  expect(adminSpacesFixture[0]?.code).toBe('E001');
  expect(adminSpacesFixture[279]?.code).toBe('E280');
  expect(adminSpacesFixture.filter((s) => s.status === 'out_of_service')).toHaveLength(3);
});

test('response schemas are strict', () => {
  expect(adminReservationSchema.safeParse({ ...adminReservationFixture, extra: 1 }).success).toBe(false);
  expect(adminDashboardSchema.safeParse({ ...adminDashboardFixture, extra: 1 }).success).toBe(false);
});

test('adminReservationSchema accepts a deleted driver as null', () => {
  expect(adminReservationSchema.safeParse({ ...adminReservationFixture, driver: null }).success).toBe(true);
});

test('adminDashboardSchema caps recent reservations at 8', () => {
  const nine = Array.from({ length: 9 }, () => adminReservationFixture);
  expect(adminDashboardSchema.safeParse({ ...adminDashboardFixture, recent_reservations: nine }).success).toBe(false);
});

test('openingHoursSchema: always_open alone; weekly with all 7 days; close 24:00 ok', () => {
  expect(openingHoursSchema.safeParse({ always_open: true }).success).toBe(true);
  expect(openingHoursSchema.safeParse({ always_open: false, weekly }).success).toBe(true);
  const allDay = { ...weekly, sat: { open: '00:00', close: '24:00' }, sun: { closed: true } };
  expect(openingHoursSchema.safeParse({ always_open: false, weekly: allDay }).success).toBe(true);
});

test('openingHoursSchema rejects close <= open with rule after, 25:00 with pattern, missing day with required', () => {
  const equal = { ...weekly, mon: { open: '08:00', close: '08:00' } };
  expect(issues(openingHoursSchema.safeParse({ always_open: false, weekly: equal }))).toEqual([['weekly.mon.close', 'after:open']]);
  const before = { ...weekly, tue: { open: '10:00', close: '09:59' } };
  expect(issues(openingHoursSchema.safeParse({ always_open: false, weekly: before }))).toEqual([['weekly.tue.close', 'after:open']]);
  const late = { ...weekly, wed: { open: '08:00', close: '25:00' } };
  expect(issues(openingHoursSchema.safeParse({ always_open: false, weekly: late }))).toEqual([['weekly.wed.close', 'pattern']]);
  const { sun: _sun, ...six } = weekly;
  expect(issues(openingHoursSchema.safeParse({ always_open: false, weekly: six }))).toEqual([['weekly.sun', 'required']]);
});

test('isAfter compares zero-padded HH:MM strictly', () => {
  expect(isAfter('08:00', '22:00')).toBe(true);
  expect(isAfter('08:00', '24:00')).toBe(true);
  expect(isAfter('08:00', '08:00')).toBe(false);
  expect(isAfter('09:00', '08:59')).toBe(false);
});

test('reasonSchema trims and enforces 3..500', () => {
  expect(reasonSchema.parse('  roto  ')).toBe('roto');
  expect(issues(reasonSchema.safeParse('  ab  '))).toEqual([['', 'min:3']]);
  expect(issues(reasonSchema.safeParse(''))).toEqual([['', 'min:3']]);
  expect(reasonSchema.safeParse('a'.repeat(500)).success).toBe(true);
  expect(issues(reasonSchema.safeParse('a'.repeat(501)))).toEqual([['', 'max:500']]);
});

test('adminCancelRequestSchema requires refund full or none', () => {
  expect(adminCancelRequestSchema.safeParse({ reason: 'duplicada', refund: 'full' }).success).toBe(true);
  expect(issues(adminCancelRequestSchema.safeParse({ reason: 'duplicada', refund: 'half' }))).toEqual([['refund', 'oneof']]);
});

test('scheduleClosureRequestSchema: ends_at optional, must be after starts_at', () => {
  const base = { starts_at: '2026-12-01T14:00:00Z', reason: 'Mantenimiento' };
  expect(scheduleClosureRequestSchema.safeParse(base).success).toBe(true);
  expect(scheduleClosureRequestSchema.safeParse({ ...base, ends_at: '2026-12-01T18:00:00Z' }).success).toBe(true);
  expect(issues(scheduleClosureRequestSchema.safeParse({ ...base, ends_at: '2026-12-01T14:00:00Z' }))).toEqual([['ends_at', 'after:starts_at']]);
  expect(issues(scheduleClosureRequestSchema.safeParse({ ...base, ends_at: '2026-12-01T13:00:00Z' }))).toEqual([['ends_at', 'after:starts_at']]);
});

test('updateLotRequestSchema bounds name, address and coordinates; weekly follows always_open', () => {
  const ok = {
    name: 'Parqueo',
    address: 'Calle 1',
    latitude: 18.47,
    longitude: -69.88,
    opening_hours: { always_open: true },
    reason: 'Nuevo horario',
  };
  expect(updateLotRequestSchema.safeParse(ok).success).toBe(true);
  expect(updateLotRequestSchema.safeParse({ ...ok, latitude: null, longitude: null }).success).toBe(true);
  expect(issues(updateLotRequestSchema.safeParse({ ...ok, name: '' }))).toEqual([['name', 'min:1']]);
  expect(issues(updateLotRequestSchema.safeParse({ ...ok, address: 'a'.repeat(201) }))).toEqual([['address', 'max:200']]);
  expect(issues(updateLotRequestSchema.safeParse({ ...ok, latitude: 91 }))).toEqual([['latitude', 'max:90']]);
  expect(issues(updateLotRequestSchema.safeParse({ ...ok, opening_hours: { always_open: false } }))).toEqual([['opening_hours.weekly', 'required']]);
  expect(issues(updateLotRequestSchema.safeParse({ ...ok, opening_hours: { always_open: true, weekly } }))).toEqual([['opening_hours.weekly', 'excluded_unless']]);
  expect(updateLotRequestSchema.safeParse({ ...ok, opening_hours: { always_open: false, weekly } }).success).toBe(true);
});

test('lotSchema still parses an M2 lot without weekly, and a weekly one', () => {
  expect(lotSchema.safeParse(lotFixture).success).toBe(true);
  expect(lotSchema.safeParse({ ...lotFixture, opening_hours: { always_open: false, weekly } }).success).toBe(true);
  expect(lotSchema.safeParse({ ...lotFixture, opening_hours: { always_open: true, extra: 1 } }).success).toBe(false);
});

test('adminReservationDetailSchema carries the space, accessible and a space history with a closed reason', () => {
  expect(adminReservationDetailFixture.space_history[0]).toMatchObject({ from: 'E117', to: 'E121', reason: 'occupied' });
  expect(adminReservationDetailSchema.safeParse(adminReservationDetailFixture).success).toBe(true);
  const entry = adminReservationDetailFixture.space_history[0]!;
  expect(adminReservationDetailSchema.safeParse({ ...adminReservationDetailFixture, space_history: [{ ...entry, reason: 'kind_changed' }] }).success).toBe(true);
  expect(adminReservationDetailSchema.safeParse({ ...adminReservationDetailFixture, space_history: [{ ...entry, reason: 'bored' }] }).success).toBe(false);
  expect(adminReservationDetailSchema.safeParse({ ...adminReservationDetailFixture, space_history: [{ ...entry, from: null }] }).success).toBe(true);
});
