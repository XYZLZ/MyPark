import {
  parseEnvelope,
  parseListEnvelope,
  payPendingSchema,
  quoteSchema,
  reservationQrSchema,
  reservationSchema,
  type ChangeVehicleRequest,
  type CreateReservationRequest,
  type Page,
  type PayRequest,
  type Quote,
  type QuoteRequest,
  type Reservation,
  type ReservationQr,
} from '@mypark/contracts';
import { apiFetch } from '@/lib/api/client';

/** The browser waits longer than the BFF's own pay deadline, so the BFF answers first (M3C-11). */
export const PAY_CLIENT_TIMEOUT_MS = 20_000;

const ACTIVE_LIMIT = 5;
const PAST_LIMIT = 20;

const parseReservation = parseEnvelope(reservationSchema);
const parseReservations = parseListEnvelope(reservationSchema);
const parseQuote = parseEnvelope(quoteSchema);
const parseQr = parseEnvelope(reservationQrSchema);
const parsePending = parseEnvelope(payPendingSchema);

export type PayAnswer =
  | { kind: 'confirmed'; reservation: Reservation; replayed: boolean }
  | { kind: 'pending'; reservation: Reservation; retryAfter: string | null; replayed: boolean };

const reservationPath = (id: string) => `/api/v1/reservations/${encodeURIComponent(id)}`;

export function quoteReservation(body: QuoteRequest, signal?: AbortSignal): Promise<Quote> {
  return apiFetch('/api/v1/reservations/quote', parseQuote, { method: 'POST', body, signal });
}

export function createReservation(body: CreateReservationRequest): Promise<Reservation> {
  return apiFetch('/api/v1/reservations', parseReservation, { method: 'POST', body });
}

export function listReservations(
  scope: 'active' | 'past',
  opts: { limit?: number; cursor?: string | null; signal?: AbortSignal } = {},
): Promise<{ items: Reservation[]; page: Page }> {
  const params = new URLSearchParams({
    scope,
    limit: String(opts.limit ?? (scope === 'active' ? ACTIVE_LIMIT : PAST_LIMIT)),
  });
  if (opts.cursor) params.set('cursor', opts.cursor);
  return apiFetch(`/api/v1/reservations?${params}`, parseReservations, { signal: opts.signal });
}

export function getReservation(id: string, signal?: AbortSignal): Promise<Reservation> {
  return apiFetch(reservationPath(id), parseReservation, { signal });
}

export function changeVehicle(id: string, vehicleId: string): Promise<Reservation> {
  const body: ChangeVehicleRequest = { vehicle_id: vehicleId };
  return apiFetch(reservationPath(id), parseReservation, { method: 'PATCH', body });
}

export function cancelReservation(id: string): Promise<Reservation> {
  return apiFetch(`${reservationPath(id)}/cancel`, parseReservation, { method: 'POST' });
}

export function getReservationQr(id: string, signal?: AbortSignal): Promise<ReservationQr> {
  return apiFetch(`${reservationPath(id)}/qr`, parseQr, { signal });
}

/** A plain function, not a mutation (M3C-12): the pay flow owns retries and the key. */
export function payReservation(id: string, body: PayRequest, key: string): Promise<PayAnswer> {
  return apiFetch(
    `${reservationPath(id)}/pay`,
    (json, status, _text, headers): PayAnswer => {
      const replayed = headers?.get('Idempotent-Replayed') === 'true';
      if (status === 202) {
        const pending = parsePending(json, status);
        return { kind: 'pending', reservation: pending.reservation, retryAfter: headers?.get('Retry-After') ?? null, replayed };
      }
      return { kind: 'confirmed', reservation: parseReservation(json, status), replayed };
    },
    { method: 'POST', body, idempotencyKey: key, timeoutMs: PAY_CLIENT_TIMEOUT_MS },
  );
}

