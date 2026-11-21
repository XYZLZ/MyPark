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

import { unwrap, type HttpRequest } from '@/services/httpClient';
import { http } from '@/services/runtime';

/** Longer than the default 3 s: the gateway can take a few seconds. A timeout is a "no answer" and the pay flow reuses its key. */
export const PAY_TIMEOUT_MS = 15_000;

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

/** Signed-in calls: the client sends the bearer and refreshes on a 401. Failures reject with an ApiError. */
async function call<T>(req: Omit<HttpRequest, 'auth'>, parse: (body: unknown, status?: number) => T): Promise<T> {
  return unwrap(await http.request({ ...req, auth: true }), parse);
}

const reservationPath = (id: string) => `/v1/reservations/${encodeURIComponent(id)}`;

/** `signal` lets the caller drop a quote that is no longer on screen. */
export function quoteReservation(body: QuoteRequest, signal?: AbortSignal): Promise<Quote> {
  return call({ method: 'POST', path: '/v1/reservations/quote', body, signal }, parseQuote);
}

export function createReservation(body: CreateReservationRequest): Promise<Reservation> {
  return call({ method: 'POST', path: '/v1/reservations', body }, parseReservation);
}

export function listReservations(
  scope: 'active' | 'past',
  opts: { limit?: number; cursor?: string | null } = {},
): Promise<{ items: Reservation[]; page: Page }> {
  const query: Record<string, string> = {
    scope,
    limit: String(opts.limit ?? (scope === 'active' ? ACTIVE_LIMIT : PAST_LIMIT)),
  };
  if (opts.cursor) query.cursor = opts.cursor;
  return call({ method: 'GET', path: '/v1/reservations', query }, parseReservations);
}

export function getReservation(id: string): Promise<Reservation> {
  return call({ method: 'GET', path: reservationPath(id) }, parseReservation);
}

export function changeVehicle(id: string, vehicleId: string): Promise<Reservation> {
  const body: ChangeVehicleRequest = { vehicle_id: vehicleId };
  return call({ method: 'PATCH', path: reservationPath(id), body }, parseReservation);
}

export function cancelReservation(id: string): Promise<Reservation> {
  return call({ method: 'POST', path: `${reservationPath(id)}/cancel` }, parseReservation);
}

export function getReservationQr(id: string): Promise<ReservationQr> {
  return call({ method: 'GET', path: `${reservationPath(id)}/qr` }, parseQr);
}

/** A plain function, not a mutation: the pay flow owns retries and the key. */
export async function payReservation(id: string, body: PayRequest, key: string): Promise<PayAnswer> {
  const res = await http.request({
    method: 'POST',
    path: `${reservationPath(id)}/pay`,
    body,
    headers: { 'Idempotency-Key': key },
    timeoutMs: PAY_TIMEOUT_MS,
    auth: true,
  });
  return unwrap(res, (json, status): PayAnswer => {
    if (status === 202) {
      return { kind: 'pending', reservation: parsePending(json, status).reservation, retryAfter: res.retryAfter, replayed: res.replayed };
    }
    return { kind: 'confirmed', reservation: parseReservation(json, status), replayed: res.replayed };
  });
}
