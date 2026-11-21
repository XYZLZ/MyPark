import * as SecureStore from 'expo-secure-store';

import { readTokenOwner, REFRESH_TOKEN_KEY, tokenStorage } from './tokenStorage';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'THIS_DEVICE_ONLY',
}));

const store = jest.mocked(SecureStore);
const OPTIONS = { keychainAccessible: 'THIS_DEVICE_ONLY' };

beforeEach(() => jest.clearAllMocks());

test('uses mypark.refresh_token for get, set and remove', async () => {
  expect(REFRESH_TOKEN_KEY).toBe('mypark.refresh_token');
  store.getItemAsync.mockResolvedValue('abc');
  await expect(tokenStorage.get()).resolves.toBe('abc');
  await tokenStorage.set('def');
  await tokenStorage.remove();
  expect(store.getItemAsync).toHaveBeenCalledWith('mypark.refresh_token', OPTIONS);
  expect(store.setItemAsync).toHaveBeenCalledWith('mypark.refresh_token', 'def', OPTIONS);
  expect(store.deleteItemAsync).toHaveBeenCalledWith('mypark.refresh_token', OPTIONS);
});

test('a failed write rejects so the caller can handle it', async () => {
  store.setItemAsync.mockRejectedValue(new Error('keystore locked'));
  await expect(tokenStorage.set('x')).rejects.toThrow('keystore locked');
});

describe('the token owner (saved QR gate, R1)', () => {
  test('set with an owner stores both in the one item; get returns the token and readTokenOwner the owner', async () => {
    store.setItemAsync.mockResolvedValue(undefined);
    await tokenStorage.set('def', 'user-a');
    const written = store.setItemAsync.mock.calls[0][1];
    expect(store.setItemAsync).toHaveBeenCalledWith('mypark.refresh_token', written, OPTIONS);
    store.getItemAsync.mockResolvedValue(written);
    await expect(tokenStorage.get()).resolves.toBe('def');
    await expect(readTokenOwner()).resolves.toBe('user-a');
  });

  test.each([
    ['an old-format raw token', 'abc'],
    ['the empty tombstone', ''],
    ['no item', null],
    ['an object without an owner', JSON.stringify({ v: 1, token: 'abc' })],
  ])('%s has no known owner', async (_name, value) => {
    store.getItemAsync.mockResolvedValue(value);
    await expect(readTokenOwner()).resolves.toBeNull();
  });

  test('an old-format raw token still reads as the token, so sign-in keeps working', async () => {
    store.getItemAsync.mockResolvedValue('abc');
    await expect(tokenStorage.get()).resolves.toBe('abc');
  });

  test('a failed read has no known owner and does not throw', async () => {
    store.getItemAsync.mockRejectedValue(new Error('keystore locked'));
    await expect(readTokenOwner()).resolves.toBeNull();
  });
});
