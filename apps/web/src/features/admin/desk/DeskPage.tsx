'use client';

import { useIsMutating } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { PageHeader } from '@/components/ui/PageHeader';
import { AdmitForm } from './AdmitForm';
import { DeskHistory } from './DeskHistory';
import { SEND_KEY, SendForm } from './SendForm';

/** Monitoreo › Mostrador (design §7.6): admit a driver here, or send one to an alternate place. */
export function DeskPage() {
  const t = useTranslations('admin.desk');
  const admitId = useId();
  const sendId = useId();
  // Remounting the send form mid-request would lose the once-shown pass code.
  const sending = useIsMutating({ mutationKey: SEND_KEY }) > 0;
  const sendRef = useRef<HTMLHeadingElement | null>(null);
  // A new `nonce` remounts the send form so the plate typed in the admit form arrives prefilled.
  const [prefill, setPrefill] = useState({ plate: '', nonce: 0 });

  function sendInstead(plate: string) {
    setPrefill((current) => ({ plate, nonce: current.nonce + 1 }));
    // The send form mounts again on the next render; the heading it sits under takes the focus.
    queueMicrotask(() => sendRef.current?.focus());
  }

  return (
    <>
      <PageHeader title={t('title')} />
      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby={admitId} className="min-w-0 rounded-panel border border-hairline bg-surface p-4 sm:p-6">
          <h2 id={admitId} className="text-lg font-semibold">
            {t('admit.title')}
          </h2>
          <p className="mt-1 mb-4 text-sm text-ink-muted">{t('admit.hint')}</p>
          <AdmitForm onSendInstead={sendInstead} sendDisabled={sending} />
        </section>
        <section aria-labelledby={sendId} className="min-w-0 rounded-panel border border-hairline bg-surface p-4 sm:p-6">
          <h2 id={sendId} ref={sendRef} tabIndex={-1} className="text-lg font-semibold outline-none">
            {t('send.title')}
          </h2>
          <p className="mt-1 mb-4 text-sm text-ink-muted">{t('send.hint')}</p>
          <SendForm key={prefill.nonce} initialPlate={prefill.plate} />
        </section>
      </div>
      <DeskHistory />
    </>
  );
}
