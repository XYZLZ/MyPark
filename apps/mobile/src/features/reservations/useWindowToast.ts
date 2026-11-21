import type { Reservation } from '@mypark/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useAuthStore } from '@/store/auth';
import { useToastStore } from '@/store/toast';

import { reservationKeys } from './keys';
import { useActiveList } from './useActiveReservations';

const MAX_TIMER_MS = 2 ** 31 - 1;

/** Reservation ids already announced in this app session: a remount, a refocus or a new render never repeats a toast. */
const announced = new Set<string>();

export function resetWindowToastForTests(): void {
  announced.clear();
}

/**
 * "Your window is open" (M3C-22, FR-NOTIF-3): one timer per confirmed reservation to the start of its hold window, by the
 * device clock and never by server polling. Opened inside the window it fires at once. Each reservation is announced once per
 * app session. Pass `undefined` to disable it (an admin session, M3C-46). The toast offers "Ver QR" and the active list is
 * refetched, because the window edge also changes what the server shows.
 */
export function useWindowToast(active: Reservation[] | undefined, now: () => number = Date.now): void {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const message = t('toast.windowOpen');
  const label = t('toast.windowOpenAction');
  // The clock lives in a ref: an inline `now` must not rebuild the timers.
  const nowRef = useRef(now);
  useEffect(() => {
    nowRef.current = now;
  });

  const key = (active ?? [])
    .filter((r) => r.status === 'confirmed')
    .map((r) => [r.id, r.hold_window.starts_at, r.hold_window.ends_at].join('@'))
    .join('|');

  useEffect(() => {
    if (key === '') return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const announce = (id: string) => {
      if (announced.has(id)) return;
      announced.add(id);
      useToastStore.getState().show({
        id: `window-open-${id}`,
        message,
        action: { label, href: '/reservations' },
      });
      void queryClient.invalidateQueries({ queryKey: reservationKeys.active });
    };

    for (const entry of key.split('|')) {
      const [id = '', from = '', until = ''] = entry.split('@');
      if (announced.has(id) || nowRef.current() >= Date.parse(until)) continue;
      const delay = Date.parse(from) - nowRef.current();
      if (delay <= 0) announce(id);
      else if (delay <= MAX_TIMER_MS) timers.push(setTimeout(() => announce(id), delay));
    }
    return () => timers.forEach(clearTimeout);
  }, [key, queryClient, message, label]);
}

/**
 * Mounted once, in the tabs layout (ruling C10): reads the shared active list for a signed-in driver and drives the toast.
 * An admin (never enabled) or a 403 turns it off silently (M3C-46).
 */
export function useDriverWindowToast(): void {
  const isDriver = useAuthStore((s) => s.status === 'signedIn' && s.user?.role === 'driver');
  const { list, forbidden } = useActiveList(isDriver);
  useWindowToast(isDriver && !forbidden ? list : undefined);
}
