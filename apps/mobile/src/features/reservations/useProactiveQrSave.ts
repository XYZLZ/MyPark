import { ApiError, type Reservation } from '@mypark/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { savedQr } from '@/services/savedQr';
import { useAuthStore } from '@/store/auth';

import { getReservationQr, listReservations } from './api';
import { reservationKeys } from './keys';

/** `userId:reservationId` pairs fetched (or in flight) this app session: at most one `GET /qr` each (M3C-44). */
const fetched = new Set<string>();

export function resetProactiveQrForTests(): void {
  fetched.clear();
}

// Sign-out clears the saved QRs, so the next sign-in in this app run must fetch them again.
useAuthStore.subscribe((s) => {
  if (s.status !== 'signedIn') fetched.clear();
});

const signedInAs = (userId: string) => {
  const { status, user } = useAuthStore.getState();
  return status === 'signedIn' && user?.id === userId;
};

async function saveOne(userId: string, reservation: Reservation): Promise<void> {
  // No GET /qr for a session that has ended.
  if (!signedInAs(userId)) return;
  const key = `${userId}:${reservation.id}`;
  if (fetched.has(key)) return;
  fetched.add(key);
  try {
    const qr = await getReservationQr(reservation.id);
    // Signed out (or switched account) while the request was in flight: the token must not outlive the session.
    const saved =
      signedInAs(userId) &&
      (await savedQr.write(userId, {
        reservation_id: reservation.id,
        token: qr.token,
        entry_valid_from: qr.entry_valid_from,
        entry_valid_until: qr.entry_valid_until,
        arrival_at: reservation.arrival_at,
        plate_display: reservation.vehicle.plate_display,
        status: reservation.status,
        saved_at: new Date().toISOString(),
      }));
    // Not stored (skipped or failed): a later trigger may fetch again once the reservation is active.
    if (!saved) fetched.delete(key);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'reservation.invalid_state') {
      await savedQr.remove(reservation.id);
      return;
    }
    // No answer or a transient error: the next Inicio load or foreground tries again.
    fetched.delete(key);
  }
}

/** Runs after a successful active list only: a failed or offline list never deletes a saved QR. */
async function saveActive(userId: string, active: Reservation[]): Promise<void> {
  // A list that lands after sign-out or an account switch belongs to a session that has ended.
  if (!signedInAs(userId)) return;
  await savedQr.sync(userId, active);
  const withQr = active.filter((r) => r.status === 'confirmed' || r.status === 'checked_in');
  await Promise.all(withQr.map((r) => saveOne(userId, r)));
}

const currentDriverId = (s: ReturnType<typeof useAuthStore.getState>) =>
  s.status === 'signedIn' && s.user?.role === 'driver' ? s.user.id : null;

/** Right after the pay step confirms: saves that reservation's QR and leaves every other saved record alone (no sync). */
export async function saveConfirmedQr(reservation: Reservation): Promise<void> {
  const userId = currentDriverId(useAuthStore.getState());
  if (userId && (reservation.status === 'confirmed' || reservation.status === 'checked_in')) await saveOne(userId, reservation);
}

/** Saves the QR of every active reservation that has one, for offline use at the barrier (M3C-1, M3C-44). */
export function useProactiveQrSave(active: Reservation[] | undefined): void {
  const userId = useAuthStore(currentDriverId);
  useEffect(() => {
    if (userId && active) void saveActive(userId, active);
  }, [userId, active]);
}

/** Mounted once, in the tabs layout (ruling C10): on foreground, refetch the active list and save its QRs. */
export function useForegroundQrSave(): void {
  const queryClient = useQueryClient();
  const userId = useAuthStore(currentDriverId);
  useEffect(() => {
    if (!userId) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      queryClient
        .fetchQuery({ queryKey: reservationKeys.active, queryFn: () => listReservations('active') })
        .then(
          (page) => saveActive(userId, page.items),
          () => undefined,
        );
    });
    return () => subscription.remove();
  }, [queryClient, userId]);
}
