'use client';

import {
  ApiError,
  canSubmit,
  initialPayFlow,
  isPolling,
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

const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/**
 * The pay step's state machine (design 5.2-5.4) around the shared reducer. Card values arrive only
 * as the `submit` argument and go straight to `payReservation`; nothing here keeps them (M3C-12).
 * A `validation.failed` answer is re-thrown so the form can put it on its fields.
 */
export function usePayFlow(reservation: Reservation, deps: Deps = {}) {
  const { now = Date.now, newKey = newIdempotencyKey } = deps;
  const queryClient = useQueryClient();
  const id = reservation.id;
  const [state, setState] = useState<PayFlow>(() => initialPayFlow(reservation, now()));
  const [hidden, setHidden] = useState(isHidden);
  const stateRef = useRef(state);
  const latest = useRef(reservation);
  const mounted = useRef(false);
  const inFlight = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    latest.current = reservation;
  }, [reservation]);

  /** Runs the reducer synchronously, so a second click in the same frame sees `submitting`. */
  const apply = useCallback((event: PayEvent) => {
    // A late answer after unmount must not touch a dead component (payReservation has no abort).
    if (!mounted.current) return;
    stateRef.current = payReducer(stateRef.current, event);
    setState(stateRef.current);
  }, []);

  const remember = useCallback(
    (r: Reservation) => {
      latest.current = r;
      queryClient.setQueryData(reservationKeys.one(r.id), r);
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
          latest.current = { ...latest.current, latest_payment: { id: '', status: 'pending', failure_code: null } };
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

  // Coming back to a polling page runs one refetch at once (Review Focus #2).
  const resumed = useRef(false);
  useEffect(() => {
    const onChange = () => {
      const next = isHidden();
      if (!next && isPolling(stateRef.current)) resumed.current = true;
      setHidden(next);
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  // Polling (M3C-9): a timer owned by the screen, so it stops at payment_due_at exactly. No timer is
  // pending while the page is hidden.
  const polling = isPolling(state);
  useEffect(() => {
    if (!polling || hidden) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const due = Date.parse(latest.current.payment_due_at);

    const tick = async (immediate: boolean) => {
      if (cancelled) return;
      if (!immediate && now() >= due) {
        // Reaching the due time: the cached reservation decides (still_processing, or expired).
        apply({ type: 'server', reservation: latest.current, now: now() });
        return;
      }
      try {
        await follow();
      } catch {
        // Ignored until the next tick (design 5.4).
      }
      schedule(false);
    };
    const schedule = (immediate: boolean) => {
      if (cancelled || !isPolling(stateRef.current)) return;
      const delay = immediate ? 0 : Math.max(0, Math.min(stateRef.current.retryAfterMs, due - now()));
      timer = setTimeout(() => void tick(immediate), delay);
    };

    schedule(resumed.current);
    resumed.current = false;
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [polling, hidden, apply, follow, now]);

  // No answer and the time runs out: the charge may still be pending, so ask the server once (M3C-10).
  const unanswered = state.phase === 'network';
  const dueAt = reservation.payment_due_at;
  useEffect(() => {
    if (!unanswered || hidden) return;
    const timer = setTimeout(() => void refresh(), Math.max(0, Date.parse(dueAt) - now()));
    return () => clearTimeout(timer);
  }, [unanswered, hidden, dueAt, refresh, now]);

  return { state, submit, fieldsChanged, refresh };
}
