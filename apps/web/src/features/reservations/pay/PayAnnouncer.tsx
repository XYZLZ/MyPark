import { crossedThreshold } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

const KEYS = { 300: 'min5', 60: 'min1', 0: 'zero' } as const;

/**
 * One polite announcer for the pay step (ruling C7): the start sentence on mount, then only the
 * 5 min, 1 min and 0 thresholds (M3C-30). At 0 with a payment in process it never says "expired".
 */
export function PayAnnouncer({ seconds, processing }: { seconds: number; processing: boolean }) {
  const t = useTranslations('pay');
  const [seen, setSeen] = useState(seconds);
  const [message, setMessage] = useState('');

  // Screen readers skip a live region's first content, so the region mounts empty and then speaks.
  useEffect(() => {
    const timer = setTimeout(() => setMessage((current) => current || t('announce.start')), 0);
    return () => clearTimeout(timer);
  }, [t]);

  // Adjusting state while rendering: compare with the last second seen.
  if (seconds !== seen) {
    setSeen(seconds);
    const crossed = crossedThreshold(seen, seconds);
    if (crossed !== null) setMessage(crossed === 0 && processing ? t('stillProcessingTitle') : t(`announce.${KEYS[crossed]}`));
  }

  return (
    <p aria-live="polite" className="sr-only">
      {message}
    </p>
  );
}
