import { expect, test } from 'vitest';
import type { ZodType } from 'zod';
import {
  adminDevicesFixture,
  adminUserDetailFixture,
  adminUsersFixture,
  deletionBlockedErrorFixture,
  deviceSecretResultFixture,
  employeeCardsFixture,
  policyVersionsFixture,
  tariffVersionsFixture,
} from '../fixtures/m4';
import {
  DELETION_BLOCK_REASONS,
  DEVICE_KINDS,
  POLICY_BOUNDS,
  TARIFF_BOUNDS,
  adminDeviceSchema,
  adminUserDetailSchema,
  adminUserSummarySchema,
  createDeviceRequestSchema,
  createPolicyRequestSchema,
  createTariffRequestSchema,
  deletionBlockedDetailsSchema,
  deviceSecretResultSchema,
  employeeCardSchema,
  inviteAdminRequestSchema,
  policyVersionSchema,
  registerCardRequestSchema,
  suspendResultSchema,
  tariffVersionSchema,
} from './config';

function issues(result: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  return result.error?.issues.map((i) => [i.path.join('.'), i.message]);
}

const policy = {
  max_reservable_pct: 30,
  booking_horizon_days: 7,
  arrival_grace_min: 20,
  early_arrival_min: 15,
  payment_timeout_min: 10,
  max_active_per_user: 1,
  slot_min: 5,
  noshow_block_threshold: 3,
  noshow_window_days: 30,
  noshow_block_days: 7,
};

const tariff = {
  first_hour_cents: 5000,
  additional_hour_cents: 2500,
  daily_cap_cents: 40000,
  lost_ticket_cents: 50000,
  reservation_fee_cents: 15000,
  exit_grace_minutes: 10,
  post_payment_exit_minutes: 15,
};

const reason = 'Ajuste aprobado';

test('every m4 config fixture parses with its schema', () => {
  const table: [string, unknown, ZodType][] = [
    ['deviceSecretResult', deviceSecretResultFixture, deviceSecretResultSchema],
    ['deletionBlockedDetails', deletionBlockedErrorFixture.error.details, deletionBlockedDetailsSchema],
    ['adminUserDetail', adminUserDetailFixture, adminUserDetailSchema],
    ['suspendResult', { user: adminUserDetailFixture, cancelled_reservation_id: null, refund_id: null }, suspendResultSchema],
  ];
  for (const [name, fixture, schema] of table) {
    expect(schema.safeParse(fixture).success, name).toBe(true);
  }
  for (const row of tariffVersionsFixture) expect(tariffVersionSchema.safeParse(row).success, `tariff ${row.id}`).toBe(true);
  for (const row of policyVersionsFixture) expect(policyVersionSchema.safeParse(row).success, `policy ${row.id}`).toBe(true);
  for (const row of adminDevicesFixture) expect(adminDeviceSchema.safeParse(row).success, row.name).toBe(true);
  for (const row of employeeCardsFixture) expect(employeeCardSchema.safeParse(row).success, row.employee_code).toBe(true);
  for (const row of adminUsersFixture) expect(adminUserSummarySchema.safeParse(row).success, row.id).toBe(true);
});

test('fixture shapes: states, fleet devices and the secret length', () => {
  expect(tariffVersionsFixture.map((t) => t.state)).toEqual(['current', 'scheduled', 'past']);
  expect(adminDevicesFixture).toHaveLength(7);
  expect(adminDevicesFixture.filter((d) => d.fleet)).toHaveLength(6);
  expect(deviceSecretResultFixture.secret).toHaveLength(43);
  expect(deletionBlockedErrorFixture.error.code).toBe('account.deletion_blocked');
});

test('response schemas are strict', () => {
  expect(tariffVersionSchema.safeParse({ ...tariffVersionsFixture[0], extra: 1 }).success).toBe(false);
  expect(adminDeviceSchema.safeParse({ ...adminDevicesFixture[0], secret: 'x' }).success).toBe(false);
  expect(employeeCardSchema.safeParse({ ...employeeCardsFixture[0], card_uid: '04A32B11' }).success).toBe(false);
});

test('deviceSecretResultSchema needs a 43-character base64url secret', () => {
  expect(deviceSecretResultSchema.safeParse({ ...deviceSecretResultFixture, secret: 'short' }).success).toBe(false);
  expect(deviceSecretResultSchema.safeParse({ ...deviceSecretResultFixture, secret: `${'a'.repeat(42)}=` }).success).toBe(false);
});

test('adminUserSummarySchema accepts a deleted account with a null email', () => {
  expect(adminUserSummarySchema.safeParse({ ...adminUsersFixture[0], email: null, status: 'deleted' }).success).toBe(true);
});

test('adminUserDetailSchema caps reservations at 20', () => {
  const reservations = Array.from({ length: 21 }, () => adminUserDetailFixture.reservations[0]);
  expect(adminUserDetailSchema.safeParse({ ...adminUserDetailFixture, reservations }).success).toBe(false);
});

test('createPolicyRequestSchema: seed values ok; max_active_per_user 2 -> issue; early_arrival_min 12 -> multiple_of; 65 -> max', () => {
  expect(createPolicyRequestSchema.safeParse({ ...policy, reason }).success).toBe(true);
  expect(createPolicyRequestSchema.safeParse({ ...policy, reason, effective_from: '2026-12-01T10:00:00Z' }).success).toBe(true);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason, max_active_per_user: 2 }))).toEqual([['max_active_per_user', 'oneof:1']]);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason, slot_min: 10 }))).toEqual([['slot_min', 'oneof:5']]);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason, early_arrival_min: 12 }))).toEqual([['early_arrival_min', 'multiple_of:5']]);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason, arrival_grace_min: 65 }))).toEqual([['arrival_grace_min', 'max:60']]);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason, arrival_grace_min: 0 }))).toEqual([['arrival_grace_min', 'min:5']]);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason, booking_horizon_days: 31 }))).toEqual([['booking_horizon_days', 'max:30']]);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason, max_reservable_pct: 101 }))).toEqual([['max_reservable_pct', 'max:100']]);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason, noshow_block_days: 91 }))).toEqual([['noshow_block_days', 'max:90']]);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason, payment_timeout_min: 0 }))).toEqual([['payment_timeout_min', 'min:1']]);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason, noshow_block_threshold: 11 }))).toEqual([['noshow_block_threshold', 'max:10']]);
  expect(issues(createPolicyRequestSchema.safeParse({ ...policy, reason: 'ab' }))).toEqual([['reason', 'min:3']]);
  const { slot_min: _slot, ...missing } = policy;
  expect(issues(createPolicyRequestSchema.safeParse({ ...missing, reason }))).toEqual([['slot_min', 'required']]);
  expect(createPolicyRequestSchema.safeParse({ ...policy, reason, extra: 1 }).success).toBe(false);
});

test('createTariffRequestSchema: daily cap below first hour -> issue on daily_cap_cents; reservation fee 0 -> min', () => {
  expect(createTariffRequestSchema.safeParse({ ...tariff, reason }).success).toBe(true);
  expect(createTariffRequestSchema.safeParse({ ...tariff, reason, daily_cap_cents: 5000 }).success).toBe(true);
  expect(issues(createTariffRequestSchema.safeParse({ ...tariff, reason, daily_cap_cents: 4999 }))).toEqual([['daily_cap_cents', 'gte_field:first_hour_cents']]);
  expect(issues(createTariffRequestSchema.safeParse({ ...tariff, reason, reservation_fee_cents: 0 }))).toEqual([['reservation_fee_cents', 'min:100']]);
  expect(issues(createTariffRequestSchema.safeParse({ ...tariff, reason, first_hour_cents: -1 }))).toEqual([['first_hour_cents', 'min:0']]);
  expect(issues(createTariffRequestSchema.safeParse({ ...tariff, reason, lost_ticket_cents: 10_000_001 }))).toEqual([['lost_ticket_cents', 'max:10000000']]);
  expect(issues(createTariffRequestSchema.safeParse({ ...tariff, reason, exit_grace_minutes: 121 }))).toEqual([['exit_grace_minutes', 'max:120']]);
  expect(issues(createTariffRequestSchema.safeParse({ ...tariff, reason, post_payment_exit_minutes: 0 }))).toEqual([['post_payment_exit_minutes', 'min:1']]);
  expect(issues(createTariffRequestSchema.safeParse({ ...tariff, reason, additional_hour_cents: 1.5 }))).toEqual([['additional_hour_cents', 'integer']]);
  expect(issues(createTariffRequestSchema.safeParse({ ...tariff, reason, effective_from: 'tomorrow' }))).toEqual([['effective_from', 'pattern']]);
  expect(createTariffRequestSchema.safeParse({ ...tariff, reason: '  ' }).success).toBe(false);
});

test('the bounds constants match the schemas', () => {
  expect(TARIFF_BOUNDS.reservation_fee_cents).toEqual({ min: 100, max: 10_000_000 });
  expect(TARIFF_BOUNDS.post_payment_exit_minutes).toEqual({ min: 1, max: 120 });
  expect(POLICY_BOUNDS.early_arrival_min).toEqual({ min: 5, max: 60, multipleOf: 5 });
  expect(POLICY_BOUNDS.max_active_per_user).toEqual({ min: 1, max: 1 });
  expect(POLICY_BOUNDS.slot_min).toEqual({ min: 5, max: 5 });
});

test('deletionBlockedDetailsSchema rejects an empty or unknown reason', () => {
  expect(deletionBlockedDetailsSchema.safeParse({ reasons: [] }).success).toBe(false);
  expect(deletionBlockedDetailsSchema.safeParse({ reasons: ['other'] }).success).toBe(false);
  expect(deletionBlockedDetailsSchema.safeParse({ reasons: ['pending_refund', 'pending_refund'] }).success).toBe(false);
  expect(deletionBlockedDetailsSchema.safeParse({ reasons: [...DELETION_BLOCK_REASONS] }).success).toBe(true);
  expect(DELETION_BLOCK_REASONS).toEqual(['active_reservation', 'pending_payment', 'pending_refund']);
});

test('createDeviceRequestSchema: six kinds, name 1..60, reason', () => {
  expect(DEVICE_KINDS).toEqual(['podium', 'dispenser', 'entry_barrier', 'exit_barrier', 'pay_station', 'sensor_gateway']);
  expect(createDeviceRequestSchema.safeParse({ kind: 'podium', name: 'podium-2', reason }).success).toBe(true);
  expect(issues(createDeviceRequestSchema.safeParse({ kind: 'camera', name: 'x', reason }))).toEqual([['kind', 'oneof']]);
  expect(issues(createDeviceRequestSchema.safeParse({ kind: 'podium', name: '  ', reason }))).toEqual([['name', 'min:1']]);
  expect(issues(createDeviceRequestSchema.safeParse({ kind: 'podium', name: 'a'.repeat(61), reason }))).toEqual([['name', 'max:60']]);
});

test('registerCardRequestSchema: uid 8..40, holder 1..80, code 1..20', () => {
  const ok = { card_uid: '04:A3:2B:11', holder_name: 'Juan Pérez', employee_code: 'E-104', reason };
  expect(registerCardRequestSchema.safeParse(ok).success).toBe(true);
  expect(issues(registerCardRequestSchema.safeParse({ ...ok, card_uid: '04A3' }))).toEqual([['card_uid', 'min:8']]);
  expect(issues(registerCardRequestSchema.safeParse({ ...ok, card_uid: 'a'.repeat(41) }))).toEqual([['card_uid', 'max:40']]);
  expect(issues(registerCardRequestSchema.safeParse({ ...ok, holder_name: 'a'.repeat(81) }))).toEqual([['holder_name', 'max:80']]);
  expect(issues(registerCardRequestSchema.safeParse({ ...ok, employee_code: 'a'.repeat(21) }))).toEqual([['employee_code', 'max:20']]);
});

test('inviteAdminRequestSchema keeps the M1 bounds and has no reason', () => {
  const ok = { email: 'ana@example.com', first_name: 'Ana', last_name: 'Gómez' };
  expect(inviteAdminRequestSchema.safeParse(ok).success).toBe(true);
  expect(inviteAdminRequestSchema.safeParse({ ...ok, locale: 'en' }).success).toBe(true);
  expect(issues(inviteAdminRequestSchema.safeParse({ ...ok, email: 'nope' }))).toEqual([['email', 'email']]);
  expect(issues(inviteAdminRequestSchema.safeParse({ ...ok, first_name: 'a'.repeat(61) }))).toEqual([['first_name', 'max:60']]);
  expect(issues(inviteAdminRequestSchema.safeParse({ ...ok, last_name: 'a'.repeat(81) }))).toEqual([['last_name', 'max:80']]);
  expect(inviteAdminRequestSchema.safeParse({ ...ok, locale: 'fr' }).success).toBe(false);
  expect(inviteAdminRequestSchema.safeParse({ ...ok, reason }).success).toBe(false);
});
