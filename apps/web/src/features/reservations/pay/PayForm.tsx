'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  ApiError,
  canSubmit,
  formatCardNumber,
  payFormSchema,
  type PayFlow,
  type PayRequest,
  type Reservation,
  TEST_CARD_FILL,
} from '@mypark/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { useRouter } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { applyApiError } from '@/lib/forms/apply-api-error';
import { formatMoney } from '@/lib/format/money';
import { translateError, translateFieldMessage, type Translator } from '@/lib/i18n/translate-error';
import { useToast } from '@/providers/toast-provider';
import { getReservation } from '../api';
import { CancelControl, useCancelMessage } from '../CancelControl';
import { paymentKeys, reservationKeys } from '../keys';
import { ReserveNotice } from '../reserve/ReserveNotice';
import { ReserveSteps } from '../reserve/ReserveSteps';
import { CardField, digitsOnly, formatExpiry, onCardFields } from './CardField';
import { CountdownCard } from './CountdownCard';
import { PayAnnouncer, type ZeroMeaning } from './PayAnnouncer';
import { ReservationSummary } from './ReservationSummary';
import { ResultBanner } from './ResultBanner';
import { TestCardPanel } from './TestCardPanel';
import { useCountdown } from './useCountdown';
import { usePayFlow } from './usePayFlow';

const EMPTY = { card_number: '', expiry: '', cvc: '' };
type CardFields = typeof EMPTY;
const FIELDS = {
  card_number: { label: 'number', autoComplete: 'cc-number' },
  expiry: { label: 'expiry', autoComplete: 'cc-exp' },
  cvc: { label: 'cvc', autoComplete: 'cc-csc' },
} as const;

/** Pay, step 2 (design 5.2). Only a reservation fetched fresh on this visit can show the form. */
export function PayForm({ id, now = Date.now }: { id: string; now?: () => number }) {
  const t = useTranslations('pay');
  const translate: Translator = useTranslations();
  const router = useRouter();
  const query = useQuery({
    queryKey: reservationKeys.one(id),
    queryFn: ({ signal }) => getReservation(id, signal),
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
  const [admitted, setAdmitted] = useState<boolean | null>(null);
  // isFetchedAfterMount also counts a failed fetch, so only a successful fresh answer admits (never stale data).
  if (admitted === null && query.isFetchedAfterMount && query.isSuccess) setAdmitted(query.data.status === 'pending_payment');

  useEffect(() => {
    if (admitted === false) router.replace('/reservations');
  }, [admitted, router]);

  const heading = <PageHeader title={t('title')} action={<ReserveSteps current="payment" />} />;
  return (
    <div>
      {heading}
      {admitted && query.data ? (
        <PayStep reservation={query.data} now={now} />
      ) : query.isError ? (
        <ReserveNotice
          tone="danger"
          title={query.error instanceof ApiError ? translateError(translate, query.error) : translate('errors.fallback')}
          action={
            <Button variant="outline" className="h-10 px-4 text-sm" onClick={() => void query.refetch()}>
              {t('refresh')}
            </Button>
          }
        />
      ) : (
        <div role="status" aria-label={t('loading')} className="flex flex-col gap-3 rounded-panel bg-surface p-5">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      )}
    </div>
  );
}

function PayStep({ reservation, now }: { reservation: Reservation; now: () => number }) {
  const t = useTranslations('pay');
  const translate: Translator = useTranslations();
  const toast = useToast();
  const queryClient = useQueryClient();
  const router = useRouter();
  const locale = useLocale() as Locale;
  const money = useTranslations('money');
  const flow = usePayFlow(reservation, { now });
  const cancelMessage = useCancelMessage();
  const { seconds } = useCountdown(reservation.payment_due_at, now);
  const [schema] = useState(() => payFormSchema(now()));
  const form = useForm<CardFields, unknown, PayRequest>({ resolver: zodResolver(schema), defaultValues: EMPTY });
  // The fields sent with the last attempt, in memory only (never storage, cache, URL, logs or toasts).
  const lastSent = useRef<CardFields | null>(null);
  const titleRef = useRef<HTMLElement>(null);

  const { phase, notice } = flow.state;
  const waiting = phase === 'processing' || phase === 'still_processing';
  // At 0:00 only a payment in process, or an unanswered attempt the hook is checking with the server,
  // keeps the screen; anything else has run out (M3C-10).
  const held = waiting || phase === 'network' || phase === 'submitting' || phase === 'confirmed';
  const view: PayFlow['phase'] = seconds === 0 && !held ? 'expired' : phase;
  const zero: ZeroMeaning = waiting ? 'processing' : phase === 'network' ? 'unanswered' : 'over';
  const editable = view === 'ready' || view === 'submitting' || view === 'declined' || view === 'not_submitted' || view === 'network';

  // Card data leaves memory with the screen (M3C-12).
  const { reset } = form;
  useEffect(
    () => () => {
      reset();
      lastSent.current = null;
    },
    [reset],
  );

  useEffect(() => {
    if (phase !== 'confirmed') return;
    reset();
    lastSent.current = null;
    void queryClient.invalidateQueries({ queryKey: reservationKeys.all });
    void queryClient.invalidateQueries({ queryKey: reservationKeys.one(reservation.id) });
    void queryClient.invalidateQueries({ queryKey: paymentKeys.all });
    toast.show({ id: 'pay-confirmed', message: translate('toast.confirmed') });
    router.replace('/reservations');
    // Runs once per confirmation; the handles are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Result banners take focus (design 11, "Pay results").
  useEffect(() => {
    titleRef.current?.focus();
  }, [view, notice]);

  // The body goes straight to the flow; Reintentar re-reads the form (M3C-12). Only fields that differ
  // from the last attempt's need a new key (M3C-7): an edit that is undone keeps the retry key.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    void form.handleSubmit(async (body) => {
      if (!canSubmit(flow.state)) return;
      const values = form.getValues();
      const sent = lastSent.current;
      if (sent && (sent.card_number !== values.card_number || sent.expiry !== values.expiry || sent.cvc !== values.cvc)) {
        flow.fieldsChanged();
      }
      lastSent.current = { ...values };
      try {
        await flow.submit(body);
      } catch (error) {
        if (error instanceof ApiError) applyApiError(form, onCardFields(error), translate);
      }
    })(event);
  }

  /** Fills a test card. A field that already holds the value is left alone, so the retry key survives (M3C-7). */
  function pick(number: string) {
    const options = { shouldValidate: form.formState.isSubmitted };
    const fill = { card_number: formatCardNumber(number), ...TEST_CARD_FILL } satisfies CardFields;
    for (const name of ['card_number', 'expiry', 'cvc'] as const) {
      if (form.getValues(name) !== fill[name]) form.setValue(name, fill[name], options);
    }
  }

  const amount = formatMoney(reservation.fee_cents, locale, (value) => money('dop', { amount: value }));
  const errors = form.formState.errors;
  const input = (name: keyof CardFields, format: (value: string) => string) => (
    <CardField
      field={form.register(name)}
      label={t(`card.${FIELDS[name].label}`)}
      error={typeof errors[name]?.message === 'string' ? translateFieldMessage(translate, errors[name].message) : undefined}
      format={format}
      autoComplete={FIELDS[name].autoComplete}
      readOnly={view === 'submitting'}
    />
  );

  return (
    <div className="grid gap-4 md:grid-cols-2 md:items-start">
      <div className="flex min-w-0 flex-col gap-4">
        <CountdownCard seconds={seconds} dueAt={reservation.payment_due_at} />
        <ResultBanner view={view} state={flow.state} titleRef={titleRef} onRefresh={() => void flow.refresh()} />
        {editable ? (
          <form noValidate aria-label={t('card.title')} onSubmit={onSubmit} className="rounded-panel bg-surface p-5 shadow-sm">
            <h2 className="mb-3 text-lg font-bold text-brand-navy">{t('card.title')}</h2>
            {input('card_number', formatCardNumber)}
            <div className="grid max-w-105 grid-cols-2 gap-3">
              {input('expiry', formatExpiry)}
              {input('cvc', digitsOnly(4))}
            </div>
            <Button
              type="submit"
              disabled={!canSubmit(flow.state) || seconds === 0}
              loading={view === 'submitting'}
              loadingLabel={t('submitting')}
            >
              {view === 'network' ? t('retry') : t('submitAmount', { amount })}
            </Button>
          </form>
        ) : null}
        {view === 'expired' || view === 'confirmed' ? null : (
          // A payment may be in flight while submitting or waiting, and the server would refuse (payment.in_progress).
          <div className="flex flex-wrap gap-2.5">
            <CancelControl
              reservation={reservation}
              now={now()}
              disabled={view === 'submitting' || waiting}
              onCancelled={(cancelled) => {
                reset();
                lastSent.current = null;
                toast.show({ id: 'cancelled', message: cancelMessage(cancelled) });
                router.replace('/reservations');
              }}
            />
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        <ReservationSummary reservation={reservation} amount={amount} />
        {editable && view !== 'submitting' ? <TestCardPanel onPick={pick} /> : null}
      </div>
      <PayAnnouncer seconds={seconds} zero={zero} />
    </div>
  );
}
