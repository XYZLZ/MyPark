import type { AdminDashboard, Availability, LevelRef, SpaceState, SystemStatus } from '@mypark/contracts';
import { createStore, type StoreApi } from 'zustand/vanilla';

export type AdminLiveStatus = 'connecting' | 'live' | 'stale' | 'ended';

export type AdminLiveState = {
  status: AdminLiveStatus;
  availability: Availability | null;
  /** The levels and blocks of the last full `spaces` frame; `null` before it. */
  levels: LevelRef[] | null;
  /** Keyed by space code. Filled by the first full `spaces` frame. */
  spaces: Map<string, SpaceState>;
  /** `null` until the first `alerts` frame or dashboard poll. */
  openAlerts: number | null;
  system: SystemStatus | null;
  lastFrameAt: number | null;
};

export type AdminLiveStore = StoreApi<AdminLiveState>;

/** The state before any frame. One object, so the server snapshot and the first client snapshot are the same reference. */
export const INITIAL_ADMIN_LIVE: AdminLiveState = Object.freeze({
  status: 'connecting',
  availability: null,
  levels: null,
  spaces: new Map<string, SpaceState>(),
  openAlerts: null,
  system: null,
  lastFrameAt: null,
});

export function createAdminLiveStore(): AdminLiveStore {
  return createStore<AdminLiveState>(() => INITIAL_ADMIN_LIVE);
}

/** True when `next` is strictly newer than what the store holds (a stale push is dropped). */
export function isNewerAvailability(current: Availability | null, next: Availability): boolean {
  return current === null || next.version > current.version;
}

/** What a dashboard poll can refresh. Spaces are not part of the dashboard. */
export function dashboardPatch(state: AdminLiveState, dashboard: AdminDashboard): Partial<AdminLiveState> {
  return {
    availability: isNewerAvailability(state.availability, dashboard.availability) ? dashboard.availability : state.availability,
    openAlerts: dashboard.open_alerts,
    system: dashboard.system,
  };
}
