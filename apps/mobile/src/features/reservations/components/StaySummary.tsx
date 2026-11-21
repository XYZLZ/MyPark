import type { ReservationStay } from '@mypark/contracts';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { AppText } from '@/components/ui/AppText';
import { formatMoney } from '@/lib/format/money';
import { formatClock } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';

/** FR-RES-12: when the car came in and out and what was paid at the pay station. Nothing until it left. */
export function StaySummary({ stay, empty = null }: { stay: ReservationStay; empty?: ReactNode }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  if (!stay.exited_at) return empty;
  return (
    <AppText variant="caption">
      {t('reservations.stay.summary', {
        entered: formatClock(stay.entered_at, language),
        exited: formatClock(stay.exited_at, language),
        amount: formatMoney(stay.parking_paid_cents, language, (amount) => t('money.dop', { amount })),
      })}
    </AppText>
  );
}
