import { useTranslations } from 'next-intl';

/**
 * Count of open alerts. A plain status badge, not a link, until the alerts page ships (U6). `null`
 * (not loaded yet) and 0 render the icon alone.
 */
export function AlertBell({ count }: { count: number | null }) {
  const t = useTranslations('admin.bell');
  const shown = count !== null && count > 0;

  return (
    <span
      role="status"
      aria-label={t('label', { count: count ?? 0 })}
      className="relative inline-flex size-11 items-center justify-center text-brand-navy"
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 0 0 4 0" />
      </svg>
      {shown ? (
        <span aria-hidden="true" className="absolute top-1 right-1 min-w-5 rounded-full bg-danger px-1 text-center text-xs leading-5 font-bold text-white">
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
    </span>
  );
}
