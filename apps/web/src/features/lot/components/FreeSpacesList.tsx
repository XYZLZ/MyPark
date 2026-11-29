import type { LevelView } from '@mypark/contracts';
import { useTranslations } from 'next-intl';

/** The free bays of the selected level, grouped by block, as text for keyboard and screen-reader users. Native `<details>`: no script, opens with Enter or Space. */
export function FreeSpacesList({ level }: { level: LevelView | null }) {
  const t = useTranslations('spaces');
  const groups = (level?.blocks ?? [])
    .map((block) => ({ block, free: block.spaces.filter((space) => space.state === 'free' && !space.reserved).map((space) => (space.kind === 'accessible' ? t('accessibleCode', { code: space.code }) : space.code)) }))
    .filter((group) => group.free.length > 0);
  return (
    <details className="mt-1.5 text-sm">
      <summary className="min-h-11 cursor-pointer py-2.5 font-semibold text-brand-navy">{t('listFree')}</summary>
      <dl className="m-0">
        {groups.map(({ block, free }) => (
          <div key={block.code} className="mb-2 last:mb-0">
            <dt className="font-semibold">{t('blockHeading', { name: block.name, first: block.first, last: block.last })}</dt>
            <dd className="m-0 font-mono break-words">{free.join(', ')}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
