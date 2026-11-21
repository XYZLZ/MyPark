'use client';

import { ApiError, cancelOutcome, type Reservation } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { cancelReservation } from './api';
import { paymentKeys, reservationKeys } from './keys';
import { ReserveNotice } from './reserve/ReserveNotice';

/** What the server's answer says happened to the money. The label before the click is only a hint (M3C-24). */
export function useCancelMessage() {
  const t = useTranslations('reservations');
  const money = useTranslations('money');
  const locale = useLocale() as Locale;
  return (reservation: Reservation): string => {
    const { refund } = reservation;
    if (refund) {
      if (refund.status === 'failed') return t('refund.failed');
      return t('cancel.done.refund', {
        amount: formatMoney(refund.amount_cents, locale, (amount) => money('dop', { amount })),
      });
    }
    return t(reservation.refund_reason === 'none_after_arrival' ? 'cancel.done.noRefund' : 'cancel.done.noCharge');
  };
}

/** The result of a cancel, read from the reservation the server returned. */
export function CancelResult({ reservation }: { reservation: Reservation }) {
  const message = useCancelMessage()(reservation);
  return <ReserveNotice tone="info" title={message} />;
}

/**
 * Cancel, with the refund promise in the label (design 5.5, M3C-24). The confirmation is inline, not a
 * modal (CC-22): a labelled group that starts on "Volver", so Cancelar is never the default action, and
 * Escape closes it. `onCancelled` hands the result to a parent that outlives this control (the block
 * leaves the list once the reservation is cancelled); without it the control shows the result itself.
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
  onCancelled?: (cancelled: Reservation) => void;
  /** Like `onCancelled`: a refetch can remove this control, so a parent may keep the error (the control then shows none). */
  onFailed?: (message: string) => void;
  /** A new attempt starts: a parent holding an earlier error drops it. */
  onAttempt?: () => void;
}) {
  const t = useTranslations('reservations');
  const money = useTranslations('money');
  const translate: Translator = useTranslations();
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Reservation | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLElement>(null);
  const { id } = reservation;

  useEffect(() => {
    if (open) backRef.current?.focus();
  }, [open]);

  // The trigger when it is still there, the message when the refetch took it away.
  useEffect(() => {
    if (error) (triggerRef.current ?? errorRef.current)?.focus();
  }, [error]);

  const cancel = useMutation({
    mutationFn: () => cancelReservation(id),
    onMutate: () => onAttempt?.(),
    onSuccess: (cancelled) => {
      // The token is dead with the reservation; the refund shows up in the receipts.
      queryClient.removeQueries({ queryKey: reservationKeys.qr(id) });
      for (const queryKey of [reservationKeys.active, reservationKeys.past, reservationKeys.one(id), paymentKeys.all]) {
        void queryClient.invalidateQueries({ queryKey });
      }
      setOpen(false);
      if (onCancelled) onCancelled(cancelled);
      else setResult(cancelled);
    },
    onError: (failure) => {
      setOpen(false);
      let message = failure instanceof ApiError ? translateError(translate, failure) : translate('errors.fallback');
      if (failure instanceof ApiError && failure.code === 'payment.in_progress') message = t('cancel.inProgress');
      if (failure instanceof ApiError && failure.code === 'reservation.invalid_state') {
        void queryClient.invalidateQueries({ queryKey: reservationKeys.one(id) });
        void queryClient.invalidateQueries({ queryKey: reservationKeys.active });
      }
      if (onFailed) {
        onFailed(message);
        triggerRef.current?.focus();
      } else setError(message);
    },
  });

  if (result) return <CancelResult reservation={result} />;
  const outcome = cancelOutcome(reservation, now);
  // After an invalid_state the refetch can make the cancel impossible; the message must outlive that.
  const errorNotice = error ? <ReserveNotice tone="danger" title={error} titleRef={errorRef} /> : null;
  if (outcome === 'not_allowed') return errorNotice ? <div className="basis-full">{errorNotice}</div> : null;

  const amount = formatMoney(reservation.fee_cents, locale, (value) => money('dop', { amount: value }));
  const copy = {
    refund: {
      label: t('cancel.refund', { amount }),
      body: t('cancel.bodyRefund', { amount }),
      confirm: t('cancel.confirmRefund'),
    },
    no_refund: {
      label: t('cancel.noRefund'),
      hint: t('cancel.noRefundHint'),
      body: t('cancel.bodyNoRefund', { amount }),
      confirm: t('cancel.noRefund'),
    },
    no_charge: {
      label: t('cancel.noCharge'),
      hint: t('cancel.noChargeHint'),
      body: t('cancel.noChargeHint'),
      confirm: t('cancel.confirmNoCharge'),
    },
  }[outcome];
  const hint = disabled ? t('cancel.inProgress') : 'hint' in copy ? copy.hint : null;

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape' || cancel.isPending) return;
    event.stopPropagation();
    close();
  }

  return (
    <div className="contents">
      <div className="flex min-w-0 flex-col items-start gap-1">
        <Button
          ref={triggerRef}
          variant="outline"
          disabled={disabled}
          aria-expanded={open}
          className="h-auto min-h-10 px-4 py-2 text-center text-sm"
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          {copy.label}
        </Button>
        {hint ? <span className="text-sm text-ink-muted">{hint}</span> : null}
      </div>
      {open ? (
        <div
          role="group"
          aria-labelledby={`cancel-${id}`}
          onKeyDown={onKeyDown}
          className="flex basis-full flex-col gap-2 rounded-control bg-danger-tint p-3 text-sm text-ink"
        >
          <strong id={`cancel-${id}`} className="text-danger">
            {t('cancel.confirm')}
          </strong>
          <span>{copy.body}</span>
          <div className="flex flex-wrap gap-2.5">
            <Button ref={backRef} variant="quiet" className="h-10 px-4 text-sm" disabled={cancel.isPending} onClick={close}>
              {t('cancel.back')}
            </Button>
            <Button
              variant="danger"
              className="h-auto min-h-10 px-4 py-2 text-sm"
              loading={cancel.isPending}
              loadingLabel={copy.confirm}
              onClick={() => cancel.mutate()}
            >
              {copy.confirm}
            </Button>
          </div>
        </div>
      ) : null}
      {errorNotice ? <div className="basis-full">{errorNotice}</div> : null}
    </div>
  );
}
