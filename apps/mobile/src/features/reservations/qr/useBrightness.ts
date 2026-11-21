import { useFocusEffect } from 'expo-router';
import * as Brightness from 'expo-brightness';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';

/**
 * One raise for all the QR blocks on screen: the first holder reads the previous value and sets 1, the last one puts it
 * back. A second block must not read the raised value as "previous". Steps run one after another in call order.
 */
let holders = 0;
let previous: { value: number; usingSystem: boolean } | null = null;
let queue: Promise<void> = Promise.resolve();

const enqueue = (step: () => Promise<void>) => {
  queue = queue.then(step);
};

async function raise(): Promise<void> {
  try {
    // Android: when no window override was set, the system value is in force and goes back by dropping the override.
    const usingSystem = Platform.OS === 'android' ? await Brightness.isUsingSystemBrightnessAsync() : false;
    previous = { value: await Brightness.getBrightnessAsync(), usingSystem };
    await Brightness.setBrightnessAsync(1);
  } catch {
    // The QR still shows; only the boost is lost. Whatever was read is still put back.
  }
}

async function restore(): Promise<void> {
  const saved = previous;
  previous = null;
  if (!saved) return;
  try {
    if (saved.usingSystem) await Brightness.restoreSystemBrightnessAsync();
    else await Brightness.setBrightnessAsync(saved.value);
  } catch {
    // Nothing more to do: the next raise reads the value again.
  }
}

/**
 * Screen brightness to the maximum while `active` (a full QR is on screen), the screen is focused and the app is in the
 * foreground (M3C-29). It restores the previous value on blur, on background and on unmount, and it only uses the app
 * window's brightness: `setBrightnessAsync` needs no permission, and the system setting is never written.
 */
export function useBrightness(active: boolean): void {
  // Not focused until the focus effect says so: a mounted tab that is not on screen must not raise the brightness.
  const [focused, setFocused] = useState(false);
  const [foreground, setForeground] = useState(() => AppState.currentState !== 'background' && AppState.currentState !== 'inactive');

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    return () => subscription.remove();
  }, []);

  const on = active && focused && foreground;
  useEffect(() => {
    if (!on) return;
    holders += 1;
    if (holders === 1) enqueue(raise);
    return () => {
      holders -= 1;
      if (holders === 0) enqueue(restore);
    };
  }, [on]);
}
