import type { ClosureState, ReservationFilters, StayFilters } from './api';

/** Query keys of the admin screens. No key ever holds a ticket code or a secret (design 9.2). */
export const adminKeys = {
  dashboard: ['admin', 'dashboard'] as const,
  /** Prefix of every reservations list, whatever its filters. */
  reservationsAll: ['admin', 'reservations'] as const,
  reservations: (filters: ReservationFilters) => ['admin', 'reservations', filters] as const,
  reservation: (id: string) => ['admin', 'reservation', id] as const,
  /** Prefix of every stays list, whatever its filters. */
  staysAll: ['admin', 'stays'] as const,
  stays: (filters: StayFilters) => ['admin', 'stays', filters] as const,
  stay: (id: string) => ['admin', 'stay', id] as const,
  lot: ['admin', 'lot'] as const,
  /** Prefix of every closures list, whatever its state. */
  closuresAll: ['admin', 'closures'] as const,
  closures: (state: ClosureState) => ['admin', 'closures', state] as const,
  spaces: ['admin', 'spaces'] as const,
};
