import { z } from 'zod';
import { holdWindowSchema } from './reservation';

export const quoteRequestSchema = z.strictObject({
  lot_id: z.string(),
  arrival_at: z.string(),
  vehicle_id: z.string().optional(),
});

export const quoteSchema = z.strictObject({
  lot_id: z.string(),
  arrival_at: z.string(),
  hold_window: holdWindowSchema,
  fee_cents: z.number(),
  payment_timeout_min: z.number(),
});

export const createReservationRequestSchema = z.strictObject({
  lot_id: z.string(),
  vehicle_id: z.string(),
  arrival_at: z.string(),
  /** Omitted means false. */
  accessible: z.boolean().optional(),
});

export const changeVehicleRequestSchema = z.strictObject({
  vehicle_id: z.string(),
});

export type Quote = z.output<typeof quoteSchema>;
export type QuoteRequest = z.output<typeof quoteRequestSchema>;
export type CreateReservationRequest = z.output<typeof createReservationRequestSchema>;
export type ChangeVehicleRequest = z.output<typeof changeVehicleRequestSchema>;
