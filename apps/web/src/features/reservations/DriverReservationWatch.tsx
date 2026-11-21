'use client';

import { useActiveReservations } from './useActiveReservations';
import { useWindowToast } from './useWindowToast';

/**
 * Mounted once in the driver shell, so the "window open" toast reaches the driver on any page. It
 * renders nothing. A 403 (an admin session on a public page) turns the toast off silently (M3C-46).
 */
export function DriverReservationWatch() {
  const { list, forbidden } = useActiveReservations();
  useWindowToast(forbidden ? undefined : list);
  return null;
}
