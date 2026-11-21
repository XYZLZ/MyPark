import { useSyncExternalStore } from 'react';

export type ConnectivityState = 'online' | 'offline';

export type ConnectivityStore = {
  get(): ConnectivityState;
  reportSuccess(): void;
  reportFailure(): void;
  subscribe(listener: () => void): () => void;
};

/**
 * Reachability as the HTTP client sees it: a network error or timeout means offline, any response means online.
 * No NetInfo dependency (M3C-6): the last round trip is the truth the screens need.
 */
export function createConnectivityStore(): ConnectivityStore {
  let state: ConnectivityState = 'online';
  const listeners = new Set<() => void>();
  const set = (next: ConnectivityState) => {
    if (next === state) return;
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    get: () => state,
    reportSuccess: () => set('online'),
    reportFailure: () => set('offline'),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app-wide store; `runtime.ts` hands it to the HTTP client. */
export const connectivity = createConnectivityStore();

export function useConnectivity(): ConnectivityState {
  return useSyncExternalStore(connectivity.subscribe, connectivity.get, connectivity.get);
}
