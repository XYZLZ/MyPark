import { crossedThreshold } from '@mypark/contracts';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo } from 'react-native';

/** What 0:00 means right now: a payment in process, an attempt still unanswered, or time over. */
export type ZeroMeaning = 'processing' | 'unanswered' | 'over';

const say = (message: string) => AccessibilityInfo.announceForAccessibility(message);

/**
 * The pay step's spoken countdown (M3C-30): the start sentence with the minutes left, then only the 5 min, 1 min and 0
 * thresholds. At 0 it never says the time is over while a payment may be in process, and stays quiet while an unanswered
 * attempt is being checked with the server. `quiet` (a confirmed payment) stops every announcement.
 */
export function usePayAnnouncer(seconds: number, zero: ZeroMeaning, quiet = false): void {
  const { t } = useTranslation();
  const started = useRef(false);
  const seen = useRef(seconds);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const minutes = Math.ceil(seen.current / 60);
    // With no time left there is nothing to start; i18next picks "minuto" or "minutos" from the count.
    if (minutes > 0) say(t('pay.announce.start', { count: minutes }));
  }, [t]);

  useEffect(() => {
    const crossed = crossedThreshold(seen.current, seconds);
    seen.current = seconds;
    if (quiet) return;
    if (crossed === 300) say(t('pay.announce.min5'));
    else if (crossed === 60) say(t('pay.announce.min1'));
    else if (crossed === 0 && zero !== 'unanswered') say(zero === 'processing' ? t('pay.stillProcessingTitle') : t('pay.announce.zero'));
  }, [seconds, zero, quiet, t]);
}
