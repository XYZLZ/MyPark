import { ApiError, FRESH_WINDOW_MS, HTTP_FAILURE_FLOOR_MS, type AdminDashboard, type Availability } from '@mypark/contracts';
import { adminDashboardFixture, availabilityReducedFixture, spacesFixture, spacesFullEventFixture } from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FakeEventSource } from '@/testing/event-source';
import { adminKeys } from '../keys';
import { createAdminLive, POLL_MS, STREAM_URL, type AdminLive } from './manager';

const v = (version: number, available = 211): Availability => ({ ...availabilityReducedFixture, version, available });
const dashboard = (over: Partial<AdminDashboard> = {}): AdminDashboard => ({ ...adminDashboardFixture, ...over }) as AdminDashboard;
const forbidden = () => new ApiError({ code: 'auth.forbidden', message: 'x', status: 403 });

let queryClient: QueryClient;
let fetchDashboard: ReturnType<typeof vi.fn<() => Promise<AdminDashboard>>>;
let invalidate: { mock: { calls: unknown[][] }; mockClear(): void };
let live: AdminLive;

beforeEach(() => {
  vi.useFakeTimers();
  queryClient = new QueryClient();
  invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  fetchDashboard = vi.fn<() => Promise<AdminDashboard>>(async () => dashboard());
  live = createAdminLive({
    EventSourceImpl: FakeEventSource,
    fetchDashboard,
    queryClient,
    now: () => Date.now(),
    random: () => 1,
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });
});

afterEach(() => {
  live.stop();
  FakeEventSource.instances = [];
  vi.useRealTimers();
});

const es = (n: number) => FakeEventSource.instances[n]!;
const state = () => live.store.getState();
const invalidatedKeys = () => invalidate.mock.calls.map(([filters]) => (filters as { queryKey: unknown }).queryKey);

describe('createAdminLive', () => {
  test('opens one EventSource at the admin BFF stream', () => {
    live.start();
    live.start();
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(es(0).url).toBe(STREAM_URL);
    expect(state().status).toBe('connecting');
  });

  test('applies availability, spaces (full then delta), alerts and system frames', () => {
    live.start();
    es(0).open();
    es(0).emit('availability', v(10, 200));
    es(0).emit('availability', v(9, 100));
    expect(state().status).toBe('live');
    expect(state().availability?.available).toBe(200);

    es(0).emit('spaces', { full: false, spaces: [{ code: 'E001', state: 'free' }] });
    expect(state().spaces.size).toBe(0);
    es(0).emit('spaces', spacesFullEventFixture);
    const total = state().spaces.size;
    expect(total).toBe(spacesFullEventFixture.spaces.length);
    es(0).emit('spaces', { full: false, spaces: [{ code: 'E001', state: 'out_of_service' }] });
    expect(state().spaces.get('E001')?.state).toBe('out_of_service');
    expect(state().spaces.size).toBe(total);

    es(0).emit('alerts', { open_count: 3, latest: { id: 'a1', kind: 'refund_failed', opened_at: '2026-11-15T14:47:00Z' } });
    expect(state().openAlerts).toBe(3);
    es(0).emit('system', adminDashboardFixture.system);
    expect(state().system).toEqual(adminDashboardFixture.system);
    expect(state().lastFrameAt).not.toBeNull();
  });

  test('a full frame replaces levels and spaces', () => {
    live.start();
    es(0).emit('spaces', spacesFullEventFixture);
    expect(state().levels).toEqual(spacesFixture.levels);
    const levels = [{ code: 'Z9', name: 'Nivel Z', blocks: [{ code: 'Q', name: 'Bloque Q' }] }];
    const first = spacesFullEventFixture.spaces[0]!;
    es(0).emit('spaces', { full: true, levels, spaces: [{ ...first, code: 'Z001', level: 'Z9', block: 'Q' }] });
    expect(state().levels).toEqual(levels);
    expect([...state().spaces.keys()]).toEqual(['Z001']);
  });

  test('a delta keeps level and block and ignores unknown codes', () => {
    live.start();
    es(0).emit('spaces', spacesFullEventFixture);
    const before = state().spaces.get('E001')!;
    const next = before.state === 'free' ? 'occupied' : 'free';
    const total = state().spaces.size;
    es(0).emit('spaces', {
      full: false,
      spaces: [
        { code: 'E001', state: next },
        { code: 'NOPE', state: 'free' },
      ],
    });
    expect(state().spaces.get('E001')).toEqual({ ...before, state: next });
    expect(state().spaces.has('NOPE')).toBe(false);
    expect(state().spaces.size).toBe(total);
    expect(state().levels).toEqual(spacesFixture.levels);
  });

  test('a delta before the first full frame changes nothing', () => {
    live.start();
    es(0).emit('spaces', { full: false, spaces: [{ code: 'E001', state: 'free' }] });
    expect(state().spaces.size).toBe(0);
    expect(state().levels).toBeNull();
  });

  test('a malformed frame still counts as fresh and changes nothing', () => {
    live.start();
    es(0).emit('alerts', { open_count: 'many' });
    expect(state().status).toBe('live');
    expect(state().openAlerts).toBeNull();
  });

  test('a reservations frame invalidates the reservation and dashboard queries', () => {
    live.start();
    es(0).open();
    invalidate.mockClear();
    es(0).emit('reservations', { id: 'MP-00000123', status: 'confirmed' });
    expect(invalidatedKeys()).toEqual(expect.arrayContaining([adminKeys.dashboard, adminKeys.reservationsAll]));
  });

  test('every (re)connect invalidates the dashboard and reservation queries', async () => {
    live.start();
    es(0).open();
    expect(invalidatedKeys()).toEqual(expect.arrayContaining([adminKeys.dashboard, adminKeys.reservationsAll]));
    invalidate.mockClear();
    es(0).fail(0);
    await vi.advanceTimersByTimeAsync(1_000);
    es(1).open();
    expect(invalidatedKeys()).toEqual(expect.arrayContaining([adminKeys.dashboard, adminKeys.reservationsAll]));
  });

  test('reconnects with backoff after a network error', async () => {
    live.start();
    es(0).open();
    es(0).emit('heartbeat', { as_of: '2026-11-15T14:47:00Z' });
    es(0).fail(0);
    expect(es(0).closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(fetchDashboard).not.toHaveBeenCalled();

    es(1).fail(0);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(FakeEventSource.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeEventSource.instances).toHaveLength(3);

    // A frame resets the attempt count.
    es(2).emit('heartbeat', { as_of: '2026-11-15T14:47:00Z' });
    es(2).fail(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeEventSource.instances).toHaveLength(4);
  });

  test('an alerts frame invalidates the alert lists and details as well as updating the count', () => {
    live.start();
    es(0).open();
    invalidate.mockClear();
    es(0).emit('alerts', { open_count: 2, latest: null });
    expect(state().openAlerts).toBe(2);
    expect(invalidatedKeys()).toContainEqual(adminKeys.alertsAll);
    // The detail key sits under the prefix, so the invalidation reaches an open detail page.
    expect(adminKeys.alert('a1').slice(0, adminKeys.alertsAll.length)).toEqual([...adminKeys.alertsAll]);
    invalidate.mockClear();
    es(0).emit('alerts', { open_count: 'many' });
    expect(invalidatedKeys()).toEqual([]);
  });

  test('falls back to polling after 45 s without frames and stops polling on the next frame', async () => {
    live.start();
    es(0).open();
    es(0).emit('heartbeat', { as_of: '2026-11-15T14:47:00Z' });
    fetchDashboard.mockResolvedValue(dashboard({ open_alerts: 7 }));

    await vi.advanceTimersByTimeAsync(FRESH_WINDOW_MS - 1);
    expect(state().status).toBe('live');
    expect(fetchDashboard).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(state().status).toBe('stale');
    expect(fetchDashboard).toHaveBeenCalledTimes(1);
    expect(state().openAlerts).toBe(7);

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchDashboard).toHaveBeenCalledTimes(2);

    es(0).emit('heartbeat', { as_of: '2026-11-15T14:48:00Z' });
    expect(state().status).toBe('live');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchDashboard).toHaveBeenCalledTimes(2);
  });

  test('stops for good after a 403 on a closed stream', async () => {
    fetchDashboard.mockRejectedValue(forbidden());
    live.start();
    es(0).fail(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(state().status).toBe('ended');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(fetchDashboard).toHaveBeenCalledTimes(1);
  });

  test('stops for good when a stale poll answers 401', async () => {
    live.start();
    fetchDashboard.mockRejectedValue(new ApiError({ code: 'auth.unauthenticated', message: 'x', status: 401 }));
    await vi.advanceTimersByTimeAsync(FRESH_WINDOW_MS);
    expect(state().status).toBe('ended');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fetchDashboard).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  test('a closed stream with a healthy API retries after the HTTP failure floor', async () => {
    live.start();
    es(0).fail(2);
    await vi.advanceTimersByTimeAsync(HTTP_FAILURE_FLOOR_MS - 1);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(state().status).not.toBe('ended');
  });

  test('stop closes the source and cancels every timer', async () => {
    live.start();
    es(0).fail(0);
    live.stop();
    await vi.advanceTimersByTimeAsync(FRESH_WINDOW_MS * 3);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(fetchDashboard).not.toHaveBeenCalled();
  });
});
