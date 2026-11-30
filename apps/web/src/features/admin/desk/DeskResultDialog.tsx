'use client';

import { groupCode, passQrPayload, type DeskTicketResult, type OverflowPassResult } from '@mypark/contracts';
import { useFormatter, useTranslations } from 'next-intl';
import QRCode from 'qrcode';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useModalDialog } from '@/components/admin/useModalDialog';
import { Button } from '@/components/ui/Button';
import { PassPrint } from './PassPrint';
import { TicketPrint } from './TicketPrint';

export type DeskResult = { kind: 'ticket'; data: DeskTicketResult } | { kind: 'pass'; data: OverflowPassResult };

/** The pass QR as a data URL, made from the payload only; a failure leaves the code to be read out. */
function usePassQr(code: string | null): { qr: string | null; settled: boolean } {
  const [state, setState] = useState<{ code: string; url: string | null } | null>(null);
  useEffect(() => {
    if (code === null) return;
    let cancelled = false;
    QRCode.toDataURL(passQrPayload(code), { errorCorrectionLevel: 'M', margin: 4, width: 256 }).then(
      (url) => {
        if (!cancelled) setState({ code, url });
      },
      () => {
        if (!cancelled) setState({ code, url: null });
      },
    );
    return () => {
      cancelled = true;
      setState(null);
    };
  }, [code]);
  return { qr: state?.url ?? null, settled: code === null || state?.code === code };
}

/**
 * Shows the code the server will not repeat (the `OnceSecretDialog` pattern, P5). The result lives only in props:
 * no query cache, URL or storage keeps it, and the parent resets its mutation when this closes.
 */
export function DeskResultDialog({ result, onClose }: { result: DeskResult; onClose: () => void }) {
  const t = useTranslations('admin.desk');
  const tCommon = useTranslations('admin.common');
  const format = useFormatter();
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const { ref, dialogProps } = useModalDialog(onClose, closeRef);
  const titleId = useId();
  const noteId = useId();
  const [printing, setPrinting] = useState(false);
  const isPass = result.kind === 'pass';
  const code = isPass ? result.data.pass_code : result.data.ticket_code;
  const { qr, settled } = usePassQr(isPass ? result.data.pass_code : null);

  const validUntil = isPass ? format.dateTime(new Date(result.data.pass.expires_at), { dateStyle: 'medium', timeStyle: 'short' }) : '';

  function print() {
    // The print view must be in the document before the browser lays the page out.
    flushSync(() => setPrinting(true));
    window.print();
  }

  return (
    <>
      <dialog
        ref={ref}
        {...dialogProps}
        aria-labelledby={titleId}
        aria-describedby={noteId}
        className="print-hidden m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] overflow-y-auto rounded-control border border-control-line bg-surface p-6 text-ink backdrop:bg-ink/50"
      >
        <h2 id={titleId} className="text-lg font-semibold">
          {isPass ? t('pass.title') : t('ticket.title')}
        </h2>
        {isPass && qr ? (
          // A data URL: next/image adds nothing here.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={qr} alt={t('pass.qrAlt')} width={192} height={192} className="mx-auto mt-4 rounded-control bg-white" />
        ) : null}
        <p className="my-4 break-all rounded-control bg-brand-sky px-4 py-3 text-center font-mono text-xl font-semibold select-all">
          {groupCode(code)}
        </p>
        {isPass ? (
          <dl className="mb-4 grid gap-1 text-sm">
            <dt className="font-medium text-ink-muted">{t('pass.place')}</dt>
            <dd className="font-semibold break-words">{result.data.place.name}</dd>
            <dt className="font-medium text-ink-muted">{t('pass.address')}</dt>
            <dd className="break-words">{result.data.place.address}</dd>
            <dt className="font-medium text-ink-muted">{t('pass.plate')}</dt>
            <dd className="font-semibold">{result.data.pass.plate_display}</dd>
          </dl>
        ) : null}
        <p id={noteId} className="mb-4 text-sm font-medium text-ink-muted">
          {isPass ? t('pass.note', { time: validUntil }) : t('ticket.note')} {tCommon('secretOnce')}
        </p>
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="outline" onClick={print} disabled={!settled}>
            {t('dialog.print')}
          </Button>
          <Button ref={closeRef} onClick={onClose}>
            {t('dialog.done')}
          </Button>
        </div>
      </dialog>
      {printing
        ? createPortal(
            <div className="print-only">
              {isPass ? (
                <PassPrint result={result.data} qr={qr} />
              ) : (
                <TicketPrint code={result.data.ticket_code} enteredAt={result.data.stay.entered_at ?? result.data.stay.accepted_at} />
              )}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

