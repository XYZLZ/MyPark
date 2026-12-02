'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

const CONFIRM_MS = 3_000;

/**
 * Demo-only (M3C-42, M5 D15): copies the QR token for the one-device console demo. It renders only
 * when `NEXT_PUBLIC_DEV_QR_COPY` was exactly "true" at build time. Only a build made on purpose for
 * the demo shows it; the flag defaults to false in the Dockerfile, compose and env examples.
 */
export function DevCopyButton({ token }: { token: string }) {
  const t = useTranslations('qrDev');
  const [copied, setCopied] = useState(false);
  const enabled = process.env.NEXT_PUBLIC_DEV_QR_COPY === 'true';

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!enabled) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      // The clipboard can be blocked; the demo has no other path, so say nothing rather than log the token.
    }
  }

  return (
    <div className="grid justify-items-center gap-1">
      <button
        type="button"
        onClick={copy}
        className="min-h-11 rounded-full px-4 text-sm font-bold text-status-stale shadow-[inset_0_0_0_1.5px_var(--color-status-stale)]"
      >
        {t('copy')}
      </button>
      <span role="status" className="text-sm text-ink-muted">
        {copied ? t('copied') : ''}
      </span>
    </div>
  );
}
