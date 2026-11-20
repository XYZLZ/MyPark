import { z } from 'zod';
import { RESERVATION_STATUSES } from './reservation';

export const QR_TOKEN_PATTERN = /^[A-Za-z0-9_-]{86}$/;

const tokenSchema = z.string().regex(QR_TOKEN_PATTERN);

export const reservationQrSchema = z.strictObject({
  token: tokenSchema,
  entry_valid_from: z.string(),
  entry_valid_until: z.string(),
});

/** One reservation QR kept on the device for offline use (M3C-16). */
export const savedQrRecordSchema = z.strictObject({
  reservation_id: z.string(),
  token: tokenSchema,
  entry_valid_from: z.string(),
  entry_valid_until: z.string(),
  arrival_at: z.string(),
  plate_display: z.string(),
  status: z.enum(RESERVATION_STATUSES),
  saved_at: z.string(),
});

/** The secure-store payload: at most two records, one per upcoming reservation (M3C-40). */
export const savedQrPayloadSchema = z.strictObject({
  v: z.literal(1),
  user_id: z.string(),
  records: savedQrRecordSchema.array().max(2),
});

export type ReservationQr = z.output<typeof reservationQrSchema>;
export type SavedQrRecord = z.output<typeof savedQrRecordSchema>;
export type SavedQrPayload = z.output<typeof savedQrPayloadSchema>;
