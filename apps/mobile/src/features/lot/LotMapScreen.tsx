import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { ScreenScroll } from '@/components/ui/ScreenScroll';
import type { ScreenEdge } from '@/design/layout';

import { FreshnessLine } from './components/FreshnessLine';
import { LotErrorPanel } from './components/LotErrorPanel';
import { MapLegend } from './components/MapLegend';
import { SpaceMap } from './components/SpaceMap';
import { SpacesSummary } from './components/SpacesSummary';
import { StatusPill } from './components/StatusPill';
import { mapCardStyle } from './map-layout';
import { codeParam } from './spaceParam';
import { useLotData } from './useLotData';
import { useMapFocus } from './useMapFocus';

/**
 * The whole lot, one level at a time (M2B-49, design §7.1): a level switcher, then the blocks of the selected level. It sits
 * under a stack header, which owns the title and the way back to the lot screen.
 * Status and freshness only, no count (PF19). `edge` is 'tabBar' inside the tabs and 'screen' before login.
 */
export function LotMapScreen({ edge }: { edge: ScreenEdge }) {
  const { availability, layout, connection, mapReady, loadError, retry, snapshotAt } = useLotData();
  // `level` and `space` come from the "Ver en el mapa" link; anything that is not a code is ignored.
  const params = useLocalSearchParams<{ level?: string; space?: string }>();
  const levelParam = codeParam(params.level);
  const spaceParam = codeParam(params.space);
  // A tab choice belongs to the params it was made under: new params (the screen reused by another "Ver en el mapa") reset it.
  const paramsKey = `${levelParam ?? ''}|${spaceParam ?? ''}`;
  const [choice, setChoice] = useState<{ key: string; code: string } | null>(null);
  const levelCode = choice?.key === paramsKey ? choice.code : levelParam;
  const setLevelCode = (code: string) => setChoice({ key: paramsKey, code });
  const { level, own, mine, ownOnLevel } = useMapFocus(layout, levelCode, spaceParam);

  return (
    <ScreenScroll edge={edge} header="stack">
      {loadError && !layout ? (
        <LotErrorPanel onRetry={retry} />
      ) : (
        <View testID="map-card" style={mapCardStyle} className="gap-3 rounded-panel border border-hairline bg-surface">
          {availability ? (
            <View className="gap-3">
              <StatusPill status={availability.status} />
              <FreshnessLine
                connection={connection.status}
                updatedAt={availability.updated_at}
                lastFrameAt={connection.lastFrameAt}
                snapshotAt={snapshotAt}
              />
            </View>
          ) : null}
          <SpaceMap layout={layout} ready={mapReady} level={level?.code} highlight={own} onLevelChange={setLevelCode} />
          <MapLegend showYours={ownOnLevel && mine} />
          {layout ? <SpacesSummary level={level} layout={layout} highlight={mine ? own : undefined} /> : null}
        </View>
      )}
    </ScreenScroll>
  );
}
