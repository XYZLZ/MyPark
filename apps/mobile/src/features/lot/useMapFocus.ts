import { assignedSpace, type LevelView } from '@mypark/contracts';

import { useActiveList } from '@/features/reservations/useActiveReservations';
import { useAuthStore } from '@/store/auth';

import { resolveLevel } from './map-layout';

const hasSpace = (level: LevelView, code: string) => level.blocks.some((block) => block.spaces.some((space) => space.code === code));

/**
 * Which level the map shows and which space it rings as the driver's own. `highlight` is a validated `space` param; without
 * one, a signed-in driver's assigned space is used (a signed-out visitor makes no reservations request). The space is
 * highlighted only when this map has it, and its level opens first unless the driver picked a known one.
 * `ownOnLevel` says the highlight is on the shown level, which gates the legend entry and the text line.
 */
export function useMapFocus(layout: readonly LevelView[] | null, picked: string | undefined, highlight: string | undefined) {
  const isDriver = useAuthStore((s) => s.status === 'signedIn' && s.user?.role === 'driver');
  const { list } = useActiveList(isDriver);
  const assigned = list.map(assignedSpace).find((s) => s?.state === 'assigned');
  const wanted = highlight ?? (assigned?.state === 'assigned' ? assigned.space.code : undefined);
  const ownLevel = wanted === undefined ? undefined : layout?.find((l) => hasSpace(l, wanted));
  const own = ownLevel ? wanted : undefined;
  // A stale or unknown level never beats the level that holds the driver's space.
  const pickedLevel = layout?.some((l) => l.code === picked) ? picked : undefined;
  const level = resolveLevel(layout, pickedLevel ?? ownLevel?.code);
  const ownOnLevel = own !== undefined && level !== null && hasSpace(level, own);
  return { level, own, ownOnLevel };
}
