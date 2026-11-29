import { assignedSpace, spaceMapQuery, type Reservation, type ReservationSpace } from '@mypark/contracts';
import { useRouter, type Href } from 'expo-router';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Platform, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { TextLink } from '@/components/ui/TextLink';

/** The link to the leveled map, kept in its own component so the compact QR line needs no router. */
function MapLink({ space }: { space: ReservationSpace }) {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <TextLink
      label={t('reservations.space.map')}
      accessibilityLabel={t('reservations.space.mapLabel', { code: space.code })}
      onPress={() => router.push({ pathname: '/home/map', params: spaceMapQuery(space) } as Href)}
    />
  );
}

/**
 * The reservation's assigned space (design U-3, D16): the space with its level and block, a link to the map and the
 * reassignment note, or the waiting copy while none is free. Nothing once the car is inside or the reservation is not
 * confirmed. `compact` keeps only the line (the QR block) and stays silent. The full instance is one persistent polite
 * live region, so assigning -> assigned and a reassignment are announced once (Android reads the region, iOS is told).
 */
export function AssignedSpace({ reservation, compact = false }: { reservation: Reservation; compact?: boolean }) {
  const { t } = useTranslation();
  const state = assignedSpace(reservation);
  const line =
    state === null ? null : state.state === 'assigning'
      ? t('reservations.space.assigning')
      : t('reservations.space.line', { code: state.space.code, level: state.space.level.name, block: state.space.block.name });

  // iOS has no live regions: say the new line when it changes after the first render, never on mount.
  const said = useRef(line);
  useEffect(() => {
    if (compact || said.current === line) return;
    said.current = line;
    if (Platform.OS === 'ios' && line) AccessibilityInfo.announceForAccessibility(line);
  }, [compact, line]);

  if (!state || line === null) return null;
  const live = compact ? {} : { accessibilityLiveRegion: 'polite' as const };

  if (state.state === 'assigning') {
    return (
      <View className="gap-1" {...live}>
        <AppText weight="bold" className="text-brand-navy">
          {line}
        </AppText>
        {compact ? null : <AppText variant="caption">{t('reservations.space.waiting')}</AppText>}
      </View>
    );
  }
  return (
    <View className="gap-1" {...live}>
      <AppText weight="bold" className="text-brand-navy">
        {line}
      </AppText>
      {compact ? null : (
        <>
          <AppText variant="caption">{t('reservations.space.note')}</AppText>
          <View className="items-start">
            <MapLink space={state.space} />
          </View>
        </>
      )}
    </View>
  );
}
