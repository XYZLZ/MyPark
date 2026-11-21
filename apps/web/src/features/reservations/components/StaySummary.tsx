import type { ReactNode } from 'react';
import type { ReservationStay } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { formatClock } from '@/lib/format/time';

/** FR-RES-12: when the car came in and out and what was paid at the pay station. Nothing until it left. */
export function StaySummary({ stay, empty = null }: { stay: ReservationStay; empty?: ReactNode }) {
  const t = useTranslations('reservations.stay');
  const money = useTranslations('money');
  const locale = useLocale() as Locale;
  if (!stay.exited_at) return empty;
  return (
    <p className="text-sm text-ink-muted">
      {t('summary', {
        entered: formatClock(stay.entered_at, locale),
        exited: formatClock(stay.exited_at, locale),
        amount: formatMoney(stay.parking_paid_cents, locale, (amount) => money('dop', { amount })),
      })}
    </p>
  );
}
