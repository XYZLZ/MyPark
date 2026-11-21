import { act, screen, waitFor } from '@testing-library/react-native';
import * as Brightness from 'expo-brightness';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import { renderScreen } from '@/testing/render';

import { useBrightness } from './useBrightness';

const mockFocus: { effect: (() => void | (() => void)) | null; focusOnMount: boolean } = { effect: null, focusOnMount: true };
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    // Runs on mount like the real hook does for a focused screen; a screen that never gains focus never runs it.
    useFocusEffect: (effect: () => void | (() => void)) => {
      mockFocus.effect = effect;
      useEffect(() => (mockFocus.focusOnMount ? effect() : undefined), [effect]);
    },
  };
});
jest.mock('expo-brightness', () => ({
  getBrightnessAsync: jest.fn(),
  setBrightnessAsync: jest.fn(),
  isUsingSystemBrightnessAsync: jest.fn(),
  restoreSystemBrightnessAsync: jest.fn(),
}));

const setBrightness = jest.mocked(Brightness.setBrightnessAsync);
let appStateListener: ((state: AppStateStatus) => void) | undefined;

function Holder({ active }: { active: boolean }) {
  useBrightness(active);
  return null;
}
const show = (...actives: boolean[]) =>
  renderScreen(
    <>
      {actives.map((active, index) => (
        <Holder key={index} active={active} />
      ))}
    </>,
  );
const blur = () =>
  act(async () => {
    const cleanup = mockFocus.effect?.();
    if (typeof cleanup === 'function') cleanup();
  });
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

beforeEach(() => {
  jest.clearAllMocks();
  mockFocus.focusOnMount = true;
  jest.mocked(Brightness.getBrightnessAsync).mockResolvedValue(0.4);
  setBrightness.mockResolvedValue(undefined);
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListener = listener as (state: AppStateStatus) => void;
    return { remove: () => (appStateListener = undefined) } as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => jest.restoreAllMocks());

test('rises to 1 while active and leaves the screen alone while not', async () => {
  await show(false);
  await settle();
  expect(Brightness.getBrightnessAsync).not.toHaveBeenCalled();
  expect(setBrightness).not.toHaveBeenCalled();
  await screen.unmount();
  await show(true);
  await waitFor(() => expect(setBrightness).toHaveBeenCalledWith(1));
});

test('does not raise on a screen that never gained focus', async () => {
  mockFocus.focusOnMount = false;
  await show(true);
  await settle();
  expect(setBrightness).not.toHaveBeenCalled();
});

test('is restored on blur and raised again on focus', async () => {
  await show(true);
  await waitFor(() => expect(setBrightness).toHaveBeenLastCalledWith(1));
  await blur();
  await waitFor(() => expect(setBrightness).toHaveBeenLastCalledWith(0.4));
  const focus = mockFocus.effect;
  await act(async () => void focus?.());
  await waitFor(() => expect(setBrightness).toHaveBeenLastCalledWith(1));
});

test('is restored in the background and on unmount', async () => {
  await show(true);
  await waitFor(() => expect(setBrightness).toHaveBeenLastCalledWith(1));
  await act(async () => appStateListener?.('background'));
  await waitFor(() => expect(setBrightness).toHaveBeenLastCalledWith(0.4));
  await act(async () => appStateListener?.('active'));
  await waitFor(() => expect(setBrightness).toHaveBeenLastCalledWith(1));
  await screen.unmount();
  await waitFor(() => expect(setBrightness).toHaveBeenLastCalledWith(0.4));
});

test('two holders raise once and the first read is the one restored', async () => {
  await show(true, true);
  await waitFor(() => expect(setBrightness).toHaveBeenCalledWith(1));
  await settle();
  expect(Brightness.getBrightnessAsync).toHaveBeenCalledTimes(1);
  await screen.unmount();
  await waitFor(() => expect(setBrightness).toHaveBeenLastCalledWith(0.4));
});

test('on Android with no window override, the system value comes back by dropping the override', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.mocked(Brightness.isUsingSystemBrightnessAsync).mockResolvedValue(true);
  await show(true);
  await waitFor(() => expect(setBrightness).toHaveBeenCalledWith(1));
  await screen.unmount();
  await waitFor(() => expect(Brightness.restoreSystemBrightnessAsync).toHaveBeenCalledTimes(1));
  expect(setBrightness).toHaveBeenCalledTimes(1);
});

test('a failing brightness API does not throw, and what was read is put back', async () => {
  setBrightness.mockRejectedValueOnce(new Error('no window'));
  await show(true);
  await settle();
  await screen.unmount();
  await waitFor(() => expect(setBrightness).toHaveBeenLastCalledWith(0.4));
});
