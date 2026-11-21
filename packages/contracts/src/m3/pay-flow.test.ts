import { expect, test } from 'vitest';
import {
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationDeclinedFixture,
  reservationExpiredUnpaidFixture,
  reservationNotSubmittedFixture,
  reservationPendingFixture,
  reservationPendingProcessingFixture,
} from '../fixtures/m3';
import {
  canSubmit,
  initialPayFlow,
  isPolling,
  payReducer,
  type PayEvent,
  type PayFlow,
} from './pay-flow';

const due = Date.parse(reservationPendingFixture.payment_due_at);
const early = due - 120_000;
const submitWith = (key: string): PayEvent => ({ type: 'submit', newKey: () => key });
const run = (state: PayFlow, ...events: PayEvent[]) => events.reduce(payReducer, state);
const fresh = () => initialPayFlow(reservationPendingFixture, early);
const failed = (code: string, details: Record<string, unknown> = {}, retryAfter: string | null = null): PayEvent => ({
  type: 'failed',
  code,
  details,
  retryAfter,
});

test('a network failure keeps the key for the retry', () => {
  const s = run(fresh(), submitWith('k1'), { type: 'no_answer' }, submitWith('k2'));
  expect(s.key).toBe('k1');
  expect(s.phase).toBe('submitting');
});

test('each new press after a final answer gets a new key', () => {
  const finals: PayEvent[] = [
    failed('payment.declined', { failure_code: 'card_declined' }),
    { type: 'ok' },
    { type: 'pending', retryAfter: '2' },
    failed('validation.failed'),
    failed('payment.mystery_code'),
  ];
  for (const final of finals) {
    const s = run(fresh(), submitWith('k1'), final, submitWith('k2'));
    expect(s.key).toBe('k2');
  }
});

test('a card change after a network failure gets a new key', () => {
  const s = run(fresh(), submitWith('k1'), { type: 'no_answer' }, { type: 'fields_changed' }, submitWith('k2'));
  expect(s.key).toBe('k2');
  expect(s.dirty).toBe(false);
});

test('a 202 polls with the clamped Retry-After', () => {
  const a = run(fresh(), submitWith('k1'), { type: 'pending', retryAfter: '2' });
  expect([a.phase, a.retryAfterMs]).toEqual(['processing', 2000]);
  for (const junk of ['soon', null, '', '-3', '0.5']) {
    const b = run(fresh(), submitWith('k1'), { type: 'pending', retryAfter: junk });
    expect(b.retryAfterMs).toBe(2000);
  }
  expect(run(fresh(), { type: 'pending', retryAfter: '99' }).retryAfterMs).toBe(10000);
});

test('payment.in_progress joins the poll with the same clamp', () => {
  const s = run(fresh(), failed('payment.in_progress', {}, '3'));
  expect([s.phase, s.retryAfterMs]).toEqual(['processing', 3000]);
  expect(isPolling(s)).toBe(true);
});

test('a poll result routes per design 5.4', () => {
  const route = (reservation: Parameters<typeof initialPayFlow>[0]) =>
    run(fresh(), { type: 'server', reservation, now: early });
  expect(route(reservationConfirmedFixture).phase).toBe('confirmed');
  expect(route(reservationCheckedInFixture).phase).toBe('confirmed');
  expect(route(reservationNotSubmittedFixture).phase).toBe('not_submitted');
  const declined = route(reservationDeclinedFixture);
  expect([declined.phase, declined.failureCode]).toEqual(['declined', 'card_declined']);
  expect(route(reservationExpiredUnpaidFixture).phase).toBe('expired');
  expect(route({ ...reservationPendingFixture, status: 'cancelled' }).phase).toBe('expired');
  expect(route(reservationPendingProcessingFixture).phase).toBe('processing');
  expect(route(reservationPendingFixture).phase).toBe('ready');
});

test('countdown at zero with a pending payment is still_processing', () => {
  const s = initialPayFlow(reservationPendingProcessingFixture, due);
  expect(s.phase).toBe('still_processing');
  expect(isPolling(s)).toBe(false);
});

test('countdown at zero with no payment is expired', () => {
  expect(initialPayFlow(reservationPendingFixture, due).phase).toBe('expired');
});

test('resuming after payment_due_at while polling stops the poll', () => {
  const polling = run(fresh(), submitWith('k1'), { type: 'pending', retryAfter: '2' });
  expect(isPolling(polling)).toBe(true);
  const late = payReducer(polling, { type: 'server', reservation: reservationPendingFixture, now: due + 600_000 });
  expect(late.phase).toBe('expired');
  expect(isPolling(late)).toBe(false);
  const lateProcessing = payReducer(polling, {
    type: 'server',
    reservation: reservationPendingProcessingFixture,
    now: due + 600_000,
  });
  expect(isPolling(lateProcessing)).toBe(false);
});

test('key_reused clears the key and asks again', () => {
  const s = run(fresh(), submitWith('k1'), failed('idempotency.key_reused'));
  expect([s.phase, s.key, s.notice]).toEqual(['ready', null, 'key_reused']);
  expect(run(s, submitWith('k2')).notice).toBeNull();
});

test('rate limit reports whole minutes', () => {
  const s = run(fresh(), submitWith('k1'), failed('rate_limit.exceeded', {}, '90'));
  expect([s.phase, s.notice, s.rateLimitMinutes]).toEqual(['ready', 'rate_limited', 2]);
  for (const junk of [null, 'soon', '', '-1', '0']) {
    const j = run(fresh(), failed('rate_limit.exceeded', {}, junk));
    expect(j.rateLimitMinutes).toBe(1);
  }
});

test('payment_expired, invalid_state and validation are routed', () => {
  expect(run(fresh(), failed('reservation.payment_expired')).phase).toBe('expired');
  const submitting = run(fresh(), submitWith('k1'));
  expect(payReducer(submitting, failed('reservation.invalid_state'))).toEqual(submitting);
  expect(run(submitting, failed('validation.failed')).phase).toBe('ready');
});

test('a declined answer with a junk failure code still shows a decline', () => {
  const s = run(fresh(), failed('payment.declined', { failure_code: 42 }));
  expect(s.failureCode).toBe('card_declined');
  expect(run(fresh(), failed('payment.declined', { failure_code: 'card_not_supported' })).failureCode).toBe(
    'card_not_supported',
  );
});

test('canSubmit is false while submitting, processing, still_processing, expired', () => {
  const phases = {
    ready: true,
    declined: true,
    not_submitted: true,
    network: true,
    submitting: false,
    processing: false,
    still_processing: false,
    expired: false,
    confirmed: false,
  } as const;
  for (const [phase, allowed] of Object.entries(phases)) {
    expect(canSubmit({ ...fresh(), phase: phase as PayFlow['phase'] })).toBe(allowed);
  }
});

test('the flow state never holds card fields', () => {
  const keys = ['dirty', 'failureCode', 'key', 'notice', 'phase', 'rateLimitMinutes', 'retryAfterMs'];
  const events: PayEvent[] = [
    { type: 'fields_changed' },
    submitWith('k1'),
    { type: 'ok' },
    { type: 'pending', retryAfter: '2' },
    failed('payment.declined', { failure_code: 'card_declined', number: '4242' }),
    failed('rate_limit.exceeded', {}, '60'),
    { type: 'no_answer' },
    { type: 'server', reservation: reservationPendingFixture, now: early },
  ];
  let s = fresh();
  expect(Object.keys(s).sort()).toEqual(keys);
  for (const e of events) {
    s = payReducer(s, e);
    expect(Object.keys(s).sort()).toEqual(keys);
  }
});

test('a succeeded payment on a pending reservation stops polling at payment_due_at', () => {
  const succeeded = {
    ...reservationPendingFixture,
    latest_payment: { id: 'p1', status: 'succeeded' as const, failure_code: null },
  };
  expect(initialPayFlow(succeeded, early).phase).toBe('processing');
  const late = initialPayFlow(succeeded, due);
  expect(late.phase).toBe('still_processing');
  expect(isPolling(late)).toBe(false);
});

test('a refetch with no payment does not leave submitting or network', () => {
  const server: PayEvent = { type: 'server', reservation: reservationPendingFixture, now: early };
  const submitting = run(fresh(), submitWith('k1'));
  expect(payReducer(submitting, server)).toEqual(submitting);
  const network = run(submitting, { type: 'no_answer' });
  const after = payReducer(network, server);
  expect(after).toEqual(network);
  expect(payReducer(after, submitWith('k2')).key).toBe('k1');
});

test('a confirmed reservation ends submitting and network', () => {
  const server: PayEvent = { type: 'server', reservation: reservationConfirmedFixture, now: early };
  expect(run(fresh(), submitWith('k1'), server).phase).toBe('confirmed');
  expect(run(fresh(), submitWith('k1'), { type: 'no_answer' }, server).phase).toBe('confirmed');
});

test('a failed payment with no failure code is a card_declined decline', () => {
  const r = {
    ...reservationPendingFixture,
    latest_payment: { id: 'p1', status: 'failed' as const, failure_code: null },
  };
  const s = initialPayFlow(r, early);
  expect([s.phase, s.failureCode]).toEqual(['declined', 'card_declined']);
});
