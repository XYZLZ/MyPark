import { formatCardNumber, TEST_CARDS } from '@mypark/contracts';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';

/** "Pago simulado · tarjetas de prueba": each row fills the form with that card (M3C-14). */
export function TestCardPanel({ onPick }: { onPick: (digits: string) => void }) {
  const { t } = useTranslation();
  return (
    <View className="gap-2 rounded-panel border-2 border-dashed border-control-line bg-brand-sky p-3">
      <View className="flex-row items-center gap-2">
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="h-6 w-6 items-center justify-center rounded-full bg-brand-navy"
        >
          <AppText weight="bold" className="text-sm text-brand-primary-contrast">
            i
          </AppText>
        </View>
        <AppText weight="bold" accessibilityRole="header" className="min-w-0 flex-1 text-brand-navy">
          {t('pay.testCards.title')}
        </AppText>
      </View>
      {TEST_CARDS.map((card) => {
        const number = formatCardNumber(card.number);
        const outcome = t(`pay.testCards.${card.outcome}`);
        return (
          <Pressable
            key={card.number}
            accessibilityRole="button"
            accessibilityLabel={`${number}, ${outcome}`}
            accessibilityHint={t('pay.testCards.fill')}
            onPress={() => onPick(card.number)}
            className="min-h-12 flex-row flex-wrap items-center justify-between gap-2 rounded-control border border-control-line bg-surface px-3 py-2 active:bg-brand-primary-tint focus:border-2 focus:border-brand-navy"
          >
            <AppText weight="bold" className="text-brand-navy">
              {number}
            </AppText>
            <AppText weight="semibold" variant="caption">
              {outcome}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}
