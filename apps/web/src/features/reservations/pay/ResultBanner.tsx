import type { PayFlow } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import type { RefObject } from 'react';
import { Button, buttonClass } from '@/components/ui/Button';
import { Link } from '@/i18n/navigation';
import { ReserveNotice } from '../reserve/ReserveNotice';

/**
 * What the last answer means for the driver, if anything. Declines and failures are alerts whose title
 * takes focus; a payment in process is a status.
 */
export function ResultBanner({
  view,
  state,
  titleRef,
  onRefresh,
}: {
  view: PayFlow['phase'];
  state: PayFlow;
  titleRef: RefObject<HTMLElement | null>;
  onRefresh: () => void;
}) {
  const t = useTranslations('pay');
  switch (view) {
    case 'ready':
      if (state.notice === 'rate_limited') {
        return <ReserveNotice tone="stale" titleRef={titleRef} title={t('rateLimited', { minutes: state.rateLimitMinutes ?? 1 })} />;
      }
      return state.notice === 'key_reused' ? <ReserveNotice tone="danger" titleRef={titleRef} title={t('keyReused')} /> : null;
    case 'processing':
      return (
        <div role="status" className="grid justify-items-center gap-2.5 rounded-panel bg-surface p-5 text-center shadow-sm">
          <span aria-hidden="true" className="size-13 animate-spin rounded-full border-5 border-brand-sky-strong border-t-brand-navy" />
          <strong className="text-lg text-brand-navy">{t('processing')}</strong>
          <span className="text-sm text-ink-muted">{t('processingBody')}</span>
        </div>
      );
    case 'declined': {
      const reason = state.failureCode === 'card_not_supported' ? 'card_not_supported' : 'card_declined';
      return (
        <ReserveNotice tone="danger" titleRef={titleRef} title={t('declined.title')}>
          {t(`declined.${reason}`)}
        </ReserveNotice>
      );
    }
    case 'not_submitted':
      return (
        <ReserveNotice tone="stale" titleRef={titleRef} title={t('notSubmitted')}>
          {t('notSubmittedBody')}
        </ReserveNotice>
      );
    case 'network':
      return (
        <ReserveNotice tone="danger" titleRef={titleRef} title={t('networkTitle')}>
          {t('network')}
        </ReserveNotice>
      );
    case 'still_processing':
      return (
        <ReserveNotice
          tone="stale"
          role="status"
          titleRef={titleRef}
          title={t('stillProcessingTitle')}
          action={
            <Button variant="outline" className="h-10 px-4 text-sm" onClick={onRefresh}>
              {t('refresh')}
            </Button>
          }
        >
          {t('stillProcessing')}
        </ReserveNotice>
      );
    case 'expired':
      return (
        <ReserveNotice
          tone="closed"
          titleRef={titleRef}
          title={t('expiredTitle')}
          action={
            <Link href="/reservations/new" className={`${buttonClass('primary')} h-10 px-4 text-sm`}>
              {t('reserveAgain')}
            </Link>
          }
        >
          {t('expired')}
        </ReserveNotice>
      );
    default:
      return null;
  }
}
