import type { SavedQrRecord } from '@mypark/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Platform, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { formatClock, formatClockAt, formatDate } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';
import { savedQr } from '@/services/savedQr';

import { QrBlock } from './qr/QrBlock';
import { useEdgeClock } from './useEdgeClock';
import { probeOnce } from './useOfflineProbe';

/** The offline bar (mockup 2c): a crossed-out signal drawn with views, decorative, and the text that says it. */
export function OfflineBar() {
  const { t } = useTranslation();
  const label = t('qr.savedOffline');
  // Android reads the live region; iOS needs an explicit announcement (as Banner does).
  useEffect(() => {
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(label);
  }, [label]);
  return (
    <View accessibilityRole="text" accessibilityLiveRegion="polite" className="flex-row items-center gap-2 bg-status-closed px-4 py-3">
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="h-4 w-4 items-center justify-center">
        <View className="h-4 w-4 rounded-full border-2 border-white" />
        <View className="absolute h-5 w-0.5 rotate-45 bg-white" />
      </View>
      <AppText weight="bold" className="min-w-0 flex-1 text-white">
        {label}
      </AppText>
    </View>
  );
}

function Line({ label, children }: { label: string; children: string }) {
  return (
    <View className="flex-row items-baseline justify-between gap-3">
      <AppText variant="caption" className="shrink-0">
        {label}
      </AppText>
      <AppText weight="semibold" className="min-w-0 flex-1 text-right">
        {children}
      </AppText>
    </View>
  );
}

/**
 * Saved records as the device last saw them: the QR in its phase and the summary (M3C-1, design 6.3). The clock moves at each
 * record's window edges, so a QR saved before its window opens on time with no connection.
 * Callers pass only records from `savedQr.read` or `savedQr.readForColdStart` (QrBlock does not check the user).
 */
export function SavedQrList({ records }: { records: SavedQrRecord[] }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  const now = useEdgeClock(records.flatMap((r) => [r.entry_valid_from, r.entry_valid_until]));
  return records.map((r) => (
    <View key={r.reservation_id} className="gap-3 rounded-xl border border-hairline bg-surface p-4">
      <QrBlock record={r} now={now} />
      <View className="gap-1">
        <Line label={t('reservations.arrival')}>{`${formatDate(r.arrival_at, language)}, ${formatClock(r.arrival_at, language)}`}</Line>
        <Line label={t('reservations.vehicle')}>{r.plate_display}</Line>
        <Line label={t('reservations.offline.status')}>{t(`reservations.status.${r.status}`)}</Line>
      </View>
      <AppText variant="caption">
        {t('reservations.window', { from: formatClockAt(r.entry_valid_from, language), to: formatClockAt(r.entry_valid_until, language) })}
      </AppText>
    </View>
  ));
}

/**
 * Mis reservas with no connection (design 6.3): the saved QRs and their summary, nothing else. History, cancel, change vehicle
 * and Reservar need the server and are not shown. "Reintentar" runs one probe; a success brings the online screen back.
 */
export function OfflineReservations({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [probing, setProbing] = useState(false);
  // The token stays only while the screen is up (gcTime 0) and the key carries no token.
  const saved = useQuery({
    queryKey: ['saved-qr', userId, 'offline'],
    queryFn: () => savedQr.read(userId, Date.now()),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });

  async function retry() {
    if (probing) return;
    setProbing(true);
    try {
      await probeOnce(queryClient);
    } finally {
      setProbing(false);
    }
  }

  if (saved.data === undefined) return <ScreenScroll edge="tabBar" header="stack">{null}</ScreenScroll>;

  if (saved.data.length === 0) {
    return (
      <ScreenScroll edge="tabBar" header="stack">
        <EmptyState
          title={t('reservations.offline.empty')}
          body={t('reservations.offline.note')}
          action={<Button variant="primary" label={t('reservations.retry')} loading={probing} onPress={() => void retry()} />}
        />
      </ScreenScroll>
    );
  }

  return (
    <ScreenScroll edge="tabBar" banner={<OfflineBar />}>
      <SavedQrList records={saved.data} />
      <AppText variant="caption" className="text-center">
        {t('reservations.offline.note')}
      </AppText>
      <Button variant="outline" label={t('reservations.offline.retry')} loading={probing} onPress={() => void retry()} />
    </ScreenScroll>
  );
}
