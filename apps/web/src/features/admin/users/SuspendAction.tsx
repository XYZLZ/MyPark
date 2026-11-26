'use client';

import type { AdminUserDetail, ApiError, SuspendResult } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Button } from '@/components/ui/Button';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { reactivateUser, suspendUser } from '../api';
import { adminKeys } from '../keys';

type Dialog = 'suspend' | 'reactivate' | null;

/** "Suspender" (driver + active) and "Reactivar" (driver + suspended). Admins cannot be suspended from here (M4-30). */
export function SuspendAction({ user }: { user: AdminUserDetail }) {
  const t = useTranslations('admin.users.actions');
  const [dialog, setDialog] = useState<Dialog>(null);
  const isDriver = user.role === 'driver';
  // Only the buttons depend on the state: a refetch that flips the status must not unmount an open dialog.
  return (
    <>
      {isDriver && user.status === 'active' ? (
        <Button variant="danger" onClick={() => setDialog('suspend')}>
          {t('suspend.open')}
        </Button>
      ) : null}
      {isDriver && user.status === 'suspended' ? (
        <Button variant="outline" onClick={() => setDialog('reactivate')}>
          {t('reactivate.open')}
        </Button>
      ) : null}
      {dialog === 'suspend' ? <SuspendDialog user={user} onClose={() => setDialog(null)} /> : null}
      {dialog === 'reactivate' ? <ReactivateDialog user={user} onClose={() => setDialog(null)} /> : null}
    </>
  );
}

/** A suspension can cancel a reservation and queue a refund, so every list that shows them reads again. */
function useRefreshAfter(user: AdminUserDetail) {
  const queryClient = useQueryClient();
  return (detail?: AdminUserDetail) => {
    if (detail) queryClient.setQueryData(adminKeys.user(user.id), detail);
    void queryClient.invalidateQueries({ queryKey: adminKeys.user(user.id) });
    void queryClient.invalidateQueries({ queryKey: adminKeys.usersAll });
    void queryClient.invalidateQueries({ queryKey: adminKeys.reservationsAll });
    void queryClient.invalidateQueries({ queryKey: adminKeys.dashboard });
  };
}

function SuspendDialog({ user, onClose }: { user: AdminUserDetail; onClose: () => void }) {
  const t = useTranslations('admin.users');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
  const refresh = useRefreshAfter(user);
  const mutation = useMutation<SuspendResult, ApiError, string>({
    mutationFn: (reason) => suspendUser(user.id, reason),
    onSuccess: (result) => {
      refresh(result.user);
      onClose();
    },
    // The user may have changed under the admin (a reservation paid or expired): show the real state.
    onError: () => refresh(),
  });

  const active = user.reservations.find((r) => r.id === user.active_reservation_id);
  let consequence = t('actions.suspend.consequenceNone');
  if (active?.status === 'confirmed') {
    const amount = formatMoney(active.fee_cents, locale, (value) => tMoney('dop', { amount: value }));
    consequence = t('actions.suspend.consequenceConfirmed', { amount });
  } else if (active?.status === 'pending_payment') {
    consequence = t('actions.suspend.consequencePending');
  }

  return (
    <ReasonDialog
      title={t('actions.suspend.title')}
      consequence={consequence}
      confirmLabel={t('actions.suspend.confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    >
      {mutation.error?.code === 'payment.in_progress' ? (
        <p role="note" className="mb-3 text-sm text-ink-muted">
          {t('retryAfterCharge')}
        </p>
      ) : null}
    </ReasonDialog>
  );
}

function ReactivateDialog({ user, onClose }: { user: AdminUserDetail; onClose: () => void }) {
  const t = useTranslations('admin.users.actions.reactivate');
  const refresh = useRefreshAfter(user);
  const mutation = useMutation<AdminUserDetail, ApiError, string>({
    mutationFn: (reason) => reactivateUser(user.id, reason),
    onSuccess: (detail) => {
      refresh(detail);
      onClose();
    },
    onError: () => refresh(),
  });

  return (
    <ReasonDialog
      title={t('title')}
      consequence={t('consequence')}
      confirmLabel={t('confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}
