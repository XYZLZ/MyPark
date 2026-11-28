import type { LevelView } from '@mypark/contracts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';

/**
 * What screen readers get instead of the cells (design §11): the sentences for the level and the whole lot, the note on
 * where the map comes from (M2B-22), and a toggle that opens the level's free spaces as text, by block, with the
 * accessible ones named in words.
 */
export function SpacesSummary({ level, layout }: { level: LevelView | null; layout: readonly LevelView[] | null }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const counts = level?.counts ?? { free: 0, occupied: 0, outOfService: 0, total: 0 };
  const lotFree = (layout ?? []).reduce((sum, item) => sum + item.counts.free, 0);
  const lotTotal = (layout ?? []).reduce((sum, item) => sum + item.counts.total, 0);
  const groups = (level?.blocks ?? [])
    .map((block) => ({
      block,
      free: block.spaces
        .filter((space) => space.state === 'free')
        .map((space) => (space.kind === 'accessible' ? t('spaces.accessibleCode', { code: space.code }) : space.code)),
    }))
    .filter((group) => group.free.length > 0);
  return (
    <View className="gap-2">
      <AppText variant="caption" className="text-center">
        {t('spaces.note')}
      </AppText>
      {level ? (
        <AppText weight="semibold">{t('spaces.levelSummary', { level: level.name, free: counts.free, total: counts.total })}</AppText>
      ) : null}
      {layout ? <AppText>{t('spaces.lotSummary', { free: lotFree, total: lotTotal })}</AppText> : null}
      <AppText>{t('spaces.summary', { free: counts.free, occupied: counts.occupied, oos: counts.outOfService })}</AppText>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('spaces.listFree')}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        className="min-h-12 justify-center self-start"
      >
        <AppText weight="semibold" className="text-brand-navy">
          {t('spaces.listFree')}
        </AppText>
      </Pressable>
      {open
        ? groups.map(({ block, free }) => (
            <View key={block.code} className="gap-1">
              <AppText weight="semibold">{t('spaces.blockHeading', { name: block.name, first: block.first, last: block.last })}</AppText>
              <AppText>{free.join(', ')}</AppText>
            </View>
          ))
        : null}
    </View>
  );
}
