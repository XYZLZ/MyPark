import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { ReserveNotice } from './ReserveNotice';

/**
 * Replaces step 1 while the no-show block is on (design 5.6): a danger notice with the date and time
 * the block ends, in lot time. A missing date falls back to the catalog message.
 */
export function ReserveBlocked({ blockedUntil }: { blockedUntil: string | null }) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  const date = blockedUntil ? formatDate(blockedUntil, locale) : '';
  const time = blockedUntil ? formatClock(blockedUntil, locale) : '';

  return date ? (
    <ReserveNotice tone="danger" title={t('reservations.blockedUntil', { date, time })}>
      {t('reservations.blockedReason')}
    </ReserveNotice>
  ) : (
    <ReserveNotice tone="danger" title={t('errors.reservation.blocked_no_shows')} />
  );
}
