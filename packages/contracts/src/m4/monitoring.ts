import { z } from 'zod';
import { reasonSchema } from './admin';

/**
 * Admin monitoring of the M4 monitoring slice: reconciliation alerts, the admin
 * refund and the audit log. Responses are strict, like every response schema.
 * Request issue messages are `rule` or `rule:param`, the vocabulary the server
 * uses in `details.fields[].rule`.
 */

export const ALERT_KINDS = ['reservation_unadmitted', 'refund_failed', 'sensor_drift', 'stay_overrun', 'space_unassigned'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export const ALERT_STATES = ['open', 'resolved'] as const;
export type AlertState = (typeof ALERT_STATES)[number];

/** The `details.reason` codes of a `refund_failed` alert. */
export const REFUND_FAILED_REASONS = [
  'max_attempts',
  'finalize_failed',
  'apply_failed',
  'duplicate_charge',
  'orphan_charge',
  'gateway_inconsistent',
] as const;
export type RefundFailedReason = (typeof REFUND_FAILED_REASONS)[number];

/** Why an admin refund is refused (409 `payment.not_refundable`, and `RefundEligibility.reason`). */
export const NOT_REFUNDABLE_REASONS = [
  'not_gateway',
  'history',
  'pending',
  'refund_in_progress',
  'already_refunded',
  'already_returned',
  'no_open_alert',
] as const;
export type NotRefundableReason = (typeof NOT_REFUNDABLE_REASONS)[number];

/** The `entity_type` values the audit log holds, for the filter select. */
export const AUDIT_ENTITY_TYPES = [
  'analytics',
  'audit_log',
  'block',
  'device',
  'employee_card',
  'level',
  'lot',
  'lot_closure',
  'overflow_pass',
  'overflow_place',
  'payment',
  'policy_version',
  'reconciliation_alert',
  'reservation',
  'session',
  'space',
  'stay',
  'tariff_version',
  'user',
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

/** The action prefixes of the audit log, for the filter select. */
export const AUDIT_ACTION_PREFIXES = [
  'admin.',
  'alert.',
  'analytics.',
  'attendant.',
  'auth.',
  'block.',
  'card.',
  'device.',
  'gate.',
  'level.',
  'lot.',
  'overflow_pass.',
  'overflow_place.',
  'payment.',
  'policy.',
  'reservation.',
  'space.',
  'stay.',
  'tariff.',
  'user.',
] as const;
export type AuditActionPrefix = (typeof AUDIT_ACTION_PREFIXES)[number];

// Responses.

const alertKindSchema = z.enum(ALERT_KINDS);
const alertStateSchema = z.enum(ALERT_STATES);
const notRefundableReasonSchema = z.enum(NOT_REFUNDABLE_REASONS);

const resolverSchema = z.strictObject({ id: z.uuid(), email: z.string() });

const alertSummaryShape = {
  id: z.uuid(),
  kind: alertKindSchema,
  /** The `details.reason` code, or null. */
  reason: z.string().nullable(),
  state: alertStateSchema,
  opened_at: z.string(),
  resolved_at: z.string().nullable(),
  reservation_id: z.uuid().nullable(),
  stay_id: z.uuid().nullable(),
  payment_id: z.uuid().nullable(),
  /** The admin who resolved the alert. Null while open, when the system closed it, or when the account no longer exists. */
  resolved_by: resolverSchema.nullable(),
  /** True when the system resolved the alert. */
  automatic: z.boolean(),
};

export const alertSummarySchema = z.strictObject(alertSummaryShape);

/** `reason` is null exactly when `eligible`. */
export const refundEligibilitySchema = z
  .strictObject({
    payment_id: z.uuid(),
    amount_cents: z.number().int(),
    eligible: z.boolean(),
    reason: notRefundableReasonSchema.nullable(),
  })
  .superRefine((value, ctx) => {
    if (value.eligible && value.reason !== null) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'null_when_eligible' });
    }
    if (!value.eligible && value.reason === null) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'required_when_not_eligible' });
    }
  });

export const alertDetailSchema = z.strictObject({
  ...alertSummaryShape,
  /** The alert details as stored: public ids and short codes, all strings. */
  details: z.record(z.string(), z.string()),
  resolution_note: z.string().nullable(),
  /** Null unless the alert names a payment. */
  refund: refundEligibilitySchema.nullable(),
});

export const adminRefundResultSchema = z.strictObject({
  payment_id: z.uuid(),
  refund: z.strictObject({
    id: z.uuid(),
    status: z.literal('pending'),
    amount_cents: z.number().int(),
    reason: z.literal('admin_override'),
  }),
  resolved_alert_ids: z.array(z.uuid()),
});

export const auditEntrySchema = z.strictObject({
  /** An opaque cursor-shaped id. It is not secret. */
  id: z.string(),
  occurred_at: z.string(),
  actor: z.strictObject({
    kind: z.enum(['user', 'admin', 'system', 'anonymous']),
    id: z.uuid().nullable(),
    /** Set only for an admin actor. */
    email: z.string().nullable(),
  }),
  action: z.string(),
  entity_type: z.string().nullable(),
  entity_id: z.string().nullable(),
  reason: z.string().nullable(),
  before: z.record(z.string(), z.unknown()).nullable(),
  after: z.record(z.string(), z.unknown()).nullable(),
  request_id: z.string().nullable(),
});

/** The `details` of a 409 `payment.not_refundable`. */
export const paymentNotRefundableDetailsSchema = z.strictObject({ reason: notRefundableReasonSchema });

/** The `details` of a 409 `alert.already_resolved`. */
export const alertAlreadyResolvedDetailsSchema = z.strictObject({ resolved_at: z.string() });

// Requests.

export const resolveAlertRequestSchema = z.strictObject({ note: reasonSchema });

export const adminRefundRequestSchema = z.strictObject({
  reason: reasonSchema,
  alert_id: z.uuid().optional(),
});

export type AlertSummary = z.output<typeof alertSummarySchema>;
export type AlertDetail = z.output<typeof alertDetailSchema>;
export type RefundEligibility = z.output<typeof refundEligibilitySchema>;
export type AdminRefundResult = z.output<typeof adminRefundResultSchema>;
export type AuditEntry = z.output<typeof auditEntrySchema>;
export type PaymentNotRefundableDetails = z.output<typeof paymentNotRefundableDetailsSchema>;
export type AlertAlreadyResolvedDetails = z.output<typeof alertAlreadyResolvedDetailsSchema>;
export type ResolveAlertRequest = z.output<typeof resolveAlertRequestSchema>;
export type AdminRefundRequest = z.output<typeof adminRefundRequestSchema>;
