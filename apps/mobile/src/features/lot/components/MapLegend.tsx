import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';

import { AccessMark, SpaceShape, YoursMark } from './SpaceCell';

const ITEMS = [
  { state: 'free', label: 'spaces.legend.free' },
  { state: 'reserved', label: 'spaces.legend.reserved' },
  { state: 'occupied', label: 'spaces.legend.occupied' },
  { state: 'out_of_service', label: 'spaces.legend.outOfService' },
] as const;

/**
 * Each cell shape and the access mark next to its name (design §9.3). The swatches are decoration; the words are plain text.
 * "Your space" is listed only when the driver's own space is on the level shown.
 */
export function MapLegend({ showYours = false }: { showYours?: boolean }) {
  const { t } = useTranslation();
  return (
    <View className="flex-row flex-wrap justify-center gap-x-5 gap-y-2">
      {ITEMS.map(({ state, label }) => (
        <View key={state} className="flex-row items-center gap-2">
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <SpaceShape state={state} size={16} />
          </View>
          <AppText variant="caption">{t(label)}</AppText>
        </View>
      ))}
      <View className="flex-row items-center gap-2">
        <AccessMark size={16} />
        <AppText variant="caption">{t('spaces.legend.accessible')}</AppText>
      </View>
      {showYours ? (
        <View className="flex-row items-center gap-2">
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <YoursMark size={16} />
          </View>
          <AppText variant="caption">{t('spaces.legend.yours')}</AppText>
        </View>
      ) : null}
    </View>
  );
}
