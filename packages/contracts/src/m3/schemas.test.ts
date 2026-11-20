import { expect, test } from 'vitest';
import type { ZodType } from 'zod';
import {
  blockedNoShowsErrorFixture,
  payDeclinedErrorFixture,
  payPendingFixture,
  quoteFixture,
  receiptCashParkingFixture,
  receiptFailedFixture,
  receiptFixture,
  receiptRefundedFixture,
  reservationCancelledNoRefundFixture,
  reservationCancelledRefundPendingFixture,
  reservationCancelledRefundedFixture,
  reservationCheckedInFixture,
  reservationCompletedFixture,
  reservationConfirmedFixture,
  reservationDeclinedFixture,
  reservationExpiredUnpaidFixture,
  reservationLaterConfirmedFixture,
  reservationNoShowFixture,
  reservationNotSubmittedFixture,
  reservationPendingFixture,
  reservationPendingProcessingFixture,
  reservationQrFixture,
  savedQrPayloadFixture,
} from '../fixtures/m3';
import { blockedUntilDetailsSchema, invalidStateDetailsSchema } from './errors';
import { payDeclinedDetailsSchema, payPendingSchema } from './pay';
import { QR_TOKEN_PATTERN, reservationQrSchema, savedQrPayloadSchema } from './qr';
import { quoteSchema } from './quote';
import { receiptSchema } from './receipt';
import { reservationSchema } from './reservation';

const table: [string, unknown, ZodType][] = [
  ['reservationPending', reservationPendingFixture, reservationSchema],
  ['reservationPendingProcessing', reservationPendingProcessingFixture, reservationSchema],
  ['reservationConfirmed', reservationConfirmedFixture, reservationSchema],
  ['reservationCheckedIn', reservationCheckedInFixture, reservationSchema],
  ['reservationCancelledRefundPending', reservationCancelledRefundPendingFixture, reservationSchema],
  ['reservationCancelledRefunded', reservationCancelledRefundedFixture, reservationSchema],
  ['reservationCancelledNoRefund', reservationCancelledNoRefundFixture, reservationSchema],
  ['reservationDeclined', reservationDeclinedFixture, reservationSchema],
  ['reservationNotSubmitted', reservationNotSubmittedFixture, reservationSchema],
  ['reservationExpiredUnpaid', reservationExpiredUnpaidFixture, reservationSchema],
  ['reservationNoShow', reservationNoShowFixture, reservationSchema],
  ['reservationCompleted', reservationCompletedFixture, reservationSchema],
  ['reservationLaterConfirmed', reservationLaterConfirmedFixture, reservationSchema],
  ['quote', quoteFixture, quoteSchema],
  ['payPending', payPendingFixture, payPendingSchema],
  ['reservationQr', reservationQrFixture, reservationQrSchema],
  ['receipt', receiptFixture, receiptSchema],
  ['receiptCashParking', receiptCashParkingFixture, receiptSchema],
  ['receiptRefunded', receiptRefundedFixture, receiptSchema],
  ['receiptFailed', receiptFailedFixture, receiptSchema],
  ['savedQrPayload', savedQrPayloadFixture, savedQrPayloadSchema],
];

test('every m3 fixture parses through its schema', () => {
  for (const [name, fixture, schema] of table) {
    const result = schema.safeParse(fixture);
    expect(result.success, `${name}: ${JSON.stringify(result.error?.issues)}`).toBe(true);
  }
});

test('reservationSchema rejects an extra key and an unknown status', () => {
  expect(reservationSchema.safeParse({ ...reservationConfirmedFixture, extra: 1 }).success).toBe(false);
  expect(reservationSchema.safeParse({ ...reservationConfirmedFixture, status: 'paid' }).success).toBe(false);
});

test('I1: the payment timeout is 10 minutes', () => {
  expect(quoteFixture.payment_timeout_min).toBe(10);
  for (const r of [reservationPendingFixture, reservationConfirmedFixture]) {
    expect(Date.parse(r.payment_due_at) - Date.parse(r.created_at)).toBe(600_000);
  }
});

test('I2: receipt numbers are MP- plus 8 digits', () => {
  for (const r of [receiptFixture, receiptCashParkingFixture, receiptRefundedFixture, receiptFailedFixture]) {
    if (r.receipt_no !== null) expect(r.receipt_no).toMatch(/^MP-\d{8}$/);
  }
  expect(receiptFailedFixture.receipt_no).toBeNull();
});

test('I3: a 202 body carries a pending latest payment', () => {
  expect(payPendingFixture.reservation.latest_payment?.status).toBe('pending');
});

test('reservationQrSchema requires an 86-character base64url token', () => {
  const token = reservationQrFixture.token;
  expect(token).toMatch(QR_TOKEN_PATTERN);
  expect(reservationQrSchema.safeParse({ ...reservationQrFixture, token: token.slice(1) }).success).toBe(false);
  expect(reservationQrSchema.safeParse({ ...reservationQrFixture, token: `+${token.slice(1)}` }).success).toBe(false);
});

test('savedQrPayloadSchema rejects v 2, three records and a short token', () => {
  const [record] = savedQrPayloadFixture.records;
  expect(savedQrPayloadSchema.safeParse({ ...savedQrPayloadFixture, v: 2 }).success).toBe(false);
  expect(savedQrPayloadSchema.safeParse({ ...savedQrPayloadFixture, records: [record, record, record] }).success).toBe(false);
  expect(
    savedQrPayloadSchema.safeParse({ ...savedQrPayloadFixture, records: [{ ...record, token: 'short' }] }).success,
  ).toBe(false);
});

test('blockedUntilDetailsSchema reads blocked_until from the error fixture', () => {
  expect(blockedNoShowsErrorFixture.error.code).toBe('reservation.blocked_no_shows');
  expect(blockedUntilDetailsSchema.parse(blockedNoShowsErrorFixture.error.details).blocked_until).toBe(
    '2026-12-08T04:00:00Z',
  );
  expect(invalidStateDetailsSchema.parse({ status: 'cancelled', other: 1 }).status).toBe('cancelled');
});

test('payDeclinedDetailsSchema reads payment_id and failure_code', () => {
  const details = payDeclinedDetailsSchema.parse(payDeclinedErrorFixture.error.details);
  expect(details.failure_code).toBe('card_declined');
  expect(details.payment_id).toBe(payPendingFixture.payment.id);
});
