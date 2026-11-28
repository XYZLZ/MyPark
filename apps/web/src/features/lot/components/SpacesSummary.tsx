import type { LevelView } from '@mypark/contracts';
import { useTranslations } from 'next-intl';

/** The sentences screen readers get instead of the cells, and the note that says where the map comes from (M2B-22). */
export function SpacesSummary({ level, layout }: { level: LevelView | null; /** All levels, for the lot-wide free count. */ layout: readonly LevelView[] | null }) {
  const t = useTranslations('spaces');
  const counts = level?.counts ?? { free: 0, occupied: 0, outOfService: 0, total: 0 };
  const lotFree = (layout ?? []).reduce((sum, item) => sum + item.counts.free, 0);
  const lotTotal = (layout ?? []).reduce((sum, item) => sum + item.counts.total, 0);
  return (
    <>
      <p className="m-0 mt-3 text-center text-sm text-ink-muted">{t('note')}</p>
      {level ? <p className="m-0 mt-2.5 font-semibold">{t('levelSummary', { level: level.name, free: counts.free, total: counts.total })}</p> : null}
      {layout ? <p className="m-0 mt-1">{t('lotSummary', { free: lotFree, total: lotTotal })}</p> : null}
      <p className="m-0 mt-1">{t('summary', { free: counts.free, occupied: counts.occupied, oos: counts.outOfService })}</p>
    </>
  );
}
