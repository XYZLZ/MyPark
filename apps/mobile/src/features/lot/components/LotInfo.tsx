import { WEEKDAYS, type Lot } from '@mypark/contracts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { weekdayKey } from '@/lib/format/time';

/** `map_url` comes from the API; only an absolute http(s) URL becomes a link. */
const isWebUrl = (value: string) => /^https?:\/\//i.test(value);

/** The seven days with today marked. Display only: nothing here gates booking (M4-33). */
function WeeklyHours({ weekly }: { weekly: NonNullable<Lot['opening_hours']['weekly']> }) {
  const { t } = useTranslation();
  const [today] = useState(() => weekdayKey(Date.now()));
  return (
    <View>
      {WEEKDAYS.map((day) => {
        const hours = weekly[day];
        const isToday = day === today;
        return (
          <View
            key={day}
            accessible
            testID={`hours-${day}`}
            accessibilityState={{ selected: isToday }}
            className={`flex-row items-baseline justify-between gap-3 rounded-lg px-2 py-1 ${isToday ? 'bg-brand-sky' : ''}`}
          >
            <AppText weight={isToday ? 'bold' : 'regular'} className="shrink-0">
              {t(`lot.hours.weekly.${day}`)}
            </AppText>
            <AppText weight={isToday ? 'bold' : 'regular'} className="min-w-0 flex-1 text-right">
              {'closed' in hours ? t('lot.hours.closedDay') : t('lot.hours.range', { open: hours.open, close: hours.close })}
            </AppText>
          </View>
        );
      })}
    </View>
  );
}

/** Address, hours and the Maps link (M2B-25). The link opens the maps app and says so in its hint. */
export function LotInfo({ lot }: { lot: Lot }) {
  const { t } = useTranslation();
  return (
    <View className="gap-3 rounded-panel border border-hairline bg-surface p-4">
      <AppText accessibilityRole="header" weight="bold" variant="title" className="text-brand-navy">
        {t('lot.info')}
      </AppText>
      <View>
        <AppText weight="bold" variant="caption" className="text-brand-navy">
          {t('lot.address')}
        </AppText>
        <AppText>{lot.address}</AppText>
      </View>
      <View>
        <AppText weight="bold" variant="caption" className="text-brand-navy">
          {t('lot.hours.label')}
        </AppText>
        {lot.opening_hours.always_open ? (
          <AppText>{t('lot.hours.alwaysOpen')}</AppText>
        ) : lot.opening_hours.weekly ? (
          <WeeklyHours weekly={lot.opening_hours.weekly} />
        ) : (
          <AppText>{t('lot.hours.varies')}</AppText>
        )}
      </View>
      {isWebUrl(lot.map_url) ? (
        <Button
          variant="outline"
          role="link"
          label={t('lot.openInMaps')}
          hint={t('home.openInMapsHint')}
          icon={<PinMark />}
          onPress={() => void Linking.openURL(lot.map_url).catch(() => {})}
        />
      ) : null}
    </View>
  );
}

/** A small map pin drawn with Views. Decoration. */
function PinMark() {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="h-5 w-5 items-center justify-center rounded-full border-2 border-brand-navy">
      <View className="h-1.5 w-1.5 rounded-full bg-brand-navy" />
    </View>
  );
}
