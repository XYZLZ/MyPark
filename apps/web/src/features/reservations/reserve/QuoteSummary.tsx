import type { Quote } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { Skeleton } from '@/components/ui/Skeleton';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatClockAt } from '@/lib/format/time';

/** Fee, entry window and payment time for the quote on screen. Always mounted so a change is announced. */
export function QuoteSummary({ quote, pending, adjusted }: { quote: Quote | null; pending: boolean; adjusted: boolean }) {
  const t = useTranslations('reserve.quote');
  const money = useTranslations('money');
  const locale = useLocale() as Locale;

  return (
    // The live region is always mounted so a change is announced; only its content has a background.
    <div role="status">
      {quote ? (
        <div className="flex flex-col gap-1.5 rounded-panel bg-brand-sky p-4 text-ink">
          <p className="text-lg font-bold">
            {t('fee', { amount: formatMoney(quote.fee_cents, locale, (amount) => money('dop', { amount })) })}
          </p>
          <p>
            {t('window', {
              from: formatClock(quote.hold_window.starts_at, locale),
              to: formatClock(quote.hold_window.ends_at, locale),
            })}
          </p>
          <p>{t('timeout', { minutes: quote.payment_timeout_min })}</p>
          <p className="text-sm text-ink-muted">
            {t('refund', {
              arrival: formatClockAt(quote.arrival_at, locale),
              end: formatClockAt(quote.hold_window.ends_at, locale),
            })}
          </p>
          {adjusted ? <p className="text-sm text-ink-muted">{t('adjusted', { time: formatClockAt(quote.arrival_at, locale) })}</p> : null}
        </div>
      ) : pending ? (
        <div className="flex flex-col gap-1.5 rounded-panel bg-brand-sky p-4">
          <span className="sr-only">{t('loading')}</span>
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-5 w-64" />
        </div>
      ) : null}
    </div>
  );
}
