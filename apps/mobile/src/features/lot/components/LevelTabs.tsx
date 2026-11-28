import type { LevelView } from '@mypark/contracts';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';

/**
 * The level switcher (design §7.1, D15). Tabs wrap onto more rows and never scroll sideways; a long name wraps inside its
 * tab. Each tab is 44 dp tall at least and exposes its selected state to screen readers.
 */
export function LevelTabs({
  levels,
  selected,
  onSelect,
}: {
  levels: readonly LevelView[];
  selected: string;
  onSelect: (code: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <View accessibilityRole="tablist" className="flex-row flex-wrap gap-2">
      {levels.map((level) => {
        const active = level.code === selected;
        return (
          <Pressable
            key={level.code}
            testID={`level-tab-${level.code}`}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onSelect(level.code)}
            className={`min-h-11 max-w-full justify-center rounded-control px-4 py-1.5 ${active ? 'bg-brand-navy' : 'bg-brand-sky'}`}
          >
            <AppText weight="bold" variant="label" className={active ? 'text-brand-primary-contrast' : 'text-brand-navy'}>
              {t('spaces.levelTab', { name: level.name, first: level.first, last: level.last })}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}
