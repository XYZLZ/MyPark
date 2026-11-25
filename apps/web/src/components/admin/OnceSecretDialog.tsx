'use client';

import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useModalDialog } from './useModalDialog';

type Props = { title: string; secret: string; onClose: () => void };

/**
 * Shows a value the server will not repeat, such as a replacement ticket code. The secret lives only in
 * props: no query cache, URL or storage keeps it, and the parent drops it when this closes.
 */
export function OnceSecretDialog({ title, secret, onClose }: Props) {
  const t = useTranslations('admin.common');
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const { ref, dialogProps } = useModalDialog(onClose, closeRef);
  const titleId = useId();
  const noteId = useId();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <dialog
      ref={ref}
      {...dialogProps}
      aria-labelledby={titleId}
      aria-describedby={noteId}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-control border border-control-line bg-surface p-6 text-ink backdrop:bg-ink/50"
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {title}
      </h2>
      <p className="my-4 break-all rounded-control bg-brand-sky px-4 py-3 text-center font-mono text-xl font-semibold select-all">
        {secret}
      </p>
      <p id={noteId} className="mb-4 text-sm font-medium text-ink-muted">
        {t('secretOnce')}
      </p>
      <p role="status" className="sr-only">
        {copied ? t('copied') : ''}
      </p>
      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="outline" onClick={() => void copy()}>
          {copied ? t('copied') : t('copy')}
        </Button>
        <Button ref={closeRef} onClick={onClose}>
          {t('close')}
        </Button>
      </div>
    </dialog>
  );
}
