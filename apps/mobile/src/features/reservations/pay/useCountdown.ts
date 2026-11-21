import { secondsLeft } from '@mypark/contracts';
import { useEffect, useRef, useState } from 'react';

/** Seconds left, never NaN: a due time that does not parse reads as no time left. */
const left = (dueAt: string, now: number) => {
  const s = secondsLeft(dueAt, now);
  return Number.isFinite(s) ? s : 0;
};

/** Whole seconds until `dueAt` by the device clock, ticking each second and stopping at 0. */
export function useCountdown(dueAt: string, now: () => number): { seconds: number } {
  const [seconds, setSeconds] = useState(() => left(dueAt, now()));
  // Read through a ref, so an inline `now` does not restart the interval on every render.
  const nowRef = useRef(now);
  useEffect(() => {
    nowRef.current = now;
  }, [now]);

  useEffect(() => {
    const read = () => left(dueAt, nowRef.current());
    if (read() === 0) return;
    const timer = setInterval(() => {
      const next = read();
      setSeconds(next);
      if (next === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [dueAt]);

  return { seconds };
}
