import type { ReactNode } from 'react';
import type { Reservation } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/routing';
import { formatDate } from '@/lib/format/time';

/** The refund state in one line, or nothing when there is no refund to talk about. */
export function RefundLine({
  reservation,
  empty = null,
}: {
  reservation: Pick<Reservation, 'refund' | 'refund_reason'>;
  /** Shown when there is no refund to report (a table cell passes a dash). */
  empty?: ReactNode;
}) {
  const t = useTranslations('reservations.refund');
  const locale = useLocale() as Locale;
  const { refund, refund_reason: reason } = reservation;

  if (refund) {
    const text =
      refund.status === 'succeeded'
        ? t('succeeded', { date: refund.succeeded_at ? formatDate(refund.succeeded_at, locale) : '' }).trim()
        : t(refund.status);
    const tone = refund.status === 'failed' ? 'text-status-full' : 'text-ink-muted';
    return <p className={`text-sm ${tone}`}>{text}</p>;
  }
  if (reason === 'none_after_arrival') return <p className="text-sm text-ink-muted">{t('none_after_arrival')}</p>;
  if (reason === 'admin_override') return <p className="text-sm text-ink-muted">{t('none_admin_override')}</p>;
  return empty;
}
