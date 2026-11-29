'use client';

import { assignedSpace, availabilityFigures, groupLayout, lotQueryKeys, type Availability, type Lot, type LotSpaces, type Tariff } from '@mypark/contracts';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { useActiveReservations } from '@/features/reservations/useActiveReservations';
import { useLiveLot } from './live/useLiveLot';
import { Announcer } from './components/Announcer';
import { CountCard } from './components/CountCard';
import { FreshnessLine } from './components/FreshnessLine';
import { FreeSpacesList } from './components/FreeSpacesList';
import { Icon } from './components/icons';
import { LotInfo } from './components/LotInfo';
import { MapLegend } from './components/MapLegend';
import { RatesList } from './components/RatesList';
import { resolveLevel, SpaceMap, type ZoomLevel } from './components/SpaceMap';
import { SpacesSummary } from './components/SpacesSummary';
import { StatTiles } from './components/StatTiles';
import { UpcomingLine } from './components/UpcomingLine';
import { ZoomControls } from './components/ZoomControls';
import type { LotSnapshot } from './server';

/** Lot and tariff have no browser route (the BFF allowlist has availability and spaces only): the RSC refreshes them. */
const SERVER_ONLY_STALE_MS = 300_000;
const neverFetched = () => Promise.reject(new Error('this key is filled by the server render and the stream'));

/**
 * `initialData` only seeds an empty cache, so after a client-side navigation (or a `router.refresh()`)
 * a fresher server snapshot would be ignored. Writes each key whose cache is older than the snapshot.
 * Availability also keeps the stream's version guard: it is replaced only by the same or a newer version.
 */
function reseedNewer(queryClient: QueryClient, lotId: string, snapshot: LotSnapshot): void {
  const { fetchedAt } = snapshot;
  const seed = <T,>(key: readonly unknown[], data: T, allowed: (cached: T | undefined) => boolean) => {
    const state = queryClient.getQueryState<T>(key);
    if (!state || state.dataUpdatedAt >= fetchedAt || !allowed(state.data)) return;
    queryClient.setQueryData(key, data, { updatedAt: fetchedAt });
  };
  seed(lotQueryKeys.availability(lotId), snapshot.availability, (cached) => !cached || snapshot.availability.version >= cached.version);
  seed(lotQueryKeys.spaces(lotId), snapshot.spaces, () => true);
  seed(lotQueryKeys.lot(lotId), snapshot.lot, () => true);
  seed(lotQueryKeys.tariff(lotId), snapshot.tariff, () => true);
}

type LotLiveProps = {
  variant: 'home' | 'compact';
  lotId: string;
  apiOrigin: string | null;
  snapshot: LotSnapshot;
  /** Home only: rendered between the counter and the map (DOM order), placed by `PublicHome`. */
  actions?: ReactNode;
  /** Home only: the signed-in driver's reservation card, under the live counter. */
  reservationCard?: ReactNode;
  /** The level shown first (an unknown code falls back to the first level). */
  initialLevel?: string;
  /** The code of the driver's own space (`?space=`); an unknown code is ignored. A signed-in driver's assigned space always wins; the param is only a fallback. */
  highlight?: string;
  /** Home only: a session hint exists, so the driver's reservations are read for the assigned space. */
  signedIn?: boolean;
};

/**
 * The live block (design §4.3). The server snapshot seeds the five Query keys; the stream then
 * writes availability and spaces into the cache, and the figures come only from availability
 * (the gate counter), never from the map (M2B-15).
 */
export function LotLive({ variant, lotId, apiOrigin, snapshot, actions, reservationCard, initialLevel, highlight, signedIn = false }: LotLiveProps) {
  const t = useTranslations('availability');
  const tSpaces = useTranslations('spaces');
  const [zoom, setZoom] = useState<ZoomLevel>(1);
  const queryClient = useQueryClient();
  const connection = useLiveLot(lotId, apiOrigin);
  // Before paint, so a stale cached figure never shows next to a newer time label.
  useLayoutEffect(() => reseedNewer(queryClient, lotId, snapshot), [queryClient, lotId, snapshot]);
  const seeded = { initialDataUpdatedAt: snapshot.fetchedAt, queryFn: neverFetched, enabled: false } as const;

  const { data: availability } = useQuery<Availability>({
    ...seeded,
    queryKey: lotQueryKeys.availability(lotId),
    initialData: snapshot.availability,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  // The stream writes the sensor map into this key; seeding it keeps the first write a replace.
  const { data: spacesData } = useQuery<LotSpaces>({
    ...seeded,
    queryKey: lotQueryKeys.spaces(lotId),
    initialData: snapshot.spaces,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  // Server order is the display order: level sort, block sort, code.
  const layout = useMemo(() => groupLayout(spacesData.levels, spacesData.spaces), [spacesData]);
  const [levelCode, setLevelCode] = useState<string | undefined>(initialLevel);
  const reservations = useActiveReservations({ lotId, origin: apiOrigin, enabled: signedIn });
  const assigned = reservations.list.map(assignedSpace).find((s) => s?.state === 'assigned');
  // A signed-in driver's assigned space always wins: a `?space=` link can be stale after a reassignment. The param is only a fallback.
  const assignedCode = assigned?.state === 'assigned' ? assigned.space.code : undefined;
  const wanted = assignedCode ?? highlight;
  // The driver's space is highlighted only when this map has it; its level opens first unless the driver picked one.
  const ownLevel = wanted === undefined ? undefined : layout?.find((l) => l.blocks.some((b) => b.spaces.some((s) => s.code === wanted)));
  const own = ownLevel ? wanted : undefined;
  // Only the assigned space is named "Tu espacio"; a param-only highlight is a plain ring.
  const mine = own !== undefined && own === assignedCode;
  // A stale or unknown level (?level=N9) never beats the level that holds the driver's space.
  const pickedLevel = layout?.some((l) => l.code === levelCode) ? levelCode : undefined;
  const level = resolveLevel(layout, pickedLevel ?? ownLevel?.code);
  const ownOnLevel = own !== undefined && level?.blocks.some((b) => b.spaces.some((s) => s.code === own)) === true;
  // The lot streams inside Suspense, so the browser's own hash scroll may have run before #lot-map existed.
  useEffect(() => {
    if (window.location.hash !== '#lot-map') return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    document.getElementById('lot-map')?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
  }, []);
  const { data: lot } = useQuery<Lot>({
    ...seeded,
    queryKey: lotQueryKeys.lot(lotId),
    initialData: snapshot.lot,
    staleTime: SERVER_ONLY_STALE_MS,
  });
  const { data: tariff } = useQuery<Tariff>({
    ...seeded,
    queryKey: lotQueryKeys.tariff(lotId),
    initialData: snapshot.tariff,
    staleTime: SERVER_ONLY_STALE_MS,
  });

  // The map is not authoritative between a (re)connect and its first full frame (design §9.3). Before
  // the first connection and with no stream at all, the server snapshot is all there is, so it is not dimmed.
  const mapReady = connection.spacesReady || connection.status === 'connecting' || connection.status === 'unavailable';
  const mapDetails = (
    <>
      <MapLegend showYours={ownOnLevel && mine} />
      <SpacesSummary level={level} layout={layout} highlight={mine ? own : undefined} />
      <FreeSpacesList level={level} />
    </>
  );

  const figures = availabilityFigures(availability);
  const freshness = (
    <FreshnessLine
      connection={connection.status}
      updatedAt={availability.updated_at}
      lastFrameAt={connection.lastFrameAt}
      snapshotAt={snapshot.fetchedAt}
    />
  );
  const announcer = (
    <Announcer
      figures={figures}
      status={availability.status}
      connection={connection.status}
      lastUpdateAt={connection.lastFrameAt ?? snapshot.fetchedAt}
    />
  );

  if (variant === 'compact') {
    return (
      <section className="rounded-panel bg-surface p-4.5 shadow-sm">
        <CountCard figures={figures} status={availability.status} upcoming={availability.upcoming_reservations_2h} />
        <div className="mt-3">{freshness}</div>
        {announcer}
        <div className="mt-4">
          <SpaceMap layout={layout} selected={level?.code} onSelect={setLevelCode} highlight={own} ready={mapReady} zoom={1} />
          {mapDetails}
        </div>
      </section>
    );
  }

  // Direct grid items of PublicHome (design §4.1). DOM order: counter, actions, map, info; at lg the
  // counter and the info and rates take the second column, the actions and the map the first.
  return (
    <>
      <div data-slot="live" className="grid content-start gap-5.5 lg:col-start-2 lg:row-start-1">
        <section data-slot="tiles" className="overflow-hidden rounded-panel bg-brand-sky-strong shadow-sm">
          <h2 className="sr-only">{t('title')}</h2>
          <StatTiles figures={figures} status={availability.status} />
          <div className="grid gap-1 border-t border-hairline bg-surface px-4 py-2.5">
            {freshness}
            <UpcomingLine count={availability.upcoming_reservations_2h} />
          </div>
          {announcer}
        </section>
        {reservationCard}
      </div>
      {actions}
      <section data-slot="map" className="rounded-panel bg-surface px-5.5 py-5 shadow-sm lg:col-start-1 lg:row-start-3">
        <div className="mb-3.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="flex items-center gap-2.5 text-xl font-bold text-brand-navy">
            <Icon name="pin" />
            {tSpaces('title')}
          </h2>
          <span className="ml-auto text-sm text-ink-muted">{tSpaces('sensorsLive')}</span>
        </div>
        <div className="relative">
          <SpaceMap layout={layout} selected={level?.code} onSelect={setLevelCode} highlight={own} ready={mapReady} zoom={zoom} />
          <div className="absolute right-3 bottom-3">
            <ZoomControls zoom={zoom} onZoom={setZoom} />
          </div>
        </div>
        {mapDetails}
      </section>
      <div data-slot="info" className="grid content-start gap-5.5 lg:col-start-2 lg:row-span-2 lg:row-start-2">
        <LotInfo lot={lot} />
        <RatesList tariff={tariff} />
      </div>
    </>
  );
}
