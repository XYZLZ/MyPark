import type { Reservation } from '@mypark/contracts';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { AppText } from '@/components/ui/AppText';
import { formatDate } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';

/** The refund state in one line, or `empty` when there is no refund to talk about. */
export function RefundLine({
  reservation,
  empty = null,
}: {
  reservation: Pick<Reservation, 'refund' | 'refund_reason'>;
  empty?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { refund, refund_reason: reason } = reservation;

  if (refund) {
    const text =
      refund.status === 'succeeded'
        ? t('reservations.refund.succeeded', { date: refund.succeeded_at ? formatDate(refund.succeeded_at, i18n.language as AppLanguage) : '' }).trim()
        : t(`reservations.refund.${refund.status}`);
    return <AppText variant="caption" className={refund.status === 'failed' ? 'text-status-full' : undefined}>{text}</AppText>;
  }
  if (reason === 'none_after_arrival') return <AppText variant="caption">{t('reservations.refund.none_after_arrival')}</AppText>;
  if (reason === 'admin_override') return <AppText variant="caption">{t('reservations.refund.none_admin_override')}</AppText>;
  return empty;
}
