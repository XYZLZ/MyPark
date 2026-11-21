import type { Vehicle } from '@mypark/contracts';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';

/** A vehicle as a radio row (reserve step 1, change vehicle). `current` marks the one the reservation already has. */
export function VehicleRow({ vehicle, checked, current = false, onPress }: { vehicle: Vehicle; checked: boolean; current?: boolean; onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked }}
      accessibilityLabel={`${vehicle.plate}, ${vehicle.make} ${vehicle.model}, ${vehicle.color}${current ? `, ${t('reservations.changeVehicleCurrent')}` : ''}`}
      onPress={onPress}
      className={`min-h-12 flex-row items-center gap-3 rounded-control border px-3 py-2 focus:border-2 focus:border-brand-navy ${
        checked ? 'border-brand-navy bg-brand-sky' : 'border-control-line bg-surface'
      }`}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className={`h-5 w-5 items-center justify-center rounded-full border-2 ${checked ? 'border-brand-navy' : 'border-control-line'}`}
      >
        {checked ? <View className="h-2.5 w-2.5 rounded-full bg-brand-navy" /> : null}
      </View>
      <View className="min-w-0 flex-1">
        <AppText weight="semibold">{`${vehicle.make} ${vehicle.model}`}</AppText>
        <AppText variant="caption">{current ? `${vehicle.color} · ${t('reservations.changeVehicleCurrent')}` : vehicle.color}</AppText>
      </View>
      <AppText weight="plate" className="text-brand-navy">
        {vehicle.plate}
      </AppText>
    </Pressable>
  );
}
