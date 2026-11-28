import { useCallback, useEffect } from 'react';
import { readStored, useStoredValue, writeStored } from '@/lib/storage/local';
import type { NavKey } from './nav-items';

export const NAV_GROUPS_STORAGE_KEY = 'mypark.admin.navGroups';

type Stored = Partial<Record<NavKey, boolean>>;

const NONE: Stored = {};

/** Keeps the boolean entries only; anything else in the stored value is ignored. */
function parseStored(raw: unknown): Stored | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const out: Stored = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'boolean') out[key as NavKey] = value;
  }
  return out;
}

/**
 * Open state of the collapsible sidebar groups, remembered per browser. A group with no stored
 * value is open only when it holds the current page, and the active group is always opened when
 * it becomes active (on load or on navigation), so the current link is never hidden.
 */
export function useNavGroups(groups: readonly NavKey[], activeGroup: NavKey | null) {
  const [stored] = useStoredValue(NAV_GROUPS_STORAGE_KEY, parseStored, NONE);

  // Reads storage itself: after SSR hydration the hook's first value is the server snapshot, and the
  // real stored value only arrives in a later render. Not keyed on `stored`, so closing the active
  // group by hand sticks until the route changes.
  useEffect(() => {
    if (activeGroup === null || !groups.includes(activeGroup)) return;
    const current = readStored(NAV_GROUPS_STORAGE_KEY, parseStored) ?? NONE;
    if (current[activeGroup] === false) writeStored(NAV_GROUPS_STORAGE_KEY, { ...current, [activeGroup]: true });
  }, [activeGroup, groups]);

  const isOpen = useCallback((key: NavKey) => stored[key] ?? key === activeGroup, [stored, activeGroup]);
  const toggle = useCallback(
    (key: NavKey) => {
      // Latest stored value, so two quick toggles before a re-render do not drop one.
      const current = readStored(NAV_GROUPS_STORAGE_KEY, parseStored) ?? NONE;
      writeStored(NAV_GROUPS_STORAGE_KEY, { ...current, [key]: !(current[key] ?? key === activeGroup) });
    },
    [activeGroup],
  );
  return { isOpen, toggle };
}
