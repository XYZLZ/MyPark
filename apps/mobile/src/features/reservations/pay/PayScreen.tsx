import { zodResolver } from '@hookform/resolvers/zod';
import {
  ApiError,
  canSubmit,
  formatCardNumber,
  payFormSchema,
  TEST_CARD_FILL,
  type PayFlow,
  type PayRequest,
  type Reservation,
} from '@mypark/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useNavigation, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { Skeleton } from '@/components/ui/Skeleton';
import { FormField } from '@/features/auth/FormField';
import { applyApiError } from '@/lib/forms/apply-api-error';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatClockAt, formatDate } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';
import { translateError } from '@/lib/i18n/translate-error';
import { useToastStore } from '@/store/toast';

import { getReservation, listReservations } from '../api';
import { paymentKeys, reservationKeys } from '../keys';
import { ReserveNotice } from '../reserve/ReserveNotice';
import { ReserveSteps } from '../reserve/ReserveSteps';
import { cancelFailureText, cancelMessage } from '../cancel';
import { CancelControl } from '../CancelControl';
import { saveConfirmedQr } from '../useProactiveQrSave';
import { CARD_FIELDS, EMPTY_CARD, onCardFields, sameCard, type CardFields } from './card-fields';
import { CountdownCard } from './CountdownCard';
import { PayResult } from './PayResult';
import { TestCardPanel } from './TestCardPanel';
import { useCountdown } from './useCountdown';
import { usePayAnnouncer, type ZeroMeaning } from './usePayAnnouncer';
import { usePayFlow } from './usePayFlow';

type ActivePage = Awaited<ReturnType<typeof listReservations>>;
const CARD = 'gap-3 rounded-panel border border-hairline bg-surface p-4';
/** "Cancelar reserva" stays visible but off while a payment may be in process (design 5.2: the server would answer `payment.in_progress`). */
const cancelBlocked = (p: PayFlow['phase']) => p === 'submitting' || p === 'processing' || p === 'still_processing';
/** An attempt is out or unanswered: its retry key depends on the card, so the card stays (M3C-7). */
const holdsCard = (p: PayFlow['phase']) => p === 'submitting' || p === 'network';

/** Pay, step 2 (design 5.2). Only a reservation fetched fresh on this visit can show the form. */
export function PayScreen({ id, now = Date.now }: { id: string; now?: () => number }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const query = useQuery({ queryKey: reservationKeys.one(id), queryFn: () => getReservation(id), refetchOnMount: 'always' });
  const [admitted, setAdmitted] = useState<boolean | null>(null);
  // isFetchedAfterMount also counts a failed fetch, so only a successful fresh answer admits (never stale data).
  if (admitted === null && query.isFetchedAfterMount && query.isSuccess) setAdmitted(query.data.status === 'pending_payment');

  useEffect(() => {
    if (admitted === false) router.replace('/reservations');
  }, [admitted, router]);

  if (admitted && query.data) return <PayStep reservation={query.data} now={now} />;
  return (
    <ScreenScroll edge="tabBar" header="stack">
      <ReserveSteps current="payment" />
      {query.isError ? (
        <ReserveNotice
          tone="danger"
          title={query.error instanceof ApiError ? translateError(i18n, query.error) : t('errors.fallback')}
          action={<Button variant="outline" label={t('pay.refresh')} onPress={() => void query.refetch()} />}
        />
      ) : (
        <View accessible accessibilityRole="progressbar" accessibilityLabel={t('pay.loading')} className="gap-3">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-28 w-full" />
        </View>
      )}
    </ScreenScroll>
  );
}

function PayStep({ reservation, now }: { reservation: Reservation; now: () => number }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  const router = useRouter();
  const stack = useNavigation();
  const queryClient = useQueryClient();
  const flow = usePayFlow(reservation, { now });
  // A confirmed payment stops the clock and its announcements, even if the screen lingers during navigation.
  const done = flow.state.phase === 'confirmed';
  const { seconds } = useCountdown(reservation.payment_due_at, now, !done);
  const [schema] = useState(() => payFormSchema(now()));
  const form = useForm<CardFields, unknown, PayRequest>({ resolver: zodResolver(schema), defaultValues: EMPTY_CARD });
  // The fields sent with the last attempt, in memory only (never storage, cache, params, logs or toasts).
  const lastSent = useRef<CardFields | null>(null);
  // A failed cancel stays on screen, named by its reservation, until the driver dismisses it or tries again.
  const [cancelError, setCancelError] = useState<string | null>(null);

  const { phase } = flow.state;
  const waiting = phase === 'processing' || phase === 'still_processing';
  // At 0:00 only a payment in process, or an unanswered attempt the hook is checking with the server,
  // keeps the screen; anything else has run out (M3C-10).
  const held = waiting || phase === 'network' || phase === 'submitting' || phase === 'confirmed';
  const view: PayFlow['phase'] = seconds === 0 && !held ? 'expired' : phase;
  const zero: ZeroMeaning = waiting ? 'processing' : phase === 'network' ? 'unanswered' : 'over';
  const editable = view === 'ready' || view === 'submitting' || view === 'declined' || view === 'not_submitted' || view === 'network';
  usePayAnnouncer(seconds, zero, done);

  // Card data leaves memory with the screen (M3C-12).
  const { reset } = form;
  useEffect(
    () => () => {
      reset();
      lastSent.current = null;
    },
    [reset],
  );

  // A tab switch leaves the screen but keeps it mounted: the card goes too. Not while an attempt is out or unanswered,
  // because the retry key depends on the last attempt's card (M3C-7); any other next attempt gets a new key anyway.
  const phaseRef = useRef(phase);
  const focused = useRef(true);
  const forgetCard = useCallback(() => {
    reset();
    lastSent.current = null;
  }, [reset]);
  useEffect(() => {
    phaseRef.current = phase;
    // An answer that lands while the driver is on another tab ends the attempt: the card goes now.
    if (!focused.current && !holdsCard(phase)) forgetCard();
  }, [phase, forgetCard]);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
        if (!holdsCard(phaseRef.current)) forgetCard();
      };
    }, [forgetCard]),
  );

  useEffect(() => {
    if (phase !== 'confirmed') return;
    reset();
    lastSent.current = null;
    void queryClient.invalidateQueries({ queryKey: reservationKeys.all });
    void queryClient.invalidateQueries({ queryKey: reservationKeys.one(reservation.id) });
    void queryClient.invalidateQueries({ queryKey: paymentKeys.all });
    // The QR for the barrier, saved now in case the driver goes offline (M3C-44). Only the server's confirmed copy has one.
    if (flow.confirmed) void saveConfirmedQr(flow.confirmed);
    useToastStore.getState().show({ id: 'confirmed', message: t('toast.confirmed') });
    // Pop this screen's own Inicio stack: its navigation object sends the action with this route as source, so it works
    // whatever tab is focused (router.dismissAll would pop the focused tab's stack). A cross-tab replace alone would leave
    // this step mounted under Inicio.
    stack.dispatch({ type: 'POP_TO_TOP' });
    // The driver chose another tab while it was processing: stay there, the toast tells them.
    if (focused.current) router.replace('/reservations');
    // Runs once per confirmation; the handles are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Only fields that differ from the last attempt's need a new key (M3C-7): an edit that is undone keeps the retry key.
  function pay() {
    void form.handleSubmit(async (body) => {
      if (!canSubmit(flow.state)) return;
      const values = form.getValues();
      if (lastSent.current && !sameCard(lastSent.current, values)) flow.fieldsChanged();
      lastSent.current = { ...values };
      try {
        await flow.submit(body);
      } catch (error) {
        if (error instanceof ApiError) applyApiError(form, onCardFields(error), i18n);
      }
    })();
  }

  /** Fills a test card. A field that already holds the value is left alone, so the retry key survives (M3C-7). */
  function pick(number: string) {
    const options = { shouldValidate: form.formState.isSubmitted };
    const fill: CardFields = { card_number: formatCardNumber(number), ...TEST_CARD_FILL };
    for (const name of ['card_number', 'expiry', 'cvc'] as const) {
      if (form.getValues(name) !== fill[name]) form.setValue(name, fill[name], options);
    }
  }

  /** The reservation is cancelled, so there is nothing left to pay: leave like a confirmation does (own Inicio stack, not the focused tab's). */
  function cancelled(done: Reservation) {
    void queryClient.invalidateQueries({ queryKey: reservationKeys.all });
    useToastStore.getState().show({ id: 'cancelled', message: cancelMessage(done, t, language) });
    stack.dispatch({ type: 'POP_TO_TOP' });
  }

  /** Step 1 again. This reservation leaves the cached active list first, or step 1 would send the driver straight back. */
  function reserveAgain() {
    queryClient.setQueryData<ActivePage>(reservationKeys.active, (prev) =>
      prev ? { ...prev, items: prev.items.filter((r) => r.id !== reservation.id) } : prev,
    );
    void queryClient.invalidateQueries({ queryKey: reservationKeys.active });
    router.replace('/home/reserve' as Href);
  }

  const amount = formatMoney(reservation.fee_cents, language, (value) => t('money.dop', { amount: value }));
  const field = (name: keyof CardFields) => (
    <FormField
      control={form.control}
      name={name}
      label={t(CARD_FIELDS[name].label)}
      clean={CARD_FIELDS[name].clean}
      keyboardType="number-pad"
      autoComplete={CARD_FIELDS[name].autoComplete}
      textContentType={CARD_FIELDS[name].textContentType}
      editable={view !== 'submitting'}
      secureTextEntry={name === 'cvc'}
    />
  );

  return (
    <ScreenScroll edge="tabBar" header="stack">
      <CountdownCard seconds={seconds} dueAt={reservation.payment_due_at} />
      <ReserveSteps current="payment" />
      <PayResult view={view} state={flow.state} onRefresh={() => void flow.refresh()} onReserveAgain={reserveAgain} />
      <View className={CARD}>
        <AppText weight="bold" accessibilityRole="header" className="text-brand-navy">
          {t('pay.summary')}
        </AppText>
        <Line label={t('reservations.arrival')} value={`${formatDate(reservation.arrival_at, language)}, ${formatClock(reservation.arrival_at, language)}`} />
        <Line label={t('reservations.vehicle')} value={reservation.vehicle.plate_display} />
        <Line label={t('pay.total')} value={amount} />
        <AppText variant="caption">
          {t('reservations.window', {
            from: formatClockAt(reservation.hold_window.starts_at, language),
            to: formatClockAt(reservation.hold_window.ends_at, language),
          })}
        </AppText>
      </View>
      {editable ? (
        <>
          <View className={CARD}>
            <AppText weight="bold" accessibilityRole="header" className="text-brand-navy">
              {t('pay.card.title')}
            </AppText>
            {field('card_number')}
            <View className="flex-row gap-3">
              <View className="min-w-0 flex-1">{field('expiry')}</View>
              <View className="min-w-0 flex-1">{field('cvc')}</View>
            </View>
          </View>
          {/* Hidden while a request is out: a tap would change the fields mid-attempt (M3C-7). */}
          {view === 'submitting' ? null : <TestCardPanel onPick={pick} />}
          <Button
            variant="primary"
            label={view === 'network' ? t('pay.retry') : view === 'submitting' ? t('pay.submitting') : t('pay.submitAmount', { amount })}
            disabled={!canSubmit(flow.state) || seconds === 0}
            loading={view === 'submitting'}
            onPress={pay}
          />
        </>
      ) : null}
      {view === 'expired' || view === 'confirmed' ? null : (
        <CancelControl
          reservation={reservation}
          now={now()}
          disabled={cancelBlocked(view)}
          onCancelled={cancelled}
          onFailed={(message) => setCancelError(cancelFailureText(reservation, message, t, language))}
          onAttempt={() => setCancelError(null)}
        />
      )}
      {cancelError ? (
        <ReserveNotice
          tone="danger"
          title={cancelError}
          action={<Button variant="outline" label={t('reservations.cancel.dismiss')} onPress={() => setCancelError(null)} />}
        />
      ) : null}
    </ScreenScroll>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <View className="flex-row flex-wrap justify-between gap-2">
      <AppText variant="caption">{label}</AppText>
      <AppText weight="semibold" className="text-right">
        {value}
      </AppText>
    </View>
  );
}
