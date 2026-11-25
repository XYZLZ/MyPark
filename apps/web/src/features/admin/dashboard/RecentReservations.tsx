import type { AdminReservation } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { formatClock, formatDayMonth } from '@/lib/format/time';
import type { Locale } from '@/i18n/routing';

/** When it was booked: the clock alone today, with the day otherwise, so an old row never looks fresh. */
function bookedAt(at: string, locale: Locale, today: string): string {
  const day = formatDayMonth(at, locale);
  const clock = formatClock(at, locale);
  return day === today ? clock : `${day} · ${clock}`;
}

/** The newest reservations (the API sends up to 8, newest first): plate, booking time and status. */
export function RecentReservations({ reservations, now }: { reservations: AdminReservation[]; now: number }) {
  const t = useTranslations('admin.dashboard.recent');
  const locale = useLocale() as Locale;
  const today = formatDayMonth(now, locale);

  if (reservations.length === 0) return <p className="text-sm text-ink-muted">{t('empty')}</p>;

  return (
    <ul className="m-0 list-none p-0">
      {reservations.map((reservation) => (
        <li key={reservation.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 not-first:border-t not-first:border-hairline">
          <span className="min-w-20 font-bold text-ink tabular-nums">{reservation.plate_display}</span>
          <time dateTime={reservation.created_at} className="flex-1 text-sm text-ink-muted tabular-nums">
            {bookedAt(reservation.created_at, locale, today)}
          </time>
          <AdminStatusPill kind="reservation" status={reservation.status} />
        </li>
      ))}
    </ul>
  );
}
