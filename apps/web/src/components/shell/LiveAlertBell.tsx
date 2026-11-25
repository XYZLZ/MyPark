'use client';

import { AlertBell } from './AlertBell';

/** Client boundary for the header bell. Task 22 feeds it `useAdminLive().openAlerts`; until then the count is unknown. */
export function LiveAlertBell() {
  return <AlertBell count={null} />;
}
