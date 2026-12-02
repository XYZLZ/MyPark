import { ApiError, type Reservation, type ReservationQr } from '@mypark/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { clock } from '@/services/clock';
import { savedQr } from '@/services/savedQr';
import { useAuthStore } from '@/store/auth';

import { getReservationQr, listReservations } from './api';
import { reservationKeys } from './keys';

/** `userId:reservationId` pairs fetched (or in flight) this app session: at most one `GET /qr` each (M3C-44). */
const fetched = new Set<string>();

export function resetProactiveQrForTests(): void {
  fetched.clear();
  generation.clear();
}

// Sign-out clears the saved QRs, so the next sign-in in this app run must fetch them again.
useAuthStore.subscribe((s) => {
  if (s.status !== 'signedIn') fetched.clear();
});

const signedInAs = (userId: string) => {
  const { status, user } = useAuthStore.getState();
  return status === 'signedIn' && user?.id === userId;
};

/** Writes the record for a fetched QR. Resolves `true` only when it was stored; a skip (signed out, gone) or a failure resolves `false`. */
async function rememberQr(userId: string, reservation: Reservation, qr: ReservationQr): Promise<boolean> {
  // Signed out (or switched account) while the request was in flight: the token must not outlive the session.
  if (!signedInAs(userId)) return false;
  const key = `${userId}:${reservation.id}`;
  fetched.add(key);
  const saved = await savedQr.write(userId, {
    reservation_id: reservation.id,
    token: qr.token,
    entry_valid_from: qr.entry_valid_from,
    entry_valid_until: qr.entry_valid_until,
    arrival_at: reservation.arrival_at,
    plate_display: reservation.vehicle.plate_display,
    status: reservation.status,
    saved_at: new Date(clock.now()).toISOString(),
  });
  // Not stored (skipped or failed): a later trigger may fetch again once the reservation is active.
  if (!saved) fetched.delete(key);
  return saved;
}

/** One `GET /qr` at a time per reservation: the proactive save and a QR block that mount together share the request. */
const inFlight = new Map<string, Promise<ReservationQr>>();

/** Bumped by a `fresh` fetch: an answer from an older generation is returned but never saved over a newer token. */
const generation = new Map<string, number>();

/**
 * Fetches the reservation's QR and saves it (M3C-1, M3C-16). Rejects as `getReservationQr` does; a 409 is the caller's to handle.
 * `fresh` (after the server rotated the token) never joins a request started before, and makes any such request's late
 * answer unable to write its old token.
 */
export function fetchAndRememberQr(userId: string, reservation: Reservation, { fresh = false } = {}): Promise<ReservationQr> {
  const key = `${userId}:${reservation.id}`;
  const running = inFlight.get(key);
  if (running && !fresh) return running;
  const mine = (generation.get(key) ?? 0) + (fresh ? 1 : 0);
  generation.set(key, mine);
  const request = getReservationQr(reservation.id).then(async (qr) => {
    if (generation.get(key) === mine) await rememberQr(userId, reservation, qr);
    return qr;
  });
  inFlight.set(key, request);
  const clear = () => {
    if (inFlight.get(key) === request) inFlight.delete(key);
  };
  request.then(clear, clear);
  return request;
}

async function saveOne(userId: string, reservation: Reservation): Promise<void> {
  // No GET /qr for a session that has ended.
  if (!signedInAs(userId)) return;
  const key = `${userId}:${reservation.id}`;
  if (fetched.has(key)) return;
  fetched.add(key);
  try {
    await fetchAndRememberQr(userId, reservation);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'reservation.invalid_state') {
      await savedQr.remove(reservation.id, userId);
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
