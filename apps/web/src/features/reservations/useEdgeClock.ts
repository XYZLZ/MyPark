'use client';

import { useEffect, useState } from 'react';

const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * A clock that moves only at the given instants (window edges, arrival): one timer per future edge,
 * so a phase changes the moment it should without any server polling (M3C-21). It also catches up
 * when the edge set changes (a refetch brought a reservation) and on window focus, because a sleeping
 * tab runs its timers late. `edges` are ISO instants.
 */
export function useEdgeClock(edges: readonly string[], now: () => number = Date.now): number {
  const key = edges.join('|');
  const [state, setState] = useState(() => ({ key, clock: now() }));
  // A new edge set is read against the real time, not the last tick (adjusted during render, not in an effect).
  if (state.key !== key) setState({ key, clock: Math.max(state.clock, now()) });

  useEffect(() => {
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const advanceTo = (time: number) => setState((s) => (time > s.clock ? { ...s, clock: time } : s));
    for (const edge of key === '' ? [] : key.split('|')) {
      const at = Date.parse(edge);
      const delay = at - now();
      if (!(delay > 0 && delay <= MAX_TIMER_MS)) continue;
      timers.push(setTimeout(() => advanceTo(Math.max(now(), at)), delay));
    }
    const catchUp = () => advanceTo(now());
    window.addEventListener('focus', catchUp);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener('focus', catchUp);
    };
  }, [key, now]);

  return state.clock;
}
