'use client';

import type { AnalyticsTable } from '@mypark/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from '@/i18n/navigation';
import { writeItemFilters, type ItemFilters } from './filters';

/** How long the last change waits before it reaches the URL (D14): a burst of toggles is one request. */
export const FILTER_DEBOUNCE_MS = 400;

/**
 * One item's filters as a local draft. The controls follow the draft at once; the URL, and so the request,
 * follows 400 ms after the last change. The write merges into the latest `window.location.search` when the
 * timer fires, never into params captured when the change was scheduled, so two items changed within the
 * window, or an item change followed by a range change, never erase each other (D14).
 * `current` is the value the URL says now: the draft re-syncs to it (back button, range change) unless
 * a change is still waiting.
 */
export function useItemFilters<T extends AnalyticsTable>(
  table: T,
  current: ItemFilters[T],
): [draft: ItemFilters[T], set: (next: ItemFilters[T]) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const key = JSON.stringify(current);
  const [draft, setDraft] = useState(current);
  const [seen, setSeen] = useState(key);
  const [waiting, setWaiting] = useState(false);

  if (seen !== key) {
    setSeen(key);
    if (!waiting) setDraft(current);
  }

  useEffect(() => () => clearTimeout(timer.current), []);

  const set = useCallback(
    (next: ItemFilters[T]) => {
      setDraft(next);
      setWaiting(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = undefined;
        setWaiting(false);
        const query = writeItemFilters(new URLSearchParams(window.location.search), table, next).toString();
        router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
      }, FILTER_DEBOUNCE_MS);
    },
    [table, router, pathname],
  );

  return [draft, set];
}
