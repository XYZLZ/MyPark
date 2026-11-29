import type { LevelView } from '@mypark/contracts';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/AppText';

import { cellHeight, cellSize, MAP_GAP, mapGridWidth, resolveLevel } from '../map-layout';
import { LevelTabs } from './LevelTabs';
import { SpaceCell } from './SpaceCell';

const SKELETON_CELLS = 35;

const gridStyle = (size: number) =>
  ({ width: mapGridWidth(size), flexDirection: 'row', flexWrap: 'wrap', gap: MAP_GAP, alignSelf: 'center' }) as const;

/**
 * The selected level as a grid of bays in server order, one section per block, seven to a row (design §7.1, §9.3). The
 * block headings are text; the cell grids are hidden from assistive tech (a level is up to hundreds of focus stops) and
 * `SpacesSummary` says the same in words. `level` is a level code, and an unknown one falls back to the first level.
 * `ready` is false between a reconnect and its first full frame: the map is then dimmed and says it is updating.
 */
export function SpaceMap({
  layout,
  ready,
  level,
  highlight,
  onLevelChange,
  showTabs = true,
}: {
  layout: LevelView[] | null;
  ready: boolean;
  level?: string;
  /** The code of the driver's own space: drawn with a ring and a star. */
  highlight?: string;
  onLevelChange?: (code: string) => void;
  showTabs?: boolean;
}) {
  const { t } = useTranslation();
  const frame = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  const size = cellSize(frame.width - insets.left - insets.right);
  const current = resolveLevel(layout, level);
  const dimmed = current !== null && !ready;

  return (
    <View className="gap-3">
      {layout && current && showTabs ? <LevelTabs levels={layout} selected={current.code} onSelect={onLevelChange ?? (() => {})} /> : null}
      <View className={`gap-3 ${dimmed ? 'opacity-60' : ''}`}>
        {current ? (
          current.blocks.map((block) => (
            <View key={block.code} testID={`block-${block.code}`} className="gap-2">
              <AppText accessibilityRole="header" weight="bold" className="text-brand-navy">
                {t('spaces.blockHeading', { name: block.name, first: block.first, last: block.last })}
              </AppText>
              <View
                testID={`space-grid-${block.code}`}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={gridStyle(size)}
              >
                {block.spaces.map((space) => (
                  <SpaceCell key={space.code} space={space} size={size} highlighted={space.code === highlight} />
                ))}
              </View>
            </View>
          ))
        ) : (
          <View testID="space-grid-skeleton" style={gridStyle(size)}>
            {Array.from({ length: SKELETON_CELLS }, (_, i) => (
              <View key={i} testID="space-skeleton" style={{ width: size, height: cellHeight(size) }} className="rounded-[3px] bg-hairline" />
            ))}
          </View>
        )}
      </View>
      {dimmed ? (
        <View pointerEvents="none" className="absolute inset-x-0 top-2 items-center">
          <AppText weight="semibold" variant="caption" className="rounded-control bg-surface px-3 py-1 text-ink">
            {t('spaces.updating')}
          </AppText>
        </View>
      ) : null}
    </View>
  );
}
