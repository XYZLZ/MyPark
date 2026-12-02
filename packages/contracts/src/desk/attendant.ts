import { z } from 'zod';
import { emailField, firstNameField, lastNameField, reasonField } from '../m1/fields';
import { PASS_STATUSES } from './desk';

/** Attendant read models and requests. Strict, like every response schema. */

export const SCAN_OUTCOMES = ['ok', 'unknown', 'wrong_place', 'void', 'exited', 'expired'] as const;
export type ScanOutcome = (typeof SCAN_OUTCOMES)[number];

export const attendantMeSchema = z.strictObject({
  user: z.strictObject({ id: z.string(), first_name: z.string(), last_name: z.string() }),
  place: z.strictObject({
    id: z.string(),
    name: z.string(),
    address: z.string(),
    map_url: z.string(),
    capacity: z.number(),
    inside: z.number(),
    issued_today: z.number(),
  }),
});

export const attendantPassSchema = z.strictObject({
  id: z.string(),
  plate_display: z.string(),
  status: z.enum(PASS_STATUSES),
  issued_at: z.string(),
  expires_at: z.string(),
  checked_in_at: z.string().nullable(),
  checked_out_at: z.string().nullable(),
});

export const passScanResultSchema = z.strictObject({
  outcome: z.enum(SCAN_OUTCOMES),
  /** Filled only for `ok`, `void`, `exited` and `expired`, for a pass of the attendant's place. */
  pass: attendantPassSchema.nullable(),
  next_action: z.enum(['check_in', 'check_out']).nullable(),
});

export const attendantSchema = z.strictObject({
  id: z.string(),
  email: z.string(),
  first_name: z.string(),
  last_name: z.string(),
  status: z.enum(['pending_verification', 'active', 'suspended']),
  created_at: z.string(),
});

export const attendantInviteRequestSchema = z.strictObject({
  email: emailField,
  first_name: firstNameField,
  last_name: lastNameField,
  locale: z.enum(['es-DO', 'en']).optional(),
  reason: reasonField,
});

export type AttendantMe = z.output<typeof attendantMeSchema>;
export type AttendantPass = z.output<typeof attendantPassSchema>;
export type PassScanResult = z.output<typeof passScanResultSchema>;
export type Attendant = z.output<typeof attendantSchema>;
export type AttendantInviteRequest = z.input<typeof attendantInviteRequestSchema>;
