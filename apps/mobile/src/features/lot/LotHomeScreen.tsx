import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { listReservations } from '@/features/reservations/api';
import { reservationKeys } from '@/features/reservations/keys';
import { useProactiveQrSave } from '@/features/reservations/useProactiveQrSave';
import { useAuthStore } from '@/store/auth';

import { HeroPlaceholder } from './components/HeroPlaceholder';
import { LotHeader } from './components/LotHeader';
import { LotLive } from './LotLive';

/** The Inicio tab: the live lot for a signed-in driver. */
export function LotHomeScreen() {
  const { t } = useTranslation();
  const isDriver = useAuthStore((s) => s.status === 'signedIn' && s.user?.role === 'driver');
  // Raw {items, page} under the shared key (ruling C6); T25 switches this to useActiveReservations (ruling C11).
  const active = useQuery({ queryKey: reservationKeys.active, queryFn: () => listReservations('active'), enabled: isDriver });
  useProactiveQrSave(active.data?.items);
  return (
    <ScreenScroll
      edge="tabBar"
      banner={
        <LotHeader
          trailing={
            <View
              accessibilityRole="image"
              accessibilityLabel={t('nav.profile')}
              className="h-12 w-12 items-center justify-center rounded-full bg-white/15"
            >
              <View className="h-2.5 w-2.5 rounded-full bg-brand-primary-contrast" />
              <View className="mt-0.5 h-2.5 w-5 rounded-t-full bg-brand-primary-contrast" />
            </View>
          }
        />
      }
    >
      <HeroPlaceholder />
      <LotLive mapHref="/home/map" cardClassName="-mt-14" />
    </ScreenScroll>
  );
}
