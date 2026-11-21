import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';

/** "1 Llegada y vehículo · 2 Pago" as two bars and the current step's name (M3C-2). Step 2 reuses it. */
export function ReserveSteps({ current }: { current: 'arrival' | 'payment' }) {
  const { t } = useTranslation();
  const name = current === 'arrival' ? t('reserve.step.arrival') : t('reserve.step.payment');
  return (
    <View accessible accessibilityLabel={`${t('reserve.step.label')}: ${name}`} className="gap-2">
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="flex-row gap-2">
        <View className="h-1.5 flex-1 rounded-full bg-brand-navy" />
        <View className={`h-1.5 flex-1 rounded-full ${current === 'payment' ? 'bg-brand-navy' : 'bg-brand-sky-strong'}`} />
      </View>
      <AppText weight="semibold" className="text-sm text-brand-navy">
        {`${current === 'arrival' ? '1' : '2'} · ${name}`}
      </AppText>
    </View>
  );
}
