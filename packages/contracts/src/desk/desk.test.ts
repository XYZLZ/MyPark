import { describe, expect, test } from 'vitest';
import {
  arrivalExceptionRequestSchema,
  attendantMeSchema,
  deskEntrySchema,
  deskTicketRequestSchema,
  deskTicketResultSchema,
  groupCode,
  overflowPassResultSchema,
  overflowPassSchema,
  passQrPayload,
  passScanResultSchema,
} from '../index';
import { adminReservationDetailSchema } from '../m4/admin';
import { overflowPlaceSchema } from '../spaces/admin';
import {
  adminReservationDetailFixture,
  arrivalExceptionFixture,
  attendantMeFixture,
  deskEntryFixtures,
  deskTicketResultFixture,
  overflowPassFixture,
  overflowPassResultFixture,
  overflowPlacesFixture,
  passScanOkFixture,
  reopenableReservationDetailFixture,
} from '../fixtures';

const ticket = { plate: 'A123456', delivery: 'print', reason: 'Boleto perdido' } as const;

function issues(result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  return (result.error?.issues ?? []).map((i) => `${i.path.join('.')}:${i.message}`);
}

test('groupCode groups 16 characters by four and leaves other input alone', () => {
  expect(groupCode('ABCDEFGHJKMNPQRS')).toBe('ABCD-EFGH-JKMN-PQRS');
  expect(groupCode('ABCD-EFGH-JKMN-PQRS')).toBe('ABCD-EFGH-JKMN-PQRS');
  expect(groupCode('ABC')).toBe('ABC');
  expect(groupCode('')).toBe('');
});

test('groupCode leaves 15 and 17 characters and separators or spaces inside 16 alone, and keeps case', () => {
  expect(groupCode('ABCDEFGHJKMNPQR')).toBe('ABCDEFGHJKMNPQR');
  expect(groupCode('ABCDEFGHJKMNPQRST')).toBe('ABCDEFGHJKMNPQRST');
  expect(groupCode('ABCD EFGH JKMN PQRS')).toBe('ABCD EFGH JKMN PQRS');
  expect(groupCode('ABCDEFGH-JKMNPQRS')).toBe('ABCDEFGH-JKMNPQRS');
  expect(groupCode('abcdefghjkmnpqrs')).toBe('abcd-efgh-jkmn-pqrs');
});

test('passQrPayload strips dashes and prefixes MPPASS:', () => {
  expect(passQrPayload('ABCD-EFGH-JKMN-PQRS')).toBe('MPPASS:ABCDEFGHJKMNPQRS');
  expect(passQrPayload('ABCDEFGHJKMNPQRS')).toBe('MPPASS:ABCDEFGHJKMNPQRS');
});

describe('deskTicketRequestSchema', () => {
  test('requires email when delivery is email, not when print', () => {
    expect(deskTicketRequestSchema.safeParse(ticket).success).toBe(true);
    expect(issues(deskTicketRequestSchema.safeParse({ ...ticket, delivery: 'email' }))).toEqual(['email:required']);
    expect(deskTicketRequestSchema.safeParse({ ...ticket, delivery: 'email', email: 'a@b.do', locale: 'en' }).success).toBe(true);
  });

  test('print delivery still validates an email that is present', () => {
    expect(deskTicketRequestSchema.safeParse({ ...ticket, email: 'nope' }).success).toBe(false);
    expect(deskTicketRequestSchema.safeParse({ ...ticket, email: 'a@b.do' }).success).toBe(true);
  });

  test('refuses a 16-character plate and a 2-character reason', () => {
    expect(issues(deskTicketRequestSchema.safeParse({ ...ticket, plate: 'A'.repeat(16) }))).toContain('plate:max:15');
    expect(issues(deskTicketRequestSchema.safeParse({ ...ticket, reason: 'ab' }))).toContain('reason:min:3');
  });
});

test('arrivalExceptionRequestSchema accepts 5..30 by 5 and refuses 7', () => {
  for (const m of [5, 10, 15, 20, 25, 30]) {
    expect(arrivalExceptionRequestSchema.safeParse({ reason: 'Fila', reopen_minutes: m }).success).toBe(true);
  }
  expect(arrivalExceptionRequestSchema.safeParse({ reason: 'Fila', reopen_minutes: 7 }).success).toBe(false);
  expect(arrivalExceptionRequestSchema.parse({ reason: 'Fila' }).reopen_minutes).toBe(15);
});

test('adminReservationDetailSchema refuses a missing reopenable_until; overflowPlaceSchema refuses a missing inside', () => {
  const { reopenable_until: _r, ...noReopen } = adminReservationDetailFixture;
  expect(adminReservationDetailSchema.safeParse(noReopen).success).toBe(false);
  const { inside: _i, ...noInside } = overflowPlacesFixture[0]!;
  expect(overflowPlaceSchema.safeParse(noInside).success).toBe(false);
});

test('passScanResultSchema accepts pass null for unknown', () => {
  expect(passScanResultSchema.safeParse({ outcome: 'unknown', pass: null, next_action: null }).success).toBe(true);
  expect(passScanResultSchema.safeParse({ outcome: 'bogus', pass: null, next_action: null }).success).toBe(false);
});

test('every fixture parses with its strict schema', () => {
  expect(deskTicketResultSchema.parse(deskTicketResultFixture).ticket_code).toBe('ABCDEFGHJKMNPQRS');
  expect(overflowPassSchema.parse(overflowPassFixture).status).toBe('issued');
  expect(overflowPassResultSchema.parse(overflowPassResultFixture).pass_code).toHaveLength(16);
  expect(deskEntryFixtures.map((e) => deskEntrySchema.parse(e).kind)).toEqual(['ticket', 'ticket', 'pass']);
  expect(attendantMeSchema.parse(attendantMeFixture).place.capacity).toBe(20);
  expect(passScanResultSchema.parse(passScanOkFixture).outcome).toBe('ok');
  expect(adminReservationDetailSchema.parse(reopenableReservationDetailFixture).status).toBe('expired_no_show');
  expect(adminReservationDetailSchema.parse({ ...adminReservationDetailFixture, arrival_exception: arrivalExceptionFixture }).arrival_exception?.reopen_minutes).toBe(10);
});
