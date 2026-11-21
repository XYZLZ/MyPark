import { formatCountdown } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { Icon } from '@/features/lot/components/icons';
import type { Locale } from '@/i18n/routing';
import { formatClock } from '@/lib/format/time';

// Navy while there is time, the stale tint in the last minute, closed at zero; the label changes too (design 9).
const TONES = {
  running: { box: 'bg-brand-navy text-white', muted: 'text-on-navy-muted' },
  lastMinute: { box: 'bg-status-stale-tint text-status-stale', muted: 'text-status-stale' },
  zero: { box: 'bg-status-closed-tint text-status-closed', muted: 'text-status-closed' },
} as const;

/** The visual m:ss is not a live region; the full sentence is its label (M3C-30). */
export function CountdownCard({ seconds, dueAt }: { seconds: number; dueAt: string }) {
  const t = useTranslations('pay.countdown');
  const locale = useLocale() as Locale;
  const tone = seconds === 0 ? 'zero' : seconds <= 60 ? 'lastMinute' : 'running';
  const { box, muted } = TONES[tone];
  const label = tone === 'zero' ? t('zero') : tone === 'lastMinute' ? t('lastMinute') : t('held');

  return (
    <div
      role="timer"
      aria-live="off"
      aria-label={t('label', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })}
      className={`flex flex-wrap items-center gap-3 rounded-panel px-4 py-3.5 shadow-sm ${box}`}
    >
      <Icon name="clock" className="size-7 shrink-0" />
      <div>
        <p className={`text-sm font-semibold ${muted}`}>{label}</p>
        <p className="text-[2rem] leading-none font-extrabold tabular-nums">{formatCountdown(seconds)}</p>
      </div>
      {tone === 'zero' ? null : (
        <p className={`ml-auto text-right text-[13px] ${muted}`}>
          {t('payBefore', { time: formatClock(dueAt, locale) })}
          <br />
          {t('release')}
        </p>
      )}
    </div>
  );
}
