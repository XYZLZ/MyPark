import type { Reservation } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatClockAt, formatDate } from '@/lib/format/time';

/** "Tu reserva": arrival, vehicle, total and the entry window, beside the card form. */
export function ReservationSummary({ reservation, amount }: { reservation: Reservation; amount: string }) {
  const t = useTranslations();
  const locale = useLocale() as Locale;
  return (
    <section className="rounded-panel bg-surface p-5 shadow-sm">
      <h2 className="mb-2 text-lg font-bold text-brand-navy">{t('pay.summary')}</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-ink-muted">{t('reservations.arrival')}</dt>
        <dd className="text-right font-semibold">
          {`${formatDate(reservation.arrival_at, locale)}, ${formatClock(reservation.arrival_at, locale)}`}
        </dd>
        <dt className="text-ink-muted">{t('reservations.vehicle')}</dt>
        <dd className="text-right font-semibold">{reservation.vehicle.plate_display}</dd>
        <dt className="border-t border-hairline pt-2 text-ink-muted">{t('pay.total')}</dt>
        <dd className="border-t border-hairline pt-2 text-right text-xl font-bold">{amount}</dd>
      </dl>
      <p className="mt-2 text-sm text-ink-muted">
        {t('reservations.window', {
          from: formatClockAt(reservation.hold_window.starts_at, locale),
          to: formatClockAt(reservation.hold_window.ends_at, locale),
        })}
      </p>
    </section>
  );
}
