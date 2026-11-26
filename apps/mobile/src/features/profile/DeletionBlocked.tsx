import type { DeletionBlockReason } from '@mypark/contracts';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { bannerBoxClass, useAnnounceOnIos } from '@/components/ui/Banner';
import { TextLink } from '@/components/ui/TextLink';

/** Why the account cannot be deleted yet, in the order the server reports the reasons. */
export function DeletionBlocked({ reasons }: { reasons: readonly DeletionBlockReason[] }) {
  const { t } = useTranslation();
  const router = useRouter();
  useAnnounceOnIos([t('errors.account.deletion_blocked'), ...reasons.map((reason) => t(`errors.account.deletion_blocked_reasons.${reason}`))].join(' '));

  return (
    <View testID="banner" accessible={false} accessibilityRole="alert" accessibilityLiveRegion="polite" className={`gap-2 ${bannerBoxClass('error')}`}>
      <AppText weight="bold" className="text-danger">
        {t('errors.account.deletion_blocked')}
      </AppText>
      {reasons.map((reason) => (
        <View key={reason}>
          <AppText testID="deletion-reason" className="text-danger">
            {t(`errors.account.deletion_blocked_reasons.${reason}`)}
          </AppText>
          {reason === 'active_reservation' ? <TextLink label={t('nav.reservations')} onPress={() => router.push('/(tabs)/reservations')} /> : null}
        </View>
      ))}
    </View>
  );
}
