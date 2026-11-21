import { savedQrPayloadFixture } from '@mypark/contracts/fixtures';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';

import { session } from '@/services/runtime';
import { SAVED_QR_KEY, savedQr } from '@/services/savedQr';
import { REFRESH_TOKEN_KEY } from '@/services/tokenStorage';
import { useAuthStore } from '@/store/auth';
import { renderScreen } from '@/testing/render';

import { RestoreFailedScreen } from './RestoreFailedScreen';

jest.mock('@/services/runtime', () => ({
  session: { restore: jest.fn(), logout: jest.fn() },
}));
const mockRouter = { push: jest.fn() };
// Focus runs once, on mount, as it does when the screen first shows.
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]) }));
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked-this-device',
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

const restore = jest.mocked(session.restore);
const logout = jest.mocked(session.logout);

beforeEach(() => {
  mockRouter.push.mockClear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore.getState().setStatus('restoreFailed');
  restore.mockReset().mockResolvedValue(undefined);
  logout.mockReset().mockResolvedValue('revoked');
  jest.mocked(SecureStore.getItemAsync).mockReset().mockResolvedValue(null);
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse(savedQrPayloadFixture.records[0].entry_valid_from));
});
afterEach(() => jest.restoreAllMocks());

test('offers Retry and Log out and keeps the token until Log out', async () => {
  await renderScreen(<RestoreFailedScreen />);
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Log out' })).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
  expect(logout).not.toHaveBeenCalled();
  // Log out is disabled while the retry runs; wait for it to settle so its state update lands inside the test.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Log out' }).props.accessibilityState).not.toMatchObject({ disabled: true }));

  await fireEvent.press(screen.getByRole('button', { name: 'Log out' }));
  await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
});

test('a double tap on Retry runs one restore', async () => {
  let finish: () => void = () => undefined;
  restore.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  await renderScreen(<RestoreFailedScreen />);
  const retry = screen.getByRole('button', { name: 'Try again' });
  await fireEvent.press(retry);
  await fireEvent.press(retry);
  expect(restore).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Log out' }).props.accessibilityState).not.toMatchObject({ disabled: true }));
});

const USER = savedQrPayloadFixture.user_id;
const OWNED = (owner: string) => JSON.stringify({ v: 1, token: 'refresh-0', owner });

/** The secure-store items a cold start finds: the refresh token (with or without its owner) and the saved QR payload. */
function stored(token: string | null, payload: object | null) {
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => {
    if (key === REFRESH_TOKEN_KEY) return token;
    if (key === SAVED_QR_KEY) return payload === null ? null : JSON.stringify(payload);
    return null;
  });
}

/** Renders and waits until the saved-QR check has answered and its state has landed. */
async function renderSettled() {
  const read = jest.spyOn(savedQr, 'readForColdStart');
  await renderScreen(<RestoreFailedScreen />, { language: 'es-DO' });
  await waitFor(() => expect(read).toHaveBeenCalled());
  await act(async () => {
    await read.mock.results[0].value;
  });
}

test.each<[string, string | null, object | null]>([
  ['no record', OWNED(USER), null],
  ["A's record and B's token (R1)", OWNED('user-b'), savedQrPayloadFixture],
  ['an old-format token with no owner', 'refresh-0', savedQrPayloadFixture],
])('RestoreFailedScreen does not offer Ver mi QR guardado with %s', async (_name, token, payload) => {
  stored(token, payload);
  await renderSettled();
  expect(screen.queryByRole('button', { name: 'Ver mi QR guardado' })).toBeNull();
});

test('RestoreFailedScreen shows Ver mi QR guardado only with a record of the token owner', async () => {
  stored(OWNED(USER), savedQrPayloadFixture);
  await renderSettled();
  await fireEvent.press(screen.getByRole('button', { name: 'Ver mi QR guardado' }));
  expect(mockRouter.push).toHaveBeenCalledWith('/saved-qr');
});
