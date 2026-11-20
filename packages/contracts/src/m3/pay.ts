import { z } from 'zod';
import { failureCodeSchema, reservationSchema } from './reservation';
import { lotDayKey } from './rules';

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export const payRequestSchema = z.strictObject({
  card_number: z.string(),
  exp_month: z.number(),
  exp_year: z.number(),
  cvc: z.string(),
});

/** Body of the `202` pay answer: the gateway did not answer in time. */
export const payPendingSchema = z.strictObject({
  reservation: reservationSchema,
  payment: z.strictObject({ id: z.string(), status: z.literal('pending') }),
});

/** `details` of the `402 payment.declined` error. */
export const payDeclinedDetailsSchema = z.object({
  payment_id: z.string(),
  failure_code: failureCodeSchema,
});

export type PayRequest = z.output<typeof payRequestSchema>;
export type PayPending = z.output<typeof payPendingSchema>;

export const TEST_CARDS = [
  { number: '4242424242424242', outcome: 'success' },
  { number: '4000000000000002', outcome: 'declined' },
  { number: '4000000000009995', outcome: 'processing' },
] as const;

/** Tapping a test card fills these too (M3C-14). */
export const TEST_CARD_FILL = { expiry: '12/30', cvc: '123' } as const;

export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function cardBrand(digits: string): 'visa' | 'mastercard' | 'amex' | 'other' {
  if (/^4/.test(digits)) return 'visa';
  if (/^3[47]/.test(digits)) return 'amex';
  if (/^(5[1-5]|2(2[2-9][1-9]|2[3-9]\d|[3-6]\d\d|7[01]\d|720))/.test(digits)) return 'mastercard';
  return 'other';
}

/** Groups of 4, or 4-6-5 for Amex. Non-digits are dropped. */
export function formatCardNumber(digits: string): string {
  const d = digits.replace(/\D/g, '').slice(0, 19);
  if (cardBrand(d) !== 'amex') return d.replace(/(\d{4})(?=\d)/g, '$1 ');
  const out: string[] = [];
  let at = 0;
  for (const size of [4, 6, 5]) {
    if (at >= d.length) break;
    out.push(d.slice(at, at + size));
    at += size;
  }
  if (at < d.length) out.push(d.slice(at));
  return out.join(' ');
}

export function parseExpiry(value: string): { exp_month: number; exp_year: number } | null {
  const m = /^(\d{2})\/(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const exp_month = Number(m[1]);
  if (exp_month < 1 || exp_month > 12) return null;
  return { exp_month, exp_year: 2000 + Number(m[2]) };
}

export interface IdempotencyKeyEnv {
  randomUUID?: () => string;
  random?: () => number;
  now?: () => number;
}

function defaultKeyEnv(): IdempotencyKeyEnv {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? { randomUUID: () => c.randomUUID!() } : {};
}

/** `randomUUID()` when present, else time in base 36 plus 16 random base-36 characters (M3C-8). */
export function newIdempotencyKey(env: IdempotencyKeyEnv = defaultKeyEnv()): string {
  if (env.randomUUID) return env.randomUUID();
  const random = env.random ?? Math.random;
  const now = env.now ?? Date.now;
  let key = now().toString(36);
  for (let i = 0; i < 16; i += 1) key += Math.floor(random() * 36).toString(36);
  return key;
}

/** Client-side card checks (M3C-13). Issue messages are the `validation.<rule>` names. */
export function payFormSchema(now: number) {
  const currentMonth = lotDayKey(now).slice(0, 7);
  return z
    .strictObject({ card_number: z.string(), expiry: z.string(), cvc: z.string() })
    .superRefine((v, ctx) => {
      const digits = v.card_number.replace(/[\s-]/g, '');
      if (!/^\d{13,19}$/.test(digits)) ctx.addIssue({ code: 'custom', path: ['card_number'], message: 'number' });
      else if (!luhnValid(digits)) ctx.addIssue({ code: 'custom', path: ['card_number'], message: 'luhn' });
      const exp = parseExpiry(v.expiry);
      const key = exp ? `${exp.exp_year}-${String(exp.exp_month).padStart(2, '0')}` : null;
      if (!key || key < currentMonth) ctx.addIssue({ code: 'custom', path: ['expiry'], message: 'card_expiry' });
      if (!/^\d{3,4}$/.test(v.cvc)) ctx.addIssue({ code: 'custom', path: ['cvc'], message: 'numeric' });
    })
    .transform((v): PayRequest => {
      const exp = parseExpiry(v.expiry)!;
      return { card_number: v.card_number.replace(/[\s-]/g, ''), ...exp, cvc: v.cvc };
    });
}
