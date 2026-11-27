'use client';

import { ApiError } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { retryAfterSeconds } from '@/lib/forms/apply-api-error';
import { translateError, type Translator } from '@/lib/i18n/translate-error';

/** The dashboard's panel look, shared by every report section. */
export function ReportPanel({ title, action, className = '', children }: { title: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`min-w-0 rounded-panel bg-surface p-5 shadow-sm ${className}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-brand-navy">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A report failure as text. A 429 shows the wait the server asked for, from the body or the Retry-After header (A24). */
export function reportErrorMessage(tr: Translator, error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  const shown =
    error.status === 429
      ? new ApiError({ code: error.code, message: error.message, details: { retry_after_seconds: retryAfterSeconds(error) } })
      : error;
  return translateError(tr, shown);
}

/** One section's failure, inline (A24). */
export function ReportError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useTranslations('admin.reports');
  const tr: Translator = useTranslations();
  return (
    <div className="flex flex-col items-start gap-3">
      <Banner tone="error">{reportErrorMessage(tr, error, t('error'))}</Banner>
      <Button onClick={onRetry}>{t('retry')}</Button>
    </div>
  );
}
