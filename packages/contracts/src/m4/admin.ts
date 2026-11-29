import { z } from 'zod';
import { adminLayoutRefSchema } from '../spaces/admin';
import { availabilitySchema } from '../m2/availability';
import { RESERVATION_STATUSES, reservationSpaceSchema } from '../m3/reservation';
import { arrivalExceptionSchema } from '../desk/desk';
import { openingHoursSchema } from './hours';

/** Admin read models of the M4 ops slice. Strict, like every response schema: the contract cannot drift. */

const reservationStatusSchema = z.enum(RESERVATION_STATUSES);
const stayStatusSchema = z.enum(['entry_pending', 'active', 'paid', 'exited', 'voided']);
const refundReasonSchema = z.enum(['cancelled_before_arrival', 'facility_unavailable', 'facility_closed', 'admin_override']);

export const adminDriverSchema = z.strictObject({
  id: z.string(),
  email: z.string(),
  first_name: z.string(),
  last_name: z.string(),
});

export const adminPaymentSchema = z.strictObject({
  id: z.string(),
  receipt_no: z.string().nullable(),
  kind: z.enum(['reservation_fee', 'parking_fee']),
  method: z.enum(['gateway_sim', 'cash', 'none']),
  amount_cents: z.number(),
  status: z.enum(['pending', 'succeeded', 'failed', 'refunded']),
  card_brand: z.enum(['visa', 'mastercard', 'amex', 'other']).nullable(),
  card_last4: z.string().nullable(),
  failure_code: z.enum(['card_declined', 'card_not_supported', 'not_submitted']).nullable(),
  created_at: z.string(),
  succeeded_at: z.string().nullable(),
});

export const adminRefundSchema = z.strictObject({
  id: z.string(),
  status: z.enum(['pending', 'succeeded', 'failed']),
  amount_cents: z.number(),
  reason: refundReasonSchema,
  created_at: z.string(),
  succeeded_at: z.string().nullable(),
});

export const timelineEventSchema = z.strictObject({
  at: z.string(),
  kind: z.enum([
    'created',
    'payment_attempt',
    'payment_succeeded',
    'payment_failed',
    'confirmed',
    'checked_in',
    'completed',
    'cancelled',
    'expired_unpaid',
    'expired_no_show',
    'refund_queued',
    'refund_succeeded',
    'refund_failed',
    'stay_entered',
    'stay_exited',
  ]),
  actor: z.enum(['driver', 'admin', 'system', 'device']).nullable(),
});

const adminReservationShape = {
  id: z.string(),
  status: reservationStatusSchema,
  arrival_at: z.string(),
  window_start: z.string(),
  window_end: z.string(),
  fee_cents: z.number(),
  created_at: z.string(),
  plate_display: z.string(),
  /** Null for a deleted account. */
  driver: adminDriverSchema.nullable(),
  cancelled_by: z.enum(['driver', 'admin', 'system']).nullable(),
  refund_reason: z
    .enum(['cancelled_before_arrival', 'none_after_arrival', 'facility_unavailable', 'facility_closed', 'admin_override'])
    .nullable(),
  checked_in_at: z.string().nullable(),
  stay_id: z.string().nullable(),
};

export const adminReservationSchema = z.strictObject(adminReservationShape);

export const spaceHistoryEntrySchema = z.strictObject({
  at: z.string(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  reason: z.enum(['initial', 'occupied', 'out_of_service', 'retired', 'space_freed', 'kind_changed']),
});

export const adminReservationDetailSchema = z.strictObject({
  ...adminReservationShape,
  space: reservationSpaceSchema.nullable(),
  accessible: z.boolean(),
  space_history: z.array(spaceHistoryEntrySchema),
  arrival_exception: arrivalExceptionSchema.nullable(),
  /** `arrival_at` plus 2 hours while an arrival exception is possible, else null. */
  reopenable_until: z.string().nullable(),
  payments: z.array(adminPaymentSchema),
  refunds: z.array(adminRefundSchema),
  timeline: z.array(timelineEventSchema),
});

const adminStayShape = {
  id: z.string(),
  status: stayStatusSchema,
  credential_kind: z.enum(['ticket', 'reservation', 'employee_card']),
  accepted_at: z.string(),
  entered_at: z.string().nullable(),
  paid_at: z.string().nullable(),
  exit_deadline_at: z.string().nullable(),
  exited_at: z.string().nullable(),
  voided_at: z.string().nullable(),
  lost_ticket: z.boolean(),
  closed_by_admin: z.boolean(),
  reservation_id: z.string().nullable(),
  plate_display: z.string().nullable(),
  employee_card_id: z.string().nullable(),
};

export const adminStaySchema = z.strictObject(adminStayShape);

export const adminStayDetailSchema = z.strictObject({
  ...adminStayShape,
  amount_due_cents: z.number().nullable(),
  payments: z.array(adminPaymentSchema),
  employee_code: z.string().nullable(),
});

/** The new ticket code is shown once. Clients never store or log it. */
export const lostTicketResultSchema = z.strictObject({
  stay: adminStayDetailSchema,
  ticket_code: z.string(),
});

export const lotClosureSchema = z.strictObject({
  id: z.string(),
  starts_at: z.string(),
  /** Null for an open-ended closure. */
  ends_at: z.string().nullable(),
  reason: z.string(),
  state: z.enum(['upcoming', 'active', 'past', 'cancelled']),
  created_at: z.string(),
  cancelled_at: z.string().nullable(),
});

export const adminLotSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  address: z.string(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  timezone: z.string(),
  capacity: z.number(),
  status: z.enum(['open', 'closed']),
  opening_hours: openingHoursSchema,
  active_closure: lotClosureSchema.nullable(),
  next_closure: lotClosureSchema.nullable(),
});

export const scheduleClosureResultSchema = z.strictObject({
  closure: lotClosureSchema,
  cancelled_confirmed: z.number(),
  cancelled_pending: z.number(),
});

export const adminSpaceSchema = z.strictObject({
  code: z.string().regex(/^[A-Z0-9-]{1,10}$/),
  kind: z.enum(['standard', 'accessible']),
  status: z.enum(['free', 'occupied', 'out_of_service']),
  sensor_state: z.enum(['free', 'occupied']).nullable(),
  sensor_updated_at: z.string().nullable(),
  level: adminLayoutRefSchema,
  block: adminLayoutRefSchema,
  retired_at: z.string().nullable(),
});

export const systemHealthSchema = z.strictObject({
  status: z.enum(['ok', 'down', 'unknown']),
  last_seen_at: z.string().nullable(),
});

/** Payload of the `system` SSE event and the `system` part of the dashboard. */
export const systemStatusSchema = z.strictObject({
  api: z.literal('ok'),
  worker: systemHealthSchema,
  simulator: systemHealthSchema,
  event_latency_p50_ms: z.number().nullable(),
  as_of: z.string(),
});

export const occupancyPointSchema = z.strictObject({
  at: z.string(),
  occupied: z.number(),
  available: z.number(),
  effective_capacity: z.number(),
});

export const adminDashboardSchema = z.strictObject({
  lot: adminLotSchema,
  availability: availabilitySchema,
  active_reservations: z.number(),
  recent_reservations: z.array(adminReservationSchema).max(8),
  history_today: z.array(occupancyPointSchema),
  system: systemStatusSchema,
  open_alerts: z.number(),
});

/** Payload of the `alerts` SSE event. */
export const adminAlertsEventSchema = z.strictObject({
  open_count: z.number(),
  latest: z.strictObject({ id: z.string(), kind: z.string(), opened_at: z.string() }).nullable(),
});

/** Payload of the `reservations` SSE event. */
export const adminReservationEventSchema = z.strictObject({
  id: z.string(),
  status: reservationStatusSchema,
});

// Request schemas: issue messages are `rule` or `rule:param`.

/** The reason every admin mutation carries: trimmed, 3..500 characters. */
export const reasonSchema = z
  .string({ error: 'required' })
  .trim()
  .min(3, { error: 'min:3' })
  .max(500, { error: 'max:500' });

export const reasonRequestSchema = z.strictObject({ reason: reasonSchema });

export const adminCancelRequestSchema = z.strictObject({
  reason: reasonSchema,
  refund: z.enum(['full', 'none'], { error: 'oneof' }),
});

export const scheduleClosureRequestSchema = z
  .strictObject({
    starts_at: z.iso.datetime({ offset: true, error: 'pattern' }),
    ends_at: z.iso.datetime({ offset: true, error: 'pattern' }).optional(),
    reason: reasonSchema,
  })
  .superRefine((value, ctx) => {
    if (value.ends_at !== undefined && Date.parse(value.ends_at) <= Date.parse(value.starts_at)) {
      ctx.addIssue({ code: 'custom', path: ['ends_at'], message: 'after:starts_at' });
    }
  });

export const updateLotRequestSchema = z
  .strictObject({
    name: z.string({ error: 'required' }).trim().min(1, { error: 'min:1' }).max(120, { error: 'max:120' }),
    address: z.string({ error: 'required' }).trim().min(1, { error: 'min:1' }).max(200, { error: 'max:200' }),
    latitude: z.number({ error: 'required' }).min(-90, { error: 'min:-90' }).max(90, { error: 'max:90' }).nullable(),
    longitude: z.number({ error: 'required' }).min(-180, { error: 'min:-180' }).max(180, { error: 'max:180' }).nullable(),
    opening_hours: openingHoursSchema,
    reason: reasonSchema,
  })
  .superRefine((value, ctx) => {
    const { always_open, weekly } = value.opening_hours;
    if (!always_open && weekly === undefined) {
      ctx.addIssue({ code: 'custom', path: ['opening_hours', 'weekly'], message: 'required' });
    }
    if (always_open && weekly !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['opening_hours', 'weekly'], message: 'excluded_unless' });
    }
  });

export type AdminDriver = z.output<typeof adminDriverSchema>;
export type AdminPayment = z.output<typeof adminPaymentSchema>;
export type AdminRefund = z.output<typeof adminRefundSchema>;
export type TimelineEvent = z.output<typeof timelineEventSchema>;
export type AdminReservation = z.output<typeof adminReservationSchema>;
export type SpaceHistoryEntry = z.output<typeof spaceHistoryEntrySchema>;
export type AdminReservationDetail = z.output<typeof adminReservationDetailSchema>;
export type AdminStay = z.output<typeof adminStaySchema>;
export type AdminStayDetail = z.output<typeof adminStayDetailSchema>;
export type LostTicketResult = z.output<typeof lostTicketResultSchema>;
export type LotClosure = z.output<typeof lotClosureSchema>;
export type AdminLot = z.output<typeof adminLotSchema>;
export type ScheduleClosureResult = z.output<typeof scheduleClosureResultSchema>;
export type AdminSpace = z.output<typeof adminSpaceSchema>;
export type SystemHealth = z.output<typeof systemHealthSchema>;
export type SystemStatus = z.output<typeof systemStatusSchema>;
export type OccupancyPoint = z.output<typeof occupancyPointSchema>;
export type AdminDashboard = z.output<typeof adminDashboardSchema>;
export type AdminAlertsEvent = z.output<typeof adminAlertsEventSchema>;
export type AdminReservationEvent = z.output<typeof adminReservationEventSchema>;
export type ReasonRequest = z.output<typeof reasonRequestSchema>;
export type AdminCancelRequest = z.output<typeof adminCancelRequestSchema>;
export type ScheduleClosureRequest = z.output<typeof scheduleClosureRequestSchema>;
export type UpdateLotRequest = z.output<typeof updateLotRequestSchema>;
