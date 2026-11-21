'use client';

import type { ApiError, Quote } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { quoteReservation } from '../api';
import { reservationKeys } from '../keys';

export const QUOTE_DEBOUNCE_MS = 400;
const QUOTE_STALE_MS = 30_000;

export type QuoteInput = { lotId: string; arrivalIso: string; vehicleId: string };

const sameInput = (a: QuoteInput | null, b: QuoteInput | null) =>
  a === b || (a !== null && b !== null && a.lotId === b.lotId && a.arrivalIso === b.arrivalIso && a.vehicleId === b.vehicleId);

/**
 * The quote for `input`, asked 400 ms after the input stops changing (M3C-19). TanStack aborts the
 * request of the previous key through `signal`, and the result is read only for the key that is
 * on screen, so an older answer can never show. `quote` and `error` are null while the input is
 * waiting for its debounce: the caller never sees an answer for a different arrival.
 */
export function useQuote(input: QuoteInput | null): { quote: Quote | null; error: ApiError | null; pending: boolean } {
  const [settled, setSettled] = useState<QuoteInput | null>(input);
  // The first input (vehicles just loaded) is asked at once; later changes wait.
  if (settled === null && input !== null) setSettled(input);

  const waiting = !sameInput(input, settled);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSettled(input), QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [waiting, input?.lotId, input?.arrivalIso, input?.vehicleId]); // eslint-disable-line react-hooks/exhaustive-deps -- `input` is compared by its fields

  const query = useQuery({
    queryKey: settled ? reservationKeys.quote(settled.lotId, settled.arrivalIso, settled.vehicleId) : (['quote', 'idle'] as const),
    queryFn: ({ signal }) =>
      quoteReservation({ lot_id: settled!.lotId, arrival_at: settled!.arrivalIso, vehicle_id: settled!.vehicleId }, signal),
    enabled: settled !== null && input !== null,
    staleTime: QUOTE_STALE_MS,
  });

  if (input === null || waiting) return { quote: null, error: null, pending: input !== null };
  // `data` belongs to the settled key (no placeholder data), so it may stay on screen while the same key
  // refetches in the background (window focus): only a missing answer is "pending".
  const quote = query.data ?? null;
  return {
    quote,
    error: quote ? null : ((query.error as ApiError | null) ?? null),
    pending: quote === null && query.isFetching,
  };
}
