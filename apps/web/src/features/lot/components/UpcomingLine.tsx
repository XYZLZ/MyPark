import { useTranslations } from 'next-intl';

/** "{count} reservations arriving in the next 2 h" (FR-AVAIL-6, ruling C4: one key, no plural forms). Nothing at zero. */
export function UpcomingLine({ count, className = '' }: { count: number; className?: string }) {
  const t = useTranslations('availability');
  if (!(count > 0)) return null;
  return <p className={`text-sm text-ink-muted ${className}`.trim()}>{t('upcoming', { count })}</p>;
}
