import type { AnalyticsTable } from '@mypark/contracts';
import type { AlertFilters, ArrivalExceptionFilters, PlaceState, DeskKind, PassStatusFilter, AuditFilters, CardFilters, ClosureState, DeviceFilters, ReservationFilters, SpaceFilters, StayFilters, UserFilters } from './api';

/** Query keys of the admin screens. No key ever holds a ticket code or a secret (design 9.2). The once-only device secret and card UIDs never go in a key. */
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
  /** Prefix of every spaces list, whatever its filters. */
  spacesAll: ['admin', 'spaces'] as const,
  spaces: (filters: SpaceFilters) => ['admin', 'spaces', filters] as const,
  /** The unpaged levels tree; every layout mutation invalidates it. */
  levels: ['admin', 'levels'] as const,
  /** Prefix of every overflow places list, whatever its state. */
  placesAll: ['admin', 'places'] as const,
  /** The desk's place picker: live places with their counts. Under `placesAll`, so a pass or a place edit refreshes it. */
  deskPlaces: ['admin', 'places', 'desk'] as const,
  /** Under `placesAll`: a pass or attendant change invalidates the counts, the passes, the attendants and the desk picker together. */
  place: (id: string) => ['admin', 'places', 'detail', id] as const,
  placePasses: (id: string, status: PassStatusFilter | undefined) => ['admin', 'places', 'passes', id, status ?? null] as const,
  placeAttendants: (id: string) => ['admin', 'places', 'attendants', id] as const,
  /** Prefix of every desk history list; an issued ticket or pass invalidates it. */
  deskHistoryAll: ['admin', 'desk-history'] as const,
  deskHistory: (kind: DeskKind | undefined) => ['admin', 'desk-history', kind ?? null] as const,
  places: (state: PlaceState) => ['admin', 'places', state] as const,
  tariffs: ['admin', 'tariffs'] as const,
  policies: ['admin', 'policies'] as const,
  /** Prefix of every devices list, whatever its filters. */
  devicesAll: ['admin', 'devices'] as const,
  devices: (filters: DeviceFilters) => ['admin', 'devices', filters] as const,
  /** Card lists are keyed by holder search only; a card UID is never a key part. */
  /** Prefix of every cards list, whatever its filters. */
  cardsAll: ['admin', 'cards'] as const,
  cards: (filters: CardFilters) => ['admin', 'cards', filters] as const,
  cardStays: (id: string) => ['admin', 'card-stays', id] as const,
  /** Prefix of every users list, whatever its filters. */
  usersAll: ['admin', 'users'] as const,
  users: (filters: UserFilters) => ['admin', 'users', filters] as const,
  user: (id: string) => ['admin', 'user', id] as const,
  admins: ['admin', 'admins'] as const,
  /** Prefix of every alert list and every alert detail, so an `alerts` frame refreshes both (F18). */
  alertsAll: ['admin', 'alerts'] as const,
  alerts: (filters: AlertFilters) => ['admin', 'alerts', 'list', filters] as const,
  alert: (id: string) => ['admin', 'alerts', 'detail', id] as const,
  arrivalExceptions: (filters: ArrivalExceptionFilters) => ['admin', 'arrival-exceptions', filters] as const,
  audit: (filters: AuditFilters) => ['admin', 'audit', filters] as const,
  /** `search` is the whole query of `analyticsSearch`: range and filters, so each item is keyed by its own. */
  analytics: (table: AnalyticsTable, search: string) => ['admin', 'analytics', table, search] as const,
};
