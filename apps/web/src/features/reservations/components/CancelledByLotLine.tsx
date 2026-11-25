import type { Reservation } from '@mypark/contracts';
import { useTranslations } from 'next-intl';

/**
 * Who cancelled, when it was the lot (§10 rule 1): an admin, or a closure. A physically-full system cancel
 * (`facility_unavailable`) and a driver cancel say nothing here and keep the refund line alone.
 */
export function CancelledByLotLine({ reservation }: { reservation: Pick<Reservation, 'cancelled_by' | 'refund_reason'> }) {
  const t = useTranslations('reservations');
  const { cancelled_by: by, refund_reason: reason } = reservation;
  if (by === 'admin') return <p className="text-sm font-semibold text-ink">{t('cancelledByLot')}</p>;
  if (by === 'system' && reason === 'facility_closed') return <p className="text-sm font-semibold text-ink">{t('cancelledLotClosed')}</p>;
  return null;
}
