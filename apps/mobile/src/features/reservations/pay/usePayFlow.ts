import {
  ApiError,
  canSubmit,
  initialPayFlow,
  newIdempotencyKey,
  payReducer,
  type PayEvent,
  type PayFlow,
  type PayRequest,
  type Reservation,
} from '@mypark/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

import { getReservation, payReservation } from '../api';
import { reservationKeys } from '../keys';

type Deps = { now?: () => number; newKey?: () => string };

/** No answer at all, so the charge may still complete: retry with the same key (M3C-7, ruling C3). */
function isNoAnswer(error: ApiError): boolean {
  return error.code === 'client.network' || error.code === 'client.timeout' || error.status === 502;
}

function retryAfterOf(error: ApiError): string | null {
  const header = error.details.retry_after_header;
  return typeof header === 'string' ? header : null;
}

/** The reservation as the client must assume it: a payment may be in process (M3C-10). */
const withPendingPayment = (r: Reservation): Reservation => ({
  ...r,
  latest_payment: { id: r.latest_payment?.id ?? '', status: 'pending', failure_code: null },
});

const isFinal = (r: Reservation) => r.status === 'confirmed' || r.status === 'checked_in';

/**
 * The pay step's state machine (design 5.2-5.4) around the shared reducer, as on web. Card values arrive only as the
 * `submit` argument and go straight to `payReservation`; nothing here keeps them (M3C-12). A `validation.failed` answer
 * is re-thrown so the form can put it on its fields. `confirmed` is the server's confirmed reservation, once there is one.
 */
export function usePayFlow(reservation: Reservation, deps: Deps = {}) {
  const { now: nowDep = Date.now, newKey = newIdempotencyKey } = deps;
  const queryClient = useQueryClient();
  const id = reservation.id;
  const [state, setState] = useState<PayFlow>(() => initialPayFlow(reservation, nowDep()));
  const [confirmed, setConfirmed] = useState<Reservation | null>(null);
  const stateRef = useRef(state);
  const latest = useRef(reservation);
  const mounted = useRef(false);
  const inFlight = useRef(false);

  // An inline `now` changes identity each render; the timers read it through a ref so they never restart.
  const nowRef = useRef(nowDep);
  useEffect(() => {
    nowRef.current = nowDep;
  }, [nowDep]);
  const now = useCallback(() => nowRef.current(), []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    latest.current = reservation;
  }, [reservation]);

  /** Runs the reducer synchronously, so a second press in the same frame sees `submitting`. */
  const apply = useCallback((event: PayEvent) => {
    // A late answer after unmount must not touch a dead screen (payReservation is never aborted).
    if (!mounted.current) return;
    stateRef.current = payReducer(stateRef.current, event);
    setState(stateRef.current);
  }, []);

  const remember = useCallback(
    (r: Reservation) => {
      latest.current = r;
      queryClient.setQueryData(reservationKeys.one(r.id), r);
      if (isFinal(r) && mounted.current) setConfirmed(r);
    },
    [queryClient],
  );

  /** GET the reservation and follow it. Throws when the request fails. */
  const follow = useCallback(async () => {
    const r = await getReservation(id);
    remember(r);
    apply({ type: 'server', reservation: r, now: now() });
  }, [id, remember, apply, now]);

  const refresh = useCallback(async () => {
    try {
      await follow();
    } catch {
      // "Actualizar" stays available; nothing changes.
    }
  }, [follow]);

  const submit = useCallback(
    async (body: PayRequest) => {
      if (inFlight.current || !canSubmit(stateRef.current)) return;
      inFlight.current = true;
      let minted: string | null = null;
      apply({ type: 'submit', newKey: () => (minted ??= newKey()) });
      const key = stateRef.current.key!;
      try {
        const answer = await payReservation(id, body, key);
        remember(answer.reservation);
        if (answer.kind === 'confirmed') apply({ type: 'ok' });
        else apply({ type: 'pending', retryAfter: answer.retryAfter });
      } catch (error) {
        const known = error instanceof ApiError ? error : new ApiError({ code: 'internal.unexpected', message: 'pay failed' });
        if (isNoAnswer(known)) {
          apply({ type: 'no_answer' });
          return;
        }
        apply({ type: 'failed', code: known.code, details: known.details, retryAfter: retryAfterOf(known) });
        if (known.code === 'payment.in_progress') {
          // The 409 has no body, but a payment is in process: if the due time comes before the first
          // poll, the cached reservation must not read as unpaid (M3C-10). The first poll replaces it.
          latest.current = withPendingPayment(latest.current);
        }
        if (known.code === 'reservation.invalid_state') {
          // The server knows the real state. If the refetch fails or shows nothing new, the
          // flow must not stay `submitting`: offer a retry, which replays safely.
          try {
            await follow();
          } catch {
            // handled below
          }
          if (stateRef.current.phase === 'submitting') apply({ type: 'no_answer' });
        }
        if (known.code === 'validation.failed') throw known;
      } finally {
        inFlight.current = false;
      }
    },
    [id, apply, remember, follow, newKey],
  );

  const fieldsChanged = useCallback(() => apply({ type: 'fields_changed' }), [apply]);

  return { state, confirmed, submit, fieldsChanged, refresh };
}
