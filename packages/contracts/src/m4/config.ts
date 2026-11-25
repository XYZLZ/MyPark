import { z } from 'zod';
import { emailField, firstNameField, lastNameField } from '../m1/fields';
import { adminDriverSchema, adminReservationSchema, reasonSchema } from './admin';

/**
 * Admin read models and requests of the M4 config slice: tariff and policy
 * versions, devices, employee cards and users. Responses are strict, like
 * every response schema. Request issue messages are `rule` or `rule:param`,
 * the vocabulary the server uses in `details.fields[].rule`.
 */

export const DEVICE_KINDS = ['podium', 'dispenser', 'entry_barrier', 'exit_barrier', 'pay_station', 'sensor_gateway'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/** The order the server reports `account.deletion_blocked` reasons in. */
export const DELETION_BLOCK_REASONS = ['active_reservation', 'pending_payment', 'pending_refund'] as const;
export type DeletionBlockReason = (typeof DELETION_BLOCK_REASONS)[number];

const MAX_CENTS = 10_000_000;

/** Bounds of the tariff form (field names are the JSON names). Mirrors `TariffValues` in openapi.yaml and the Go validator. */
export const TARIFF_BOUNDS = {
  first_hour_cents: { min: 0, max: MAX_CENTS },
  additional_hour_cents: { min: 0, max: MAX_CENTS },
  daily_cap_cents: { min: 0, max: MAX_CENTS },
  lost_ticket_cents: { min: 0, max: MAX_CENTS },
  reservation_fee_cents: { min: 100, max: MAX_CENTS },
  exit_grace_minutes: { min: 0, max: 120 },
  post_payment_exit_minutes: { min: 1, max: 120 },
} as const;

/** Bounds of the policy form. Phase 1 fixes `max_active_per_user` at 1 and `slot_min` at 5. */
export const POLICY_BOUNDS = {
  max_reservable_pct: { min: 0, max: 100 },
  booking_horizon_days: { min: 1, max: 30 },
  arrival_grace_min: { min: 5, max: 60, multipleOf: 5 },
  early_arrival_min: { min: 5, max: 60, multipleOf: 5 },
  payment_timeout_min: { min: 1, max: 30 },
  max_active_per_user: { min: 1, max: 1 },
  slot_min: { min: 5, max: 5 },
  noshow_block_threshold: { min: 1, max: 10 },
  noshow_window_days: { min: 1, max: 90 },
  noshow_block_days: { min: 1, max: 90 },
} as const;

// Responses.

const versionStateSchema = z.enum(['current', 'scheduled', 'superseded', 'past']);

const tariffValuesShape = {
  first_hour_cents: z.number(),
  additional_hour_cents: z.number(),
  daily_cap_cents: z.number(),
  lost_ticket_cents: z.number(),
  reservation_fee_cents: z.number(),
  exit_grace_minutes: z.number(),
  post_payment_exit_minutes: z.number(),
};

const policyValuesShape = {
  max_reservable_pct: z.number(),
  booking_horizon_days: z.number(),
  arrival_grace_min: z.number(),
  early_arrival_min: z.number(),
  payment_timeout_min: z.number(),
  max_active_per_user: z.number(),
  slot_min: z.number(),
  noshow_block_threshold: z.number(),
  noshow_window_days: z.number(),
  noshow_block_days: z.number(),
};

const versionMetaShape = {
  /** An integer version number. It appears only in bodies and is never used in a URL. */
  id: z.number().int(),
  effective_from: z.string(),
  created_at: z.string(),
  /** Null for a seeded version or a deleted account. */
  created_by: adminDriverSchema.nullable(),
  state: versionStateSchema,
};

export const tariffValuesSchema = z.strictObject(tariffValuesShape);
export const tariffVersionSchema = z.strictObject({ ...tariffValuesShape, ...versionMetaShape });
export const policyValuesSchema = z.strictObject(policyValuesShape);
export const policyVersionSchema = z.strictObject({ ...policyValuesShape, ...versionMetaShape });

export const adminDeviceSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(DEVICE_KINDS),
  name: z.string(),
  status: z.enum(['active', 'revoked']),
  /** True for the six simulator fleet devices: their key is derived and cannot be rotated. */
  fleet: z.boolean(),
  last_seen_at: z.string().nullable(),
  created_at: z.string(),
  revoked_at: z.string().nullable(),
});

/** The secret is shown once (32 random bytes as unpadded base64url). Clients never store or log it. */
export const deviceSecretResultSchema = z.strictObject({
  device: adminDeviceSchema,
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

/** The card UID and its hash are never returned. */
export const employeeCardSchema = z.strictObject({
  id: z.string(),
  holder_name: z.string(),
  employee_code: z.string(),
  status: z.enum(['active', 'revoked']),
  created_at: z.string(),
  revoked_at: z.string().nullable(),
  open_stay_id: z.string().nullable(),
});

const adminUserSummaryShape = {
  id: z.string(),
  /** Null for a deleted account. */
  email: z.string().nullable(),
  first_name: z.string(),
  last_name: z.string(),
  role: z.enum(['driver', 'admin']),
  status: z.enum(['pending_verification', 'active', 'suspended', 'deleted']),
  created_at: z.string(),
};

export const adminUserSummarySchema = z.strictObject(adminUserSummaryShape);

export const adminVehicleSchema = z.strictObject({
  id: z.string(),
  plate_display: z.string(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  color: z.string().nullable(),
});

export const adminUserDetailSchema = z.strictObject({
  ...adminUserSummaryShape,
  phone: z.string().nullable(),
  locale: z.enum(['es-DO', 'en']),
  email_verified_at: z.string().nullable(),
  reservation_blocked_until: z.string().nullable(),
  vehicles: z.array(adminVehicleSchema),
  /** The 20 newest reservations of the pilot lot. */
  reservations: z.array(adminReservationSchema).max(20),
  active_reservation_id: z.string().nullable(),
});

export const suspendResultSchema = z.strictObject({
  user: adminUserDetailSchema,
  cancelled_reservation_id: z.string().nullable(),
  refund_id: z.string().nullable(),
});

/** The `details` of a 409 `account.deletion_blocked`. */
export const deletionBlockedDetailsSchema = z.strictObject({
  reasons: z
    .array(z.enum(DELETION_BLOCK_REASONS))
    .min(1)
    .refine((reasons) => new Set(reasons).size === reasons.length, { error: 'unique' }),
});

// Requests.

function tariffInt(field: keyof typeof TARIFF_BOUNDS) {
  const { min, max } = TARIFF_BOUNDS[field];
  return z
    .number({ error: 'required' })
    .int({ error: 'integer' })
    .min(min, { error: `min:${min}` })
    .max(max, { error: `max:${max}` });
}

function whole(field: keyof typeof POLICY_BOUNDS) {
  const bounds: { min: number; max: number; multipleOf?: number } = POLICY_BOUNDS[field];
  let schema = z
    .number({ error: 'required' })
    .int({ error: 'integer' })
    .min(bounds.min, { error: `min:${bounds.min}` })
    .max(bounds.max, { error: `max:${bounds.max}` });
  if (bounds.multipleOf !== undefined) schema = schema.multipleOf(bounds.multipleOf, { error: `multiple_of:${bounds.multipleOf}` });
  return schema;
}

/** A value the phase-1 policy pins: a missing field is `required`, any other value is `oneof:<fixed>`. */
function fixed<T extends number>(value: T) {
  return z.literal(value, { error: (issue) => (issue.input === undefined ? 'required' : `oneof:${value}`) });
}

const effectiveFromSchema = z.iso.datetime({ offset: true, error: 'pattern' }).optional();

export const createTariffRequestSchema = z
  .strictObject({
    first_hour_cents: tariffInt('first_hour_cents'),
    additional_hour_cents: tariffInt('additional_hour_cents'),
    daily_cap_cents: tariffInt('daily_cap_cents'),
    lost_ticket_cents: tariffInt('lost_ticket_cents'),
    reservation_fee_cents: tariffInt('reservation_fee_cents'),
    exit_grace_minutes: tariffInt('exit_grace_minutes'),
    post_payment_exit_minutes: tariffInt('post_payment_exit_minutes'),
    effective_from: effectiveFromSchema,
    reason: reasonSchema,
  })
  .superRefine((value, ctx) => {
    if (value.daily_cap_cents < value.first_hour_cents) {
      ctx.addIssue({ code: 'custom', path: ['daily_cap_cents'], message: 'gte_field:first_hour_cents' });
    }
  });

export const createPolicyRequestSchema = z.strictObject({
  max_reservable_pct: whole('max_reservable_pct'),
  booking_horizon_days: whole('booking_horizon_days'),
  arrival_grace_min: whole('arrival_grace_min'),
  early_arrival_min: whole('early_arrival_min'),
  payment_timeout_min: whole('payment_timeout_min'),
  max_active_per_user: fixed(1),
  slot_min: fixed(5),
  noshow_block_threshold: whole('noshow_block_threshold'),
  noshow_window_days: whole('noshow_window_days'),
  noshow_block_days: whole('noshow_block_days'),
  effective_from: effectiveFromSchema,
  reason: reasonSchema,
});

export const createDeviceRequestSchema = z.strictObject({
  kind: z.enum(DEVICE_KINDS, { error: (issue) => (issue.input === undefined ? 'required' : 'oneof') }),
  name: z.string({ error: 'required' }).trim().min(1, { error: 'min:1' }).max(60, { error: 'max:60' }),
  reason: reasonSchema,
});

/** The UID is normalized by the server like the gate does; only its raw length is checked here. */
export const registerCardRequestSchema = z.strictObject({
  card_uid: z.string({ error: 'required' }).trim().min(8, { error: 'min:8' }).max(40, { error: 'max:40' }),
  holder_name: z.string({ error: 'required' }).trim().min(1, { error: 'min:1' }).max(80, { error: 'max:80' }),
  employee_code: z.string({ error: 'required' }).trim().min(1, { error: 'min:1' }).max(20, { error: 'max:20' }),
  reason: reasonSchema,
});

/** Inviting an admin keeps its M1 contract: no reason. */
export const inviteAdminRequestSchema = z.strictObject({
  email: emailField,
  first_name: firstNameField,
  last_name: lastNameField,
  locale: z.enum(['es-DO', 'en'], { error: 'oneof' }).optional(),
});

export type TariffValues = z.output<typeof tariffValuesSchema>;
export type TariffVersion = z.output<typeof tariffVersionSchema>;
export type PolicyValues = z.output<typeof policyValuesSchema>;
export type PolicyVersion = z.output<typeof policyVersionSchema>;
export type AdminDevice = z.output<typeof adminDeviceSchema>;
export type DeviceSecretResult = z.output<typeof deviceSecretResultSchema>;
export type EmployeeCard = z.output<typeof employeeCardSchema>;
export type AdminUserSummary = z.output<typeof adminUserSummarySchema>;
export type AdminVehicle = z.output<typeof adminVehicleSchema>;
export type AdminUserDetail = z.output<typeof adminUserDetailSchema>;
export type SuspendResult = z.output<typeof suspendResultSchema>;
export type DeletionBlockedDetails = z.output<typeof deletionBlockedDetailsSchema>;
export type CreateTariffRequest = z.output<typeof createTariffRequestSchema>;
export type CreatePolicyRequest = z.output<typeof createPolicyRequestSchema>;
export type CreateDeviceRequest = z.output<typeof createDeviceRequestSchema>;
export type RegisterCardRequest = z.output<typeof registerCardRequestSchema>;
export type InviteAdminRequest = z.output<typeof inviteAdminRequestSchema>;
