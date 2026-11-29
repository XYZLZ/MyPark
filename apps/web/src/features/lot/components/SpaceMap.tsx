import type { LevelView } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { LevelTabs, levelTabId } from './LevelTabs';
import { SpaceCell } from './SpaceCell';
import { ZOOM_LEVELS, type ZoomLevel } from './zoom';

export { ZOOM_LEVELS, type ZoomLevel };

const SKELETON_BLOCKS = 2;
const SKELETON_CELLS = 35;
const LAWN =
  'radial-gradient(circle, var(--color-lot-tree) 0 5px, transparent 6px) 0 0 / 20px 20px';
/** As many columns of at least 2.5 rem as fit, so a code is never squeezed; a long code wraps inside its cell. Zoom scrolls the region. */
const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-x-1 gap-y-1.5';

/** The level to show: the one named by `code`, else the first (a retired or renamed level never leaves the map blank). */
export function resolveLevel(layout: readonly LevelView[] | null, code: string | undefined): LevelView | null {
  if (!layout || layout.length === 0) return null;
  return layout.find((level) => level.code === code) ?? layout[0]!;
}

/** Trees and lawn are decorative and carry no state. */
function Building() {
  return (
    <div aria-hidden="true" className="hidden items-center justify-center rounded-lg bg-brand-sky p-2 text-brand-navy shadow-sm md:flex">
      <svg viewBox="0 0 24 24" className="size-8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
        <path d="M4 20V9l8-5 8 5v11M9 20v-6h6v6" />
      </svg>
    </div>
  );
}

function Skeleton() {
  return (
    <>
      {Array.from({ length: SKELETON_BLOCKS }, (_, block) => (
        <div key={block} className="mb-3 last:mb-0">
          <i className="mb-1.5 block h-4 w-40 animate-pulse rounded bg-hairline motion-reduce:animate-none" />
          <div className={GRID}>
            {Array.from({ length: SKELETON_CELLS }, (_, i) => (
              <i key={i} data-skeleton="" className="block aspect-[3/4] animate-pulse rounded-[3px] bg-hairline motion-reduce:animate-none" />
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

/** Either the map owns the selected level (`initialLevel`), or the parent does (`selected` with `onSelect`, for a parent that shows the level's summary and free list). */
type Selection =
  | { initialLevel?: string; selected?: undefined; onSelect?: undefined }
  | { initialLevel?: undefined; selected: string | undefined; onSelect: (code: string) => void };

type SpaceMapProps = { layout: LevelView[] | null; ready: boolean; zoom: ZoomLevel; /** The code of the driver's own space: drawn with a ring and a star. */ highlight?: string } & Selection;

/**
 * The illustrated top-down lot (design §9.3, §7.1): concrete pad, lawn and trees from the map tokens,
 * a tab per level and one labelled section per block, every bay showing its code. The grid is hidden
 * from assistive tech; `SpacesSummary` and `FreeSpacesList` carry the same information as text. Zoom
 * widens the map inside its own scroll frame, so the page never scrolls sideways.
 */
export function SpaceMap({ layout, ready, zoom, highlight, initialLevel, selected, onSelect }: SpaceMapProps) {
  const t = useTranslations('spaces');
  const tHome = useTranslations('home'); // web-only copy: `spaces` is shared with mobile
  const panelId = useId();
  const [own, setOwn] = useState(initialLevel);
  const level = resolveLevel(layout, onSelect ? selected : own);
  const select = onSelect ?? setOwn;
  const dimmed = level !== null && !ready;

  return (
    <div className="relative">
      {layout && level ? <LevelTabs levels={layout} selected={level.code} onSelect={select} controls={panelId} /> : null}
      <div role={level ? 'tabpanel' : undefined} id={panelId} aria-labelledby={level ? levelTabId(panelId, level.code) : undefined}>
        <div
          id="lot-map"
          role="region"
          tabIndex={0}
          aria-label={tHome('mapLabel')}
          className="overflow-auto rounded-panel focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-navy"
        >
          <div
            style={{ width: `${zoom * 100}%`, backgroundImage: LAWN }}
            className={`grid grid-cols-1 gap-3 rounded-panel bg-lot-lawn p-3 md:grid-cols-[15%_1fr] md:p-4 ${dimmed ? 'opacity-60' : ''}`}
          >
            <Building />
            <div aria-hidden="true" className="min-w-0 rounded-xl bg-lot-concrete p-2">
              <div className="rounded bg-surface p-2">
                {level ? (
                  level.blocks.map((block) => (
                    <section key={block.code} data-block={block.code} className="mb-3 last:mb-0">
                      <h3 className="m-0 mb-1.5 text-sm font-bold break-words text-brand-navy">
                        {t('blockHeading', { name: block.name, first: block.first, last: block.last })}
                      </h3>
                      <div className={GRID}>
                        {block.spaces.map((space) => (
                          <SpaceCell key={space.code} space={space} highlighted={space.code === highlight} />
                        ))}
                      </div>
                    </section>
                  ))
                ) : (
                  <Skeleton />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      {dimmed ? (
        <p className="absolute top-3 left-1/2 m-0 -translate-x-1/2 rounded-control bg-surface px-3 py-1 text-sm font-semibold text-ink shadow-md">
          {t('updating')}
        </p>
      ) : null}
    </div>
  );
}
