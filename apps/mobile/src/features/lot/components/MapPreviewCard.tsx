import type { LevelView } from '@mypark/contracts';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';

import { mapCardStyle, resolveLevel } from '../map-layout';
import { MapLegend } from './MapLegend';
import { SpaceMap } from './SpaceMap';
import { SpacesSummary } from './SpacesSummary';

/**
 * The first level with the legend, the level's summary and a way to the full map (M2B-49, design §7.1). No level tabs: the
 * full map has them. The skeleton shows while the spaces load.
 */
export function MapPreviewCard({
  layout,
  ready,
  mapHref,
}: {
  layout: LevelView[] | null;
  ready: boolean;
  mapHref: '/map' | '/home/map';
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const level = resolveLevel(layout, undefined);
  return (
    <View style={mapCardStyle} className="gap-3 rounded-panel border border-hairline bg-surface">
      <AppText accessibilityRole="header" weight="bold" variant="title" className="text-brand-navy">
        {t('spaces.title')}
      </AppText>
      <SpaceMap layout={layout} ready={ready} level={level?.code} showTabs={false} />
      {level ? (
        <AppText variant="caption" className="text-center">
          {t('spaces.previewLevel', { name: level.name, first: level.first, last: level.last })}
        </AppText>
      ) : null}
      <MapLegend />
      {layout ? <SpacesSummary level={level} layout={layout} /> : null}
      <Button variant="outline" label={t('spaces.viewFull')} onPress={() => router.push(mapHref)} />
    </View>
  );
}
