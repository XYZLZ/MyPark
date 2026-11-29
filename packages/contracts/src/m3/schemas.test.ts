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
  reservationAssigningFixture,
  reservationPendingFixture,
  reservationPendingProcessingFixture,
  reservationQrFixture,
  savedQrPayloadFixture,
} from '../fixtures/m3';
import { blockedUntilDetailsSchema, invalidStateDetailsSchema } from './errors';
import {
  IDEMPOTENCY_KEY_PATTERN,
  TEST_CARDS,
  cardBrand,
  formatCardNumber,
  luhnValid,
  newIdempotencyKey,
  parseExpiry,
  payDeclinedDetailsSchema,
  payFormSchema,
  payPendingSchema,
} from './pay';
import { QR_TOKEN_PATTERN, reservationQrSchema, savedQrPayloadSchema } from './qr';
import { createReservationRequestSchema, quoteSchema } from './quote';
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
  ['reservationAssigning', reservationAssigningFixture, reservationSchema],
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

test('luhnValid accepts the three test cards and rejects a changed digit', () => {
  for (const card of TEST_CARDS) expect(luhnValid(card.number)).toBe(true);
  expect(luhnValid('4242424242424243')).toBe(false);
});

test('newIdempotencyKey matches the pattern with and without randomUUID', () => {
  expect(newIdempotencyKey()).toMatch(IDEMPOTENCY_KEY_PATTERN);
  expect(newIdempotencyKey({ randomUUID: () => '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5b' })).toMatch(IDEMPOTENCY_KEY_PATTERN);
  const fallback = newIdempotencyKey({ random: () => 0.5, now: () => 0 });
  expect(fallback).toBe('0iiiiiiiiiiiiiiii');
  expect(fallback).toMatch(IDEMPOTENCY_KEY_PATTERN);
  expect(newIdempotencyKey({ random: () => 0.999999 })).toMatch(IDEMPOTENCY_KEY_PATTERN);
});

test('formatCardNumber groups visa by 4 and amex 4-6-5', () => {
  expect(formatCardNumber('4242424242424242')).toBe('4242 4242 4242 4242');
  expect(formatCardNumber('4242 4242 42')).toBe('4242 4242 42');
  expect(formatCardNumber('378282246310005')).toBe('3782 822463 10005');
  expect(cardBrand('5555555555554444')).toBe('mastercard');
  expect(cardBrand('9')).toBe('other');
});

test('parseExpiry reads MM/AA', () => {
  expect(parseExpiry('12/30')).toEqual({ exp_month: 12, exp_year: 2030 });
  expect(parseExpiry('13/30')).toBeNull();
  expect(parseExpiry('1230')).toBeNull();
});

test('payFormSchema maps each failure to its rule', () => {
  const now = Date.parse('2026-11-30T13:00:00Z');
  const schema = payFormSchema(now);
  const first = (input: { card_number: string; expiry: string; cvc: string }) => {
    const r = schema.safeParse(input);
    return r.success ? 'ok' : r.error.issues[0]?.message;
  };
  const good = { card_number: '4242 4242 4242 4242', expiry: '11/26', cvc: '123' };
  expect(first(good)).toBe('ok');
  expect(first({ ...good, card_number: '4242424242424243' })).toBe('luhn');
  expect(first({ ...good, card_number: '424242424242' })).toBe('number');
  expect(first({ ...good, expiry: '10/26' })).toBe('card_expiry');
  expect(first({ ...good, cvc: '12' })).toBe('numeric');
  expect(schema.parse(good)).toEqual({ card_number: '4242424242424242', exp_month: 11, exp_year: 2026, cvc: '123' });
});

test('reservationSchema refuses a missing space key and accepts space null', () => {
  const { space: _space, ...withoutSpace } = reservationConfirmedFixture;
  expect(reservationSchema.safeParse(withoutSpace).success).toBe(false);
  expect(reservationSchema.safeParse({ ...reservationConfirmedFixture, space: null }).success).toBe(true);
  expect(reservationSchema.safeParse(reservationAssigningFixture).success).toBe(true);
});

test('reservationSchema pins the space kind and keeps accessible required', () => {
  expect(reservationSchema.safeParse({ ...reservationConfirmedFixture, space: { ...reservationConfirmedFixture.space, kind: 'vip' } }).success).toBe(false);
  const { accessible: _a, ...withoutAccessible } = reservationConfirmedFixture;
  expect(reservationSchema.safeParse(withoutAccessible).success).toBe(false);
});

test('createReservationRequestSchema takes an optional accessible boolean', () => {
  const base = { lot_id: 'l', vehicle_id: 'v', arrival_at: '2026-12-01T15:00:00Z' };
  expect(createReservationRequestSchema.safeParse(base).success).toBe(true);
  expect(createReservationRequestSchema.safeParse({ ...base, accessible: true }).success).toBe(true);
  expect(createReservationRequestSchema.safeParse({ ...base, accessible: 'yes' }).success).toBe(false);
});
