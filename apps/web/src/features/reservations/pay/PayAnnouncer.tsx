import { crossedThreshold } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

const KEYS = { 300: 'min5', 60: 'min1' } as const;

/** What 0:00 means right now: a payment in process, an attempt still unanswered, or time over. */
export type ZeroMeaning = 'processing' | 'unanswered' | 'over';

/**
 * One polite announcer for the pay step (ruling C7): the start sentence with the minutes left, then
 * only the 5 min, 1 min and 0 thresholds (M3C-30). At 0 it never says "expired" while a payment may
 * be in process, and stays quiet while an unanswered attempt is being checked.
 */
export function PayAnnouncer({ seconds, zero }: { seconds: number; zero: ZeroMeaning }) {
  const t = useTranslations('pay');
  const locale = useLocale();
  const [seen, setSeen] = useState(seconds);
  const [message, setMessage] = useState('');

  // Screen readers skip a live region's first content, so the region mounts empty and then speaks.
  const [startMinutes] = useState(() => Math.ceil(seconds / 60));
  // With no time left there is nothing to start; the plural form follows the locale (1 minuto, 2 minutos).
  useEffect(() => {
    if (startMinutes === 0) return;
    const key = new Intl.PluralRules(locale).select(startMinutes) === 'one' ? 'announce.start_one' : 'announce.start_other';
    const timer = setTimeout(() => setMessage((current) => current || t(key, { count: startMinutes })), 0);
    return () => clearTimeout(timer);
  }, [t, locale, startMinutes]);

  // Adjusting state while rendering: compare with the last second seen.
  if (seconds !== seen) {
    setSeen(seconds);
    const crossed = crossedThreshold(seen, seconds);
    if (crossed === 300 || crossed === 60) setMessage(t(`announce.${KEYS[crossed]}`));
    else if (crossed === 0 && zero !== 'unanswered') setMessage(zero === 'processing' ? t('stillProcessingTitle') : t('announce.zero'));
  }

  return (
    <p aria-live="polite" className="sr-only">
      {message}
    </p>
  );
}
