import { savedQrPayloadSchema, type Reservation, type SavedQrPayload, type SavedQrRecord } from '@mypark/contracts';
import * as SecureStore from 'expo-secure-store';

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

function isLive(record: SavedQrRecord, now: number): boolean {
  if (record.status === 'checked_in') return true;
  // A record that is not confirmed has no QR, and an unreadable window counts as expired.
  return record.status === 'confirmed' && Date.parse(record.entry_valid_until) + EXPIRY_GRACE_MS >= now;
}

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
    await deleteStored();
    return null;
  }
  const { records } = result.data;
  const live = records.filter((r) => isLive(r, now));
  if (live.length !== records.length) await store(result.data.user_id, live);
  return { userId: result.data.user_id, records: live };
}

/** The current user's records, or an empty list when the stored value is absent, invalid or another user's. */
async function recordsOf(userId: string): Promise<SavedQrRecord[]> {
  return (await loadValid(userId, Date.now()))?.records ?? [];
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

  write(userId: string, record: SavedQrRecord): Promise<void> {
    return guarded('write', undefined, async () => {
      const others = (await recordsOf(userId)).filter((r) => r.reservation_id !== record.reservation_id);
      await store(userId, keepTwo([record, ...others]));
    });
  },

  /** After a successful active list: refresh status and plate, delete what is gone, terminal or without a QR. */
  sync(userId: string, active: Reservation[]): Promise<void> {
    return guarded('sync', undefined, async () => {
      const records = await recordsOf(userId);
      if (records.length === 0) return;
      const byId = new Map(active.map((r) => [r.id, r]));
      const next = records.flatMap((record) => {
        const current = byId.get(record.reservation_id);
        if (!current || !hasQr(current.status)) return [];
        return [{ ...record, status: current.status, plate_display: current.vehicle.plate_display }];
      });
      if (JSON.stringify(next) !== JSON.stringify(records)) await store(userId, next);
    });
  },

  remove(reservationId: string): Promise<void> {
    return guarded('remove', undefined, async () => {
      const loaded = await loadValid(null, Date.now());
      if (!loaded) return;
      const next = loaded.records.filter((r) => r.reservation_id !== reservationId);
      if (next.length !== loaded.records.length) await store(loaded.userId, next);
    });
  },

  clear(): Promise<void> {
    return guarded('clear', undefined, deleteStored);
  },
};

export type SavedQrStore = typeof savedQr;
