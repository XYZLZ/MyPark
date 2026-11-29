import type { LevelView } from '@mypark/contracts';
import { useTranslations } from 'next-intl';

/**
 * The sentences screen readers get instead of the cells, and the note that says where the map comes from (M2B-22).
 * Reserved spaces count apart from free ones, so free + reserved + occupied + out of service = total.
 */
export function SpacesSummary({
  level,
  layout,
  highlight,
}: {
  level: LevelView | null;
  /** All levels, for the lot-wide free count. */
  layout: readonly LevelView[] | null;
  /** The code of the driver's own space; named under the summary when it is on this level. */
  highlight?: string;
}) {
  const t = useTranslations('spaces');
  const counts = level?.counts ?? { free: 0, reserved: 0, occupied: 0, outOfService: 0, total: 0 };
  const lotFree = (layout ?? []).reduce((sum, item) => sum + item.counts.free, 0);
  const lotTotal = (layout ?? []).reduce((sum, item) => sum + item.counts.total, 0);
  const mine = level !== null && highlight !== undefined && level.blocks.some((block) => block.spaces.some((space) => space.code === highlight));
  const levelLine = level
    ? counts.reserved > 0
      ? t('levelSummaryReserved', { level: level.name, free: counts.free, reserved: counts.reserved, total: counts.total })
      : t('levelSummary', { level: level.name, free: counts.free, total: counts.total })
    : null;
  const sensors =
    counts.reserved > 0
      ? t('summaryReserved', { free: counts.free, reserved: counts.reserved, occupied: counts.occupied, oos: counts.outOfService })
      : t('summary', { free: counts.free, occupied: counts.occupied, oos: counts.outOfService });
  return (
    <>
      <p className="m-0 mt-3 text-center text-sm text-ink-muted">{t('note')}</p>
      {levelLine ? <p className="m-0 mt-2.5 font-semibold">{levelLine}</p> : null}
      {mine ? <p className="m-0 mt-1 font-semibold text-space-reserved">{t('yourSpace', { code: highlight })}</p> : null}
      {layout ? <p className="m-0 mt-1">{t('lotSummary', { free: lotFree, total: lotTotal })}</p> : null}
      <p className="m-0 mt-1">{sensors}</p>
    </>
  );
}
