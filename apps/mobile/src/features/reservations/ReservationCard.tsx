import type { Reservation } from '@mypark/contracts';
import { useRouter, type Href } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatClockAt, formatDate } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';

import { AssignedSpace } from './components/AssignedSpace';
import { CancelledByLotLine } from './components/CancelledByLotLine';
import { RefundLine } from './components/RefundLine';
import { ReservationStatusPill } from './components/ReservationStatusPill';
import { StaySummary } from './components/StaySummary';
import { QrBlock } from './qr/QrBlock';

const ACTIVE = new Set<Reservation['status']>(['pending_payment', 'confirmed', 'checked_in']);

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
 * One reservation as a card: status, the QR when it has one, arrival, entry window, vehicle, fee, refund and stay (FR-RES-12).
 * Mis reservas shows it for each active reservation and the detail screen for any status. `now` is the edge clock, in ms.
 * `actions` holds the change vehicle and cancel controls, which only Mis reservas passes.
 */
export function ReservationCard({ reservation, now, actions }: { reservation: Reservation; now: number; actions?: ReactNode }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const language = i18n.language as AppLanguage;
  const { status, vehicle, hold_window: window } = reservation;
  // The window sentence only helps while the driver can still use it.
  const showWindow = (status === 'pending_payment' || status === 'confirmed') && now <= Date.parse(window.ends_at);

  return (
    <View className="gap-3 rounded-xl border border-hairline bg-surface p-4">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <AppText accessibilityRole="header" weight="bold" variant="title" className="text-brand-navy">
          {ACTIVE.has(status) ? t('reservations.active') : t('reservations.detail')}
        </AppText>
        <ReservationStatusPill status={status} />
      </View>
      {status === 'confirmed' || status === 'checked_in' ? <QrBlock reservation={reservation} now={now} /> : null}
      <View className="gap-1">
        <Line label={t('reservations.arrival')}>{`${formatDate(reservation.arrival_at, language)}, ${formatClock(reservation.arrival_at, language)}`}</Line>
        <Line label={t('reservations.vehicle')}>{`${vehicle.make} ${vehicle.model} ${vehicle.color} ${vehicle.plate_display}`}</Line>
        <Line label={t('reservations.fee')}>
          {status === 'expired_unpaid' ? '—' : formatMoney(reservation.fee_cents, language, (amount) => t('money.dop', { amount }))}
        </Line>
      </View>
      {showWindow ? (
        <AppText variant="caption">
          {t('reservations.window', { from: formatClockAt(window.starts_at, language), to: formatClockAt(window.ends_at, language) })}
        </AppText>
      ) : null}
      <AssignedSpace reservation={reservation} />
      <CancelledByLotLine reservation={reservation} />
      <RefundLine reservation={reservation} />
      {reservation.stay ? <StaySummary stay={reservation.stay} /> : null}
      {status === 'pending_payment' ? (
        <Button variant="primary" label={t('pay.submit')} onPress={() => router.push(`/home/reserve/${encodeURIComponent(reservation.id)}/pay` as Href)} />
      ) : null}
      {actions}
    </View>
  );
}
