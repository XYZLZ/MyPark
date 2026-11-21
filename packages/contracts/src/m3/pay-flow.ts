import type { FailureCode, Reservation } from './reservation';
import { failureCodeSchema } from './reservation';
import { pollDelayMs, secondsLeft } from './rules';

export type PayPhase =
  | 'ready'
  | 'submitting'
  | 'declined'
  | 'not_submitted'
  | 'network'
  | 'processing'
  | 'still_processing'
  | 'expired'
  | 'confirmed';
export type PayNotice = 'key_reused' | 'rate_limited' | null;

/** Card fields never live here (M3C-45): the form owns them. */
export type PayFlow = {
  phase: PayPhase;
  key: string | null;
  dirty: boolean;
  retryAfterMs: number;
  failureCode: FailureCode | null;
  notice: PayNotice;
  rateLimitMinutes: number | null;
};

export type PayEvent =
  | { type: 'fields_changed' }
  | { type: 'submit'; newKey: () => string }
  | { type: 'ok' }
  | { type: 'pending'; retryAfter: string | null }
  | { type: 'failed'; code: string; details: Record<string, unknown>; retryAfter: string | null }
  | { type: 'no_answer' }
  | { type: 'server'; reservation: Reservation; now: number };

const DEFAULT_POLL_MS = 2000;

const BLANK: PayFlow = {
  phase: 'ready',
  key: null,
  dirty: false,
  retryAfterMs: DEFAULT_POLL_MS,
  failureCode: null,
  notice: null,
  rateLimitMinutes: null,
};

/** Whole minutes from a `Retry-After` seconds value; missing or junk falls back to 1. */
function rateLimitMinutes(retryAfter: string | null): number {
  if (retryAfter === null || !/^\d+$/.test(retryAfter)) return 1;
  return Math.max(1, Math.ceil(Number(retryAfter) / 60));
}

function declinedCode(value: unknown): FailureCode {
  const parsed = failureCodeSchema.safeParse(value);
  return parsed.success ? parsed.data : 'card_declined';
}

function fromServer(state: PayFlow, r: Reservation, now: number): PayFlow {
  // A background refetch that shows nothing new must not re-enable Pagar mid-request
  // or drop the key a network retry needs.
  const inFlight = state.phase === 'submitting' || state.phase === 'network';
  if (inFlight && r.status === 'pending_payment' && r.latest_payment === null) return state;
  switch (r.status) {
    case 'confirmed':
    case 'checked_in':
      return { ...state, phase: 'confirmed', failureCode: null };
    case 'pending_payment': {
      const p = r.latest_payment;
      if (p === null) {
        const phase = secondsLeft(r.payment_due_at, now) > 0 ? 'ready' : 'expired';
        return { ...state, phase, failureCode: null };
      }
      if (p.status === 'pending') {
        const phase = now < Date.parse(r.payment_due_at) ? 'processing' : 'still_processing';
        return { ...state, phase, failureCode: null };
      }
      if (p.status === 'failed') {
        if (p.failure_code === 'not_submitted') return { ...state, phase: 'not_submitted', failureCode: null };
        return { ...state, phase: 'declined', failureCode: p.failure_code ?? 'card_declined' };
      }
      // A succeeded or refunded payment on a still-pending reservation: the confirmation is on its way.
      const phase = now < Date.parse(r.payment_due_at) ? 'processing' : 'still_processing';
      return { ...state, phase, failureCode: null };
    }
    default:
      return { ...state, phase: 'expired', failureCode: null };
  }
}

export function payReducer(state: PayFlow, event: PayEvent): PayFlow {
  switch (event.type) {
    case 'fields_changed':
      return { ...state, dirty: true };
    case 'submit': {
      const reuse = state.phase === 'network' && !state.dirty && state.key !== null;
      return {
        ...state,
        key: reuse ? state.key : event.newKey(),
        dirty: false,
        phase: 'submitting',
        failureCode: null,
        notice: null,
        rateLimitMinutes: null,
      };
    }
    case 'ok':
      return { ...state, phase: 'confirmed', failureCode: null };
    case 'pending':
      return { ...state, phase: 'processing', retryAfterMs: pollDelayMs(event.retryAfter) };
    case 'no_answer':
      return { ...state, phase: 'network' };
    case 'failed':
      switch (event.code) {
        case 'payment.declined':
          return { ...state, phase: 'declined', failureCode: declinedCode(event.details.failure_code) };
        case 'payment.in_progress':
          return { ...state, phase: 'processing', retryAfterMs: pollDelayMs(event.retryAfter) };
        case 'reservation.payment_expired':
          return { ...state, phase: 'expired' };
        case 'idempotency.key_reused':
          return { ...state, phase: 'ready', key: null, notice: 'key_reused' };
        case 'rate_limit.exceeded':
          return {
            ...state,
            phase: 'ready',
            notice: 'rate_limited',
            rateLimitMinutes: rateLimitMinutes(event.retryAfter),
          };
        case 'reservation.invalid_state':
          return state;
        default:
          // validation.failed and any code the flow does not know: ask again with a new key.
          return { ...state, phase: 'ready' };
      }
    case 'server':
      return fromServer(state, event.reservation, event.now);
  }
}

export function initialPayFlow(r: Reservation, now: number): PayFlow {
  return payReducer(BLANK, { type: 'server', reservation: r, now });
}

export function canSubmit(state: PayFlow): boolean {
  return (
    state.phase === 'ready' ||
    state.phase === 'declined' ||
    state.phase === 'not_submitted' ||
    state.phase === 'network'
  );
}

export function isPolling(state: PayFlow): boolean {
  return state.phase === 'processing';
}
