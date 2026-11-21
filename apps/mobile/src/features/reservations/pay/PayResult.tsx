import type { PayFlow } from '@mypark/contracts';
import { useEffect } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, ActivityIndicator, Platform, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { tokens } from '@/design/tokens';

import { ReserveNotice } from '../reserve/ReserveNotice';

type Props = { view: PayFlow['phase']; state: PayFlow; onRefresh: () => void; onReserveAgain: () => void };

/** The title each view speaks, if it shows a banner. */
function titleOf(view: PayFlow['phase'], state: PayFlow, t: TFunction): string | null {
  switch (view) {
    case 'ready':
      if (state.notice === 'rate_limited') return t('pay.rateLimited', { minutes: state.rateLimitMinutes ?? 1 });
      return state.notice === 'key_reused' ? t('pay.keyReused') : null;
    case 'processing':
      return t('pay.processing');
    case 'declined':
      return t('pay.declined.title');
    case 'not_submitted':
      return t('pay.notSubmitted');
    case 'network':
      return t('pay.networkTitle');
    case 'still_processing':
      return t('pay.stillProcessingTitle');
    case 'expired':
      return t('pay.expiredTitle');
    default:
      return null;
  }
}

/**
 * What the last answer means for the driver, if anything. Failures are alerts; a payment in process is not. Android reads
 * the live region; iOS needs the announcement (as `Banner` does).
 */
export function PayResult({ view, state, onRefresh, onReserveAgain }: Props) {
  const { t } = useTranslation();
  const title = titleOf(view, state, t);

  useEffect(() => {
    if (title && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(title);
  }, [title]);

  if (!title) return null;
  switch (view) {
    case 'ready':
      return <ReserveNotice tone={state.notice === 'rate_limited' ? 'stale' : 'danger'} title={title} />;
    case 'processing':
      return (
        <View accessible accessibilityLiveRegion="polite" className="items-center gap-2 rounded-panel border border-hairline bg-surface p-5">
          <ActivityIndicator size="large" color={tokens.brandNavy} />
          <AppText weight="bold" variant="title" className="text-center text-brand-navy">
            {title}
          </AppText>
          <AppText variant="caption" className="text-center">
            {t('pay.processingBody')}
          </AppText>
        </View>
      );
    case 'declined':
      return (
        <ReserveNotice
          tone="danger"
          title={title}
          body={t(state.failureCode === 'card_not_supported' ? 'pay.declined.card_not_supported' : 'pay.declined.card_declined')}
        />
      );
    case 'not_submitted':
      return <ReserveNotice tone="stale" title={title} body={t('pay.notSubmittedBody')} />;
    case 'network':
      return <ReserveNotice tone="danger" title={title} body={t('pay.network')} />;
    case 'still_processing':
      return (
        <ReserveNotice
          tone="stale"
          status
          title={title}
          body={t('pay.stillProcessing')}
          action={<Button variant="outline" label={t('pay.refresh')} onPress={onRefresh} />}
        />
      );
    default:
      return (
        <ReserveNotice
          tone="closed"
          title={title}
          body={t('pay.expired')}
          action={<Button variant="primary" label={t('pay.reserveAgain')} onPress={onReserveAgain} />}
        />
      );
  }
}
