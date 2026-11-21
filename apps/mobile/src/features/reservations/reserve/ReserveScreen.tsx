import {
  defaultArrival,
  toArrivalIso,
  type Quote,
  type Vehicle,
} from '@mypark/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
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
import { formatClockAt } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';

import { createReservation, listReservations } from '../api';
import { reservationKeys } from '../keys';
import { ArrivalPicker } from './ArrivalPicker';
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
  const { t } = useTranslation();
  const router = useRouter();
  const queryClient = useQueryClient();
  const lot = useLotId();

  const [clock] = useState(() => now());
  const [picked, setPicked] = useState(() => defaultArrival(clock));
  const [vehicleId, setVehicleId] = useState<string | null>(null);

  const vehicles = useQuery({ queryKey: VEHICLES_QUERY_KEY, queryFn: listVehicles });
  const lotId = lot.lotId;
  const items = vehicles.data?.items ?? [];
  const vehicle = items.find((v) => v.id === vehicleId) ?? items[0] ?? null;
  const input = vehicle && lotId ? { lotId, arrivalIso: toArrivalIso(picked), vehicleId: vehicle.id } : null;
  const { quote, pending } = useQuote(input);

  const create = useMutation({
    mutationFn: (body: { quote: Quote; vehicleId: string }) =>
      createReservation({
        lot_id: body.quote.lot_id,
        vehicle_id: body.vehicleId,
        arrival_at: toArrivalIso(Date.parse(body.quote.arrival_at)),
      }),
    onSuccess: (reservation) => {
      queryClient.setQueryData(reservationKeys.one(reservation.id), reservation);
      // The raw `{items, page}` of the list, as the list query stores it (ruling C6).
      queryClient.setQueryData<ActivePage>(reservationKeys.active, (prev) => ({
        items: [reservation, ...(prev?.items ?? []).filter((r) => r.id !== reservation.id)],
        page: prev?.page ?? { limit: 5, next_cursor: null },
      }));
      router.push(`/home/reserve/${reservation.id}/pay` as Href);
    },
  });

  function change(next: () => void) {
    create.reset();
    next();
  }

  const steps = <ReserveSteps current="arrival" />;

  if (lot.status === 'error' || (lot.status === 'success' && lotId === null) || vehicles.isError) {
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
          }}
        />
      </ScreenScroll>
    );
  }

  if (lot.status === 'pending' || vehicles.isPending) {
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

  const shown = quote ? Date.parse(quote.arrival_at) : picked;
  const adjusted = quote !== null && shown !== picked;

  return (
    <ScreenScroll edge="tabBar" header="stack">
      {steps}
      <View className={CARD}>
        <ArrivalPicker now={clock} value={shown} onChange={(at) => change(() => setPicked(at))} />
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
      <Button
        variant="primary"
        label={t('reserve.continue')}
        disabled={!quote}
        loading={create.isPending}
        onPress={() => {
          if (quote && vehicle && !create.isPending) create.mutate({ quote, vehicleId: vehicle.id });
        }}
      />
    </ScreenScroll>
  );
}
