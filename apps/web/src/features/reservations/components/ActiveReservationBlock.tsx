import type { ReactNode } from 'react';
import type { Reservation } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { buttonClass } from '@/components/ui/Button';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatClockAt, formatDate } from '@/lib/format/time';
import { AssignedSpace } from './AssignedSpace';
import { CancelledByLotLine } from './CancelledByLotLine';
import { RefundLine } from './RefundLine';
import { ReservationStatusPill } from './ReservationStatusPill';
import { StaySummary } from './StaySummary';

const ACTIVE = new Set<Reservation['status']>(['pending_payment', 'confirmed', 'checked_in']);

/**
 * One reservation as a card: status, arrival, entry window, vehicle, fee, refund and stay (FR-RES-12).
 * `actions` is a slot for the controls of an active reservation; the detail page leaves it empty.
 */
export function ActiveReservationBlock({
  reservation,
  now,
  actions,
}: {
  reservation: Reservation;
  now: number;
  actions?: ReactNode;
}) {
  const t = useTranslations('reservations');
  const pay = useTranslations('pay');
  const money = useTranslations('money');
  const locale = useLocale() as Locale;
  const { status, vehicle, hold_window: window } = reservation;
  // The window sentence only helps while the driver can still use it.
  const showWindow = (status === 'pending_payment' || status === 'confirmed') && now <= Date.parse(window.ends_at);
  const unpaid = status === 'expired_unpaid';

  return (
    <article className="rounded-panel bg-surface p-5 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-brand-navy">{ACTIVE.has(status) ? t('active') : t('detail')}</h2>
        <ReservationStatusPill status={status} />
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-ink-muted">{t('arrival')}</dt>
        <dd className="text-right font-semibold">{`${formatDate(reservation.arrival_at, locale)}, ${formatClock(reservation.arrival_at, locale)}`}</dd>
        <dt className="text-ink-muted">{t('vehicle')}</dt>
        <dd className="text-right font-semibold">
          {`${vehicle.make} ${vehicle.model} ${vehicle.color} `}
          <span className="font-plate tracking-wider">{vehicle.plate_display}</span>
        </dd>
        <dt className="text-ink-muted">{t('fee')}</dt>
        <dd className="text-right font-semibold">
          {unpaid ? '—' : formatMoney(reservation.fee_cents, locale, (amount) => money('dop', { amount }))}
        </dd>
      </dl>
      {showWindow ? (
        <p className="mt-2 text-sm text-ink-muted">
          {t('window', { from: formatClockAt(window.starts_at, locale), to: formatClockAt(window.ends_at, locale) })}
        </p>
      ) : null}
      {status === 'confirmed' ? (
        <div className="mt-3">
          <AssignedSpace reservation={reservation} />
        </div>
      ) : null}
      <div className="mt-2 flex flex-col gap-1">
        <CancelledByLotLine reservation={reservation} />
        <RefundLine reservation={reservation} />
        {reservation.stay ? <StaySummary stay={reservation.stay} /> : null}
      </div>
      {status === 'pending_payment' || actions ? (
        <div className="mt-4 flex flex-wrap gap-2.5">
          {status === 'pending_payment' ? (
            <Link href={`/reservations/${encodeURIComponent(reservation.id)}/pay`} className={`${buttonClass('primary')} h-10 px-5 text-sm`}>
              {pay('submit')}
            </Link>
          ) : null}
          {actions}
        </div>
      ) : null}
    </article>
  );
}
