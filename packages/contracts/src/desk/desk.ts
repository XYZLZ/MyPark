import { z } from 'zod';
import { emailField, plateField, reasonField } from '../m1/fields';
import { adminStayDetailSchema } from '../m4/admin';
import { overflowPlaceSchema } from '../spaces/admin';
import { namedRefSchema } from './arrival';

export * from './arrival';

export const DESK_DELIVERIES = ['email', 'print'] as const;
export type DeskDelivery = (typeof DESK_DELIVERIES)[number];
export const PASS_STATUSES = ['issued', 'inside', 'exited', 'void'] as const;
export type PassStatus = (typeof PASS_STATUSES)[number];

// Requests: issue messages are `rule` or `rule:param`.

const reopenMinutesSchema = z.union(
  [z.literal(5), z.literal(10), z.literal(15), z.literal(20), z.literal(25), z.literal(30)],
  { error: 'oneof' },
);

export const arrivalExceptionRequestSchema = z.strictObject({
  reason: reasonField,
  reopen_minutes: reopenMinutesSchema.default(15),
});

const localeSchema = z.enum(['es-DO', 'en']);

/** The fields a desk ticket and an overflow pass share: the email is required only with `delivery = email`. */
const deliveryShape = {
  plate: plateField,
  email: emailField.optional(),
  locale: localeSchema.optional(),
  delivery: z.enum(DESK_DELIVERIES, { error: 'oneof' }),
  reason: reasonField,
};

function requireEmail(value: { delivery: DeskDelivery; email?: string | undefined }, ctx: z.RefinementCtx) {
  if (value.delivery === 'email' && value.email === undefined) {
    ctx.addIssue({ code: 'custom', path: ['email'], message: 'required' });
  }
}

/** With `delivery = print` the email is ignored by the server, but a malformed one is still refused here: forms must omit it. */
export const deskTicketRequestSchema = z.strictObject(deliveryShape).superRefine(requireEmail);

export const overflowPassRequestSchema = z
  .strictObject({ place_id: z.uuid({ error: 'uuid' }), ...deliveryShape })
  .superRefine(requireEmail);

// Responses.

export const deskTicketResultSchema = z.strictObject({
  stay: adminStayDetailSchema,
  /** 16 Crockford characters. Shown once, never stored. */
  ticket_code: z.string(),
});

export const overflowPassSchema = z.strictObject({
  id: z.string(),
  place_id: z.string(),
  plate_display: z.string(),
  delivery: z.enum(DESK_DELIVERIES),
  status: z.enum(PASS_STATUSES),
  issued_at: z.string(),
  expires_at: z.string(),
  checked_in_at: z.string().nullable(),
  checked_out_at: z.string().nullable(),
  voided_at: z.string().nullable(),
  issued_by: namedRefSchema,
});

export const overflowPassResultSchema = z.strictObject({
  pass: overflowPassSchema,
  /** 16 Crockford characters. The QR encodes `MPPASS:` followed by them. Shown once. */
  pass_code: z.string(),
  place: overflowPlaceSchema,
});

export const deskEntrySchema = z.strictObject({
  kind: z.enum(['ticket', 'pass']),
  id: z.string(),
  at: z.string(),
  plate_display: z.string(),
  delivery: z.enum(DESK_DELIVERIES),
  status: z.enum(['entry_pending', 'active', 'paid', 'exited', 'voided', 'issued', 'inside', 'void']),
  place: namedRefSchema.nullable(),
  issued_by: namedRefSchema,
});

/** `ABCD-EFGH-JKMN-PQRS`: the grouped form of a 16-character code; any other input is returned unchanged. */
export function groupCode(code: string): string {
  if (!/^[A-Za-z0-9]{16}$/.test(code)) return code;
  return code.match(/.{4}/g)!.join('-');
}

/** The QR payload of a pass. Expects a bare or grouped 16-character server code; it does not uppercase, validate or strip an existing `MPPASS:` prefix. */
export function passQrPayload(code: string): string {
  return `MPPASS:${code.replaceAll('-', '')}`;
}

export type DeskTicketRequest = z.input<typeof deskTicketRequestSchema>;
export type DeskTicketResult = z.output<typeof deskTicketResultSchema>;
export type OverflowPassRequest = z.input<typeof overflowPassRequestSchema>;
export type OverflowPass = z.output<typeof overflowPassSchema>;
export type OverflowPassResult = z.output<typeof overflowPassResultSchema>;
export type DeskEntry = z.output<typeof deskEntrySchema>;
