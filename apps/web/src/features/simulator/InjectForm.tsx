'use client';

import { injectCarSchema } from '@mypark/contracts';
import { useState } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Field, inputClass } from '@/components/ui/Field';
import { useApiForm } from '@/lib/forms/use-api-form';
import { useConsoleStore } from '@/providers/simulator-store-provider';
import { useNotConfiguredHandler, useRefreshConsole, type ActionHooks } from './action-support';
import { injectCar } from './api';

const CREDENTIALS = [
  ['ticket', 'ticket'],
  ['employee_card', 'employeeCard'],
  ['reservation_qr', 'reservationQr'],
] as const;

/** An empty text box means "not given", so the contract's own rules (`required`, `pattern`) decide. */
const blankToUndefined = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value);

/** The contract takes upper-case codes only, so the form trims and upper-cases what the operator typed. */
const normalizeSpace = (value: unknown) => (typeof value === 'string' ? value.trim().toUpperCase() || undefined : value);

/** Works while idle too: the simulator starts an implicit idle session (M2B-44). `reason` says why it is disabled. */
export function InjectForm({ disabled, reason, onDone, onNotConfigured }: { disabled: boolean; reason?: string } & ActionHooks) {
  const addHeld = useConsoleStore((state) => state.addHeld);
  const refresh = useRefreshConsole();
  const notConfigured = useNotConfiguredHandler(onNotConfigured);
  const [added, setAdded] = useState<string | null>(null);
  const { form, t, bannerRef, serverError, fieldMessage, onSubmit, submitting } = useApiForm({
    schema: injectCarSchema,
    defaultValues: { credential: 'ticket', hold: false },
    submit: async (values) => {
      setAdded(null);
      let id: string;
      try {
        id = await injectCar(values);
      } finally {
        // The QR token is a gate credential: it never stays in the form after the request.
        form.setValue('qr', '');
        // So is a ticket code: it is a gate credential too.
        form.setValue('ticket_code', '');
      }
      // A car injected with a ticket code is already inside: it waits for Leave to pay and exit.
      if (values.hold || values.ticket_code) addHeld(id);
      setAdded(id);
      await refresh();
      onDone?.();
    },
    onError: notConfigured,
  });
  const { register, watch } = form;
  const credential = watch('credential');
  const employee = credential === 'employee_card';
  const reservation = credential === 'reservation_qr';
  const ticket = credential === 'ticket';
  const qrError = fieldMessage('qr');
  const ticketCodeError = fieldMessage('ticket_code');
  const cardError = fieldMessage('card');
  const dwellError = fieldMessage('dwell_minutes');
  const spaceError = fieldMessage('space');

  return (
    <form noValidate onSubmit={onSubmit} aria-labelledby="sim-inject-title" className="rounded-panel bg-surface p-5">
      <h2 id="sim-inject-title" className="mb-3 text-lg font-bold text-ink">
        {t('simulator.inject.title')}
      </h2>
      {serverError ? (
        <Banner tone="error" ref={bannerRef}>
          {serverError}
        </Banner>
      ) : null}
      <fieldset className="mb-4">
        <legend className="mb-1.5 text-sm font-medium text-ink">{t('simulator.inject.credential')}</legend>
        <div className="flex flex-wrap gap-x-5">
          {CREDENTIALS.map(([value, key]) => (
            <label key={value} className="inline-flex min-h-11 items-center gap-2 text-ink">
              <input type="radio" value={value} className="size-5 accent-brand-navy" {...register('credential')} />
              {t(`simulator.inject.${key}`)}
            </label>
          ))}
        </div>
      </fieldset>
      {reservation ? (
        <Field.Root name="qr" invalid={Boolean(qrError)}>
          <Field.Label>{t('simulator.inject.qr')}</Field.Label>
          <Field.Control>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              className={`${inputClass} font-mono`}
              {...register('qr', { setValueAs: blankToUndefined, shouldUnregister: true })}
            />
          </Field.Control>
          <Field.Error message={qrError} />
        </Field.Root>
      ) : null}
      {ticket ? (
        <Field.Root name="ticket_code" invalid={Boolean(ticketCodeError)}>
          <Field.Label>{t('simulator.inject.ticketCode')}</Field.Label>
          <Field.Control>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              className={`${inputClass} font-mono`}
              {...register('ticket_code', { setValueAs: blankToUndefined, shouldUnregister: true })}
            />
          </Field.Control>
          <Field.Hint>{t('simulator.inject.ticketCodeHint')}</Field.Hint>
          <Field.Error message={ticketCodeError} />
        </Field.Root>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        {employee ? (
          <Field.Root name="card" invalid={Boolean(cardError)}>
            <Field.Label>{t('simulator.inject.card')}</Field.Label>
            <Field.Control>
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder={t('simulator.inject.cardPlaceholder')}
                className={`${inputClass} font-mono`}
                {...register('card', { setValueAs: blankToUndefined, shouldUnregister: true })}
              />
            </Field.Control>
            <Field.Error message={cardError} />
          </Field.Root>
        ) : null}
        <Field.Root name="dwell_minutes" invalid={Boolean(dwellError)}>
          <Field.Label>{`${t('simulator.inject.dwell')} ${t('simulator.inject.dwellRange')}`}</Field.Label>
          <Field.Control>
            <input
              type="number"
              min={1}
              max={600}
              step={1}
              inputMode="numeric"
              placeholder={t('simulator.inject.dwellPlaceholder')}
              className={inputClass}
              {...register('dwell_minutes', { setValueAs: (value: unknown) => (blankToUndefined(value) === undefined ? undefined : Number(value)) })}
            />
          </Field.Control>
          <Field.Error message={dwellError} />
        </Field.Root>
      </div>
      <Field.Root name="space" invalid={Boolean(spaceError)}>
        <Field.Label>{t('simulator.inject.space')}</Field.Label>
        <Field.Control>
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            maxLength={10}
            placeholder={t('simulator.inject.spacePlaceholder')}
            className={`${inputClass} font-mono uppercase`}
            {...register('space', { setValueAs: (value: unknown) => normalizeSpace(blankToUndefined(value)) })}
          />
        </Field.Control>
        <Field.Error message={spaceError} />
      </Field.Root>
      <label className="mb-4 flex min-h-11 items-center gap-2 text-ink">
        <input type="checkbox" className="size-5 accent-brand-navy" {...register('hold')} />
        {t('simulator.inject.hold')}
      </label>
      <Button
        type="submit"
        className="w-full"
        disabled={disabled}
        loading={submitting}
        loadingLabel={t('simulator.inject.submit')}
        aria-describedby={disabled && reason ? 'sim-inject-reason' : undefined}
      >
        {t('simulator.inject.submit')}
      </Button>
      {disabled && reason ? (
        <p id="sim-inject-reason" className="mt-2 text-sm text-ink-muted">
          {reason}
        </p>
      ) : null}
      <p role="status" className="mt-2 text-sm font-semibold text-ink">
        {added ? t('simulator.inject.added', { id: added }) : ''}
      </p>
    </form>
  );
}
