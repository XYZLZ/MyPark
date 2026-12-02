'use client';

import { useTranslations } from 'next-intl';
import { useId, useState, type Ref } from 'react';
import { Button } from '@/components/ui/Button';
import { inputClass } from '@/components/ui/Field';

/** The typed fallback for the camera. The server accepts the grouped or bare code and the QR payload, so the text goes up as typed. */
export function ManualCodeForm({
  onSubmit,
  busy,
  inputRef,
}: {
  /** Resolves true when the code was used (scanned or refused), so the field can clear; false keeps what was typed. */
  onSubmit: (code: string) => Promise<boolean>;
  busy: boolean;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const t = useTranslations('attendant.manual');
  const id = useId();
  const [value, setValue] = useState('');
  const [empty, setEmpty] = useState(false);

  async function submit(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const code = value.trim();
    if (code === '') {
      setEmpty(true);
      return;
    }
    setEmpty(false);
    if (await onSubmit(code)) setValue('');
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-code`} className="text-sm font-medium text-ink">
          {t('label')}
        </label>
        <input
          ref={inputRef}
          id={`${id}-code`}
          name="code"
          type="text"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          maxLength={200}
          readOnly={busy}
          aria-invalid={empty || undefined}
          aria-describedby={`${id}-hint${empty ? ` ${id}-error` : ''}`}
          className={`${inputClass} font-mono tracking-wider`}
        />
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          {t('hint')}
        </p>
        {empty ? (
          <p id={`${id}-error`} className="text-sm font-medium text-danger">
            {t('empty')}
          </p>
        ) : null}
      </div>
      <Button type="submit" disabled={busy} className="self-start">
        {t('submit')}
      </Button>
    </form>
  );
}
