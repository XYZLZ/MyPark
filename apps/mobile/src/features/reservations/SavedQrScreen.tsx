import type { SavedQrRecord } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { savedQr } from '@/services/savedQr';
import { useAuthStore } from '@/store/auth';

import { OfflineBar, SavedQrList } from './OfflineReservations';

const NONE: SavedQrRecord[] = [];

/**
 * The saved QR without a session (M3C-28): opened from the restore-failed screen on a cold start with no network, it reads
 * the payload's own user (ruling C12) and shows only the QRs and their summary. It sits outside the auth guards, so it
 * watches the status itself: once the session is known to be over (signed out), nothing is shown and it leaves.
 */
export function SavedQrScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const status = useAuthStore((s) => s.status);
  const userId = useAuthStore((s) => (s.status === 'signedIn' ? (s.user?.id ?? null) : null));
  const allowed = status === 'restoreFailed' || status === 'signedIn';
  const saved = useQuery({
    queryKey: ['saved-qr', 'cold-start', status, userId],
    queryFn: () => savedQr.readForColdStart(Date.now()),
    enabled: allowed,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const records = allowed ? saved.data : NONE;

  // Opened by a deep link or after a reload there may be nothing to go back to: the root route picks the screen then.
  const leave = useCallback(() => (router.canGoBack() ? router.back() : router.replace('/')), [router]);
  useEffect(() => {
    if (!allowed) router.replace('/');
    else if (records?.length === 0) leave();
  }, [allowed, records, router, leave]);

  return (
    <ScreenScroll>
      {records && records.length > 0 ? (
        <>
          <View className="overflow-hidden rounded-xl">
            <OfflineBar />
          </View>
          <SavedQrList records={records} />
          <AppText variant="caption" className="text-center">
            {t('reservations.offline.note')}
          </AppText>
          <Button variant="outline" label={t('reservations.offline.back')} onPress={leave} />
        </>
      ) : null}
    </ScreenScroll>
  );
}
