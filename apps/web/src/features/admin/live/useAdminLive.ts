'use client';

import { groupLayout, IDLE_CLOSE_MS, type LevelView } from '@mypark/contracts';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { getDashboard } from '../api';
import { createAdminLive, type AdminLive, type AdminLiveDeps } from './manager';
import { INITIAL_ADMIN_LIVE, type AdminLiveState } from './store';

type Shared = { live: AdminLive; refs: number; idleTimer: ReturnType<typeof setTimeout> | null };

/** One manager per tab, shared by every hook and closed `IDLE_CLOSE_MS` after the last release (a remount does not reconnect). */
let shared: Shared | null = null;

function acquire(queryClient: QueryClient, overrides: Partial<AdminLiveDeps>): { entry: Shared; release: () => void } {
  shared ??= {
    live: createAdminLive({
      EventSourceImpl: globalThis.EventSource,
      fetchDashboard: () => getDashboard(),
      queryClient,
      now: () => Date.now(),
      random: Math.random,
      setTimer: (callback, ms) => setTimeout(callback, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      ...overrides,
    }),
    refs: 0,
    idleTimer: null,
  };
  const entry = shared;
  if (entry.idleTimer !== null) clearTimeout(entry.idleTimer);
  entry.idleTimer = null;
  entry.refs++;
  entry.live.start();
  const release = () => {
    entry.refs--;
    if (entry.refs > 0) return;
    entry.idleTimer = setTimeout(() => {
      entry.live.stop();
      if (shared === entry) shared = null;
    }, IDLE_CLOSE_MS);
  };
  return { entry, release };
}

/** Stops and forgets the shared manager. */
export function resetAdminLiveForTests(): void {
  if (shared?.idleTimer) clearTimeout(shared.idleTimer);
  shared?.live.stop();
  shared = null;
}

const EMPTY_LAYOUT: LevelView[] = [];
const getServerSnapshot = () => INITIAL_ADMIN_LIVE;
const getSnapshot = () => shared?.live.store.getState() ?? INITIAL_ADMIN_LIVE;

export type AdminLiveView = AdminLiveState & { layout: LevelView[] };

/**
 * The admin live state: availability, spaces, open alert count, system status and the connection
 * status, plus `layout`: the spaces grouped by level and block (empty before the first full frame).
 * The manager starts with the first subscriber and is shared by every caller in the tab.
 * `overrides` are test seams, read only by the first acquirer.
 */
export function useAdminLive(overrides: Partial<AdminLiveDeps> = {}): AdminLiveView {
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (listener: () => void) => {
      const { entry, release } = acquire(queryClient, overrides);
      const unsubscribe = entry.live.store.subscribe(listener);
      // The manager did not exist at the first render; re-read the snapshot.
      listener();
      return () => {
        unsubscribe();
        release();
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient],
  );
  const state = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const { levels, spaces } = state;
  const layout = useMemo(() => (levels ? groupLayout(levels, [...spaces.values()]) : EMPTY_LAYOUT), [levels, spaces]);
  return useMemo(() => ({ ...state, layout }), [state, layout]);
}
