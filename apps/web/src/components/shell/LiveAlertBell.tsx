'use client';

import { useAdminLive } from '@/features/admin/live/useAdminLive';
import { AlertBell } from './AlertBell';

/** Client boundary for the header bell: the open alert count from the admin stream (or its dashboard polls). */
export function LiveAlertBell() {
  const { openAlerts } = useAdminLive();
  return <AlertBell count={openAlerts} />;
}
