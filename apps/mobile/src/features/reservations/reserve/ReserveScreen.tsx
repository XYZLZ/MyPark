import {
  arrivalBounds,
  blockedUntilDetailsSchema,
  blocksCreate,
  defaultArrival,
  orderActive,
  suggestNoSpaceArrival,
  toArrivalIso,
  type ApiError,
  type Quote,
  type Reservation,
  type Vehicle,
} from '@mypark/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { Skeleton } from '@/components/ui/Skeleton';
import { listVehicles, VEHICLES_QUERY_KEY } from '@/features/vehicles/api';
import { useLotId } from '@/features/lot/live/useLotId';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatClockAt, formatDate } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';
import { translateError } from '@/lib/i18n/translate-error';

import { createReservation, listReservations } from '../api';
import { reservationKeys } from '../keys';
import { ArrivalPicker } from './ArrivalPicker';
import { asApiError, isBlockingRefusal, refusalNotice } from './reserve-errors';
import { ReserveNotice } from './ReserveNotice';
import { ReserveSteps } from './ReserveSteps';
import { useQuote } from './useQuote';

const CARD = 'gap-3 rounded-panel border border-hairline bg-surface p-4';

type ActivePage = Awaited<ReturnType<typeof listReservations>>;

function VehicleRow({ vehicle, checked, onPress }: { vehicle: Vehicle; checked: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked }}
      accessibilityLabel={`${vehicle.plate}, ${vehicle.make} ${vehicle.model}, ${vehicle.color}`}
      onPress={onPress}
      className={`min-h-12 flex-row items-center gap-3 rounded-control border px-3 py-2 focus:border-2 focus:border-brand-navy ${
        checked ? 'border-brand-navy bg-brand-sky' : 'border-control-line bg-surface'
      }`}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className={`h-5 w-5 items-center justify-center rounded-full border-2 ${checked ? 'border-brand-navy' : 'border-control-line'}`}
      >
        {checked ? <View className="h-2.5 w-2.5 rounded-full bg-brand-navy" /> : null}
      </View>
      <View className="min-w-0 flex-1">
        <AppText weight="semibold">{`${vehicle.make} ${vehicle.model}`}</AppText>
        <AppText variant="caption">{vehicle.color}</AppText>
      </View>
      <AppText weight="plate" className="text-brand-navy">
        {vehicle.plate}
      </AppText>
    </Pressable>
  );
}

/** Fee, entry window, payment time and refund rule for the quote on screen. The live region is always mounted. */
function QuoteSummary({ quote, pending, adjusted }: { quote: Quote | null; pending: boolean; adjusted: boolean }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  return (
    <View accessibilityLiveRegion="polite">
      {quote ? (
        <View className="gap-1.5 rounded-panel bg-brand-sky p-4">
          <AppText weight="bold" variant="title">
            {t('reserve.quote.fee', { amount: formatMoney(quote.fee_cents, language, (amount) => t('money.dop', { amount })) })}
          </AppText>
          <AppText>
            {t('reserve.quote.window', {
              from: formatClockAt(quote.hold_window.starts_at, language),
              to: formatClockAt(quote.hold_window.ends_at, language),
            })}
          </AppText>
          <AppText>{t('reserve.quote.timeout', { minutes: quote.payment_timeout_min })}</AppText>
          <AppText variant="caption">
            {t('reserve.quote.refund', {
              arrival: formatClockAt(quote.arrival_at, language),
              end: formatClockAt(quote.hold_window.ends_at, language),
            })}
          </AppText>
          {adjusted ? <AppText variant="caption">{t('reserve.quote.adjusted', { time: formatClockAt(quote.arrival_at, language) })}</AppText> : null}
        </View>
      ) : pending ? (
        <View accessible accessibilityRole="progressbar" accessibilityLabel={t('reserve.quote.loading')} className="gap-2 rounded-panel bg-brand-sky p-4">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-5 w-64" />
        </View>
      ) : null}
    </View>
  );
}

/** Reserve, step 1: arrival, vehicle and fee. Creating the reservation moves the driver to step 2 (M3C-2). */
export function ReserveScreen({ now = Date.now }: { now?: () => number }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  const router = useRouter();
  const queryClient = useQueryClient();
  const lot = useLotId();

  const [clock, setClock] = useState(() => now());
  const [picked, setPicked] = useState(() => defaultArrival(clock));
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [pastNote, setPastNote] = useState(false);
  // The server said the arrival is in the past but the picker is already at the earliest time: show the refusal.
  const [pastStuck, setPastStuck] = useState(false);
  const [handledPast, setHandledPast] = useState<ApiError | null>(null);
  const refreshedLot = useRef(false);
  const leaving = useRef(false);

  const vehicles = useQuery({ queryKey: VEHICLES_QUERY_KEY, queryFn: listVehicles });
  const active = useQuery({
    queryKey: reservationKeys.active,
    queryFn: () => listReservations('active'),
    select: (page) => orderActive(page.items),
    refetchOnMount: 'always',
  });

  const lotId = lot.lotId;
  const items = vehicles.data?.items ?? [];
  const vehicle = items.find((v) => v.id === vehicleId) ?? items[0] ?? null;
  const input = vehicle && lotId ? { lotId, arrivalIso: toArrivalIso(picked), vehicleId: vehicle.id } : null;
  const { quote, error: quoteError, pending } = useQuote(input);

  // A pending_payment past its due time with no payment in process is expired; the server's job catches up within 30 s.
  const clockNow = now();
  const lapsed = (r: Reservation) =>
    r.status === 'pending_payment' && Date.parse(r.payment_due_at) <= clockNow && r.latest_payment?.status !== 'pending';
  const blocker = (active.data ?? []).find((r) => blocksCreate(r) && !lapsed(r)) ?? null;

  /** Side effects of a refusal (design 5.6). Safe to run for both the quote and the create. */
  function react(error: ApiError) {
    if (error.code === 'reservation.active_exists') void queryClient.invalidateQueries({ queryKey: reservationKeys.active });
    if (error.code === 'vehicle.not_found') void queryClient.invalidateQueries({ queryKey: VEHICLES_QUERY_KEY });
    if (error.code === 'lot.not_found' && !refreshedLot.current) {
      refreshedLot.current = true;
      lot.refetch();
    }
  }

  function moveToEarliest() {
    const at = now();
    const earliest = arrivalBounds(at).earliest;
    setClock(at);
    setPicked(earliest);
    setPastStuck(earliest === picked);
    setPastNote(earliest !== picked);
  }

  const create = useMutation({
    mutationFn: (body: { quote: Quote; vehicleId: string }) =>
      createReservation({
        lot_id: body.quote.lot_id,
        vehicle_id: body.vehicleId,
        arrival_at: toArrivalIso(Date.parse(body.quote.arrival_at)),
      }),
    onSuccess: (reservation) => {
      leaving.current = true;
      queryClient.setQueryData(reservationKeys.one(reservation.id), reservation);
      // The raw `{items, page}` of the list, as the list query stores it (ruling C6).
      queryClient.setQueryData<ActivePage>(reservationKeys.active, (prev) => ({
        items: [reservation, ...(prev?.items ?? []).filter((r) => r.id !== reservation.id)],
        page: prev?.page ?? { limit: 5, next_cursor: null },
      }));
      // Step 2 takes this screen's place, so back from pay goes to Inicio and never to a step 1 that holds a pending reservation.
      router.replace(`/home/reserve/${reservation.id}/pay` as Href);
    },
    onError: (error) => {
      const known = asApiError(error);
      if (!known) return;
      react(known);
      if (known.code === 'reservation.arrival_in_past') moveToEarliest();
    },
  });

  // An arrival in the past from the quote moves the picker once per error (adjusting state while rendering).
  if (quoteError && quoteError.code === 'reservation.arrival_in_past' && quoteError !== handledPast) {
    setHandledPast(quoteError);
    moveToEarliest();
  }

  useEffect(() => {
    if (quoteError) react(quoteError);
    // `react` only reads refs and stable handles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteError]);

  const pendingId = blocker?.status === 'pending_payment' ? blocker.id : null;
  useEffect(() => {
    if (pendingId && !leaving.current) router.replace(`/home/reserve/${pendingId}/pay` as Href);
  }, [pendingId, router]);

  const createError = asApiError(create.error);
  const failure = createError?.code === 'reservation.arrival_in_past' && !pastStuck ? quoteError : (createError ?? quoteError);

  function change(next: () => void) {
    create.reset();
    setPastNote(false);
    setPastStuck(false);
    next();
  }

  const steps = <ReserveSteps current="arrival" />;

  // Blocked by no-shows replaces the whole step (either call can say so).
  if (failure?.code === 'reservation.blocked_no_shows') {
    const details = blockedUntilDetailsSchema.safeParse(failure.details);
    return (
      <ScreenScroll edge="tabBar" header="stack">
        {steps}
        {details.success ? (
          <ReserveNotice
            tone="danger"
            title={t('reservations.blockedUntil', {
              date: formatDate(details.data.blocked_until, language),
              time: formatClock(details.data.blocked_until, language),
            })}
            body={t('reservations.blockedReason')}
          />
        ) : (
          <ReserveNotice tone="danger" title={translateError(i18n, failure)} />
        )}
      </ScreenScroll>
    );
  }

  if (lot.status === 'error' || (lot.status === 'success' && lotId === null) || vehicles.isError || active.isError) {
    return (
      <ScreenScroll edge="tabBar" header="stack">
        {steps}
        <Banner tone="error">{t('errors.fallback')}</Banner>
        <Button
          variant="primary"
          label={t('common.retry')}
          onPress={() => {
            lot.refetch();
            void vehicles.refetch();
            void active.refetch();
          }}
        />
      </ScreenScroll>
    );
  }

  if (lot.status === 'pending' || vehicles.isPending || active.isPending) {
    return (
      <ScreenScroll edge="tabBar" header="stack">
        {steps}
        <View accessible accessibilityRole="progressbar" accessibilityLabel={t('reserve.quote.loading')} className="gap-3">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </View>
      </ScreenScroll>
    );
  }

  if (blocker?.status === 'pending_payment') {
    return (
      <ScreenScroll edge="tabBar" header="stack">
        {steps}
        <ReserveNotice tone="info" title={t('reserve.resume')} />
      </ScreenScroll>
    );
  }

  if (blocker) {
    const when = `${formatDate(blocker.arrival_at, language)}, ${formatClock(blocker.arrival_at, language)}`;
    return (
      <ScreenScroll edge="tabBar" header="stack">
        {steps}
        <ReserveNotice
          tone="info"
          title={t('reserve.activeExists')}
          body={t('reserve.activeBody', { when, plate: blocker.vehicle.plate_display })}
          action={<Button variant="primary" label={t('reserve.activeLink')} onPress={() => router.push('/reservations')} />}
        />
      </ScreenScroll>
    );
  }

  if (items.length === 0) {
    return (
      <ScreenScroll edge="tabBar" header="stack">
        {steps}
        <ReserveNotice
          tone="info"
          title={t('reserve.vehicle.none')}
          body={t('reserve.vehicle.noneBody')}
          action={<Button variant="primary" label={t('reserve.vehicle.add')} onPress={() => router.push('/vehicles/new')} />}
        />
      </ScreenScroll>
    );
  }

  const shown = quote ? Date.parse(quote.arrival_at) : picked;
  const adjusted = quote !== null && shown !== picked;
  const blocked = isBlockingRefusal(createError) || isBlockingRefusal(failure);
  const refusal = failure ? refusalNotice(failure, i18n) : null;
  const suggestion = suggestNoSpaceArrival(now());

  return (
    <ScreenScroll edge="tabBar" header="stack">
      {steps}
      <View className={CARD}>
        <ArrivalPicker now={clock} value={shown} onChange={(at) => change(() => setPicked(at))} />
        {pastNote ? <AppText variant="caption">{t('reserve.arrivalInPast')}</AppText> : null}
      </View>
      <View className={CARD}>
        <AppText weight="medium">{t('reserve.vehicle.title')}</AppText>
        <View accessibilityRole="radiogroup" accessibilityLabel={t('reserve.vehicle.title')} className="gap-2">
          {items.map((v) => (
            <VehicleRow key={v.id} vehicle={v} checked={v.id === vehicle?.id} onPress={() => change(() => setVehicleId(v.id))} />
          ))}
        </View>
      </View>
      <QuoteSummary quote={quote} pending={pending} adjusted={adjusted} />
      {failure && refusal && !(failure.code === 'reservation.arrival_in_past' && !pastStuck) ? (
        <ReserveNotice
          tone={refusal.tone}
          title={refusal.title}
          body={refusal.body}
          action={
            failure.code === 'reservation.no_space_now' ? (
              <Button
                variant="outline"
                label={t('reserve.noSpaceNow.action', { time: formatClockAt(suggestion, language) })}
                onPress={() => change(() => setPicked(suggestion))}
              />
            ) : null
          }
        />
      ) : null}
      <Button
        variant="primary"
        label={t('reserve.continue')}
        disabled={!quote || blocked}
        loading={create.isPending}
        onPress={() => {
          if (quote && vehicle && !blocked && !create.isPending) create.mutate({ quote, vehicleId: vehicle.id });
        }}
      />
    </ScreenScroll>
  );
}
