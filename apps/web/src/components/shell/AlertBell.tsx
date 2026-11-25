import { useTranslations } from 'next-intl';

const ICON = (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 0 0 4 0" />
  </svg>
);
const BOX = 'relative inline-flex size-11 items-center justify-center text-brand-navy';

/**
 * Count of open alerts. A plain status badge, not a link, until the alerts page ships (U6). An
 * unknown count (`null`) is not announced as a number: a neutral name and no live region.
 */
export function AlertBell({ count }: { count: number | null }) {
  const t = useTranslations('admin.bell');

  if (count === null) {
    return (
      <span className={BOX}>
        {ICON}
        <span className="sr-only">{t('unknown')}</span>
      </span>
    );
  }

  return (
    <span role="status" aria-label={t('label', { count })} className={BOX}>
      {ICON}
      {count > 0 ? (
        <span aria-hidden="true" className="absolute top-1 right-1 min-w-5 rounded-full bg-danger px-1 text-center text-xs leading-5 font-bold text-white">
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
    </span>
  );
}
