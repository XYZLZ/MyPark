import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/routing';
import { formatDate } from '@/lib/format/time';

/** Replaces step 1 while the no-show block is on (design 5.6). A missing date falls back to the catalog message. */
export function ReserveBlocked({ blockedUntil }: { blockedUntil: string | null }) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const date = blockedUntil ? formatDate(blockedUntil, locale) : '';

  return (
    <section role="alert" className="flex flex-col items-start gap-3 rounded-panel bg-surface p-5.5 shadow-sm">
      <h2 className="text-lg font-bold text-ink">
        {date ? t('reservations.blockedUntil', { date }) : t('errors.reservation.blocked_no_shows')}
      </h2>
      {date ? <p className="text-ink-muted">{t('reservations.blockedReason')}</p> : null}
    </section>
  );
}
