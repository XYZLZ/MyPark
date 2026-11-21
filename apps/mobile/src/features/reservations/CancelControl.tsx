import { cancelOutcome, type Reservation } from '@mypark/contracts';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import type { AppLanguage } from '@/lib/i18n';

import { cancelCopy, confirmCancel, useCancelReservation } from './cancel';

/**
 * Cancel with the refund promise in the label (design 5.5, M3C-24) and a native confirmation. The result and the error go
 * to the parent, which outlives this control: the card leaves the active list once the reservation is cancelled.
 */
export function CancelControl({
  reservation,
  now,
  disabled = false,
  onCancelled,
  onFailed,
  onAttempt,
}: {
  reservation: Reservation;
  now: number;
  /** A payment may be in flight; the server would answer `payment.in_progress`. */
  disabled?: boolean;
  onCancelled: (cancelled: Reservation) => void;
  onFailed: (message: string) => void;
  /** A new attempt starts: a parent holding an earlier error drops it. */
  onAttempt?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  const cancel = useCancelReservation({ onCancelled, onFailed });
  // A second tap during the dialog must not open a second one; `disabled` can also change while it is open.
  const asking = useRef(false);
  const blocked = useRef(disabled);
  useEffect(() => {
    blocked.current = disabled;
  });
  const outcome = cancelOutcome(reservation, now);
  if (outcome === 'not_allowed') return null;

  const copy = cancelCopy(outcome, reservation.fee_cents, t, language);
  const hint = disabled ? t('reservations.cancel.inProgress') : copy.hint;

  async function press() {
    if (asking.current || cancel.isPending || blocked.current) return;
    asking.current = true;
    try {
      if (!(await confirmCancel(reservation, now, t, language)) || blocked.current) return;
    } finally {
      asking.current = false;
    }
    onAttempt?.();
    cancel.mutate(reservation.id);
  }

  return (
    <View className="gap-1">
      <Button variant="outline" label={copy.label} loading={cancel.isPending} disabled={disabled} onPress={() => void press()} />
      {hint ? <AppText variant="caption">{hint}</AppText> : null}
    </View>
  );
}
