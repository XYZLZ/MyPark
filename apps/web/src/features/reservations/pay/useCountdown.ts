'use client';

import { secondsLeft } from '@mypark/contracts';
import { useEffect, useState } from 'react';

/** Whole seconds until `dueAt` by the device clock, ticking each second and stopping at 0. */
export function useCountdown(dueAt: string, now: () => number): { seconds: number } {
  const [seconds, setSeconds] = useState(() => secondsLeft(dueAt, now()));

  useEffect(() => {
    const read = () => secondsLeft(dueAt, now());
    if (read() === 0) return;
    const timer = setInterval(() => {
      const next = read();
      setSeconds(next);
      if (next === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [dueAt, now]);

  return { seconds };
}
