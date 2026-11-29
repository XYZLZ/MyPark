import { expect, test } from 'vitest';
import type { ZodType } from 'zod';
import {
  adminRefundResultFixture,
  alertAlreadyResolvedErrorFixture,
  alertAutoResolvedFixture,
  alertDetailDriftFixture,
  alertDetailDuplicateChargeFixture,
  alertDetailFinalizeFailedFixture,
  alertDetailOverrunFixture,
  alertListFixture,
  alertResolvedFixture,
  alertResolvedListFixture,
  auditPageFixture,
  paymentNotRefundableErrorFixture,
} from '../fixtures/m4';
import {
  ALERT_KINDS,
  ALERT_STATES,
  AUDIT_ACTION_PREFIXES,
  AUDIT_ENTITY_TYPES,
  NOT_REFUNDABLE_REASONS,
  REFUND_FAILED_REASONS,
  adminRefundRequestSchema,
  adminRefundResultSchema,
  alertAlreadyResolvedDetailsSchema,
  alertDetailSchema,
  alertSummarySchema,
  auditEntrySchema,
  paymentNotRefundableDetailsSchema,
  refundEligibilitySchema,
  resolveAlertRequestSchema,
} from './monitoring';

function issues(result: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  return result.error?.issues.map((i) => [i.path.join('.'), i.message]);
}

function parses(schema: ZodType, value: unknown): boolean {
  return schema.safeParse(value).success;
}

test('every m4 monitoring fixture parses with its schema', () => {
  for (const alert of [...alertListFixture, ...alertResolvedListFixture]) expect(parses(alertSummarySchema, alert)).toBe(true);
  for (const detail of [
    alertDetailDuplicateChargeFixture,
    alertDetailFinalizeFailedFixture,
    alertDetailDriftFixture,
    alertDetailOverrunFixture,
    alertResolvedFixture,
    alertAutoResolvedFixture,
  ]) {
    expect(parses(alertDetailSchema, detail)).toBe(true);
  }
  expect(parses(adminRefundResultSchema, adminRefundResultFixture)).toBe(true);
  for (const entry of auditPageFixture) expect(parses(auditEntrySchema, entry)).toBe(true);
  expect(parses(paymentNotRefundableDetailsSchema, paymentNotRefundableErrorFixture.error.details)).toBe(true);
  expect(parses(alertAlreadyResolvedDetailsSchema, alertAlreadyResolvedErrorFixture.error.details)).toBe(true);
});

test('fixture shapes: one open alert per kind, the duplicate charge refundable, an auto-resolved alert has no resolver', () => {
  expect(new Set(alertListFixture.map((a) => a.kind))).toEqual(new Set(ALERT_KINDS));
  expect(alertListFixture.every((a) => a.state === 'open' && a.resolved_at === null)).toBe(true);
  expect(alertListFixture.find((a) => a.kind === 'refund_failed')?.reason).toBe('duplicate_charge');
  expect(alertDetailDuplicateChargeFixture.refund).toMatchObject({ eligible: true, amount_cents: 15000, reason: null });
  expect(alertDetailFinalizeFailedFixture.refund).toMatchObject({ eligible: false, reason: 'already_returned' });
  expect(alertDetailDriftFixture.refund).toBeNull();
  expect(alertResolvedFixture.resolved_by).not.toBeNull();
  expect(alertResolvedFixture.resolution_note).not.toBeNull();
  expect(alertAutoResolvedFixture).toMatchObject({ automatic: true, resolved_by: null });
  expect(alertResolvedListFixture.map((a) => a.automatic)).toEqual([true, false]);
  expect(paymentNotRefundableErrorFixture.error.details.reason).toBe('history');
  expect(auditPageFixture).toHaveLength(3);
  expect(auditPageFixture.some((e) => e.actor.kind === 'user' && e.actor.email === null)).toBe(true);
});

test('refundEligibility: reason is null exactly when eligible', () => {
  const base = { payment_id: alertDetailDuplicateChargeFixture.refund.payment_id, amount_cents: 15000 };
  expect(parses(refundEligibilitySchema, { ...base, eligible: true, reason: null })).toBe(true);
  expect(parses(refundEligibilitySchema, { ...base, eligible: false, reason: 'history' })).toBe(true);
  expect(issues(refundEligibilitySchema.safeParse({ ...base, eligible: true, reason: 'history' }))).toEqual([['reason', 'null_when_eligible']]);
  expect(issues(refundEligibilitySchema.safeParse({ ...base, eligible: false, reason: null }))).toEqual([['reason', 'required_when_not_eligible']]);
  expect(parses(refundEligibilitySchema, { ...base, eligible: false, reason: 'because' })).toBe(false);
});

test('alertDetailSchema rejects a non-string details value', () => {
  expect(parses(alertDetailSchema, { ...alertDetailDriftFixture, details: { ...alertDetailDriftFixture.details, occupied: 3 } })).toBe(false);
  expect(parses(alertDetailSchema, { ...alertDetailDriftFixture, extra: 1 })).toBe(false);
});

test('alertSummarySchema is strict and carries the resolver and the automatic flag', () => {
  const { details: _d, resolution_note: _n, refund: _f, ...summary } = alertResolvedFixture;
  expect(parses(alertSummarySchema, summary)).toBe(true);
  expect(parses(alertSummarySchema, { ...summary, extra: 1 })).toBe(false);
  const { resolved_by: _r, ...withoutResolver } = summary;
  expect(parses(alertSummarySchema, withoutResolver)).toBe(false);
  expect(parses(alertSummarySchema, alertResolvedListFixture[0])).toBe(true);
});

test('adminRefundRequestSchema: reason 3..500 after trim; unknown key is an issue', () => {
  expect(parses(adminRefundRequestSchema, { reason: '  duplicate charge  ' })).toBe(true);
  expect(adminRefundRequestSchema.parse({ reason: '  abc  ' }).reason).toBe('abc');
  expect(parses(adminRefundRequestSchema, { reason: 'abc', alert_id: alertDetailDuplicateChargeFixture.id })).toBe(true);
  expect(issues(adminRefundRequestSchema.safeParse({ reason: ' ab ' }))).toEqual([['reason', 'min:3']]);
  expect(issues(adminRefundRequestSchema.safeParse({ reason: 'a'.repeat(501) }))).toEqual([['reason', 'max:500']]);
  expect(parses(adminRefundRequestSchema, { reason: 'a'.repeat(500) })).toBe(true);
  expect(parses(adminRefundRequestSchema, { reason: 'abc', alert_id: 'not-a-uuid' })).toBe(false);
  expect(parses(adminRefundRequestSchema, { reason: 'abc', extra: 1 })).toBe(false);
});

test('resolveAlertRequestSchema: note 3..500 after trim; unknown key is an issue', () => {
  expect(resolveAlertRequestSchema.parse({ note: '  fixed by hand  ' }).note).toBe('fixed by hand');
  expect(issues(resolveAlertRequestSchema.safeParse({ note: '  ' }))).toEqual([['note', 'min:3']]);
  expect(issues(resolveAlertRequestSchema.safeParse({}))).toEqual([['note', 'required']]);
  expect(parses(resolveAlertRequestSchema, { note: 'abc', reason: 'x' })).toBe(false);
});

test('auditEntrySchema accepts a system actor with null id and email', () => {
  const system = auditPageFixture.find((e) => e.actor.kind === 'system');
  expect(system).toBeDefined();
  expect(system?.actor).toEqual({ kind: 'system', id: null, email: null });
  expect(parses(auditEntrySchema, system)).toBe(true);
  expect(parses(auditEntrySchema, { ...auditPageFixture[0], actor: { kind: 'robot', id: null, email: null } })).toBe(false);
  expect(parses(auditEntrySchema, { ...auditPageFixture[0], ip: '10.0.0.1' })).toBe(false);
});

test('adminRefundResultSchema pins the refund to a pending admin_override', () => {
  expect(parses(adminRefundResultSchema, { ...adminRefundResultFixture, refund: { ...adminRefundResultFixture.refund, status: 'succeeded' } })).toBe(false);
  expect(parses(adminRefundResultSchema, { ...adminRefundResultFixture, refund: { ...adminRefundResultFixture.refund, reason: 'cancelled_before_arrival' } })).toBe(false);
});

test('constants carry the contract values', () => {
  expect(ALERT_KINDS).toEqual(['reservation_unadmitted', 'refund_failed', 'sensor_drift', 'stay_overrun', 'space_unassigned']);
  expect(ALERT_STATES).toEqual(['open', 'resolved']);
  expect(REFUND_FAILED_REASONS).toEqual(['max_attempts', 'finalize_failed', 'apply_failed', 'duplicate_charge', 'orphan_charge', 'gateway_inconsistent']);
  expect(NOT_REFUNDABLE_REASONS).toEqual(['not_gateway', 'history', 'pending', 'refund_in_progress', 'already_refunded', 'already_returned', 'no_open_alert']);
  expect(AUDIT_ENTITY_TYPES).toContain('audit_log');
  expect(AUDIT_ENTITY_TYPES).toContain('reconciliation_alert');
  expect([...AUDIT_ENTITY_TYPES]).toEqual([...AUDIT_ENTITY_TYPES].sort());
  expect(AUDIT_ACTION_PREFIXES).toHaveLength(20);
  expect(AUDIT_ACTION_PREFIXES).toContain('attendant.');
  expect(AUDIT_ACTION_PREFIXES).toContain('overflow_pass.');
  expect(AUDIT_ACTION_PREFIXES.every((p) => /^[a-z_]+\.$/.test(p))).toBe(true);
  expect([...AUDIT_ACTION_PREFIXES]).toEqual([...AUDIT_ACTION_PREFIXES].sort());
});
