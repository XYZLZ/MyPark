import { z } from 'zod';
import { failureCodeSchema, reservationRefundSchema } from './reservation';

export const receiptSchema = z.strictObject({
  id: z.string(),
  receipt_no: z.string().nullable(),
  kind: z.enum(['reservation_fee', 'parking_fee']),
  method: z.enum(['gateway_sim', 'cash', 'none']),
  amount_cents: z.number(),
  status: z.enum(['pending', 'succeeded', 'failed', 'refunded']),
  card_brand: z.enum(['visa', 'mastercard', 'amex', 'other']).nullable(),
  card_last4: z.string().nullable(),
  failure_code: failureCodeSchema.nullable(),
  reservation_id: z.string().nullable(),
  created_at: z.string(),
  succeeded_at: z.string().nullable(),
  refunded_at: z.string().nullable(),
  refund: reservationRefundSchema.nullable(),
});

export type Receipt = z.output<typeof receiptSchema>;
