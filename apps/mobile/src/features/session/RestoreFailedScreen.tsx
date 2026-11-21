import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { session } from '@/services/runtime';
import { savedQr } from '@/services/savedQr';

/**
 * Shown when the stored session could not be checked (offline, timeout, server trouble). The token is kept until Log out.
 * With a saved QR it also offers that QR (M3C-28): only whether one exists is kept here, never the token.
 */
export function RestoreFailedScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  const [hasSavedQr, setHasSavedQr] = useState(false);

  // Checked again on every focus: back from the saved-QR screen, a record pruned there no longer offers the button.
  useFocusEffect(
    useCallback(() => {
      let live = true;
      void savedQr.readForColdStart(Date.now()).then((records) => {
        if (live) setHasSavedQr(records.length > 0);
      });
      return () => {
        live = false;
      };
    }, []),
  );

  async function retry() {
    if (retrying) return;
    setRetrying(true);
    try {
      await session.restore();
    } finally {
      setRetrying(false);
    }
  }

  return (
    <ScreenScroll>
      <View className="gap-2 pt-8">
        <AppText accessibilityRole="header" weight="bold" variant="display">
          {t('restoreFailed.title')}
        </AppText>
        <AppText variant="body">{t('restoreFailed.body')}</AppText>
      </View>
      <Button variant="primary" label={t('common.retry')} loading={retrying} onPress={() => void retry()} />
      {hasSavedQr ? <Button variant="outline" label={t('qr.viewSaved')} onPress={() => router.push('/saved-qr')} /> : null}
      <Button variant="quiet" label={t('common.logOut')} disabled={retrying} onPress={() => void session.logout()} />
    </ScreenScroll>
  );
}
