'use client';

import { ApiError, holdWindowOpen, lotQueryKeys, orderActive, type Availability, type Reservation } from '@mypark/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { shouldRetry } from '@/providers/query-provider';
import { useLiveLot } from '@/features/lot/live/useLiveLot';
import { listReservations } from './api';
import { reservationKeys } from './keys';

const AVAILABILITY_THROTTLE_MS = 10_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

type ActiveOptions = {
  lotId?: string;
  origin?: string | null;
  now?: () => number;
  /** False while no session exists: nothing is fetched and the list stays empty. */
  enabled?: boolean;
};

const selectOrdered = (data: { items: Reservation[] }) => orderActive(data.items);

const isForbidden = (error: unknown): boolean => error instanceof ApiError && error.status === 403;

/**
 * The driver's active reservations, kept fresh by the rules in design 6.4 (M3C-21): the window
 * focus refetch (TanStack default), a lot availability change at most once per 10 s, and one
 * timer at each hold window edge. The cache holds the raw page; ordering happens in `select`.
 * While a confirmed reservation's window is open the availability `version` joins the key, so a space
 * reassignment (which changes no count) refreshes the card too (D17). A 403 (an admin session) is `forbidden`, not an error to retry (M3C-46).
 */
export function useActiveReservations({ lotId, origin, now = Date.now, enabled = true }: ActiveOptions = {}) {
  const queryClient = useQueryClient();
  const live = lotId !== undefined && Boolean(origin);
  // The clock lives in a ref: an inline `now` must not rebuild the subscription or the timers (it would drop the throttle).
  const nowRef = useRef(now);
  useEffect(() => {
    nowRef.current = now;
  });

  // The stream writes the availability cache; this hook only watches it.
  useLiveLot(lotId ?? '', live ? (origin ?? null) : null);

  const query = useQuery({
    queryKey: reservationKeys.active,
    queryFn: ({ signal }) => listReservations('active', { signal }),
    select: selectOrdered,
    enabled,
    retry: (count, error) => !isForbidden(error) && shouldRetry(count, error),
  });
  const list = query.data ?? [];
  // Read at event time: the list and the clock move without rebuilding the subscription.
  const listRef = useRef(list);
  useEffect(() => {
    listRef.current = list;
  });

  useEffect(() => {
    if (!live || lotId === undefined) return;
    const key = lotQueryKeys.availability(lotId);
    // The key changes shape when a window opens or closes, so the first frame after each edge differs once
    // and costs one extra refetch (the edge timer refetches too); harmless and throttled.
    const windowOpen = () => listRef.current.some((r) => r.status === 'confirmed' && holdWindowOpen(r, nowRef.current()));
    const read = (a: Availability | undefined) =>
      a ? `${a.available}:${a.effective_holds}${windowOpen() ? `:${a.version}` : ''}` : null;
    let seen = read(queryClient.getQueryData<Availability>(key));
    let lastRun = Number.NEGATIVE_INFINITY;
    let trailing: ReturnType<typeof setTimeout> | undefined;

    const run = () => {
      trailing = undefined;
      lastRun = nowRef.current();
      void queryClient.invalidateQueries({ queryKey: reservationKeys.active });
    };
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (event.query.queryHash !== JSON.stringify(key)) return;
      const next = read(event.query.state.data as Availability | undefined);
      const previous = seen;
      seen = next;
      if (previous === null || next === previous || trailing !== undefined) return; // baseline, unchanged, or already queued
      const wait = lastRun + AVAILABILITY_THROTTLE_MS - nowRef.current();
      if (wait <= 0) run();
      else trailing = setTimeout(run, wait);
    });
    return () => {
      unsubscribe();
      clearTimeout(trailing);
    };
  }, [live, lotId, queryClient]);

  // One timer per window edge: the reservation changes state there without any server push.
  const edges = list.flatMap((r) => [r.hold_window.starts_at, r.hold_window.ends_at]).join('|');
  useEffect(() => {
    if (edges === '') return;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    for (const edge of edges.split('|')) {
      const delay = Date.parse(edge) - nowRef.current();
      if (!(delay > 0 && delay <= MAX_TIMER_MS)) continue;
      timers.push(setTimeout(() => void queryClient.invalidateQueries({ queryKey: reservationKeys.active }), delay));
    }
    return () => timers.forEach(clearTimeout);
  }, [edges, queryClient]);

  return { list, status: query.status, error: query.error, forbidden: isForbidden(query.error) };
}
