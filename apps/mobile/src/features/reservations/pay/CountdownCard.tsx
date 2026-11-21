import { formatCountdown } from '@mypark/contracts';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { formatClock } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';

// Navy while there is time, the stale tint in the last minute, closed at zero; the label changes too (design 9).
// Full class names: Uniwind only keeps what it can read.
const TONES = {
  running: { box: 'bg-brand-navy', main: 'text-brand-primary-contrast', muted: 'text-on-navy-muted' },
  lastMinute: { box: 'bg-status-stale-tint', main: 'text-status-stale', muted: 'text-status-stale' },
  zero: { box: 'bg-status-closed-tint', main: 'text-status-closed', muted: 'text-status-closed' },
} as const;

/**
 * The time left to pay, at the top of the step. It is one element whose label is the full sentence, and it is never a live
 * region: a second-by-second change would flood the screen reader. The pay announcer speaks the thresholds (M3C-30).
 */
export function CountdownCard({ seconds, dueAt }: { seconds: number; dueAt: string }) {
  const { t, i18n } = useTranslation();
  const tone = seconds === 0 ? 'zero' : seconds <= 60 ? 'lastMinute' : 'running';
  const { box, main, muted } = TONES[tone];
  const title = tone === 'zero' ? t('pay.countdown.zero') : tone === 'lastMinute' ? t('pay.countdown.lastMinute') : t('pay.countdown.held');

  return (
    <View
      accessible
      accessibilityRole="timer"
      accessibilityLabel={`${title}. ${t('pay.countdown.label', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })}`}
      className={`flex-row flex-wrap items-center gap-3 rounded-panel px-4 py-3 ${box}`}
    >
      <View className="min-w-0 flex-1">
        <AppText weight="semibold" className={`text-sm ${muted}`}>
          {title}
        </AppText>
        <AppText weight="bold" className={`text-3xl ${main}`} style={{ fontVariant: ['tabular-nums'] }}>
          {formatCountdown(seconds)}
        </AppText>
      </View>
      {tone === 'zero' ? null : (
        <View className="min-w-0 flex-1 items-end">
          <AppText className={`text-right text-sm ${muted}`}>
            {t('pay.countdown.payBefore', { time: formatClock(dueAt, i18n.language as AppLanguage) })}
          </AppText>
          <AppText className={`text-right text-sm ${muted}`}>{t('pay.countdown.release')}</AppText>
        </View>
      )}
    </View>
  );
}
