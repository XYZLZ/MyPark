import {
  adminAlertsEventSchema,
  ApiError,
  availabilitySchema,
  FRESH_WINDOW_MS,
  HTTP_FAILURE_FLOOR_MS,
  nextDelay,
  spacesEventSchema,
  systemStatusSchema,
  type AdminDashboard,
} from '@mypark/contracts';
import type { QueryClient } from '@tanstack/react-query';
import type { z } from 'zod';
import type { EventSourceLike } from '../../lot/live/manager';
import { adminKeys } from '../keys';
import { createAdminLiveStore, dashboardPatch, isNewerAvailability, type AdminLiveStore } from './store';

export const STREAM_URL = '/api/admin/v1/stream';
/** While no frame arrives, the dashboard is polled this often (design 7). */
export const POLL_MS = 30_000;

const STREAM_EVENTS = ['availability', 'spaces', 'alerts', 'reservations', 'system', 'heartbeat'] as const;
/** `EventSource.CLOSED`, which does not exist outside the browser. */
const CLOSED = 2;
const SESSION_ENDED = new Set(['auth.forbidden', 'auth.unauthenticated']);

export type AdminLiveDeps = {
  EventSourceImpl: new (url: string) => EventSourceLike;
  fetchDashboard: () => Promise<AdminDashboard>;
  queryClient: QueryClient;
  now: () => number;
  random: () => number;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

export type AdminLive = { start(): void; stop(): void; store: AdminLiveStore };

function parse<T extends z.ZodType>(schema: T, text: string): z.output<T> | null {
  try {
    const result = schema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/**
 * The admin live stream (design 7), mirroring the lot manager: every `error` closes the source and
 * a jittered attempt follows; 45 s without a frame makes the state stale and polls `/dashboard`
 * every 30 s until a frame arrives; a probe that answers 401/403 ends the manager for good.
 *
 * The server cannot replay reservation events lost while its listener reconnected, so every
 * (re)connect invalidates the dashboard and reservation queries.
 */
export function createAdminLive(deps: AdminLiveDeps): AdminLive {
  const store = createAdminLiveStore();
  const { queryClient } = deps;

  let detach: (() => void) | null = null;
  let reconnectTimer: unknown = null;
  let freshTimer: unknown = null;
  let pollTimer: unknown = null;
  let polling = false;
  let attempt = 0;
  /** Bumped by every start, stop and end, so an awaited probe or poll that outlived its run does nothing. */
  let run = 0;
  let running = false;

  const invalidateLive = () => {
    void queryClient.invalidateQueries({ queryKey: adminKeys.dashboard });
    void queryClient.invalidateQueries({ queryKey: adminKeys.reservationsAll });
  };

  function clearTimers() {
    for (const handle of [reconnectTimer, freshTimer, pollTimer]) if (handle !== null) deps.clearTimer(handle);
    reconnectTimer = freshTimer = pollTimer = null;
    polling = false;
  }

  function closeSource() {
    detach?.();
    detach = null;
  }

  function end() {
    run++;
    running = false;
    closeSource();
    clearTimers();
    store.setState({ status: 'ended' });
  }

  /** One dashboard fetch. Returns whether the manager is still on this run (a 401/403 ends it). */
  async function fetchOnce(myRun: number): Promise<boolean> {
    try {
      const dashboard = await deps.fetchDashboard();
      if (run !== myRun) return false;
      store.setState((state) => dashboardPatch(state, dashboard));
    } catch (error) {
      if (run !== myRun) return false;
      if (error instanceof ApiError && SESSION_ENDED.has(error.code)) {
        end();
        return false;
      }
    }
    return true;
  }

  function schedulePoll(myRun: number) {
    pollTimer = deps.setTimer(() => {
      void (async () => {
        if (!polling || run !== myRun) return;
        if (!(await fetchOnce(myRun)) || !polling) return;
        schedulePoll(myRun);
      })();
    }, POLL_MS);
  }

  function startPolling() {
    if (polling) return;
    polling = true;
    const myRun = run;
    void (async () => {
      if (!(await fetchOnce(myRun)) || !polling || run !== myRun) return;
      schedulePoll(myRun);
    })();
  }

  function armFreshness() {
    if (freshTimer !== null) deps.clearTimer(freshTimer);
    freshTimer = deps.setTimer(() => {
      freshTimer = null;
      store.setState({ status: 'stale' });
      startPolling();
    }, FRESH_WINDOW_MS);
  }

  /** Any frame, even an invalid one, proves the stream is alive. */
  function markFresh() {
    attempt = 0;
    if (pollTimer !== null) deps.clearTimer(pollTimer);
    pollTimer = null;
    polling = false;
    store.setState({ status: 'live', lastFrameAt: deps.now() });
    armFreshness();
  }

  function onFrame(type: string, text: string) {
    markFresh();
    switch (type) {
      case 'availability': {
        const data = parse(availabilitySchema, text);
        if (data && isNewerAvailability(store.getState().availability, data)) store.setState({ availability: data });
        return;
      }
      case 'spaces': {
        const data = parse(spacesEventSchema, text);
        if (!data) return;
        // A full frame replaces the layout and the spaces together.
        if (data.full) {
          store.setState({ levels: data.levels, spaces: new Map(data.spaces.map((space) => [space.code, space])) });
          return;
        }
        const current = store.getState().spaces;
        // A delta before the first full snapshot has nothing to apply to, and a code it does not know is skipped.
        if (current.size === 0) return;
        const spaces = new Map(current);
        for (const { code, state } of data.spaces) {
          const known = spaces.get(code);
          if (known) spaces.set(code, { ...known, state });
        }
        store.setState({ spaces });
        return;
      }
      case 'alerts': {
        const data = parse(adminAlertsEventSchema, text);
        if (!data) return;
        store.setState({ openAlerts: data.open_count });
        // Another admin may have resolved an alert: refresh the open lists and details.
        void queryClient.invalidateQueries({ queryKey: adminKeys.alertsAll });
        return;
      }
      case 'system': {
        const data = parse(systemStatusSchema, text);
        if (data) store.setState({ system: data });
        return;
      }
      case 'reservations':
        // The payload (public id, status) is not needed: refetch, even on a malformed frame.
        invalidateLive();
        return;
      default:
        return;
    }
  }

  function scheduleReconnect(floorMs: number, myRun: number) {
    reconnectTimer = deps.setTimer(() => {
      reconnectTimer = null;
      if (run === myRun) connect();
    }, nextDelay(attempt++, deps.random, floorMs));
  }

  function connect() {
    const myRun = run;
    const es = new deps.EventSourceImpl(STREAM_URL);
    const onEvent = (event: Event) => {
      const { type, data } = event as MessageEvent;
      onFrame(type, typeof data === 'string' ? data : '');
    };
    const onOpen = () => invalidateLive();
    const onError = () => {
      // Read readyState before close(), which would make every failure look like CLOSED.
      const httpFailure = es.readyState === CLOSED;
      closeSource();
      if (!httpFailure) {
        scheduleReconnect(0, myRun);
        return;
      }
      // EventSource hides the status: ask the API whether the session is over before retrying.
      void (async () => {
        if (await fetchOnce(myRun)) scheduleReconnect(HTTP_FAILURE_FLOOR_MS, myRun);
      })();
    };
    for (const name of STREAM_EVENTS) es.addEventListener(name, onEvent);
    es.addEventListener('open', onOpen);
    es.addEventListener('error', onError);
    detach = () => {
      for (const name of STREAM_EVENTS) es.removeEventListener(name, onEvent);
      es.removeEventListener('open', onOpen);
      es.removeEventListener('error', onError);
      es.close();
    };
  }

  return {
    store,
    start() {
      if (running) return;
      running = true;
      run++;
      attempt = 0;
      store.setState({ status: 'connecting' });
      armFreshness();
      connect();
    },
    stop() {
      if (!running) return;
      run++;
      running = false;
      closeSource();
      clearTimers();
    },
  };
}
