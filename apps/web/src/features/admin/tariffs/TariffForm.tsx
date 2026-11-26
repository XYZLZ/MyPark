'use client';

import { TARIFF_BOUNDS, createTariffRequestSchema, type CreateTariffRequest, type TariffVersion } from '@mypark/contracts';
import { useTranslations, useLocale } from 'next-intl';
import { useForm } from 'react-hook-form';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Field, inputClass } from '@/components/ui/Field';
import type { Locale } from '@/i18n/routing';
import { applyApiError } from '@/lib/forms/apply-api-error';
import { formatMoney } from '@/lib/format/money';
import type { Translator } from '@/lib/i18n/translate-error';
import { createTariff } from '../api';
import { adminKeys } from '../keys';
import { lotLocalToIso } from '../lot/lotTime';
import { EffectiveFromField } from './EffectiveFromField';
import { effectiveFromOf, fieldText, formatWhen, toNumber, useEffectiveFromText, versionResolver, useVersionSave, type ScheduleDraft } from './versionForm';

type MoneyField = 'first_hour_cents' | 'additional_hour_cents' | 'daily_cap_cents' | 'lost_ticket_cents' | 'reservation_fee_cents';
type MinuteField = 'exit_grace_minutes' | 'post_payment_exit_minutes';
const MONEY_FIELDS: readonly MoneyField[] = ['first_hour_cents', 'additional_hour_cents', 'daily_cap_cents', 'lost_ticket_cents', 'reservation_fee_cents'];
const MINUTE_FIELDS: readonly MinuteField[] = ['exit_grace_minutes', 'post_payment_exit_minutes'];

/** The inputs hold text: money in pesos with two decimals (the contract field is in centavos), minutes as whole numbers. */
type Draft = Record<MoneyField | MinuteField, string> & ScheduleDraft;
type Body = Omit<CreateTariffRequest, 'reason'>;

const pesos = (cents: number) => (cents / 100).toFixed(2);

function toDraft(version: TariffVersion): Draft {
  return {
    first_hour_cents: pesos(version.first_hour_cents),
    additional_hour_cents: pesos(version.additional_hour_cents),
    daily_cap_cents: pesos(version.daily_cap_cents),
    lost_ticket_cents: pesos(version.lost_ticket_cents),
    reservation_fee_cents: pesos(version.reservation_fee_cents),
    exit_grace_minutes: String(version.exit_grace_minutes),
    post_payment_exit_minutes: String(version.post_payment_exit_minutes),
    schedule: false,
    effective_from: '',
  };
}

/** Pesos to centavos on each money field (`Math.round(x * 100)`); the other fields keep their value and their path. */
function toBody(draft: Draft): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const name of MONEY_FIELDS) body[name] = toNumber(draft[name], 100);
  for (const name of MINUTE_FIELDS) body[name] = toNumber(draft[name]);
  body.effective_from = effectiveFromOf(draft);
  return body;
}

const resolver = versionResolver<Draft, Body>(createTariffRequestSchema, toBody);

/** The tariff form (M4-17): the version in force, edited, saved as a new version with a reason. */
export function TariffForm({ current }: { current: TariffVersion }) {
  const t = useTranslations('admin.tariffs');
  const tv = useTranslations('admin.versions');
  const tMoney = useTranslations('money');
  const tr: Translator = useTranslations();
  const locale = useLocale() as Locale;
  const effectiveText = useEffectiveFromText();
  const form = useForm<Draft, unknown, Body>({ resolver, defaultValues: toDraft(current) });
  const { errors } = form.formState;
  const draft = form.watch();

  const save = useVersionSave<Body, TariffVersion>({
    save: createTariff,
    queryKey: adminKeys.tariffs,
    savedMessage: t('form.saved'),
    applyError: (error) => applyApiError(form, error, tr),
    onSaved: () => form.reset({ ...form.getValues(), schedule: false, effective_from: '' }),
    dialog: { title: t('form.saveTitle'), consequence: t('form.saveConsequence'), confirm: t('form.saveConfirm') },
  });

  const money = (cents: number) => formatMoney(cents, locale, (amount) => tMoney('dop', { amount }));
  const bound = (rule: 'min' | 'max', value: string) => tv(`bound.${rule}`, { value });
  const message = (name: keyof Draft, show: (n: number) => string) => {
    const text = errors[name]?.message;
    return text ? fieldText(tr, bound, text, show) : undefined;
  };

  const input = (name: MoneyField | MinuteField, isMoney: boolean) => {
    const bounds = TARIFF_BOUNDS[name];
    const error = message(name, isMoney ? money : String);
    return (
      <Field.Root key={name} name={name} invalid={error !== undefined}>
        <Field.Label>{t(`fields.${name}`)}</Field.Label>
        <Field.Control>
          <input
            {...form.register(name)}
            type="number"
            inputMode={isMoney ? 'decimal' : 'numeric'}
            step={isMoney ? '0.01' : '1'}
            min={isMoney ? bounds.min / 100 : bounds.min}
            max={isMoney ? bounds.max / 100 : bounds.max}
            className={inputClass}
          />
        </Field.Control>
        <Field.Error message={error} />
      </Field.Root>
    );
  };

  const iso = draft.schedule ? lotLocalToIso(draft.effective_from) : null;
  const when = draft.schedule ? (iso ? tv('effectiveFrom.applyAt', { date: formatWhen(iso, locale) }) : null) : tv('effectiveFrom.applyNow');
  const serverError = errors.root?.serverError?.message;

  return (
    <section className="rounded-panel bg-surface p-5 shadow-sm">
      <h2 className="text-lg font-bold text-brand-navy">{t('form.title')}</h2>
      <p className="mt-1 mb-3 text-sm text-ink-muted">{t('form.hint')}</p>
      {serverError ? <Banner tone="error">{serverError}</Banner> : null}
      <form
        noValidate
        onSubmit={form.handleSubmit((values) => {
          form.clearErrors('root.serverError');
          save.ask(values);
        })}
        className="max-w-2xl"
      >
        <div className="grid gap-x-4 sm:grid-cols-2">
          {MONEY_FIELDS.map((name) => input(name, true))}
          {MINUTE_FIELDS.map((name) => input(name, false))}
        </div>
        <EffectiveFromField
          schedule={draft.schedule}
          onScheduleChange={(schedule) => {
            save.clearEffectiveError();
            form.setValue('schedule', schedule);
            form.clearErrors('effective_from');
          }}
          value={draft.effective_from}
          onChange={(value) => {
            save.clearEffectiveError();
            form.setValue('effective_from', value);
            form.clearErrors('effective_from');
          }}
          error={effectiveText(errors.effective_from?.message, save.effectiveError)}
          preview={when ? t('form.preview', { apply: when }) : undefined}
        />
        <Button type="submit">{t('form.save')}</Button>
      </form>
      {save.dialog}
    </section>
  );
}
