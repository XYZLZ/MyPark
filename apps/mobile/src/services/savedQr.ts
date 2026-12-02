import { savedQrPayloadSchema, TERMINAL_STATUSES, type Reservation, type SavedQrPayload, type SavedQrRecord } from '@mypark/contracts';
import * as SecureStore from 'expo-secure-store';

import { useAuthStore } from '@/store/auth';

import { clock } from './clock';
import { readTokenOwner } from './tokenStorage';

/** One fixed key (M3C-16): SecureStore cannot list keys, so per-user keys could not be cleared. The payload carries `user_id`. */
export const SAVED_QR_KEY = 'mypark.saved_qr.v1';

/** Same options on every call so the item stays addressable; kept off backups and other devices. */
const STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** A confirmed record is kept this long after its entry window (the no-show job expires it server-side). */
const EXPIRY_GRACE_MS = 24 * 60 * 60 * 1000;

/** Written over a payload that could not be deleted; it fails to parse, so the next read deletes it. */
const TOMBSTONE = '';

type Op = 'read' | 'write' | 'sync' | 'remove' | 'clear';

/** Only the fixed code: never the error, whose message or zod issues could carry the token. */
function logFailure(op: Op): void {
  console.warn(`saved_qr.${op}_failed`);
}

const hasQr = (status: string) => status === 'confirmed' || status === 'checked_in';

/** Every op reads, changes and writes back one key, so they run one at a time in call order. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(op: () => Promise<T>): Promise<T> {
  const run = queue.then(op, op);
  queue = run.catch(() => undefined);
  return run;
}

async function deleteStored(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(SAVED_QR_KEY, STORE_OPTIONS);
  } catch {
    await SecureStore.setItemAsync(SAVED_QR_KEY, TOMBSTONE, STORE_OPTIONS);
  }
}

async function store(userId: string, records: SavedQrRecord[]): Promise<void> {
  if (records.length === 0) return deleteStored();
  const payload: SavedQrPayload = { v: 1, user_id: userId, records };
  await SecureStore.setItemAsync(SAVED_QR_KEY, JSON.stringify(payload), STORE_OPTIONS);
}

/** `confirmed` and `checked_in` alike expire 24 h after the entry window; an unreadable window counts as expired. */
function isLive(record: SavedQrRecord, now: number): boolean {
  return hasQr(record.status) && Date.parse(record.entry_valid_until) + EXPIRY_GRACE_MS >= now;
}

const signedInUser = (): string | null => {
  const { status, user } = useAuthStore.getState();
  return status === 'signedIn' ? (user?.id ?? null) : null;
};

/** Work for a user who is no longer the signed-in one (an old session finishing late) must not touch the store. */
const isStale = (userId: string) => {
  const current = signedInUser();
  return current !== null && current !== userId;
};

/** Per user: the ids the last active list showed, and `userId:id` pairs seen terminal or leaving it (no write after). */
const seenActive = new Map<string, Set<string>>();
const gone = new Set<string>();
const TERMINAL: readonly string[] = TERMINAL_STATUSES;

/**
 * The one validation path (M3C-16): a stored value that is not JSON, fails the schema (`v`, token, at most two records)
 * or, when `userId` is given, belongs to someone else is deleted and counts as absent. Expired records are pruned and the
 * change written back. Returns the payload's user and its live records.
 */
async function loadValid(userId: string | null, now: number): Promise<{ userId: string; records: SavedQrRecord[] } | null> {
  const raw = await SecureStore.getItemAsync(SAVED_QR_KEY, STORE_OPTIONS);
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const result = savedQrPayloadSchema.safeParse(parsed);
  if (!result.success || (userId !== null && result.data.user_id !== userId)) {
    // Another user's payload is deleted, unless that user is the one signed in now.
    if (!result.success || signedInUser() !== result.data.user_id) await deleteStored();
    return null;
  }
  const { records } = result.data;
  const live = records.filter((r) => isLive(r, now));
  if (live.length !== records.length) await store(result.data.user_id, live);
  return { userId: result.data.user_id, records: live };
}

/** The current user's records, or an empty list when the stored value is absent, invalid or another user's. */
async function recordsOf(userId: string): Promise<SavedQrRecord[]> {
  return (await loadValid(userId, clock.now()))?.records ?? [];
}

const checkedInFirst = (records: SavedQrRecord[]) =>
  [...records].sort((a, b) => Number(b.status === 'checked_in') - Number(a.status === 'checked_in'));

const newestFirst = (records: SavedQrRecord[]) => [...records].sort((a, b) => b.saved_at.localeCompare(a.saved_at));

/** At most two (M3C-40): the newest `checked_in` record and the newest other one. */
function keepTwo(records: SavedQrRecord[]): SavedQrRecord[] {
  const sorted = newestFirst(records);
  const inside = sorted.find((r) => r.status === 'checked_in');
  const other = sorted.find((r) => r.status !== 'checked_in');
  return [inside, other].filter((r): r is SavedQrRecord => r !== undefined);
}

/** Never throws. On any failure the caller sees "nothing saved" and the app keeps working online. */
function guarded<T>(op: Op, fallback: T, body: () => Promise<T>): Promise<T> {
  return serial(async () => {
    try {
      return await body();
    } catch {
      logFailure(op);
      return fallback;
    }
  });
}

/** The saved reservation QRs in `expo-secure-store` for offline use (M3C-1, M3C-16, design §6.2). */
export const savedQr = {
  read(userId: string, now: number): Promise<SavedQrRecord[]> {
    return guarded('read', [], async () => checkedInFirst((await loadValid(userId, now))?.records ?? []));
  },

  /**
   * For the saved-QR path only (ruling C12): before the session is known, after a failed restore, the records of the user
   * who owns the stored refresh token (R1), through the same validation and pruning, so another user's payload is deleted.
   * Signed in, only that user's records; signed out or restoring, nothing, so a QR is never shown once the session is over.
   * An unknown owner (a token from before owners were stored) shows nothing but keeps the payload: the next successful
   * restore rewrites the token with its owner, and the signed-in read then checks the payload against that user.
   */
  readForColdStart(now: number): Promise<SavedQrRecord[]> {
    return guarded('read', [], async () => {
      const { status } = useAuthStore.getState();
      if (status !== 'restoreFailed' && status !== 'signedIn') return [];
      const owner = status === 'signedIn' ? signedInUser() : await readTokenOwner();
      if (owner === null) return [];
      return checkedInFirst((await loadValid(owner, now))?.records ?? []);
    });
  },

  /** Resolves `true` only when the record was stored; a skip or a failure resolves `false`. */
  write(userId: string, record: SavedQrRecord): Promise<boolean> {
    return guarded('write', false, async () => {
      if (isStale(userId) || gone.has(`${userId}:${record.reservation_id}`)) return false;
      const others = (await recordsOf(userId)).filter((r) => r.reservation_id !== record.reservation_id);
      await store(userId, keepTwo([record, ...others]));
      return true;
    });
  },

  /** After a successful active list: refresh status and plate, delete what is gone, terminal or without a QR. */
  sync(userId: string, active: Reservation[]): Promise<void> {
    return guarded('sync', undefined, async () => {
      if (isStale(userId)) return;
      const records = await recordsOf(userId);
      const byId = new Map(active.map((r) => [r.id, r]));
      const known = [...(seenActive.get(userId) ?? []), ...records.map((r) => r.reservation_id)];
      for (const id of known) if (!byId.has(id)) gone.add(`${userId}:${id}`);
      for (const r of active) {
        // Terminal stays blocked; an id back in the list with a QR (it was only missing) may be saved again.
        if (TERMINAL.includes(r.status)) gone.add(`${userId}:${r.id}`);
        else if (hasQr(r.status)) gone.delete(`${userId}:${r.id}`);
      }
      seenActive.set(userId, new Set(byId.keys()));
      if (records.length === 0) return;
      const next = records.flatMap((record) => {
        const current = byId.get(record.reservation_id);
        if (!current || !hasQr(current.status)) return [];
        return [{ ...record, status: current.status, plate_display: current.vehicle.plate_display }];
      });
      if (JSON.stringify(next) !== JSON.stringify(records)) await store(userId, next);
    });
  },

  /** With `userId`, the reservation is also remembered as gone, so a save still in flight cannot put its record back. */
  remove(reservationId: string, userId?: string): Promise<void> {
    return guarded('remove', undefined, async () => {
      if (userId) gone.add(`${userId}:${reservationId}`);
      const loaded = await loadValid(null, clock.now());
      if (!loaded) return;
      const next = loaded.records.filter((r) => r.reservation_id !== reservationId);
      if (next.length !== loaded.records.length) await store(loaded.userId, next);
    });
  },

  /** Sign-out: deletes every record and forgets what this session saw. */
  clear(): Promise<void> {
    seenActive.clear();
    gone.clear();
    return guarded('clear', undefined, deleteStored);
  },
};

export type SavedQrStore = typeof savedQr;
