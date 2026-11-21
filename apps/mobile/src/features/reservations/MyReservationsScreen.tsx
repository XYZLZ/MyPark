import { canChangeVehicle, type Reservation } from '@mypark/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenScroll } from '@/components/ui/ScreenScroll';
import { Skeleton } from '@/components/ui/Skeleton';
import { useLotId } from '@/features/lot/live/useLotId';
import { useConnectivity } from '@/services/connectivity';
import type { AppLanguage } from '@/lib/i18n';
import { useAuthStore } from '@/store/auth';

import { cancelFailureText, cancelMessage } from './cancel';
import { CancelControl } from './CancelControl';
import { HistoryList } from './HistoryList';
import { reservationKeys } from './keys';
import { OfflineReservations } from './OfflineReservations';
import { ReservationCard } from './ReservationCard';
import { ReserveNotice } from './reserve/ReserveNotice';
import { useActiveReservations } from './useActiveReservations';
import { useEdgeClock } from './useEdgeClock';
import { useProactiveQrSave } from './useProactiveQrSave';

/**
 * Mis reservas (design 4.2, M3C-3): each active reservation as a card with its QR, `checked_in` first (M3C-40), and the
 * past ones below. The clock moves at window edges and at arrival only, so a phase changes on time without a per-second render.
 */
export function MyReservationsScreen() {
  const { t, i18n } = useTranslation();
  const language = i18n.language as AppLanguage;
  const router = useRouter();
  const { notice } = useLocalSearchParams<{ notice?: string }>();
  const queryClient = useQueryClient();
  // A cancelled reservation leaves the active list at once, so its result is kept here. So is a failed cancel, per reservation:
  // an invalid_state refetch can remove the card that started it, and the message must say which reservation it was about.
  const [cancelled, setCancelled] = useState<Reservation[]>([]);
  const [failures, setFailures] = useState<Record<string, { reservation: Reservation; message: string }>>({});
  const dropFailure = (id: string) => setFailures(({ [id]: _dropped, ...rest }) => rest);
  const userId = useAuthStore((s) => (s.status === 'signedIn' && s.user?.role === 'driver' ? s.user.id : null));
  const isDriver = userId !== null;
  // Offline, nothing is requested from here (no list, stream, history or /qr): only the probe checks the connection.
  const online = useConnectivity() === 'online';
  const { lotId } = useLotId();
  const active = useActiveReservations({ lotId, enabled: isDriver && online });
  const loaded = active.status === 'success' && online ? active.list : undefined;
  useProactiveQrSave(loaded);
  const now = useEdgeClock(active.list.flatMap((r) => [r.hold_window.starts_at, r.hold_window.ends_at, r.arrival_at]));

  // A reservation that leaves the active set (completed, cancelled, no-show) is a new history row: refetch the history.
  const ids = loaded?.map((r) => r.id).join('|') ?? null;
  const previousIds = useRef<string | null>(null);
  useEffect(() => {
    if (ids === null) return;
    const before = previousIds.current;
    previousIds.current = ids;
    if (before === null || before === '') return;
    const stillThere = new Set(ids.split('|'));
    if (before.split('|').some((id) => !stillThere.has(id))) void queryClient.invalidateQueries({ queryKey: reservationKeys.past });
  }, [ids, queryClient]);

  if (!online && userId !== null) return <OfflineReservations userId={userId} />;

  if (active.status === 'pending') {
    return (
      <ScreenScroll edge="tabBar" header="stack">
        <View accessible accessibilityRole="progressbar" accessibilityLabel={t('reservations.loading')} className="gap-3">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </View>
      </ScreenScroll>
    );
  }

  if (active.status === 'error') {
    return (
      <ScreenScroll edge="tabBar" header="stack">
        <Banner tone="error">{t('reservations.loadError')}</Banner>
        <Button variant="primary" label={t('reservations.retry')} loading={active.isFetching} onPress={() => void active.refetch()} />
      </ScreenScroll>
    );
  }

  return (
    <ScreenScroll edge="tabBar" header="stack">
      {notice === 'vehicle_change_closed' ? <ReserveNotice tone="info" title={t('reservations.changeVehicleClosed')} /> : null}
      {cancelled.map((r) => (
        <ReserveNotice key={r.id} tone="info" title={cancelMessage(r, t, language)} />
      ))}
      {Object.entries(failures).map(([id, failure]) => (
        <ReserveNotice
          key={id}
          tone="danger"
          title={cancelFailureText(failure.reservation, failure.message, t, language)}
          action={<Button variant="outline" label={t('reservations.cancel.dismiss')} onPress={() => dropFailure(id)} />}
        />
      ))}
      {active.list.length === 0 ? (
        <EmptyState
          title={t('reservations.none.title')}
          body={t('reservations.none.body')}
          action={<Button variant="primary" label={t('reservations.none.cta')} onPress={() => router.push('/home/reserve')} />}
        />
      ) : (
        active.list.map((r) => (
          <ReservationCard
            key={r.id}
            reservation={r}
            now={now}
            actions={
              <>
                {canChangeVehicle(r, now) ? (
                  <Button variant="outline" label={t('reservations.changeVehicle')} onPress={() => router.push(`/reservations/${encodeURIComponent(r.id)}/vehicle` as Href)} />
                ) : null}
                <CancelControl
                  reservation={r}
                  now={now}
                  onCancelled={(done) => {
                    setCancelled((all) => [...all.filter((x) => x.id !== done.id), done]);
                    dropFailure(done.id);
                  }}
                  onFailed={(message) => setFailures((all) => ({ ...all, [r.id]: { reservation: r, message } }))}
                  onAttempt={() => dropFailure(r.id)}
                />
              </>
            }
          />
        ))
      )}
      <HistoryList />
    </ScreenScroll>
  );
}
