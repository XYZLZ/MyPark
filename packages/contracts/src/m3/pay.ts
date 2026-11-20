import { z } from 'zod';
import { failureCodeSchema, reservationSchema } from './reservation';

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export const payRequestSchema = z.strictObject({
  card_number: z.string(),
  exp_month: z.number(),
  exp_year: z.number(),
  cvc: z.string(),
});

/** Body of the `202` pay answer: the gateway did not answer in time. */
export const payPendingSchema = z.strictObject({
  reservation: reservationSchema,
  payment: z.strictObject({ id: z.string(), status: z.literal('pending') }),
});

/** `details` of the `402 payment.declined` error. */
export const payDeclinedDetailsSchema = z.object({
  payment_id: z.string(),
  failure_code: failureCodeSchema,
});

export type PayRequest = z.output<typeof payRequestSchema>;
export type PayPending = z.output<typeof payPendingSchema>;
