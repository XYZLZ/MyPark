import { useCallback, useMemo, useSyncExternalStore } from 'react';

/**
 * Browser storage that never throws. Private windows, blocked site data and
 * quota errors make `localStorage` fail, so every access is wrapped. A value
 * that could not be written stays in memory for the session.
 */

const memory = new Map<string, string>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function readRaw(key: string): string | null {
  const kept = memory.get(key);
  if (kept !== undefined) return kept;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parseRaw<T>(raw: string | null, parse: (raw: unknown) => T | null): T | null {
  if (raw === null) return null;
  try {
    return parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** The stored JSON value passed through `parse`, or null when it is missing, invalid or storage is unavailable. */
export function readStored<T>(key: string, parse: (raw: unknown) => T | null): T | null {
  return parseRaw(readRaw(key), parse);
}

/** Stores `value` as JSON. A failure is swallowed and the value is kept in memory. */
export function writeStored(key: string, value: unknown): void {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return; // not serializable: nothing to store
  }
  if (text === undefined) return;
  try {
    window.localStorage.setItem(key, text);
    memory.delete(key);
  } catch {
    memory.set(key, text);
  }
  notify();
}

/** @internal Test-only: forgets every in-memory fallback. */
export function clearStoredMemory(): void {
  memory.clear();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener('storage', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onChange);
  };
}

const serverSnapshot = () => null;

/**
 * A stored value as external state. The server snapshot is always `fallback`, so
 * server and hydration markup match. Pass a stable `parse` and `fallback` (module level).
 */
export function useStoredValue<T>(key: string, parse: (raw: unknown) => T | null, fallback: T): [T, (next: T) => void] {
  const raw = useSyncExternalStore(subscribe, () => readRaw(key), serverSnapshot);
  const value = useMemo(() => parseRaw(raw, parse) ?? fallback, [raw, parse, fallback]);
  const set = useCallback((next: T) => writeStored(key, next), [key]);
  return [value, set];
}
