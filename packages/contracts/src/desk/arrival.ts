import { z } from 'zod';
import { RESERVATION_STATUSES } from '../m3/reservation';

/** Staff desk read models. Strict, like every response schema: the contract cannot drift. */

export const namedRefSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
});

export const REOPEN_MINUTES = [5, 10, 15, 20, 25, 30] as const;

export const arrivalExceptionSchema = z.strictObject({
  id: z.string(),
  created_at: z.string(),
  reservation_id: z.string(),
  arrival_at: z.string(),
  plate_display: z.string(),
  /** Empty for a deleted account. */
  driver_name: z.string(),
  reason: z.string(),
  reopen_minutes: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20), z.literal(25), z.literal(30)]),
  reopened_window: z.strictObject({ start: z.string(), end: z.string() }),
  previous_status: z.enum(['confirmed', 'expired_no_show']),
  created_by: namedRefSchema,
  /** The reservation's status now. */
  reservation_status: z.enum(RESERVATION_STATUSES),
});

export type NamedRef = z.output<typeof namedRefSchema>;
export type ArrivalException = z.output<typeof arrivalExceptionSchema>;
