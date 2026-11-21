'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

export const TOAST_MS = 8000;

export type ToastProps = {
  message: string;
  action?: { label: string; onPress: () => void };
  onDismiss: () => void;
};

/**
 * Presentational toast: a polite status message that hides after 8 s. Hover or focus anywhere inside
 * pauses the timer (WCAG 2.2.1); leaving restarts the full 8 s.
 */
export function Toast({ message, action, onDismiss }: ToastProps) {
  const t = useTranslations('toast');
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(onDismiss, TOAST_MS);
    return () => clearTimeout(timer);
  }, [paused, message, onDismiss]);

  return (
    <div
      role="status"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-md items-center gap-2 rounded-control bg-brand-navy-deep py-1 pr-1 pl-4 text-white shadow-lg"
    >
      <p className="flex-1 py-2 text-sm">{message}</p>
      {action ? (
        <button
          type="button"
          onClick={action.onPress}
          className="min-h-11 rounded-control px-3 text-sm font-bold underline outline-none focus-visible:outline-3 focus-visible:outline-white"
        >
          {action.label}
        </button>
      ) : null}
      <button
        type="button"
        aria-label={t('dismiss')}
        onClick={onDismiss}
        className="grid size-11 shrink-0 place-items-center rounded-control outline-none focus-visible:outline-3 focus-visible:outline-white"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>
  );
}
