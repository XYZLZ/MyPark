import type { Reservation, SavedQrPayload, SavedQrRecord } from '@mypark/contracts';
import {
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationLaterConfirmedFixture,
  reservationQrFixture,
  savedQrPayloadFixture,
  userFixture,
} from '@mypark/contracts/fixtures';
import * as SecureStore from 'expo-secure-store';

import { useAuthStore } from '@/store/auth';

import { clock } from './clock';
import { SAVED_QR_KEY, savedQr } from './savedQr';
import { REFRESH_TOKEN_KEY, tokenStorage } from './tokenStorage';

jest.mock('expo-secure-store', () => {
  const memory = new Map<string, string>();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked-this-device',
    memory,
    getItemAsync: jest.fn(async (key: string) => memory.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => void memory.set(key, value)),
    deleteItemAsync: jest.fn(async (key: string) => void memory.delete(key)),
  };
});

const memory = (SecureStore as unknown as { memory: Map<string, string> }).memory;
const USER = userFixture.id;
const TOKEN = reservationQrFixture.token;
const record: SavedQrRecord = savedQrPayloadFixture.records[0];
const UNTIL = Date.parse(record.entry_valid_until);
const FIXED_NOW = Date.parse('2026-11-30T14:05:00Z');
const DAY = 24 * 3_600_000;

const later: SavedQrRecord = {
  ...record,
  reservation_id: reservationLaterConfirmedFixture.id,
  entry_valid_from: reservationLaterConfirmedFixture.hold_window.starts_at,
  entry_valid_until: reservationLaterConfirmedFixture.hold_window.ends_at,
  arrival_at: reservationLaterConfirmedFixture.arrival_at,
  saved_at: '2026-11-30T14:00:00Z',
};
const inside: SavedQrRecord = { ...record, status: 'checked_in' };

const seed = (value: unknown) => memory.set(SAVED_QR_KEY, typeof value === 'string' ? value : JSON.stringify(value));
const stored = () => JSON.parse(memory.get(SAVED_QR_KEY) ?? 'null') as SavedQrPayload | null;

let warn: jest.SpyInstance;
beforeEach(async () => {
  await savedQr.clear();
  memory.clear();
  jest.clearAllMocks();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(clock, 'now').mockReturnValue(FIXED_NOW);
});
afterEach(() => {
  warn.mockRestore();
  jest.restoreAllMocks();
});

test('write and remove prune against the injected clock, not the wall clock', async () => {
  const farFuture = Date.parse('2032-01-01T00:00:00Z');
  // Live under FIXED_NOW and on any wall clock before mid-2031, expired under the injected 2032 clock: only a wired call site prunes it.
  const early = { ...later, entry_valid_until: '2031-06-01T00:00:00Z' };
  await savedQr.write(USER, early);
  expect(stored()?.records).toHaveLength(1);
  jest.spyOn(clock, 'now').mockReturnValue(farFuture);
  await savedQr.write(USER, { ...record, entry_valid_until: '2032-01-01T10:00:00Z' });
  expect(stored()?.records.map((r) => r.reservation_id)).toEqual([record.reservation_id]);
  jest.spyOn(clock, 'now').mockReturnValue(farFuture + 2 * DAY);
  await savedQr.remove('00000000-0000-0000-0000-000000000000');
  expect(stored()).toBeNull();
});

test('write then read returns the record', async () => {
  await savedQr.write(USER, record);
  await expect(savedQr.read(USER, FIXED_NOW)).resolves.toEqual([record]);
  expect(stored()).toEqual(savedQrPayloadFixture);
  expect(SecureStore.setItemAsync).toHaveBeenCalledWith(SAVED_QR_KEY, expect.any(String), {
    keychainAccessible: 'unlocked-this-device',
  });
});

test.each<[string, unknown]>([
  ['not json', 'not json'],
  ['v 2', { ...savedQrPayloadFixture, v: 2 }],
  ['an 85-character token', { ...savedQrPayloadFixture, records: [{ ...record, token: TOKEN.slice(1) }] }],
  ['another user_id', { ...savedQrPayloadFixture, user_id: 'other' }],
  ['three records', { ...savedQrPayloadFixture, records: [record, later, inside] }],
  ['an extra field', { ...savedQrPayloadFixture, records: [{ ...record, extra: 1 }] }],
])('read deletes a corrupt, foreign or wrong-version payload: %s', async (_name, value) => {
  seed(value);
  await expect(savedQr.read(USER, FIXED_NOW)).resolves.toEqual([]);
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(SAVED_QR_KEY, expect.anything());
  expect(memory.has(SAVED_QR_KEY)).toBe(false);
});

test('a foreign payload is never merged into a write', async () => {
  seed({ ...savedQrPayloadFixture, user_id: 'other', records: [later] });
  await savedQr.write(USER, record);
  expect(stored()).toEqual(savedQrPayloadFixture);
});

test.each(['confirmed', 'checked_in'] as const)('read drops a %s record 24 h after its window', async (status) => {
  const saved: SavedQrRecord = { ...record, status };
  seed({ ...savedQrPayloadFixture, records: [saved] });
  await expect(savedQr.read(USER, UNTIL + DAY)).resolves.toEqual([saved]);
  await expect(savedQr.read(USER, UNTIL + DAY + 1)).resolves.toEqual([]);
  expect(memory.has(SAVED_QR_KEY)).toBe(false);
});

test('read prunes only the expired record and writes the rest back', async () => {
  seed({ ...savedQrPayloadFixture, records: [inside, later] });
  await expect(savedQr.read(USER, UNTIL + DAY + 1)).resolves.toEqual([later]);
  expect(stored()?.records).toEqual([later]);
});

describe('another user signed in (an old session finishing late)', () => {
  const B = 'user-b';
  const payloadB = { ...savedQrPayloadFixture, user_id: B, records: [later] };
  beforeEach(() => {
    seed(payloadB);
    useAuthStore.getState().setSession({ accessToken: 'a', user: { ...userFixture, id: B }, legalPending: false });
  });
  afterEach(() => useAuthStore.setState(useAuthStore.getInitialState(), true));

  test("sync, write and read for user A leave B's payload alone", async () => {
    await savedQr.sync(USER, []);
    await savedQr.write(USER, record);
    await expect(savedQr.read(USER, FIXED_NOW)).resolves.toEqual([]);
    expect(stored()).toEqual(payloadB);
    await expect(savedQr.read(B, FIXED_NOW)).resolves.toEqual([later]);
  });
});

test('a write for a reservation that sync saw leave the active list is skipped', async () => {
  await savedQr.sync(USER, [reservationConfirmedFixture]);
  await savedQr.sync(USER, []);
  await savedQr.write(USER, record);
  expect(memory.has(SAVED_QR_KEY)).toBe(false);

  await savedQr.sync(USER, [{ ...reservationLaterConfirmedFixture, status: 'cancelled' }]);
  await savedQr.write(USER, later);
  expect(memory.has(SAVED_QR_KEY)).toBe(false);
});

test('write reports whether it saved', async () => {
  await expect(savedQr.write(USER, record)).resolves.toBe(true);
  await savedQr.sync(USER, []);
  await expect(savedQr.write(USER, record)).resolves.toBe(false);
  jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('keystore locked'));
  await expect(savedQr.write(USER, later)).resolves.toBe(false);
});

test('an id missing from one list and active again can be saved; a terminal id stays blocked', async () => {
  await savedQr.sync(USER, [reservationConfirmedFixture]);
  await savedQr.sync(USER, []);
  await savedQr.sync(USER, [{ ...reservationConfirmedFixture }]);
  await expect(savedQr.write(USER, record)).resolves.toBe(true);

  const cancelled: Reservation = { ...reservationLaterConfirmedFixture, status: 'cancelled' };
  await savedQr.sync(USER, [cancelled, reservationConfirmedFixture]);
  await expect(savedQr.write(USER, later)).resolves.toBe(false);
  expect(stored()?.records.map((r) => r.reservation_id)).toEqual([record.reservation_id]);
});

test('read returns the checked_in record first', async () => {
  seed({ ...savedQrPayloadFixture, records: [later, inside] });
  await expect(savedQr.read(USER, FIXED_NOW)).resolves.toEqual([inside, later]);
});

test('write keeps the checked_in record and the newest other, at most two', async () => {
  await savedQr.write(USER, inside);
  await savedQr.write(USER, later);
  const third: SavedQrRecord = { ...later, reservation_id: 'res-3', saved_at: '2026-11-30T15:00:00Z' };
  await savedQr.write(USER, third);
  expect(stored()?.records).toEqual([inside, third]);
  // Upsert by reservation_id: a new token for the same reservation replaces the old record.
  await savedQr.write(USER, { ...inside, saved_at: '2026-12-01T16:00:00Z' });
  expect(stored()?.records.map((r) => r.reservation_id)).toEqual([inside.reservation_id, third.reservation_id]);
});

test('two concurrent writes keep both records', async () => {
  await Promise.all([savedQr.write(USER, inside), savedQr.write(USER, later)]);
  expect(stored()?.records).toHaveLength(2);
});

test('sync deletes terminal and absent reservations and updates the plate', async () => {
  seed({ ...savedQrPayloadFixture, records: [record, later] });
  const moved: Reservation = {
    ...reservationCheckedInFixture,
    vehicle: { ...reservationCheckedInFixture.vehicle, plate_display: 'B999999' },
  };
  await savedQr.sync(USER, [moved]);
  expect(stored()?.records).toEqual([{ ...record, status: 'checked_in', plate_display: 'B999999' }]);

  await savedQr.sync(USER, [{ ...reservationConfirmedFixture, status: 'completed', completed_at: '2026-12-01T17:00:00Z' }]);
  expect(memory.has(SAVED_QR_KEY)).toBe(false);
});

test('remove deletes one record and clear deletes everything', async () => {
  seed({ ...savedQrPayloadFixture, records: [record, later] });
  await savedQr.remove(record.reservation_id);
  expect(stored()?.records).toEqual([later]);
  await savedQr.clear();
  expect(memory.has(SAVED_QR_KEY)).toBe(false);
});

test('remove with a user id also blocks a later write of that reservation (an in-flight save)', async () => {
  await savedQr.write(USER, record);
  await savedQr.remove(record.reservation_id, USER);
  expect(await savedQr.write(USER, record)).toBe(false);
  expect(stored()).toBeNull();
});

test('a clear whose delete fails leaves a tombstone that the next read deletes', async () => {
  seed(savedQrPayloadFixture);
  jest.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(new Error('keystore locked'));
  await savedQr.clear();
  expect(memory.get(SAVED_QR_KEY)).toBe('');
  await expect(savedQr.read(USER, FIXED_NOW)).resolves.toEqual([]);
  expect(memory.has(SAVED_QR_KEY)).toBe(false);
});

test('a write failure keeps working and never logs the token', async () => {
  jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error(`cannot store ${TOKEN}`));
  await expect(savedQr.write(USER, record)).resolves.toBe(false);
  jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error(TOKEN));
  await expect(savedQr.read(USER, FIXED_NOW)).resolves.toEqual([]);
  expect(warn.mock.calls).toEqual([['saved_qr.write_failed'], ['saved_qr.read_failed']]);
  // The queue keeps going after a failure.
  await savedQr.write(USER, record);
  await expect(savedQr.read(USER, FIXED_NOW)).resolves.toEqual([record]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN);
});

test('two records stay under 2048 bytes', () => {
  const payload: SavedQrPayload = { v: 1, user_id: USER, records: [inside, { ...later, plate_display: 'ABC-1234567' }] };
  expect(new TextEncoder().encode(JSON.stringify(payload)).length).toBeLessThan(2048);
});

describe('readForColdStart (session not known yet, ruling C12)', () => {
  afterEach(() => useAuthStore.setState(useAuthStore.getInitialState(), true));
  /** A cold start that could not reach the server: the stored refresh token says whose session it is. */
  const restoreFailed = async (owner: string = USER) => {
    await tokenStorage.set('refresh-0', owner);
    useAuthStore.getState().setStatus('restoreFailed');
  };

  test("a failed restore reads the token owner's payload, checked_in first", async () => {
    await restoreFailed('last-user');
    seed({ ...savedQrPayloadFixture, user_id: 'last-user', records: [later, inside] });
    await expect(savedQr.readForColdStart(FIXED_NOW)).resolves.toEqual([inside, later]);
  });

  test.each<[string, unknown]>([
    ['not json', 'not json'],
    ['v 2', { ...savedQrPayloadFixture, v: 2 }],
    ['three records', { ...savedQrPayloadFixture, records: [record, later, inside] }],
  ])('it deletes a corrupt payload through the same validation: %s', async (_name, value) => {
    await restoreFailed();
    seed(value);
    await expect(savedQr.readForColdStart(FIXED_NOW)).resolves.toEqual([]);
    expect(memory.has(SAVED_QR_KEY)).toBe(false);
  });

  test('it prunes an expired record', async () => {
    await restoreFailed();
    seed(savedQrPayloadFixture);
    await expect(savedQr.readForColdStart(UNTIL + DAY + 1)).resolves.toEqual([]);
    expect(memory.has(SAVED_QR_KEY)).toBe(false);
  });

  test("another user's payload is deleted and not returned when the stored token is B's (R1)", async () => {
    await restoreFailed('user-b');
    seed(savedQrPayloadFixture);
    await expect(savedQr.readForColdStart(FIXED_NOW)).resolves.toEqual([]);
    expect(memory.has(SAVED_QR_KEY)).toBe(false);
  });

  test.each<[string, string | null]>([
    ['an old-format token', 'refresh-0'],
    ['no token', null],
  ])('with %s the owner is unknown: nothing is returned and the payload is kept', async (_name, raw) => {
    if (raw !== null) memory.set(REFRESH_TOKEN_KEY, raw);
    useAuthStore.getState().setStatus('restoreFailed');
    seed(savedQrPayloadFixture);
    await expect(savedQr.readForColdStart(FIXED_NOW)).resolves.toEqual([]);
    expect(memory.has(SAVED_QR_KEY)).toBe(true);
  });

  test('signed in, it reads only the signed-in user', async () => {
    seed(savedQrPayloadFixture);
    useAuthStore.getState().setSession({ accessToken: 'a', user: { ...userFixture, id: 'user-b' }, legalPending: false });
    await expect(savedQr.readForColdStart(FIXED_NOW)).resolves.toEqual([]);
  });

  test.each(['signedOut', 'restoring'] as const)('with the status %s it shows nothing', async (status) => {
    seed(savedQrPayloadFixture);
    useAuthStore.getState().setStatus(status);
    await expect(savedQr.readForColdStart(FIXED_NOW)).resolves.toEqual([]);
  });
});
