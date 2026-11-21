import { lotDayKey, lotInstant, LOT_TIME_ZONE } from '@mypark/contracts';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { AppLanguage } from '@/lib/i18n';

const DAY_MS = 24 * 60 * 60_000;

type Props = {
  /** Lot-local `YYYY-MM-DD` keys, today first (`dayChips(now)`). */
  days: string[];
  /** The picked day key. */
  value: string;
  onChange: (day: string) => void;
  /** Epoch ms; decides which chips read Hoy and Mañana. */
  now: number;
};

/** Weekday, day and month of a lot day, in lot time, without dots (`lun`, `1`, `dic`). */
function dayParts(day: string, language: AppLanguage): { weekday: string; dom: string; month: string } {
  const parts = new Intl.DateTimeFormat(language, { weekday: 'short', day: 'numeric', month: 'short', timeZone: LOT_TIME_ZONE }).formatToParts(
    lotInstant(day, 12, 0),
  );
  const get = (type: string) => (parts.find((p) => p.type === type)?.value ?? '').replace(/\./g, '');
  return { weekday: get('weekday'), dom: get('day'), month: get('month') };
}

/**
 * The arrival day as a wrapping row of chips (never a horizontal scroll, M2B-52). Each chip is a radio: "Hoy" and "Mañana"
 * are followed by their date, the other days read weekday over day and month.
 */
export function DateChips({ days, value, onChange, now }: Props) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  const today = lotDayKey(now);
  const tomorrow = lotDayKey(now + DAY_MS);

  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={t('reserve.date.label')} className="flex-row flex-wrap gap-2">
      {days.map((day) => {
        const { weekday, dom, month } = dayParts(day, language);
        const [primary, secondary] =
          day === today
            ? [t('reserve.date.today'), `${weekday} ${dom}`]
            : day === tomorrow
              ? [t('reserve.date.tomorrow'), `${weekday} ${dom}`]
              : [weekday, `${dom} ${month}`];
        const checked = day === value;
        return (
          <Pressable
            key={day}
            accessibilityRole="radio"
            accessibilityState={{ checked }}
            accessibilityLabel={`${primary}, ${secondary}`}
            onPress={() => onChange(day)}
            className={`min-h-12 min-w-16 items-center justify-center rounded-control border px-3 py-1.5 focus:border-2 focus:border-brand-navy ${
              checked ? 'border-brand-navy bg-brand-sky' : 'border-control-line bg-surface'
            }`}
          >
            <AppText weight="semibold" className={`text-center text-sm leading-tight ${checked ? 'text-brand-navy' : 'text-ink'}`}>
              {primary}
            </AppText>
            <AppText variant="caption" className={`text-center text-xs ${checked ? 'text-brand-navy' : 'text-ink-muted'}`}>
              {secondary}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}
