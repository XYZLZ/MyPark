import { lotQueryKeys, qrPhase, type Reservation, type Tariff } from '@mypark/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatClockAt, formatDate } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';

import { AssignedSpace } from './components/AssignedSpace';
import { ReservationStatusPill } from './components/ReservationStatusPill';
import { reservationKeys } from './keys';
import { CountdownCard } from './pay/CountdownCard';
import { useCountdown } from './pay/useCountdown';
import type { useActiveReservations } from './useActiveReservations';
import { useEdgeClock } from './useEdgeClock';

type Active = ReturnType<typeof useActiveReservations>;

function CardShell({ label, title, pill, children }: { label: string; title?: string; pill?: ReactNode; children?: ReactNode }) {
  return (
    <View className="gap-3 rounded-panel border border-hairline bg-surface p-4">
      <View className="flex-row flex-wrap items-start justify-between gap-2">
        <View className="min-w-0 flex-1">
          <AppText weight="semibold" variant="caption">
            {label}
          </AppText>
          {title ? (
            <AppText accessibilityRole="header" weight="bold" variant="title" className="text-brand-navy">
              {title}
            </AppText>
          ) : null}
        </View>
        {pill}
      </View>
      {children}
    </View>
  );
}

/**
 * The Inicio reservation card (design 4.2, M3C-26): the first active reservation, or an invitation to reserve. It reads the
 * list `LotHomeScreen` already holds, so the screen has one subscription to the key (ruling C11). A 403 (an admin session)
 * renders nothing (M3C-46).
 */
export function ActiveReservationCard({ lotId, active }: { lotId: string | null; active: Active }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // The phase moves at the window edges by the device clock, not by polling.
  const now = useEdgeClock(active.list.flatMap((r) => [r.hold_window.starts_at, r.hold_window.ends_at]));

  if (active.forbidden) return null;
  if (active.status === 'pending') {
    return (
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={t('reservations.loading')}
        className="gap-3 rounded-panel border border-hairline bg-surface p-4"
      >
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-12 w-full" />
      </View>
    );
  }
  if (active.status === 'error' && !active.hasData) {
    return (
      <CardShell label={t('reservations.loadError')}>
        <Button
          variant="outline"
          label={t('reservations.retry')}
          onPress={() =>
            void queryClient.invalidateQueries({
              queryKey: reservationKeys.active,
            })
          }
        />
      </CardShell>
    );
  }
  const [first, ...rest] = active.list;
  if (!first) return <NoneCard lotId={lotId} />;
  return <ReservationSummary reservation={first} later={rest[0]} now={now} />;
}

function NoneCard({ lotId }: { lotId: string | null }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  // The lot block seeds the tariff into the cache; this only reads it.
  const { data: tariff } = useQuery<Tariff>({
    queryKey: lotQueryKeys.tariff(lotId ?? ''),
    queryFn: () => Promise.reject(new Error('the tariff is filled by the lot block')),
    enabled: false,
  });
  const fee = tariff
    ? formatMoney(tariff.reservation_fee_cents, i18n.language as AppLanguage, (amount) => t('money.dop', { amount }))
    : null;

  return (
    <CardShell label={t('home.card.noneLabel')} title={t('reservations.none.title')}>
      {fee ? <AppText variant="caption">{t('home.card.noneBody', { fee })}</AppText> : null}
      <Button variant="primary" label={t('reservations.none.cta')} onPress={() => router.push('/home/reserve' as Href)} />
    </CardShell>
  );
}

function ReservationSummary({ reservation, later, now }: { reservation: Reservation; later?: Reservation; now: number }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const language = i18n.language as AppLanguage;
  const { status, hold_window: window } = reservation;
  const phase = qrPhase(
    {
      status,
      entry_valid_from: window.starts_at,
      entry_valid_until: window.ends_at,
    },
    now,
  );
  const date = t('home.card.label', {
    date: formatDate(reservation.arrival_at, language),
  });
  const pill = <ReservationStatusPill status={status} />;
  const arrival = t('home.card.arrival', {
    time: formatClock(reservation.arrival_at, language),
  });
  const toReservations = () => router.push('/reservations' as Href);
  const qrButton = <Button variant="primary" label={t('toast.windowOpenAction')} onPress={toReservations} />;

  if (status === 'pending_payment') {
    const fee = formatMoney(reservation.fee_cents, language, (amount) => t('money.dop', { amount }));
    return (
      <CardShell label={date} title={arrival} pill={pill}>
        <PendingPayment reservation={reservation} />
        <Button
          variant="primary"
          label={t('pay.submitAmount', { amount: fee })}
          onPress={() => router.push(`/home/reserve/${encodeURIComponent(reservation.id)}/pay` as Href)}
        />
      </CardShell>
    );
  }
  if (status === 'checked_in') {
    const since = formatClockAt(reservation.checked_in_at ?? reservation.stay?.entered_at ?? reservation.arrival_at, language);
    return (
      <CardShell label={date} title={t('home.card.insideSince', { time: since })} pill={pill}>
        {later ? (
          <AppText variant="caption">
            {t('reservations.next', {
              date: `${formatDate(later.arrival_at, language)}, ${formatClock(later.arrival_at, language)}`,
            })}
          </AppText>
        ) : null}
        {qrButton}
      </CardShell>
    );
  }
  if (phase === 'open') {
    return (
      <CardShell
        label={t('home.card.windowOpen')}
        title={t('reservations.windowUntil', {
          time: formatClockAt(window.ends_at, language),
        })}
        pill={pill}
      >
        <AssignedSpace reservation={reservation} />
        {qrButton}
      </CardShell>
    );
  }
  return (
    <CardShell label={date} title={arrival} pill={pill}>
      {phase === 'before' ? (
        <AppText variant="caption">
          {t('reservations.window', {
            from: formatClockAt(window.starts_at, language),
            to: formatClockAt(window.ends_at, language),
          })}
        </AppText>
      ) : null}
      {phase === 'before' ? <AssignedSpace reservation={reservation} /> : null}
      <Button variant="primary" label={t('reserve.activeLink')} onPress={toReservations} />
    </CardShell>
  );
}

/** Its own component so the countdown hook runs only for a pending reservation. */
function PendingPayment({ reservation }: { reservation: Reservation }) {
  const { seconds } = useCountdown(reservation.payment_due_at, Date.now);
  return <CountdownCard seconds={seconds} dueAt={reservation.payment_due_at} />;
}
