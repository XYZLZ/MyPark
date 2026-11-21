import { ApiError, cancelOutcome, type Reservation } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import { formatMoney } from '@/lib/format/money';
import { formatClock, formatDate } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';
import { translateError } from '@/lib/i18n/translate-error';
import { savedQr } from '@/services/savedQr';
import { useAuthStore } from '@/store/auth';

import { cancelReservation } from './api';
import { paymentKeys, reservationKeys } from './keys';

type Outcome = Exclude<ReturnType<typeof cancelOutcome>, 'not_allowed'>;

/** What the control says for each outcome. The label is the device clock's hint; the server decides (M3C-24). */
export function cancelCopy(outcome: Outcome, feeCents: number, t: TFunction, language: AppLanguage) {
  const amount = formatMoney(feeCents, language, (value) => t('money.dop', { amount: value }));
  return {
    refund: {
      label: t('reservations.cancel.refund', { amount }),
      hint: null,
      body: t('reservations.cancel.bodyRefund', { amount }),
      confirm: t('reservations.cancel.confirmRefund'),
    },
    no_refund: {
      label: t('reservations.cancel.noRefund'),
      hint: t('reservations.cancel.noRefundHint'),
      body: t('reservations.cancel.bodyNoRefund', { amount }),
      confirm: t('reservations.cancel.noRefund'),
    },
    no_charge: {
      label: t('reservations.cancel.noCharge'),
      hint: t('reservations.cancel.noChargeHint'),
      body: t('reservations.cancel.noChargeHint'),
      confirm: t('reservations.cancel.confirmNoCharge'),
    },
  }[outcome];
}

/**
 * The native confirmation (CC-22). Resolves `true` only on the destructive choice; "Volver" and a dismissal (Android back,
 * tap outside) resolve `false`, so cancelling is never the default.
 */
export function confirmCancel(reservation: Reservation, now: number, t: TFunction, language: AppLanguage): Promise<boolean> {
  const outcome = cancelOutcome(reservation, now);
  if (outcome === 'not_allowed') return Promise.resolve(false);
  const copy = cancelCopy(outcome, reservation.fee_cents, t, language);
  return new Promise((resolve) => {
    Alert.alert(
      t('reservations.cancel.confirm'),
      copy.body,
      [
        { text: t('reservations.cancel.back'), style: 'cancel', onPress: () => resolve(false) },
        { text: copy.confirm, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/** What the server's answer says happened to the money, not what the label promised (M3C-24). */
export function cancelMessage(reservation: Reservation, t: TFunction, language: AppLanguage): string {
  const { refund } = reservation;
  if (refund) {
    if (refund.status === 'failed') return t('reservations.refund.failed');
    return t('reservations.cancel.done.refund', { amount: formatMoney(refund.amount_cents, language, (value) => t('money.dop', { amount: value })) });
  }
  return t(reservation.refund_reason === 'none_after_arrival' ? 'reservations.cancel.done.noRefund' : 'reservations.cancel.done.noCharge');
}

/** A failed cancel named by its reservation: the card may be gone by the time the driver reads it. */
export function cancelFailureText(reservation: Reservation, message: string, t: TFunction, language: AppLanguage): string {
  const when = `${formatDate(reservation.arrival_at, language)}, ${formatClock(reservation.arrival_at, language)}`;
  return t('reservations.cancel.failed', { when, plate: reservation.vehicle.plate_display, message });
}

/**
 * `POST /cancel` for one reservation, with its cache and saved-QR effects. Callbacks are on the hook, not on `mutate`, so a
 * result still reaches the parent when the refetch has already removed the card that started it.
 */
export function useCancelReservation({
  onCancelled,
  onFailed,
}: {
  onCancelled: (cancelled: Reservation) => void;
  onFailed: (message: string) => void;
}) {
  const { i18n, t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => cancelReservation(id),
    onSuccess: (cancelled, id) => {
      // The token dies with the reservation: it leaves the device too, and a save still in flight cannot bring it back.
      const { status, user } = useAuthStore.getState();
      void savedQr.remove(id, status === 'signedIn' ? user?.id : undefined);
      queryClient.removeQueries({ queryKey: reservationKeys.qr(id) });
      for (const queryKey of [reservationKeys.active, reservationKeys.past, reservationKeys.one(id), paymentKeys.all]) {
        void queryClient.invalidateQueries({ queryKey });
      }
      onCancelled(cancelled);
    },
    onError: (failure, id) => {
      let message = failure instanceof ApiError ? translateError(i18n, failure) : t('errors.fallback');
      if (failure instanceof ApiError && failure.code === 'payment.in_progress') message = t('reservations.cancel.inProgress');
      if (failure instanceof ApiError && failure.code === 'reservation.invalid_state') {
        void queryClient.invalidateQueries({ queryKey: reservationKeys.one(id) });
        void queryClient.invalidateQueries({ queryKey: reservationKeys.active });
      }
      onFailed(message);
    },
  });
}
