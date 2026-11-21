import { savedQrPayloadFixture } from '@mypark/contracts/fixtures';
import { router, Slot } from 'expo-router';
import { act, renderRouter, screen } from 'expo-router/testing-library';

import RootLayout from '@/app/_layout';
import Index from '@/app/index';
import RestoreFailedRoute from '@/app/restore-failed';
import SavedQrRoute from '@/app/saved-qr';
import { SAVED_QR_KEY } from '@/services/savedQr';
import { REFRESH_TOKEN_KEY } from '@/services/tokenStorage';
import { useAuthStore } from '@/store/auth';
import { useSettingsStore } from '@/store/settings';

jest.mock('@/global.css', () => ({}));
jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));
jest.mock('@expo-google-fonts/barlow', () => ({}));
jest.mock('@expo-google-fonts/barlow-semi-condensed', () => ({}));
jest.mock('expo-splash-screen', () => ({ preventAutoHideAsync: jest.fn(async () => true), hideAsync: jest.fn(async () => true) }));
jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }));
jest.mock('expo-brightness', () => ({
  getBrightnessAsync: jest.fn(async () => 0.5),
  setBrightnessAsync: jest.fn(async () => undefined),
  isUsingSystemBrightnessAsync: jest.fn(async () => false),
  restoreSystemBrightnessAsync: jest.fn(async () => undefined),
}));
jest.mock('@/services/runtime', () => {
  const { QueryClient } = jest.requireActual('@tanstack/react-query');
  return {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } }),
    http: { request: jest.fn() },
    // A cold start with no network: the restore cannot reach the server.
    session: { restore: jest.fn(async () => undefined), logout: jest.fn() },
  };
});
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

const Empty = () => null;

afterEach(() => jest.restoreAllMocks());

test('saved-qr is reachable while the auth status is restoreFailed', async () => {
  const { memory } = jest.requireMock<{ memory: Map<string, string> }>('expo-secure-store');
  memory.set(SAVED_QR_KEY, JSON.stringify({ ...savedQrPayloadFixture, user_id: 'last-user' }));
  // The stored session belongs to the payload's user (R1).
  memory.set(REFRESH_TOKEN_KEY, JSON.stringify({ v: 1, token: 'refresh-0', owner: 'last-user' }));
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse(savedQrPayloadFixture.records[0].entry_valid_from) + 60_000);
  useSettingsStore.setState({ hydrated: true, language: 'en' });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAuthStore.getState().setStatus('restoreFailed');

  await renderRouter({
    _layout: RootLayout,
    index: Index,
    'restore-failed': RestoreFailedRoute,
    'saved-qr': SavedQrRoute,
    // The guarded groups exist, empty, so the root stack resolves every screen it declares.
    ...Object.fromEntries(['(auth)', '(gate)', '(tabs)', '(recovery)'].flatMap((group) => [[`${group}/_layout`, Slot], [`${group}/stub`, Empty]])),
  });
  expect(await screen.findByRole('button', { name: 'View my saved QR' })).toBeTruthy();

  await act(async () => router.push('/saved-qr'));
  expect(await screen.findByTestId('qr-drawing')).toBeTruthy();
  expect(screen.getByText('Offline · saved QR')).toBeTruthy();
});
