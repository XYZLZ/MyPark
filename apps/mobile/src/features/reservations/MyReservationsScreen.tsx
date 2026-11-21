import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { Skeleton } from '@/components/ui/Skeleton';

import { listReservations } from './api';
import { reservationKeys } from './keys';

/**
 * Mis reservas. This part owns the loading, error and none states; the active reservation and the history
 * (Task 21) fill the rest.
 */
export function MyReservationsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const active = useQuery({ queryKey: reservationKeys.active, queryFn: () => listReservations('active') });

  if (active.isPending) {
    return (
      <ScreenScroll edge="tabBar" header="stack">
        <View accessible accessibilityRole="progressbar" accessibilityLabel={t('reservations.loading')} className="gap-3">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </View>
      </ScreenScroll>
    );
  }

  if (active.isError) {
    return (
      <ScreenScroll edge="tabBar" header="stack">
        <Banner tone="error">{t('reservations.loadError')}</Banner>
        <Button variant="primary" label={t('reservations.retry')} loading={active.isFetching} onPress={() => void active.refetch()} />
      </ScreenScroll>
    );
  }

  if (active.data.items.length === 0) {
    return (
      <ScreenScroll edge="tabBar" header="stack">
        <EmptyState
          title={t('reservations.none.title')}
          body={t('reservations.historyEmpty')}
          action={<Button variant="primary" label={t('reservations.none.cta')} onPress={() => router.push('/home/reserve')} />}
        />
      </ScreenScroll>
    );
  }

  return <ScreenScroll edge="tabBar" header="stack">{null}</ScreenScroll>;
}
