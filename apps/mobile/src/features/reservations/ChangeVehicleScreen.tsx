import { ApiError, canChangeVehicle } from '@mypark/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { Skeleton } from '@/components/ui/Skeleton';
import { listVehicles, VEHICLES_QUERY_KEY } from '@/features/vehicles/api';
import { formatClock, formatDate } from '@/lib/format/time';
import type { AppLanguage } from '@/lib/i18n';
import { translateError } from '@/lib/i18n/translate-error';
import { savedQr } from '@/services/savedQr';
import { useAuthStore } from '@/store/auth';

import { getReservation, changeVehicle, type listReservations } from './api';
import { VehicleRow } from './components/VehicleRow';
import { reservationKeys } from './keys';
import { ReserveNotice } from './reserve/ReserveNotice';
import { fetchAndRememberQr } from './useProactiveQrSave';
import { useEdgeClock } from './useEdgeClock';

type ActivePage = Awaited<ReturnType<typeof listReservations>>;
const CLOSED = { pathname: '/reservations', params: { notice: 'vehicle_change_closed' } } as const;

/** Change vehicle (design 5.5, M3C-23): a screen, not a modal. Only a `confirmed` reservation before its arrival time. */
export function ChangeVehicleScreen({ id, now = Date.now }: { id: string; now?: () => number }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  const router = useRouter();
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => (s.status === 'signedIn' ? (s.user?.id ?? null) : null));
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reservationQuery = useQuery({ queryKey: reservationKeys.one(id), queryFn: () => getReservation(id), refetchOnMount: 'always' });
  const vehicles = useQuery({ queryKey: VEHICLES_QUERY_KEY, queryFn: listVehicles });
  const reservation = reservationQuery.data;
  const clock = useEdgeClock(reservation ? [reservation.arrival_at] : [], now);
  const allowed = reservation ? canChangeVehicle(reservation, clock) : null;

  // Not offered any more (cancelled, checked in, or the arrival time passed): back to the list with the banner.
  useEffect(() => {
    if (allowed === false) router.dismissTo(CLOSED);
  }, [allowed, router]);

  const save = useMutation({
    mutationFn: (vehicleId: string) => changeVehicle(id, vehicleId),
    onSuccess: (updated) => {
      // The answer goes into the caches in the raw shape (ruling C6); the lists refetch for the server's own copy.
      queryClient.setQueryData(reservationKeys.one(id), updated);
      queryClient.setQueryData<ActivePage>(reservationKeys.active, (prev) =>
        prev ? { ...prev, items: prev.items.map((r) => (r.id === updated.id ? updated : r)) } : prev,
      );
      // The server rotates the QR nonce with the plate, so the saved token is dead from now on. In this tick, in this order:
      // the remove is queued first (savedQr runs its ops in call order; not marked gone, the reservation is still active), so
      // any later write lands after it; the fresh fetch then bumps the generation, so a pre-PATCH /qr answering late cannot
      // save its old token, and takes the in-flight slot; only then the caches are invalidated, so a mounted QR block's
      // refetch joins the fresh request instead of the old one. If the fresh fetch stores nothing (offline, a failed write),
      // nothing is left to show a dead QR at the gate.
      if (userId) {
        void savedQr.remove(id);
        void fetchAndRememberQr(userId, updated, { fresh: true }).catch(() => undefined);
      }
      // The old token is dead, so a mounted QR block must not keep it: not in its /qr data (a failed refetch would keep it),
      // not in its saved fallback (cached with staleTime Infinity), and not through a first /qr still pending (the invalidation
      // alone would reuse that pre-PATCH fetch). A reset cancels any such fetch, clears the data and refetches the block, whose
      // query joins the fresh request; the saved fallback re-reads after the remove. A brief loading state is correct here.
      void queryClient.resetQueries({ queryKey: reservationKeys.qr(id), exact: true });
      void queryClient.resetQueries({ queryKey: ['saved-qr', userId, id], exact: true });
      for (const queryKey of [reservationKeys.qr(id), reservationKeys.one(id), reservationKeys.active]) {
        void queryClient.invalidateQueries({ queryKey });
      }
      router.dismissTo('/reservations');
    },
    onError: (failure) => {
      if (failure instanceof ApiError && failure.code === 'reservation.vehicle_change_closed') return router.dismissTo(CLOSED);
      if (failure instanceof ApiError) {
        if (failure.code === 'vehicle.not_found') {
          setPicked(null);
          void queryClient.invalidateQueries({ queryKey: VEHICLES_QUERY_KEY });
        }
        if (failure.code === 'reservation.invalid_state') void queryClient.invalidateQueries({ queryKey: reservationKeys.one(id) });
      }
      setError(failure instanceof ApiError ? translateError(i18n, failure) : t('errors.fallback'));
    },
  });

  const back = <Button variant="outline" label={t('reservations.backToList')} onPress={() => router.dismissTo('/reservations')} />;
  const failure = reservationQuery.error ?? vehicles.error;

  let body;
  if (reservationQuery.isError && failure instanceof ApiError && failure.code === 'reservation.not_found') {
    body = (
      <>
        <AppText className="text-center">{t('reservations.notFound')}</AppText>
        {back}
      </>
    );
  } else if (reservationQuery.isError || vehicles.isError) {
    body = (
      <ReserveNotice
        tone="danger"
        title={t('reservations.loadError')}
        body={failure instanceof ApiError ? translateError(i18n, failure) : t('errors.fallback')}
        action={
          <Button
            variant="outline"
            label={t('reservations.retry')}
            onPress={() => void Promise.all([reservationQuery.isError && reservationQuery.refetch(), vehicles.isError && vehicles.refetch()])}
          />
        }
      />
    );
  } else if (!reservation || !vehicles.data || allowed === false) {
    body = (
      <View accessible accessibilityRole="progressbar" accessibilityLabel={t('reservations.loading')} className="gap-3">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-16 w-full" />
      </View>
    );
  } else {
    const current = reservation.vehicle.id;
    const value = picked ?? current;
    body = (
      <>
        <View className="gap-3 rounded-panel border border-hairline bg-surface p-4">
          <AppText variant="caption">
            {`${formatDate(reservation.arrival_at, language)}, ${formatClock(reservation.arrival_at, language)}. ${t('reservations.changeVehicleHint')}`}
          </AppText>
          <View accessibilityRole="radiogroup" accessibilityLabel={t('reservations.vehicle')} className="gap-2">
            {vehicles.data.items.map((v) => (
              <VehicleRow
                key={v.id}
                vehicle={v}
                checked={v.id === value}
                current={v.id === current}
                onPress={() => {
                  setError(null);
                  setPicked(v.id);
                }}
              />
            ))}
          </View>
        </View>
        <ReserveNotice tone="info" title={t('reservations.changeVehicleNote')} body={t('reservations.changeVehicleNoteBody')} />
        {error ? <ReserveNotice tone="danger" title={error} /> : null}
        <Button
          variant="primary"
          label={t('reservations.changeVehicleSave')}
          disabled={value === current}
          loading={save.isPending}
          onPress={() => {
            setError(null);
            save.mutate(value);
          }}
        />
        {back}
      </>
    );
  }

  return (
    <ScreenScroll edge="tabBar" header="stack">
      {body}
    </ScreenScroll>
  );
}
