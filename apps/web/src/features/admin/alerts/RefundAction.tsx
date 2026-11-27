'use client';

import { NOT_REFUNDABLE_REASONS, type AdminRefundResult, type AlertDetail, type ApiError, type NotRefundableReason } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { useToast } from '@/providers/toast-provider';
import { refundPayment } from '../api';
import { adminKeys } from '../keys';

const asReason = (value: unknown): NotRefundableReason | null => NOT_REFUNDABLE_REASONS.find((reason) => reason === value) ?? null;

/**
 * The refund of the alert's payment (N7, N15). Eligible: a button and a dialog. Not eligible: the reason in plain words.
 * A 409 `payment.not_refundable` (for example another admin resolved the alert first) closes the dialog and shows that
 * reason here, outside the dialog, because the refetch may also take the buttons away.
 */
export function RefundAction({ alert, onDone }: { alert: AlertDetail; onDone?: () => void }) {
  const t = useTranslations('admin.alerts.refund');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
  const toast = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState<NotRefundableReason | null>(null);
  const refusalRef = useRef<HTMLDivElement | null>(null);
  const refund = alert.refund;

  useEffect(() => {
    if (refused !== null) refusalRef.current?.focus();
  }, [refused]);

  // The alerts (list and detail) and the reservation the alert names read the new state (N12).
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: adminKeys.alertsAll });
    if (alert.reservation_id) void queryClient.invalidateQueries({ queryKey: adminKeys.reservation(alert.reservation_id) });
  };

  const mutation = useMutation<AdminRefundResult, ApiError, string>({
    mutationFn: (reason) => refundPayment(refund!.payment_id, { reason, alert_id: alert.id }),
    onSuccess: () => {
      refresh();
      toast.show({ id: 'alert-refund', message: t('done') });
      setOpen(false);
      onDone?.();
    },
    onError: (error) => {
      refresh();
      const reason = error.code === 'payment.not_refundable' ? asReason(error.details.reason) : null;
      if (reason !== null) {
        setRefused(reason);
        setOpen(false);
      }
    },
  });

  if (!refund) return null;
  const isOpen = alert.state === 'open';
  const amount = formatMoney(refund.amount_cents, locale, (value) => tMoney('dop', { amount: value }));
  const consequence =
    alert.reason === 'max_attempts' ? `${t('consequence', { amount })} ${t('consequenceMaxAttempts')}` : t('consequence', { amount });

  return (
    <>
      {refused !== null ? (
        <Banner tone="error" ref={refusalRef}>
          {t(`reasons.${refused}`)}
        </Banner>
      ) : null}
      {isOpen && refund.eligible ? (
        <Button variant="danger" onClick={() => setOpen(true)}>
          {t('open', { amount })}
        </Button>
      ) : null}
      {isOpen && !refund.eligible && refund.reason !== null && refused === null ? (
        <p className="min-w-0 break-words text-ink">{t(`reasons.${refund.reason}`)}</p>
      ) : null}
      {open ? (
        <ReasonDialog
          title={t('title')}
          consequence={consequence}
          confirmLabel={t('confirm')}
          onConfirm={(reason) => {
            setRefused(null);
            mutation.mutate(reason);
          }}
          onClose={() => {
            mutation.reset();
            setOpen(false);
          }}
          pending={mutation.isPending}
          error={mutation.error}
        />
      ) : null}
    </>
  );
}
