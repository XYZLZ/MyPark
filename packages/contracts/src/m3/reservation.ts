import { z } from 'zod';

export const RESERVATION_STATUSES = [
  'pending_payment',
  'confirmed',
  'checked_in',
  'completed',
  'cancelled',
  'expired_unpaid',
  'expired_no_show',
] as const;

/** Statuses that count against the one-active-reservation rule on create. */
export const ACTIVE_FOR_CREATE = ['pending_payment', 'confirmed'] as const;

export const TERMINAL_STATUSES = ['completed', 'cancelled', 'expired_unpaid', 'expired_no_show'] as const;

export const failureCodeSchema = z.enum(['card_declined', 'card_not_supported', 'not_submitted']);

export const reservationVehicleSchema = z.strictObject({
  id: z.string(),
  plate_display: z.string(),
  make: z.string(),
  model: z.string(),
  color: z.string(),
});

export const holdWindowSchema = z.strictObject({
  starts_at: z.string(),
  ends_at: z.string(),
});

export const latestPaymentSchema = z.strictObject({
  id: z.string(),
  status: z.enum(['pending', 'succeeded', 'failed', 'refunded']),
  failure_code: failureCodeSchema.nullable(),
});

export const reservationRefundSchema = z.strictObject({
  id: z.string(),
  status: z.enum(['pending', 'succeeded', 'failed']),
  amount_cents: z.number(),
  reason: z.enum(['cancelled_before_arrival', 'facility_unavailable', 'facility_closed', 'admin_override']),
  succeeded_at: z.string().nullable(),
});

export const reservationStaySchema = z.strictObject({
  entered_at: z.string(),
  exited_at: z.string().nullable(),
  parking_paid_cents: z.number(),
});

export const reservationSpaceSchema = z.strictObject({
  code: z.string(),
  kind: z.enum(['standard', 'accessible']),
  level: z.strictObject({ code: z.string(), name: z.string() }),
  block: z.strictObject({ code: z.string(), name: z.string() }),
});

export const reservationSchema = z.strictObject({
  id: z.string(),
  lot_id: z.string(),
  vehicle: reservationVehicleSchema,
  arrival_at: z.string(),
  hold_window: holdWindowSchema,
  status: z.enum(RESERVATION_STATUSES),
  fee_cents: z.number(),
  payment_due_at: z.string(),
  created_at: z.string(),
  confirmed_at: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  cancelled_by: z.enum(['driver', 'admin', 'system']).nullable(),
  refund_reason: z
    .enum(['cancelled_before_arrival', 'none_after_arrival', 'facility_unavailable', 'facility_closed', 'admin_override'])
    .nullable(),
  checked_in_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  expired_at: z.string().nullable(),
  latest_payment: latestPaymentSchema.nullable(),
  refund: reservationRefundSchema.nullable(),
  stay: reservationStaySchema.nullable(),
  /** The assigned space. Null while pending_payment, while waiting for a space, and on rows from before this slice; terminal rows keep their space. */
  space: reservationSpaceSchema.nullable(),
  /** True when the driver asked for an accessible space. */
  accessible: z.boolean(),
});

export type Reservation = z.output<typeof reservationSchema>;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];
export type ReservationVehicle = z.output<typeof reservationVehicleSchema>;
export type ReservationSpace = z.output<typeof reservationSpaceSchema>;
export type HoldWindow = z.output<typeof holdWindowSchema>;
export type LatestPayment = z.output<typeof latestPaymentSchema>;
export type FailureCode = z.output<typeof failureCodeSchema>;
export type ReservationRefund = z.output<typeof reservationRefundSchema>;
export type ReservationStay = z.output<typeof reservationStaySchema>;
