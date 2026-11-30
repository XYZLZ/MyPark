'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ApiError, reasonRequestSchema } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useId, useRef, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Field, inputClass } from '@/components/ui/Field';
import { retryAfterSeconds } from '@/lib/forms/apply-api-error';
import { translateError, translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';
import { useModalDialog } from './useModalDialog';

type Props = {
  title: string;
  /** What will happen, in the admin's words, for example "Se reembolsarán RD$150". Always shown. */
  consequence: string;
  confirmLabel: string;
  /** The field label. Defaults to "Motivo"; a resolve asks for a "Nota". */
  label?: string;
  /** Receives the trimmed reason (3 to 500 characters). */
  onConfirm: (reason: string) => void;
  onClose: () => void;
  pending?: boolean;
  /** The failure of the last attempt. `admin.reason_required` lands on the field, anything else in a banner. */
  error?: ApiError | null;
  /** A caller's own line for an error (for example a detail reason); undefined falls back to the code's copy. */
  errorMessage?: (error: ApiError) => string | undefined;
  /** Extra controls above the reason, for example the refund choice of a cancel. */
  children?: ReactNode;
};

type Values = { reason: string };

/** Every admin mutation asks for a reason (M4-7) and says what it will do before it does it (§9.2). */
export function ReasonDialog({
  title,
  consequence,
  confirmLabel,
  label,
  onConfirm,
  onClose,
  pending = false,
  error = null,
  errorMessage,
  children,
}: Props) {
  const t = useTranslations('admin.common');
  const tr: Translator = useTranslations();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const { ref, dialogProps } = useModalDialog(onClose, textareaRef);
  const titleId = useId();
  const consequenceId = useId();
  const form = useForm<Values, unknown, Values>({
    resolver: zodResolver(reasonRequestSchema),
    defaultValues: { reason: '' },
  });
  const { ref: registerRef, ...reason } = form.register('reason');

  const reasonMissing = error?.code === 'admin.reason_required';
  const clientMessage = form.formState.errors.reason?.message;
  let fieldMessage: string | undefined;
  if (clientMessage) fieldMessage = translateFieldMessage(tr, clientMessage);
  else if (reasonMissing) fieldMessage = translateFieldMessage(tr, 'errors:admin.reason_required');

  return (
    <dialog
      ref={ref}
      {...dialogProps}
      aria-labelledby={titleId}
      aria-describedby={consequenceId}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-control border border-control-line bg-surface p-6 text-ink backdrop:bg-ink/50"
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {title}
      </h2>
      <p id={consequenceId} className="mt-2 mb-4 text-ink-muted">
        {consequence}
      </p>
      <form noValidate onSubmit={form.handleSubmit((values) => onConfirm(values.reason))}>
        {children}
        <Field.Root name="reason" invalid={fieldMessage !== undefined}>
          <Field.Label>{label ?? t('reasonLabel')}</Field.Label>
          <Field.Hint>{t('reasonHint')}</Field.Hint>
          <Field.Control>
            <textarea
              {...reason}
              ref={(node) => {
                registerRef(node);
                textareaRef.current = node;
              }}
              rows={3}
              maxLength={500}
              className={`${inputClass} h-auto py-3`}
            />
          </Field.Control>
          <Field.Error message={fieldMessage} />
        </Field.Root>
        {error && !reasonMissing ? <Banner tone="error">{errorMessage?.(error) ?? translateError(tr, withWait(error))}</Banner> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="submit" variant="danger" loading={pending} loadingLabel={t('working')}>
            {confirmLabel}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

/** A 429 says how long to wait through the body or the Retry-After header; the copy reads the first. */
function withWait(error: ApiError): ApiError {
  if (error.status !== 429) return error;
  return new ApiError({ code: error.code, message: error.message, status: error.status, details: { retry_after_seconds: retryAfterSeconds(error) } });
}
