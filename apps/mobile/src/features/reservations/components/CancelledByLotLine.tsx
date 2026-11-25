import type { Reservation } from '@mypark/contracts';
import { useTranslation } from 'react-i18next';

import { AppText } from '@/components/ui/AppText';

/**
 * Who cancelled, when it was the lot (§10 rule 1): an admin, or a closure. A physically-full system cancel
 * (`facility_unavailable`) and a driver cancel say nothing here and keep the refund line alone.
 */
export function CancelledByLotLine({ reservation }: { reservation: Pick<Reservation, 'cancelled_by' | 'refund_reason'> }) {
  const { t } = useTranslation();
  const { cancelled_by: by, refund_reason: reason } = reservation;
  if (by === 'admin') return <AppText weight="semibold">{t('reservations.cancelledByLot')}</AppText>;
  if (by === 'system' && reason === 'facility_closed') return <AppText weight="semibold">{t('reservations.cancelledLotClosed')}</AppText>;
  return null;
}
