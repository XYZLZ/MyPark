'use client';

import type { AdminStayDetail, ApiError, LostTicketResult } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { OnceSecretDialog } from '@/components/admin/OnceSecretDialog';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Button } from '@/components/ui/Button';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { forceCloseStay, markStayLost } from '../api';
import { adminKeys } from '../keys';

type Dialog = 'close' | 'lost' | null;

/** Only a stay that is inside (active or paid) can be force-closed or marked lost (§10 rule 2). */
const isOpen = (stay: AdminStayDetail) => stay.status === 'active' || stay.status === 'paid';

/** "Cerrar estadía" (M4-13) and "Marcar ticket perdido" (M4-14, P5). */
export function StayActions({ stay }: { stay: AdminStayDetail }) {
  const t = useTranslations('admin.stays.actions');
  const [dialog, setDialog] = useState<Dialog>(null);
  // The replacement ticket code lives here and nowhere else: not in a query, the URL or storage.
  const [secret, setSecret] = useState<string | null>(null);
  // Only the buttons depend on the state: a refetch that closes the stay must not unmount an open dialog or the one-time code.
  const open = isOpen(stay);
  return (
    <>
      {open ? (
      <div className="flex flex-wrap gap-3">
          <Button variant="danger" onClick={() => setDialog('close')}>
            {t('close.open')}
          </Button>
          {stay.credential_kind === 'ticket' ? (
            <Button variant="outline" onClick={() => setDialog('lost')}>
              {t('lost.open')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {dialog === 'close' ? <CloseDialog stay={stay} onClose={() => setDialog(null)} /> : null}
      {dialog === 'lost' ? (
        <LostDialog
          stay={stay}
          onClose={() => setDialog(null)}
          onSecret={(code) => {
            setDialog(null);
            setSecret(code);
          }}
        />
      ) : null}
      {secret !== null ? <OnceSecretDialog title={t('lost.secretTitle')} secret={secret} onClose={() => setSecret(null)} /> : null}
    </>
  );
}

/** Whatever changed on the server, the screens that show stays, and the dashboard counters, read it again. */
function useRefreshAfter(stay: AdminStayDetail) {
  const queryClient = useQueryClient();
  return (detail?: AdminStayDetail) => {
    if (detail) queryClient.setQueryData(adminKeys.stay(stay.id), detail);
    void queryClient.invalidateQueries({ queryKey: adminKeys.stay(stay.id) });
    void queryClient.invalidateQueries({ queryKey: adminKeys.staysAll });
    void queryClient.invalidateQueries({ queryKey: adminKeys.dashboard });
  };
}

function CloseDialog({ stay, onClose }: { stay: AdminStayDetail; onClose: () => void }) {
  const t = useTranslations('admin.stays.actions.close');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
  const refresh = useRefreshAfter(stay);
  const mutation = useMutation<AdminStayDetail, ApiError, string>({
    mutationFn: (reason) => forceCloseStay(stay.id, reason),
    onSuccess: (detail) => {
      refresh(detail);
      onClose();
    },
    // `stay.not_closable` means the stay changed under the admin: show the real state behind the message.
    onError: () => refresh(),
  });

  const due = stay.amount_due_cents ?? 0;
  const amount = formatMoney(due, locale, (value) => tMoney('dop', { amount: value }));
  return (
    <ReasonDialog
      title={t('title')}
      consequence={due > 0 ? t('consequenceDue', { amount }) : t('consequence')}
      confirmLabel={t('confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}

function LostDialog({ stay, onClose, onSecret }: { stay: AdminStayDetail; onClose: () => void; onSecret: (code: string) => void }) {
  const t = useTranslations('admin.stays.actions.lost');
  const refresh = useRefreshAfter(stay);
  // `gcTime: 0` drops the result from the mutation cache as soon as nothing observes it; the code only goes to `onSecret`.
  const mutation = useMutation<LostTicketResult, ApiError, string>({
    mutationFn: (reason) => markStayLost(stay.id, reason),
    gcTime: 0,
    onSuccess: (result) => {
      refresh(result.stay);
      onSecret(result.ticket_code);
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
