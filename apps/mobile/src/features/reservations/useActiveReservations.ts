import { ApiError, holdWindowOpen, lotQueryKeys, orderActive, type Availability, type Reservation } from '@mypark/contracts';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

import { useLiveLot } from '@/features/lot/live/useLiveLot';

import { listReservations } from './api';
import { reservationKeys } from './keys';

const AVAILABILITY_THROTTLE_MS = 10_000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const EMPTY: Reservation[] = [];

const selectOrdered = (page: { items: Reservation[] }) => orderActive(page.items);

/** A 403 is an admin session on a driver-only list (M3C-46): expected, so never retried and never an error to show. */
const isForbidden = (error: unknown): boolean => error instanceof ApiError && error.status === 403;

/** The client's own retry rule (so a test client with `retry: false` still holds), minus the 403 case handled by the caller. */
function retryByDefault(queryClient: QueryClient, count: number, error: Error): boolean {
  const rule = queryClient.getDefaultOptions().queries?.retry;
  if (typeof rule === 'function') return rule(count, error);
  if (typeof rule === 'number') return count < rule;
  // `true` would retry forever; a list the driver can refetch by hand gets the same three tries as the default.
  return rule === undefined || rule === true ? count < 3 : rule;
}

/**
 * The one observer of the active list. Every reader of the key goes through it, so a screen and the tabs layout share the
 * request, the cache and the 403 rule, without the window-edge timers and availability watch of `useActiveReservations`.
 */
export function useActiveList(enabled = true) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: reservationKeys.active,
    queryFn: () => listReservations('active'),
    select: selectOrdered,
    enabled,
    retry: (count, error) => !isForbidden(error) && retryByDefault(queryClient, count, error),
  });
  return {
    list: query.data ?? EMPTY,
    status: query.status,
    /** A failed refetch keeps the last list (TanStack v5): the error applies only when there is nothing to show. */
    hasData: query.data !== undefined,
    forbidden: isForbidden(query.error),
    isFetching: query.isFetching,
    refetch: query.refetch,
  };
}

/**
 * The driver's active reservations, kept fresh by the rules in design 6.4 (M3C-21): a refetch when the app returns to the
 * foreground (the root `focusManager`) and when this tab gains focus, one when the lot's availability changes (at most once
 * per 10 s), and one at each hold window edge. While a confirmed reservation's window is open the availability `version` joins
 * the watched value, so a space reassignment (which changes no count) refreshes the card too (D17). The cache holds the raw `{items, page}` (ruling C6); ordering is in `select`.
 * `list` is the ordered list (a stable reference once loaded, so `useProactiveQrSave` can take it).
 */
export function useActiveReservations({
  lotId = null,
  enabled = true,
  now = Date.now,
}: { lotId?: string | null; enabled?: boolean; now?: () => number } = {}) {
  const queryClient = useQueryClient();
  // The clock lives in a ref: an inline `now` must not rebuild the subscription or the timers (it would drop the throttle).
  const nowRef = useRef(now);
  useEffect(() => {
    nowRef.current = now;
  });

  // The stream writes the availability cache; this hook only watches it.
  useLiveLot(enabled ? lotId : null);

  const active = useActiveList(enabled);
  const { list } = active;
  // Read at event time: the list and the clock move without rebuilding the subscription.
  const listRef = useRef(list);
  useEffect(() => {
    listRef.current = list;
  });

  // Gaining focus again (the tab, or back from the pay step) refetches; the first focus is the mount, which already fetches.
  const focusedBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedBefore.current && enabled) void queryClient.invalidateQueries({ queryKey: reservationKeys.active });
      focusedBefore.current = true;
    }, [enabled, queryClient]),
  );

  useEffect(() => {
    if (!enabled || lotId === null) return;
    const key = lotQueryKeys.availability(lotId);
    // The value changes shape when a window opens or closes, so the first frame after each edge differs once and costs one
    // extra refetch (the edge timer refetches too); harmless and throttled.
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
  }, [enabled, lotId, queryClient]);

  // One timer per window edge: the reservation changes state there without any server push.
  const edges = list.flatMap((r) => [r.hold_window.starts_at, r.hold_window.ends_at]).join('|');
  useEffect(() => {
    if (edges === '') return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const edge of edges.split('|')) {
      const delay = Date.parse(edge) - nowRef.current();
      if (!(delay > 0 && delay <= MAX_TIMER_MS)) continue;
      timers.push(setTimeout(() => void queryClient.invalidateQueries({ queryKey: reservationKeys.active }), delay));
    }
    return () => timers.forEach(clearTimeout);
  }, [edges, queryClient]);

  return active;
}
