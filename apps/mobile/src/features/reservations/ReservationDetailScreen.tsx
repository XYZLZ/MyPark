import { ApiError } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { Skeleton } from '@/components/ui/Skeleton';

import { getReservation } from './api';
import { reservationKeys } from './keys';
import { ReservationCard } from './ReservationCard';
import { useEdgeClock } from './useEdgeClock';

/** One reservation of any status, opened from a history card: the same card as the active one, with its QR when it has one. */
export function ReservationDetailScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: reservationKeys.one(id), queryFn: () => getReservation(id) });
  const reservation = query.data;
  const now = useEdgeClock(reservation ? [reservation.hold_window.starts_at, reservation.hold_window.ends_at, reservation.arrival_at] : []);

  let body;
  if (reservation) body = <ReservationCard reservation={reservation} now={now} />;
  else if (query.error instanceof ApiError && query.error.code === 'reservation.not_found') {
    body = <AppText className="text-center">{t('reservations.notFound')}</AppText>;
  } else if (query.isError) {
    body = (
      <>
        <Banner tone="error">{t('reservations.loadError')}</Banner>
        <Button variant="primary" label={t('reservations.retry')} loading={query.isFetching} onPress={() => void query.refetch()} />
      </>
    );
  } else {
    body = (
      <View accessible accessibilityRole="progressbar" accessibilityLabel={t('reservations.loading')} className="gap-3">
        <Skeleton className="h-28 w-full" />
      </View>
    );
  }
  return (
    <ScreenScroll edge="tabBar" header="stack">
      {body}
    </ScreenScroll>
  );
}
