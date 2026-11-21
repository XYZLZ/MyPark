'use client';

import { ApiError } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Button, buttonClass } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/i18n/navigation';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { getReservation } from './api';
import { ActiveReservationBlock } from './components/ActiveReservationBlock';
import { reservationKeys } from './keys';
import { ReserveNotice } from './reserve/ReserveNotice';
import { useEdgeClock } from './useEdgeClock';

/** One reservation, any status, opened from a history row. The same block as the active one, without actions. */
export function ReservationDetail({ id }: { id: string }) {
  const t = useTranslations('reservations');
  const translate: Translator = useTranslations();
  const query = useQuery({
    queryKey: reservationKeys.one(id),
    queryFn: ({ signal }) => getReservation(id, signal),
  });
  const reservation = query.data;
  const now = useEdgeClock(reservation ? [reservation.hold_window.ends_at, reservation.arrival_at] : []);

  const back = (
    <Link href="/reservations" className={`${buttonClass('outline')} h-10 px-4 text-sm`}>
      {t('backToList')}
    </Link>
  );

  let body;
  if (reservation) body = <ActiveReservationBlock reservation={reservation} now={now} />;
  else if (query.isError && query.error instanceof ApiError && query.error.code === 'reservation.not_found') {
    body = (
      <ReserveNotice tone="info" title={t('notFound')} action={back} />
    );
  } else if (query.isError) {
    body = (
      <ReserveNotice
        tone="danger"
        title={t('loadError')}
        action={
          <Button variant="outline" className="h-10 px-4 text-sm" onClick={() => void query.refetch()}>
            {t('retry')}
          </Button>
        }
      >
        {query.error instanceof ApiError ? translateError(translate, query.error) : translate('errors.fallback')}
      </ReserveNotice>
    );
  } else {
    body = (
      <div role="status" aria-label={t('loading')} className="flex flex-col gap-3 rounded-panel bg-surface p-5 shadow-sm">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title={t('title')} action={reservation ? back : undefined} />
      <div className="max-w-xl">{body}</div>
    </div>
  );
}
