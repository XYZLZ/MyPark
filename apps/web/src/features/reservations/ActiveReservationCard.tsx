'use client';

import { lotQueryKeys, qrPhase, type Reservation, type Tariff } from '@mypark/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { buttonClass } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { Icon, type IconName } from '@/features/lot/components/icons';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatClockAt, formatDate } from '@/lib/format/time';
import { CountdownCard } from './pay/CountdownCard';
import { useCountdown } from './pay/useCountdown';
import { AssignedSpace } from './components/AssignedSpace';
import { ReservationStatusPill } from './components/ReservationStatusPill';
import { reservationKeys } from './keys';
import { useActiveReservations } from './useActiveReservations';
import { useEdgeClock } from './useEdgeClock';

const CTA = `${buttonClass('primary')} w-full`;

/**
 * The signed-in home's reservation card (design 4.1, M3C-26): the first active reservation, or an
 * invitation to reserve. It reuses the active query; a 403 (an admin session) renders nothing (M3C-46).
 */
export function ActiveReservationCard({ lotId, origin }: { lotId?: string; origin?: string | null }) {
  const t = useTranslations('reservations');
  const queryClient = useQueryClient();
  const active = useActiveReservations({ lotId, origin });
  // The phase moves at the window edges by the device clock, not by polling.
  const now = useEdgeClock(active.list.flatMap((r) => [r.hold_window.starts_at, r.hold_window.ends_at]));

  if (active.forbidden) return null;
  if (active.status === 'pending') {
    return (
      <div role="status" aria-label={t('loading')} className="grid gap-3 rounded-panel bg-surface p-5 shadow-sm">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }
  if (active.status === 'error') {
    return (
      <CardShell icon="cal" label={t('loadError')}>
        <button
          type="button"
          className={`${buttonClass('outline')} w-full`}
          onClick={() => void queryClient.invalidateQueries({ queryKey: reservationKeys.active })}
        >
          {t('retry')}
        </button>
      </CardShell>
    );
  }
  const [first, ...rest] = active.list;
  if (!first) return <NoneCard lotId={lotId} />;
  return <ReservationCard reservation={first} later={rest[0]} now={now} />;
}

function CardShell({
  icon,
  label,
  title,
  pill,
  children,
}: {
  icon: IconName;
  label: string;
  title?: ReactNode;
  pill?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section aria-label={label} className="grid gap-2.5 rounded-panel bg-surface p-5 shadow-sm">
      <div className="flex items-center gap-3">
        <span className="grid size-13 shrink-0 place-items-center rounded-full bg-brand-sky text-brand-navy">
          <Icon name={icon} className="size-7" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink-muted">{label}</p>
          {title ? <p className="text-2xl leading-tight font-extrabold text-brand-navy">{title}</p> : null}
        </div>
        {pill ? <div className="ml-auto self-start">{pill}</div> : null}
      </div>
      {children}
    </section>
  );
}

function NoneCard({ lotId }: { lotId?: string }) {
  const t = useTranslations('reservations');
  const tHome = useTranslations('home.card');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
  // The lot block seeds the tariff into the cache; this only reads it.
  const { data: tariff } = useQuery<Tariff>({
    queryKey: lotQueryKeys.tariff(lotId ?? ''),
    queryFn: () => Promise.reject(new Error('the tariff is filled by the lot block')),
    enabled: false,
  });

  return (
    <CardShell icon="cal" label={tHome('noneLabel')} title={t('none.title')}>
      {tariff ? (
        <p className="text-sm text-ink-muted">
          {tHome('noneBody', { fee: formatMoney(tariff.reservation_fee_cents, locale, (amount) => tMoney('dop', { amount })) })}
        </p>
      ) : null}
      <Link href="/reservations/new" className={CTA}>
        {t('none.cta')}
      </Link>
    </CardShell>
  );
}

function ReservationCard({ reservation, later, now }: { reservation: Reservation; later?: Reservation; now: number }) {
  const t = useTranslations('reservations');
  const tHome = useTranslations('home.card');
  const tReserve = useTranslations('reserve');
  const tToast = useTranslations('toast');
  const tPay = useTranslations('pay');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
  const { status, hold_window: window } = reservation;
  const phase = qrPhase({ status, entry_valid_from: window.starts_at, entry_valid_until: window.ends_at }, now);
  const date = tHome('label', { date: formatDate(reservation.arrival_at, locale) });
  const pill = <ReservationStatusPill status={status} />;
  const qrLink = (
    <Link href="/reservations" className={CTA}>
      <Icon name="qr" className="size-5" />
      {tToast('windowOpenAction')}
    </Link>
  );

  if (status === 'pending_payment') {
    return (
      <CardShell icon="ticket" label={date} title={tHome('arrival', { time: formatClock(reservation.arrival_at, locale) })} pill={pill}>
        <PendingPayment reservation={reservation} />
        <Link href={`/reservations/${encodeURIComponent(reservation.id)}/pay`} className={CTA}>
          {tPay('submitAmount', { amount: formatMoney(reservation.fee_cents, locale, (amount) => tMoney('dop', { amount })) })}
        </Link>
      </CardShell>
    );
  }
  if (status === 'checked_in') {
    const since = formatClockAt(reservation.checked_in_at ?? reservation.stay?.entered_at ?? reservation.arrival_at, locale);
    return (
      <CardShell icon="qr" label={date} title={tHome('insideSince', { time: since })} pill={pill}>
        {later ? (
          <p className="text-sm text-ink-muted">
            {t('next', { date: `${formatDate(later.arrival_at, locale)}, ${formatClock(later.arrival_at, locale)}` })}
          </p>
        ) : null}
        {qrLink}
      </CardShell>
    );
  }
  if (phase === 'open') {
    return (
      <CardShell icon="qr" label={tHome('windowOpen')} title={t('windowUntil', { time: formatClockAt(window.ends_at, locale) })} pill={pill}>
        <AssignedSpace reservation={reservation} />
        {qrLink}
      </CardShell>
    );
  }
  return (
    <CardShell icon="ticket" label={date} title={tHome('arrival', { time: formatClock(reservation.arrival_at, locale) })} pill={pill}>
      {phase === 'before' ? (
        <p className="text-sm text-ink-muted">
          {t('window', { from: formatClockAt(window.starts_at, locale), to: formatClockAt(window.ends_at, locale) })}
        </p>
      ) : null}
      {phase === 'before' ? <AssignedSpace reservation={reservation} /> : null}
      <Link href="/reservations" className={CTA}>
        {tReserve('activeLink')}
      </Link>
    </CardShell>
  );
}

/** Its own component so the countdown hook runs only for a pending reservation. */
function PendingPayment({ reservation }: { reservation: Reservation }) {
  const { seconds } = useCountdown(reservation.payment_due_at, Date.now);
  return <CountdownCard seconds={seconds} dueAt={reservation.payment_due_at} />;
}
