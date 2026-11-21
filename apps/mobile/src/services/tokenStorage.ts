import * as SecureStore from 'expo-secure-store';

export const REFRESH_TOKEN_KEY = 'mypark.refresh_token';

/** iOS: keep the token out of backups and off other devices. Same options on every call so the item stays addressable. */
const STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export type TokenStorage = {
  get(): Promise<string | null>;
  /** With `owner`, the user id is written in the same item, so the token and its owner are stored and removed together. */
  set(token: string, owner?: string): Promise<void>;
  remove(): Promise<void>;
};

type Stored = { token: string; owner: string | null };

/**
 * The item is `{"v":1,"token","owner"}` once written by this version. Anything else (a raw token from an older version,
 * the empty tombstone) is the token itself with no known owner, so an older install still signs in.
 */
function decode(raw: string): Stored {
  if (raw.startsWith('{')) {
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value === 'object' && value !== null && 'token' in value && typeof value.token === 'string') {
        const owner = 'owner' in value && typeof value.owner === 'string' ? value.owner : null;
        return { token: value.token, owner };
      }
    } catch {
      // Not ours: read as a raw token below.
    }
  }
  return { token: raw, owner: null };
}

/** The refresh token lives only here (Keychain / Keystore). Callers decide how to handle rejections (spec §6.4). */
export const tokenStorage: TokenStorage = {
  get: async () => {
    const raw = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY, STORE_OPTIONS);
    return raw === null ? null : decode(raw).token;
  },
  set: (token, owner) =>
    SecureStore.setItemAsync(REFRESH_TOKEN_KEY, owner === undefined ? token : JSON.stringify({ v: 1, token, owner }), STORE_OPTIONS),
  remove: () => SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY, STORE_OPTIONS),
};

/**
 * Whose session the stored refresh token is (R1), for the saved QR before the session is known. Null when there is no token,
 * the tombstone, an older format without an owner, or a failed read. Never throws.
 */
export async function readTokenOwner(): Promise<string | null> {
  try {
    const raw = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY, STORE_OPTIONS);
    return raw === null ? null : decode(raw).owner;
  } catch {
    return null;
  }
}
