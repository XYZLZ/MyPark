import { ApiError } from '@mypark/contracts';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { connectivity, useConnectivity } from '@/services/connectivity';

import { listReservations } from './api';
import { reservationKeys } from './keys';

const PROBE_MS = 15_000;

const isNetworkFailure = (error: unknown) =>
  !(error instanceof ApiError) || error.code === 'client.network' || error.code === 'client.timeout';

/**
 * One reachability check (M3C-28): the smallest active list. Any server answer means the connection is back, so the store goes
 * `online` and every reservation query refetches (active, history, and the QR blocks that remount). Resolves whether it got through.
 */
export async function probeOnce(queryClient: QueryClient): Promise<boolean> {
  try {
    await listReservations('active', { limit: 1 });
  } catch (error) {
    if (isNetworkFailure(error)) return false;
  }
  connectivity.reportSuccess();
  void queryClient.invalidateQueries({ queryKey: reservationKeys.all });
  return true;
}

/**
 * While offline and in the foreground, probes every 15 s (M3C-28). The next probe is armed only after the previous one
 * settles, so a slow answer never stacks requests; going online or to the background stops it.
 */
export function useOfflineProbe(): void {
  const queryClient = useQueryClient();
  const offline = useConnectivity() === 'offline';
  const [foreground, setForeground] = useState(() => AppState.currentState !== 'background' && AppState.currentState !== 'inactive');

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!offline || !foreground) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      timer = setTimeout(() => {
        void probeOnce(queryClient).then((through) => {
          if (!through && !stopped) arm();
        });
      }, PROBE_MS);
    };
    arm();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [offline, foreground, queryClient]);
}
