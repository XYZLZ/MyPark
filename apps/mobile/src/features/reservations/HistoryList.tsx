import type { Reservation } from '@mypark/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatDate } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';

import { listReservations } from './api';
import { RefundLine } from './components/RefundLine';
import { ReservationStatusPill } from './components/ReservationStatusPill';
import { StaySummary } from './components/StaySummary';
import { reservationKeys } from './keys';

/** One past reservation: a single focusable group that opens its detail. */
function HistoryCard({ reservation }: { reservation: Reservation }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const language = i18n.language as AppLanguage;
  const when = `${formatDate(reservation.arrival_at, language)} · ${formatClock(reservation.arrival_at, language)}`;
  const fee = reservation.status === 'expired_unpaid' ? null : formatMoney(reservation.fee_cents, language, (amount) => t('money.dop', { amount }));
  const plate = reservation.vehicle.plate_display;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[when, t(`reservations.status.${reservation.status}`), plate, fee].filter(Boolean).join(', ')}
      accessibilityHint={t('reservations.table.viewDate', { date: formatDate(reservation.arrival_at, language) })}
      onPress={() => router.push(`/reservations/${encodeURIComponent(reservation.id)}` as Href)}
      className="min-h-12 gap-1 rounded-xl border border-hairline bg-surface p-4 active:bg-brand-primary-tint"
    >
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <AppText weight="bold">{when}</AppText>
        <ReservationStatusPill status={reservation.status} />
      </View>
      <AppText variant="caption">{[plate, fee].filter(Boolean).join(' · ')}</AppText>
      <RefundLine reservation={reservation} />
      {reservation.stay ? <StaySummary stay={reservation.stay} /> : null}
    </Pressable>
  );
}

/** The past reservations, newest first, 20 at a time with "Cargar más" (M3C-3). */
export function HistoryList() {
  const { t } = useTranslation();
  const history = useInfiniteQuery({
    queryKey: reservationKeys.past,
    queryFn: ({ pageParam }) => listReservations('past', { cursor: pageParam }),
    // A null cursor is the first page; the API call leaves `cursor` out then.
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of the paged query can return one row on two pages: keep the first.
  const items = [...new Map((history.data?.pages ?? []).flatMap((p) => p.items).map((r) => [r.id, r] as const)).values()];

  let body;
  if (history.isPending) {
    body = (
      <View accessible accessibilityRole="progressbar" accessibilityLabel={t('reservations.loading')} className="gap-3">
        <Skeleton className="h-20 w-full" />
      </View>
    );
  } else if (items.length === 0 && history.isError) {
    body = (
      <>
        <Banner tone="error">{t('reservations.loadError')}</Banner>
        <Button variant="outline" label={t('reservations.retry')} loading={history.isFetching} onPress={() => void history.refetch()} />
      </>
    );
  } else if (items.length === 0) {
    body = <AppText variant="caption">{t('reservations.historyEmpty')}</AppText>;
  } else {
    body = (
      <>
        {items.map((r) => (
          <HistoryCard key={r.id} reservation={r} />
        ))}
        {history.isFetchNextPageError ? <Banner tone="error">{t('reservations.loadError')}</Banner> : null}
        {history.hasNextPage ? (
          <Button variant="outline" label={t('reservations.loadMore')} loading={history.isFetchingNextPage} onPress={() => void history.fetchNextPage()} />
        ) : null}
      </>
    );
  }
  return (
    <View className="gap-3">
      <AppText accessibilityRole="header" weight="bold" variant="title" className="text-brand-navy">
        {t('reservations.history')}
      </AppText>
      {body}
    </View>
  );
}
