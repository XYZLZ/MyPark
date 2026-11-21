import type { Receipt } from '@mypark/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { Skeleton } from '@/components/ui/Skeleton';
import { paymentKeys } from '@/features/reservations/keys';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatDate } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';
import { useConnectivity } from '@/services/connectivity';

import { listPayments } from './api';

const BRANDS = { visa: 'Visa', mastercard: 'Mastercard', amex: 'Amex' } as const;

// Full class names, never built from the status: Uniwind only keeps what it can read.
// Tones follow the reservation pills: paid open, pending stale, refunded navy on sky, failed closed.
const TONES: Record<Receipt['status'], { tint: string; ink: string }> = {
  succeeded: { tint: 'bg-status-open-tint', ink: 'text-status-open' },
  pending: { tint: 'bg-status-stale-tint', ink: 'text-status-stale' },
  refunded: { tint: 'bg-brand-sky-strong', ink: 'text-brand-navy' },
  failed: { tint: 'bg-status-closed-tint', ink: 'text-status-closed' },
};

/** Brand and last four digits only; nothing else about the card is ever shown. */
function methodText(r: Receipt, t: (key: string) => string): string {
  if (r.method === 'cash') return t('receipts.method.cash');
  if (r.method === 'none') return t('receipts.method.none');
  const brand = r.card_brand && r.card_brand !== 'other' ? BRANDS[r.card_brand] : t('receipts.method.card');
  return r.card_last4 ? `${brand} ···· ${r.card_last4}` : brand;
}

function RefundLine({ receipt }: { receipt: Receipt }) {
  const { t, i18n } = useTranslation();
  const { refund } = receipt;
  if (!refund) return null;
  const text =
    refund.status === 'succeeded' && refund.succeeded_at
      ? t('receipts.refund.succeededOn', { date: formatDate(refund.succeeded_at, i18n.language as AppLanguage) })
      : t(`receipts.refund.${refund.status}`);
  return (
    <AppText variant="caption" weight="semibold" className={refund.status === 'failed' ? 'text-status-full' : 'text-status-open'}>
      {text}
    </AppText>
  );
}

function ReceiptCard({ receipt }: { receipt: Receipt }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  const amount = formatMoney(receipt.amount_cents, language, (value) => t('money.dop', { amount: value }));
  const when = `${formatDate(receipt.created_at, language)}, ${formatClock(receipt.created_at, language)}`;
  const meta = [when, methodText(receipt, t), receipt.receipt_no].filter(Boolean).join(' · ');
  const struck = receipt.status === 'refunded' || receipt.status === 'failed';
  return (
    <View className="gap-1 border-b border-hairline px-4 py-3 last:border-b-0">
      <View className="flex-row items-start justify-between gap-3">
        <AppText weight="bold" className="min-w-0 flex-1">
          {t(`receipts.kind.${receipt.kind}`)}
        </AppText>
        <AppText weight="bold" className={struck ? 'text-ink-muted line-through' : 'text-brand-navy'}>
          {amount}
        </AppText>
      </View>
      <View className={`min-h-8 self-start rounded-full px-3 py-1 ${TONES[receipt.status].tint}`}>
        <AppText weight="bold" variant="caption" className={TONES[receipt.status].ink}>
          {t(`receipts.status.${receipt.status}`)}
        </AppText>
      </View>
      <AppText variant="caption">{meta}</AppText>
      <RefundLine receipt={receipt} />
    </View>
  );
}

function Body() {
  const { t } = useTranslation();
  const payments = useInfiniteQuery({
    queryKey: paymentKeys.all,
    queryFn: ({ pageParam }) => listPayments({ cursor: pageParam }),
    // A null cursor is the first page; the API call leaves `cursor` out then.
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of the paged query can return one row on two pages: keep the first.
  const items = [...new Map((payments.data?.pages ?? []).flatMap((p) => p.items).map((r) => [r.id, r] as const)).values()];

  if (payments.isPending) {
    return (
      <View accessible accessibilityRole="progressbar" accessibilityLabel={t('receipts.loading')} className="gap-3">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </View>
    );
  }
  if (items.length === 0 && payments.isError) {
    return (
      <>
        <Banner tone="error">{t('receipts.loadError')}</Banner>
        <Button variant="outline" label={t('receipts.retry')} loading={payments.isFetching} onPress={() => void payments.refetch()} />
      </>
    );
  }
  if (items.length === 0) return <AppText variant="caption">{t('receipts.empty')}</AppText>;
  return (
    <>
      <View className="overflow-hidden rounded-2xl bg-surface">
        {items.map((r) => (
          <ReceiptCard key={r.id} receipt={r} />
        ))}
      </View>
      {payments.isFetchNextPageError ? <Banner tone="error">{t('receipts.loadError')}</Banner> : null}
      {payments.hasNextPage ? (
        <Button variant="outline" label={t('receipts.loadMore')} loading={payments.isFetchingNextPage} onPress={() => void payments.fetchNextPage()} />
      ) : null}
    </>
  );
}

/** Receipts (M3C-25): the driver's payments, newest first, 20 at a time. No detail screen; offline it says so and asks for nothing. */
export function ReceiptsScreen() {
  const { t } = useTranslation();
  const online = useConnectivity() === 'online';
  return (
    <ScreenScroll edge="tabBar" header="stack">
      {online ? <Body /> : <AppText variant="caption">{t('receipts.offline')}</AppText>}
    </ScreenScroll>
  );
}
