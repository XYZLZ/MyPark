import type { SpaceState, SpaceStatus } from '@mypark/contracts';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';

import { cellHeight } from '../map-layout';

/**
 * The shape of one state, drawn with Views (no icon package) so the state never rests on color alone: free is an empty
 * green outline, occupied a car in the occupied token, out of service a hatch with a cross (design §9.3).
 */
export function SpaceShape({ state, size, testID }: { state: SpaceStatus; size: number; testID?: string }) {
  const frame = { width: size, height: cellHeight(size) };
  if (state === 'occupied') {
    return (
      <View testID={testID} style={frame} className="rounded-[3px] bg-lot-concrete">
        <View
          style={{ position: 'absolute', left: '13%', right: '13%', top: '9%', bottom: '9%' }}
          className="rounded-[3px] bg-space-occupied"
        />
        <View
          style={{ position: 'absolute', left: '28%', right: '28%', top: '22%', height: '16%' }}
          className="rounded-[1px] bg-surface/80"
        />
      </View>
    );
  }
  if (state === 'out_of_service') {
    const bar = { position: 'absolute', width: '80%', height: 2, top: '50%', left: '10%' } as const;
    return (
      <View testID={testID} style={frame} className="overflow-hidden rounded-[3px] border border-ink-muted bg-surface-sunken">
        <View style={{ ...bar, transform: [{ rotate: '34deg' }] }} className="bg-ink" />
        <View style={{ ...bar, transform: [{ rotate: '-34deg' }] }} className="bg-ink" />
      </View>
    );
  }
  return <View testID={testID} style={frame} className="rounded-[3px] border-2 border-status-open bg-surface" />;
}

/**
 * The access symbol: a seated figure on a navy disc, so an accessible space reads without color. Drawn with Views like
 * the shapes. Hidden from assistive tech: the free list and the legend say "accessible" in words.
 */
export function AccessMark({ size = 14, testID }: { size?: number; testID?: string }) {
  const unit = size / 14;
  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2 }}
      className="items-center justify-center bg-brand-navy"
    >
      <View style={{ width: 3 * unit, height: 3 * unit, borderRadius: 2 * unit, marginBottom: unit }} className="bg-brand-primary-contrast" />
      <View style={{ width: 2 * unit, height: 4 * unit }} className="bg-brand-primary-contrast" />
      <View style={{ width: 6 * unit, height: 2 * unit, marginTop: -unit, marginLeft: 4 * unit }} className="bg-brand-primary-contrast" />
    </View>
  );
}

/**
 * One bay of the lot: the shape with its code under it, and the access mark on an accessible space. The code wraps
 * inside the cell, never truncated. Not interactive; the grid around it is hidden from assistive tech.
 */
export function SpaceCell({ space, size }: { space: SpaceState; size: number }) {
  return (
    <View testID={`space-${space.code}`} style={{ width: size }} className="gap-0.5">
      <View>
        <SpaceShape state={space.state} size={size} testID={SHAPE_ID[space.state]} />
        {space.kind === 'accessible' ? (
          <View style={{ position: 'absolute', top: -2, right: -2 }}>
            <AccessMark testID="access-mark" />
          </View>
        ) : null}
      </View>
      <AppText weight="medium" style={{ fontSize: 11, lineHeight: 13, textAlign: 'center' }}>
        {space.code}
      </AppText>
    </View>
  );
}

const SHAPE_ID = { free: 'shape-free', occupied: 'shape-car', out_of_service: 'shape-hatch' } as const;
