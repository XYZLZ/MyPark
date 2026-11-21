'use client';

import { ApiError, canChangeVehicle } from '@mypark/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button, buttonClass } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { fetchVehicles, VEHICLES_QUERY_KEY } from '@/features/vehicles/api';
import { Link, useRouter } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { changeVehicle, getReservation } from './api';
import { reservationKeys } from './keys';
import { ReserveNotice } from './reserve/ReserveNotice';
import { VehicleChoice } from './reserve/VehicleChoice';
import { useEdgeClock } from './useEdgeClock';

const CLOSED_PATH = '/reservations?notice=vehicle_change_closed';

/** Change vehicle (design 5.5, M3C-23): a page, not a modal. Only a `confirmed` reservation before its arrival time. */
export function ChangeVehicleForm({ id, now = Date.now }: { id: string; now?: () => number }) {
  const t = useTranslations('reservations');
  const translate: Translator = useTranslations();
  const locale = useLocale() as Locale;
  const router = useRouter();
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reservationQuery = useQuery({
    queryKey: reservationKeys.one(id),
    queryFn: ({ signal }) => getReservation(id, signal),
    refetchOnMount: 'always',
  });
  const vehicles = useQuery({
    queryKey: VEHICLES_QUERY_KEY,
    queryFn: fetchVehicles,
  });
  const reservation = reservationQuery.data;
  const clock = useEdgeClock(reservation ? [reservation.arrival_at] : [], now);
  const allowed = reservation ? canChangeVehicle(reservation, clock) : null;

  // Not offered any more (cancelled, checked in, or the arrival time passed): back with the banner.
  useEffect(() => {
    if (allowed === false) router.replace(CLOSED_PATH);
  }, [allowed, router]);

  const save = useMutation({
    mutationFn: (vehicleId: string) => changeVehicle(id, vehicleId),
    onSuccess: () => {
      // The server rotates the QR nonce with the plate, so a mounted panel must fetch the new token.
      for (const queryKey of [reservationKeys.qr(id), reservationKeys.one(id), reservationKeys.active]) {
        void queryClient.invalidateQueries({ queryKey });
      }
      router.push('/reservations');
    },
    onError: (failure) => {
      if (failure instanceof ApiError && failure.code === 'reservation.vehicle_change_closed') return router.push(CLOSED_PATH);
      if (failure instanceof ApiError) {
        if (failure.code === 'vehicle.not_found') {
          setPicked(null);
          void queryClient.invalidateQueries({ queryKey: VEHICLES_QUERY_KEY });
        }
        if (failure.code === 'reservation.invalid_state')
          void queryClient.invalidateQueries({
            queryKey: reservationKeys.one(id),
          });
      }
      setError(failure instanceof ApiError ? translateError(translate, failure) : translate('errors.fallback'));
    },
  });

  const back = (
    <Link href="/reservations" className={`${buttonClass('outline')} h-10 px-4 text-sm`}>
      {t('backToList')}
    </Link>
  );
  const failed = reservationQuery.isError || vehicles.isError;
  const failure = reservationQuery.error ?? vehicles.error;

  let body;
  if (reservationQuery.isError && failure instanceof ApiError && failure.code === 'reservation.not_found') {
    body = <ReserveNotice tone="info" title={t('notFound')} action={back} />;
  } else if (failed) {
    body = (
      <ReserveNotice
        tone="danger"
        title={t('loadError')}
        action={
          <Button
            variant="outline"
            className="h-10 px-4 text-sm"
            onClick={() =>
              void Promise.all([reservationQuery.isError && reservationQuery.refetch(), vehicles.isError && vehicles.refetch()])
            }
          >
            {t('retry')}
          </Button>
        }
      >
        {failure instanceof ApiError ? translateError(translate, failure) : translate('errors.fallback')}
      </ReserveNotice>
    );
  } else if (!reservation || !vehicles.data || allowed === false) {
    body = (
      <div role="status" aria-label={t('loading')} className="flex flex-col gap-3 rounded-panel bg-surface p-5 shadow-sm">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  } else {
    const current = reservation.vehicle.id;
    const value = picked ?? current;
    body = (
      <form
        noValidate
        aria-label={t('changeVehicle')}
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          save.mutate(value);
        }}
        className="flex flex-col gap-4"
      >
        <div className="flex flex-col gap-3 rounded-panel bg-surface p-5 shadow-sm">
          <p className="text-sm text-ink-muted">
            {`${formatDate(reservation.arrival_at, locale)}, ${formatClock(reservation.arrival_at, locale)}. ${t('changeVehicleHint')}`}
          </p>
          <VehicleChoice vehicles={vehicles.data.items} value={value} currentId={current} onChange={setPicked} />
        </div>
        <ReserveNotice tone="info" title={t('changeVehicleNote')}>
          {t('changeVehicleNoteBody')}
        </ReserveNotice>
        {error ? <ReserveNotice tone="danger" title={error} /> : null}
        <div className="flex flex-wrap gap-2.5">
          <Button type="submit" disabled={value === current} loading={save.isPending} loadingLabel={t('changeVehicleSave')}>
            {t('changeVehicleSave')}
          </Button>
          {back}
        </div>
      </form>
    );
  }

  return (
    <div>
      <PageHeader title={t('changeVehicle')} />
      <div className="max-w-xl">{body}</div>
    </div>
  );
}
