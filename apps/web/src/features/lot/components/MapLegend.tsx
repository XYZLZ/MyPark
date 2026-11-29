import { useTranslations } from 'next-intl';
import { AccessMark, CarShape, ReservedMark, YoursMark } from './SpaceCell';

const SWATCH = 'relative inline-grid aspect-[3/4] w-4 shrink-0 place-items-center rounded-[3px]';

/** One line that repeats each cell shape with its text (design §9.3). Visible to screen readers: it is plain text. */
export function MapLegend({ showYours = false }: { showYours?: boolean }) {
  const t = useTranslations('spaces.legend');
  return (
    <ul className="m-0 mt-3.5 flex list-none flex-wrap justify-center gap-x-5.5 gap-y-2 p-0 text-sm">
      <li className="inline-flex items-center gap-2">
        <i aria-hidden="true" className={`${SWATCH} bg-surface shadow-[inset_0_0_0_2px_var(--color-status-open)]`} />
        {t('free')}
      </li>
      <li className="inline-flex items-center gap-2">
        <i aria-hidden="true" className={`${SWATCH} bg-lot-concrete`}>
          <CarShape />
        </i>
        {t('occupied')}
      </li>
      <li className="inline-flex items-center gap-2">
        <i aria-hidden="true" className={`${SWATCH} bg-space-reserved-tint shadow-[inset_0_0_0_2px_var(--color-space-reserved)]`}>
          <ReservedMark />
        </i>
        {t('reserved')}
      </li>
      <li className="inline-flex items-center gap-2">
        <i
          aria-hidden="true"
          style={{ backgroundImage: 'repeating-linear-gradient(45deg, var(--color-surface) 0 3px, var(--color-hairline) 3px 5px)' }}
          className={`${SWATCH} text-[0.6rem] leading-none font-extrabold text-ink shadow-[inset_0_0_0_1px_var(--color-ink-muted)]`}
        >
          ×
        </i>
        {t('outOfService')}
      </li>
      <li className="inline-flex items-center gap-2">
        <AccessMark className="size-4 shrink-0" />
        {t('accessible')}
      </li>
      {showYours ? (
        <li className="inline-flex items-center gap-2">
          <i aria-hidden="true" className={`${SWATCH} bg-surface outline-3 outline-offset-1 outline-space-reserved`}>
            <YoursMark className="absolute inset-[18%] size-auto" />
          </i>
          {t('yours')}
        </li>
      ) : null}
    </ul>
  );
}
