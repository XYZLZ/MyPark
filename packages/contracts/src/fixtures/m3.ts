import type { components } from '../openapi';
import type { SavedQrPayload } from '../m3/qr';
import { userFixture } from './m1';

type Schemas = components['schemas'];

/** Typed M3 fixtures for client tests. Each `satisfies` its schema, so the contract cannot drift (no zod). */

const LOT_ID = '3f2b8c1e-6a4d-4e5f-9b7a-1c2d3e4f5a6b';
const RESERVATION_ID = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5b';
const PAYMENT_ID = '0191a2b3-d6e7-7f80-9a1b-2c3d4e5f6a7b';

const vehicle = {
  id: '0191a2b3-0000-7000-8000-000000000001',
  plate_display: 'A123456',
  make: 'Toyota',
  model: 'Corolla',
  color: 'Gris',
} satisfies Schemas['ReservationVehicle'];

const holdWindow = {
  starts_at: '2026-12-01T14:45:00Z',
  ends_at: '2026-12-01T15:20:00Z',
} satisfies Schemas['HoldWindow'];

const space = {
  code: 'E087',
  kind: 'standard',
  level: { code: 'N2', name: 'Nivel 2' },
  block: { code: 'A', name: 'Bloque A' },
} satisfies Schemas['ReservationSpace'];

const base = {
  id: RESERVATION_ID,
  lot_id: LOT_ID,
  vehicle,
  arrival_at: '2026-12-01T15:00:00Z',
  hold_window: holdWindow,
  fee_cents: 15000,
  created_at: '2026-11-30T13:00:00Z',
  cancelled_at: null,
  cancelled_by: null,
  refund_reason: null,
  checked_in_at: null,
  completed_at: null,
  expired_at: null,
  space: null,
  accessible: false,
} as const;

export const reservationPendingFixture = {
  ...base,
  status: 'pending_payment',
  payment_due_at: '2026-11-30T13:10:00Z',
  confirmed_at: null,
  latest_payment: null,
  refund: null,
  stay: null,
} satisfies Schemas['Reservation'];

export const reservationConfirmedFixture = {
  ...base,
  status: 'confirmed',
  payment_due_at: '2026-11-30T13:10:00Z',
  confirmed_at: '2026-11-30T13:02:00Z',
  latest_payment: { id: PAYMENT_ID, status: 'succeeded', failure_code: null },
  refund: null,
  stay: null,
  space,
} satisfies Schemas['Reservation'];

/** Confirmed and paid, but no space is assigned yet (the guard or a retry assigns one). */
export const reservationAssigningFixture = {
  ...reservationConfirmedFixture,
  space: null,
} satisfies Schemas['Reservation'];

export const reservationCheckedInFixture = {
  ...reservationConfirmedFixture,
  status: 'checked_in',
  checked_in_at: '2026-12-01T15:02:00Z',
  stay: { entered_at: '2026-12-01T15:02:00Z', exited_at: null, parking_paid_cents: 0 },
} satisfies Schemas['Reservation'];

const refund = {
  id: '0191a2b3-e8f9-7a0b-8c1d-3e4f5a6b7c8d',
  status: 'pending',
  amount_cents: 15000,
  reason: 'cancelled_before_arrival',
  succeeded_at: null,
} satisfies Schemas['ReservationRefund'];

export const reservationCancelledRefundPendingFixture = {
  ...reservationConfirmedFixture,
  status: 'cancelled',
  cancelled_at: '2026-11-30T20:00:00Z',
  cancelled_by: 'driver',
  refund_reason: 'cancelled_before_arrival',
  refund,
} satisfies Schemas['Reservation'];

export const reservationPendingProcessingFixture = {
  ...reservationPendingFixture,
  latest_payment: { id: PAYMENT_ID, status: 'pending', failure_code: null },
} satisfies Schemas['Reservation'];

export const reservationDeclinedFixture = {
  ...reservationPendingFixture,
  latest_payment: { id: PAYMENT_ID, status: 'failed', failure_code: 'card_declined' },
} satisfies Schemas['Reservation'];

export const reservationNotSubmittedFixture = {
  ...reservationPendingFixture,
  latest_payment: { id: PAYMENT_ID, status: 'failed', failure_code: 'not_submitted' },
} satisfies Schemas['Reservation'];

export const reservationExpiredUnpaidFixture = {
  ...reservationPendingFixture,
  status: 'expired_unpaid',
  expired_at: '2026-11-30T13:10:00Z',
} satisfies Schemas['Reservation'];

export const reservationNoShowFixture = {
  ...reservationConfirmedFixture,
  status: 'expired_no_show',
  expired_at: '2026-12-01T15:20:00Z',
} satisfies Schemas['Reservation'];

export const reservationCompletedFixture = {
  ...reservationCheckedInFixture,
  status: 'completed',
  completed_at: '2026-12-01T17:40:00Z',
  stay: { entered_at: '2026-12-01T15:02:00Z', exited_at: '2026-12-01T17:40:00Z', parking_paid_cents: 7500 },
} satisfies Schemas['Reservation'];

export const reservationCancelledNoRefundFixture = {
  ...reservationConfirmedFixture,
  status: 'cancelled',
  cancelled_at: '2026-12-01T15:10:00Z',
  cancelled_by: 'driver',
  refund_reason: 'none_after_arrival',
  refund: null,
} satisfies Schemas['Reservation'];

export const reservationCancelledRefundedFixture = {
  ...reservationCancelledRefundPendingFixture,
  refund: { ...refund, status: 'succeeded', succeeded_at: '2026-11-30T20:00:05Z' },
} satisfies Schemas['Reservation'];

/** A second upcoming reservation, for the two-record saved QR case (M3C-40). */
export const reservationLaterConfirmedFixture = {
  ...reservationConfirmedFixture,
  id: '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a6c',
  arrival_at: '2026-12-02T15:00:00Z',
  hold_window: { starts_at: '2026-12-02T14:45:00Z', ends_at: '2026-12-02T15:20:00Z' },
} satisfies Schemas['Reservation'];

export const quoteFixture = {
  lot_id: LOT_ID,
  arrival_at: '2026-12-01T15:00:00Z',
  hold_window: holdWindow,
  fee_cents: 15000,
  payment_timeout_min: 10,
} satisfies Schemas['Quote'];

/** Body of the `202` pay answer: the gateway did not answer in time. */
export const payPendingFixture = {
  reservation: {
    ...reservationPendingFixture,
    latest_payment: { id: PAYMENT_ID, status: 'pending', failure_code: null },
  },
  payment: { id: PAYMENT_ID, status: 'pending' },
} satisfies Schemas['PayPending'];

/** Body of the `402` pay answer for the declining test card. */
export const payDeclinedErrorFixture = {
  error: {
    code: 'payment.declined',
    message: 'payment declined',
    details: { payment_id: PAYMENT_ID, failure_code: 'card_declined' },
  },
  meta: { request_id: '01HZX3V8Q2W9K7M4N5P6R7S8T9' },
} satisfies Schemas['ErrorEnvelope'];

export const reservationQrFixture = {
  token: 'fixture-token-DO-NOT-USE_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUvWxY',
  entry_valid_from: holdWindow.starts_at,
  entry_valid_until: holdWindow.ends_at,
} satisfies Schemas['ReservationQr'];

export const receiptFixture = {
  id: PAYMENT_ID,
  receipt_no: 'MP-00000123',
  kind: 'reservation_fee',
  method: 'gateway_sim',
  amount_cents: 15000,
  status: 'succeeded',
  card_brand: 'visa',
  card_last4: '4242',
  failure_code: null,
  reservation_id: RESERVATION_ID,
  created_at: '2026-11-30T13:02:00Z',
  succeeded_at: '2026-11-30T13:02:01Z',
  refunded_at: null,
  refund: null,
} satisfies Schemas['Receipt'];

export const receiptCashParkingFixture = {
  ...receiptFixture,
  id: '0191a2b3-f9a0-7b1c-8d2e-4f5a6b7c8d9e',
  receipt_no: 'MP-00000124',
  kind: 'parking_fee',
  method: 'cash',
  amount_cents: 7500,
  card_brand: null,
  card_last4: null,
  created_at: '2026-12-01T17:40:00Z',
  succeeded_at: '2026-12-01T17:40:00Z',
} satisfies Schemas['Receipt'];

export const receiptRefundedFixture = {
  ...receiptFixture,
  status: 'refunded',
  refunded_at: '2026-11-30T20:00:05Z',
  refund: { ...refund, status: 'succeeded', succeeded_at: '2026-11-30T20:00:05Z' },
} satisfies Schemas['Receipt'];

export const receiptFailedFixture = {
  ...receiptFixture,
  receipt_no: null,
  status: 'failed',
  failure_code: 'card_declined',
  succeeded_at: null,
} satisfies Schemas['Receipt'];

export const blockedNoShowsErrorFixture = {
  error: {
    code: 'reservation.blocked_no_shows',
    message: 'reservation.blocked_no_shows',
    details: { blocked_until: '2026-12-08T04:00:00Z' },
  },
  meta: { request_id: '01HZX3V8Q2W9K7M4N5P6R7S8T9' },
} satisfies Schemas['ErrorEnvelope'];

export const savedQrPayloadFixture = {
  v: 1,
  user_id: userFixture.id,
  records: [
    {
      reservation_id: RESERVATION_ID,
      token: reservationQrFixture.token,
      entry_valid_from: reservationQrFixture.entry_valid_from,
      entry_valid_until: reservationQrFixture.entry_valid_until,
      arrival_at: reservationConfirmedFixture.arrival_at,
      plate_display: vehicle.plate_display,
      status: 'confirmed',
      saved_at: '2026-11-30T13:03:00Z',
    },
  ],
} satisfies SavedQrPayload;
