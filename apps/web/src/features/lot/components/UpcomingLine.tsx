import { useLocale, useTranslations } from 'next-intl';

/** "{count} reservations arrive in the next 2 h" (FR-AVAIL-6), singular at one by the locale's plural rules. Nothing at zero. */
export function UpcomingLine({ count, className = '' }: { count: number; className?: string }) {
  const t = useTranslations('availability');
  const locale = useLocale();
  if (!(count > 0)) return null;
  const key = new Intl.PluralRules(locale).select(count) === 'one' ? 'upcoming_one' : 'upcoming_other';
  return <p className={`text-sm text-ink-muted ${className}`.trim()}>{t(key, { count })}</p>;
}
