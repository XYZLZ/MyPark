import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { ActiveReservationCard } from '@/features/reservations/ActiveReservationCard';
import { useActiveReservations } from '@/features/reservations/useActiveReservations';
import { useProactiveQrSave } from '@/features/reservations/useProactiveQrSave';
import { useAuthStore } from '@/store/auth';

import { HeroPlaceholder } from './components/HeroPlaceholder';
import { LotHeader } from './components/LotHeader';
import { useLotId } from './live/useLotId';
import { LotLive } from './LotLive';

/** The Inicio tab: the live lot for a signed-in driver. */
export function LotHomeScreen() {
  const { t } = useTranslation();
  const isDriver = useAuthStore((s) => s.status === 'signedIn' && s.user?.role === 'driver');
  const { lotId } = useLotId();
  // The one subscription to the active list on this screen: it feeds the card and the proactive QR save (ruling C11).
  const active = useActiveReservations({ lotId, enabled: isDriver });
  // Whenever there is data: after a failed refetch it is still the last successful list, so the failure deletes nothing (T17).
  useProactiveQrSave(active.hasData ? active.list : undefined);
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
      <LotLive
        mapHref="/home/map"
        cardClassName="-mt-14"
        actions={isDriver ? <ActiveReservationCard lotId={lotId} active={active} /> : undefined}
      />
    </ScreenScroll>
  );
}
