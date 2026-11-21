import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * A clock that moves only at the given instants (window edges, arrival): one timer per future edge, so a phase changes the
 * moment it should and nothing re-renders in between (M3C-21). It catches up when the edge set changes (a refetch brought a
 * reservation) and when the app returns to the foreground, because a suspended app runs its timers late. `edges` are ISO instants.
 */
export function useEdgeClock(edges: readonly string[], now: () => number = Date.now): number {
  const key = edges.join('|');
  const [state, setState] = useState(() => ({ key, clock: now() }));
  // A new edge set is read against the real time, not the last tick (adjusted during render, not in an effect).
  if (state.key !== key) setState({ key, clock: Math.max(state.clock, now()) });

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const advanceTo = (time: number) => setState((s) => (time > s.clock ? { ...s, clock: time } : s));
    for (const edge of key === '' ? [] : key.split('|')) {
      const at = Date.parse(edge);
      const delay = at - now();
      if (!(delay > 0 && delay <= MAX_TIMER_MS)) continue;
      timers.push(setTimeout(() => advanceTo(Math.max(now(), at)), delay));
    }
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') advanceTo(now());
    });
    return () => {
      timers.forEach(clearTimeout);
      subscription.remove();
    };
  }, [key, now]);

  return state.clock;
}
