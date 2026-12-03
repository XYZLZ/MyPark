import {
  ApiError,
  adminRefundResultSchema,
  alertDetailSchema,
  alertSummarySchema,
  auditEntrySchema,
  heatmapSchema,
  occupancyHistorySchema,
  peaksSchema,
  reservationPeriodsSchema,
  revenueReportSchema,
  revenueSummarySchema,
  adminDashboardSchema,
  adminDeviceSchema,
  adminLotSchema,
  adminUserDetailSchema,
  adminUserSchema,
  adminUserSummarySchema,
  deviceSecretResultSchema,
  employeeCardSchema,
  policyVersionSchema,
  suspendResultSchema,
  tariffVersionSchema,
  adminReservationDetailSchema,
  arrivalExceptionSchema,
  deskTicketResultSchema,
  overflowPassResultSchema,
  overflowPassSchema,
  deskEntrySchema,
  attendantSchema,
  type Attendant,
  type AttendantInviteRequest,
  type DeskEntry,
  type OverflowPass,
  type DeskTicketRequest,
  type DeskTicketResult,
  type OverflowPassRequest,
  type OverflowPassResult,
  type ArrivalException,
  adminReservationSchema,
  adminLevelSchema,
  adminBlockSchema,
  adminSpaceSchema,
  overflowPlaceSchema,
  adminStayDetailSchema,
  adminStaySchema,
  lostTicketResultSchema,
  lotClosureSchema,
  parseEnvelope,
  parseListEnvelope,
  scheduleClosureResultSchema,
  type AdminRefundRequest,
  type AdminRefundResult,
  type AlertDetail,
  type AlertKind,
  type AlertState,
  type AlertSummary,
  type AuditEntry,
  type AnalyticsTable,
  type Heatmap,
  type OccupancyHistory,
  type Peaks,
  type ReservationPeriods,
  type RevenueReport,
  type RevenueSummary,
  type AdminCancelRequest,
  type AdminDashboard,
  type AdminDevice,
  type AdminLot,
  type AdminUserDetail,
  type AdminUserSummary,
  type CreateDeviceRequest,
  type CreatePolicyRequest,
  type CreateTariffRequest,
  type DeviceKind,
  type DeviceSecretResult,
  type EmployeeCard,
  type InviteAdminRequest,
  type PolicyVersion,
  type RegisterCardRequest,
  type SuspendResult,
  type TariffVersion,
  type AdminReservation,
  type AdminReservationDetail,
  type AdminBlock,
  type AdminLevel,
  type AdminSpace,
  type OverflowPlace,
  type components,
  type AdminStay,
  type AdminStayDetail,
  type LostTicketResult,
  type LotClosure,
  type Page,
  type ReservationStatus,
  type ScheduleClosureRequest,
  type ScheduleClosureResult,
  type UpdateLotRequest,
} from '@mypark/contracts';
import { z } from 'zod';
import { apiFetch } from '@/lib/api/client';

export type ClosureState = 'upcoming' | 'active' | 'past';
export type StayStatus = AdminStay['status'];
export type AdminUser = z.output<typeof adminUserSchema>;
export type InviteResult = { admin: AdminUser; resent: boolean };

export type ReservationFilters = {
  status?: ReservationStatus;
  /** Local dates, `YYYY-MM-DD`. */
  from?: string;
  to?: string;
  plate?: string;
  q?: string;
};

export type StayFilters = {
  status?: StayStatus;
  credential?: AdminStay['credential_kind'];
  /** Instants, RFC 3339. */
  from?: string;
  to?: string;
};

export type DeviceFilters = { kind?: DeviceKind; status?: 'active' | 'revoked' };
export type SpaceFilters = { status?: AdminSpace['status'] | 'retired'; q?: string; level?: string; block?: string };
/** `live` is the server default. */
export type PlaceState = 'live' | 'retired';
export type DeskKind = DeskEntry['kind'];
export type PassStatusFilter = OverflowPass['status'];

type Schemas = components['schemas'];
export type ArrivalExceptionRequest = Schemas['ArrivalExceptionRequest'];
export type CreateLevelBody = Schemas['CreateLevelRequest'];
export type UpdateLevelBody = Schemas['UpdateLevelRequest'];
export type CreateBlockBody = Schemas['CreateBlockRequest'];
export type UpdateBlockBody = Schemas['UpdateBlockRequest'];
export type CreateSpaceBody = Schemas['CreateSpaceRequest'];
export type UpdateSpaceBody = Schemas['UpdateSpaceRequest'];
/** Create and PATCH share it; PATCH is a full replacement, so an omitted optional field is cleared. */
export type OverflowPlaceBody = Schemas['OverflowPlaceRequest'];
export type CardFilters = { status?: 'active' | 'revoked'; q?: string };
export type UserFilters = {
  q?: string;
  status?: AdminUserSummary['status'];
  role?: AdminUserSummary['role'];
};

export type AlertFilters = { state?: AlertState; kind?: AlertKind };
/** `from` and `to` are inclusive lot-local dates, `YYYY-MM-DD`. Empty values mean "no filter". */
export type AuditFilters = { actor?: string; action?: string; entity_type?: string; entity_id?: string; from?: string; to?: string };

/** Inclusive lot-local dates, `YYYY-MM-DD`. The reports page's `ReportRange` extends it. */
export type AnalyticsRangeQuery = { from: string; to: string };

type Paged<T> = { items: T[]; page: Page };
export type Cursor = { cursor?: string | null; limit?: number; signal?: AbortSignal };

const parseDashboard = parseEnvelope(adminDashboardSchema);
const parseReservations = parseListEnvelope(adminReservationSchema);
const parseReservationDetail = parseEnvelope(adminReservationDetailSchema);
const parseArrivalExceptions = parseListEnvelope(arrivalExceptionSchema);
const parseStays = parseListEnvelope(adminStaySchema);
const parseStayDetail = parseEnvelope(adminStayDetailSchema);
const parseLostTicket = parseEnvelope(lostTicketResultSchema);
const parseLot = parseEnvelope(adminLotSchema);
const parseClosures = parseListEnvelope(lotClosureSchema);
const parseClosure = parseEnvelope(lotClosureSchema);
const parseScheduled = parseEnvelope(scheduleClosureResultSchema);
const parseSpaces = parseListEnvelope(adminSpaceSchema);
const parseSpace = parseEnvelope(adminSpaceSchema);
const parseLevels = parseListEnvelope(adminLevelSchema);
const parseLevel = parseEnvelope(adminLevelSchema);
const parseBlock = parseEnvelope(adminBlockSchema);
const parsePlaces = parseListEnvelope(overflowPlaceSchema);
const parsePlace = parseEnvelope(overflowPlaceSchema);
const parseDeskTicket = parseEnvelope(deskTicketResultSchema);
const parseOverflowPass = parseEnvelope(overflowPassResultSchema);
const parseDeskHistory = parseListEnvelope(deskEntrySchema);
const parsePlacePasses = parseListEnvelope(overflowPassSchema);
const parsePass = parseEnvelope(overflowPassSchema);
/** Not paged: the answer is every attendant of the place. */
const parseAttendants = parseEnvelope(z.array(attendantSchema));
const parseAttendant = parseEnvelope(attendantSchema);
/** 201 is a new invitation, 200 the same pending one sent again with a new code. */
const parseAttendantInvite = (body: unknown, status?: number): AttendantInvite => ({ attendant: parseAttendant(body, status), resent: status === 200 });
export type AttendantInvite = { attendant: Attendant; resent: boolean };

const parseTariffs = parseListEnvelope(tariffVersionSchema);
const parseTariff = parseEnvelope(tariffVersionSchema);
const parsePolicies = parseListEnvelope(policyVersionSchema);
const parsePolicy = parseEnvelope(policyVersionSchema);
const parseDevices = parseListEnvelope(adminDeviceSchema);
const parseDevice = parseEnvelope(adminDeviceSchema);
const parseDeviceSecret = parseEnvelope(deviceSecretResultSchema);
const parseCards = parseListEnvelope(employeeCardSchema);
const parseCard = parseEnvelope(employeeCardSchema);
const parseUsers = parseListEnvelope(adminUserSummarySchema);
const parseUser = parseEnvelope(adminUserDetailSchema);
const parseSuspend = parseEnvelope(suspendResultSchema);
const parseAdmins = parseListEnvelope(adminUserSchema);
const parseAdmin = parseEnvelope(adminUserSchema);
/** 201 is a new invitation, 200 the same pending invitation sent again (M1 contract). */
const parseInvite = (body: unknown, status?: number): InviteResult => ({ admin: parseAdmin(body, status), resent: status === 200 });

const BASE ='/api/admin/v1';
const idPath = (resource: string, id: string) => `${BASE}/${resource}/${encodeURIComponent(id)}`;

/** `?a=b&c=d` from the non-empty values, or an empty string. Empty values mean "no filter". */
function queryString(params: Record<string, string | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(name, value);
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

/** Query order for every list: the filters, then `cursor`, then `limit`. */
const limitParam = (limit: number | undefined) => (limit === undefined ? undefined : String(limit));

export function getDashboard(signal?: AbortSignal): Promise<AdminDashboard> {
  return apiFetch(`${BASE}/dashboard`, parseDashboard, { signal });
}

export function listReservations(params: ReservationFilters & Cursor = {}): Promise<Paged<AdminReservation>> {
  const { signal, cursor, limit, ...filters } = params;
  return apiFetch(`${BASE}/reservations${queryString({ ...filters, cursor, limit: limitParam(limit) })}`, parseReservations, { signal });
}

export function getReservation(id: string, signal?: AbortSignal): Promise<AdminReservationDetail> {
  return apiFetch(idPath('reservations', id), parseReservationDetail, { signal });
}

export function cancelReservation(id: string, body: AdminCancelRequest): Promise<AdminReservationDetail> {
  return apiFetch(`${idPath('reservations', id)}/cancel`, parseReservationDetail, { method: 'POST', body });
}

/** A 409 `arrival_exception.not_eligible` carries `details.reason`; `reservation.capacity_reached` and `reservation.active_exists` can also come. */
export function createArrivalException(id: string, body: ArrivalExceptionRequest): Promise<AdminReservationDetail> {
  return apiFetch(`${idPath('reservations', id)}/arrival-exceptions`, parseReservationDetail, { method: 'POST', body });
}

/** `from` and `to` are inclusive lot-local dates, `YYYY-MM-DD`. */
export type ArrivalExceptionFilters = { from?: string; to?: string };

export function listArrivalExceptions(params: ArrivalExceptionFilters & Cursor = {}): Promise<Paged<ArrivalException>> {
  const { signal, cursor, limit, ...filters } = params;
  return apiFetch(`${BASE}/arrival-exceptions${queryString({ ...filters, cursor, limit: limitParam(limit) })}`, parseArrivalExceptions, { signal });
}

export function listStays(params: StayFilters & Cursor = {}): Promise<Paged<AdminStay>> {
  const { signal, cursor, limit, ...filters } = params;
  return apiFetch(`${BASE}/stays${queryString({ ...filters, cursor, limit: limitParam(limit) })}`, parseStays, { signal });
}

export function getStay(id: string, signal?: AbortSignal): Promise<AdminStayDetail> {
  return apiFetch(idPath('stays', id), parseStayDetail, { signal });
}

export function forceCloseStay(id: string, reason: string): Promise<AdminStayDetail> {
  return apiFetch(`${idPath('stays', id)}/force-close`, parseStayDetail, { method: 'POST', body: { reason } });
}

/** The result holds the new ticket code: show it once and never put it in a query cache or a URL. */
export function markStayLost(id: string, reason: string): Promise<LostTicketResult> {
  return apiFetch(`${idPath('stays', id)}/lost-ticket`, parseLostTicket, { method: 'POST', body: { reason } });
}

export function getLot(signal?: AbortSignal): Promise<AdminLot> {
  return apiFetch(`${BASE}/lot`, parseLot, { signal });
}

export function updateLot(body: UpdateLotRequest): Promise<AdminLot> {
  return apiFetch(`${BASE}/lot`, parseLot, { method: 'PATCH', body });
}

export function listClosures(state: ClosureState, cursor?: string | null, limit?: number, signal?: AbortSignal): Promise<Paged<LotClosure>> {
  return apiFetch(`${BASE}/lot/closures${queryString({ state, cursor, limit: limitParam(limit) })}`, parseClosures, { signal });
}

export function scheduleClosure(body: ScheduleClosureRequest): Promise<ScheduleClosureResult> {
  return apiFetch(`${BASE}/lot/closures`, parseScheduled, { method: 'POST', body });
}

export function endClosure(id: string, reason: string): Promise<LotClosure> {
  return apiFetch(`${idPath('lot/closures', id)}/end`, parseClosure, { method: 'POST', body: { reason } });
}

export function cancelClosure(id: string, reason: string): Promise<LotClosure> {
  return apiFetch(`${idPath('lot/closures', id)}/cancel`, parseClosure, { method: 'POST', body: { reason } });
}

export function listSpaces(params: SpaceFilters & Cursor = {}): Promise<Paged<AdminSpace>> {
  const { signal, cursor, limit, ...filters } = params;
  return apiFetch(`${BASE}/spaces${queryString({ ...filters, cursor, limit: limitParam(limit) })}`, parseSpaces, { signal });
}

export function setSpaceService(code: string, inService: boolean, reason: string): Promise<AdminSpace> {
  const action = inService ? 'in-service' : 'out-of-service';
  return apiFetch(`${idPath('spaces', code)}/${action}`, parseSpace, { method: 'POST', body: { reason } });
}

/** The whole levels tree, live and retired (unpaged: at most 20 live levels with 20 live blocks each). */
export async function listLevels(signal?: AbortSignal): Promise<AdminLevel[]> {
  return (await apiFetch(`${BASE}/levels`, parseLevels, { signal })).items;
}

export function createLevel(body: CreateLevelBody): Promise<AdminLevel> {
  return apiFetch(`${BASE}/levels`, parseLevel, { method: 'POST', body });
}

/** The body never carries the code. */
export function updateLevel(id: string, body: UpdateLevelBody): Promise<AdminLevel> {
  return apiFetch(idPath('levels', id), parseLevel, { method: 'PATCH', body });
}

export function retireLevel(id: string, reason: string): Promise<AdminLevel> {
  return apiFetch(`${idPath('levels', id)}/retire`, parseLevel, { method: 'POST', body: { reason } });
}

export function createBlock(body: CreateBlockBody): Promise<AdminBlock> {
  return apiFetch(`${BASE}/blocks`, parseBlock, { method: 'POST', body });
}

/** The body never carries the code or the level. */
export function updateBlock(id: string, body: UpdateBlockBody): Promise<AdminBlock> {
  return apiFetch(idPath('blocks', id), parseBlock, { method: 'PATCH', body });
}

export function retireBlock(id: string, reason: string): Promise<AdminBlock> {
  return apiFetch(`${idPath('blocks', id)}/retire`, parseBlock, { method: 'POST', body: { reason } });
}

export function createSpace(body: CreateSpaceBody): Promise<AdminSpace> {
  return apiFetch(`${BASE}/spaces`, parseSpace, { method: 'POST', body });
}

/** The body never carries the code. */
export function updateSpace(code: string, body: UpdateSpaceBody): Promise<AdminSpace> {
  return apiFetch(idPath('spaces', code), parseSpace, { method: 'PATCH', body });
}

export function retireSpace(code: string, reason: string): Promise<AdminSpace> {
  return apiFetch(`${idPath('spaces', code)}/retire`, parseSpace, { method: 'POST', body: { reason } });
}

export function listPlaces(params: { state?: PlaceState } & Cursor = {}): Promise<Paged<OverflowPlace>> {
  const { signal, cursor, limit, state } = params;
  return apiFetch(`${BASE}/overflow-places${queryString({ state, cursor, limit: limitParam(limit) })}`, parsePlaces, { signal });
}

/** The answer carries the 16-character ticket code once. No idempotency key: callers keep one request in flight. */
export function createDeskTicket(body: DeskTicketRequest): Promise<DeskTicketResult> {
  return apiFetch(`${BASE}/desk/tickets`, parseDeskTicket, { method: 'POST', body });
}

/** The answer carries the pass code once. A 409 `overflow_pass.place_full` carries `details.capacity`. */
export function createOverflowPass(body: OverflowPassRequest): Promise<OverflowPassResult> {
  return apiFetch(`${BASE}/desk/overflow-passes`, parseOverflowPass, { method: 'POST', body });
}

/** What the desk issued, tickets and passes together, newest first. Entries carry no code. */
export function listDeskHistory(params: { kind?: DeskKind } & Cursor = {}): Promise<Paged<DeskEntry>> {
  const { signal, cursor, limit, kind } = params;
  return apiFetch(`${BASE}/desk/history${queryString({ kind, cursor, limit: limitParam(limit) })}`, parseDeskHistory, { signal });
}

/** The detail page has no single-place read: it finds the place in the live list, then in the retired one. */
export async function getPlace(id: string, signal?: AbortSignal): Promise<OverflowPlace | null> {
  for (const state of ['live', 'retired'] as const) {
    const { items } = await listPlaces({ state, limit: 100, signal });
    const found = items.find((place) => place.id === id);
    if (found) return found;
  }
  return null;
}

export function listPlacePasses(placeId: string, params: { status?: PassStatusFilter } & Cursor = {}): Promise<Paged<OverflowPass>> {
  const { signal, cursor, limit, status } = params;
  return apiFetch(`${idPath('overflow-places', placeId)}/passes${queryString({ status, cursor, limit: limitParam(limit) })}`, parsePlacePasses, { signal });
}

export function voidOverflowPass(id: string, reason: string): Promise<OverflowPass> {
  return apiFetch(`${idPath('overflow-passes', id)}/void`, parsePass, { method: 'POST', body: { reason } });
}

export async function listPlaceAttendants(placeId: string, signal?: AbortSignal): Promise<Attendant[]> {
  return apiFetch(`${idPath('overflow-places', placeId)}/attendants`, parseAttendants, { signal });
}

/** The invitation code goes by email; the answer never carries it. */
export function inviteAttendant(placeId: string, body: AttendantInviteRequest): Promise<AttendantInvite> {
  return apiFetch(`${idPath('overflow-places', placeId)}/attendants`, parseAttendantInvite, { method: 'POST', body });
}

export function revokeAttendant(id: string, reason: string): Promise<Attendant> {
  return apiFetch(`${idPath('attendants', id)}/revoke`, parseAttendant, { method: 'POST', body: { reason } });
}

export function createPlace(body: OverflowPlaceBody): Promise<OverflowPlace> {
  return apiFetch(`${BASE}/overflow-places`, parsePlace, { method: 'POST', body });
}

export function updatePlace(id: string, body: OverflowPlaceBody): Promise<OverflowPlace> {
  return apiFetch(idPath('overflow-places', id), parsePlace, { method: 'PATCH', body });
}

export function retirePlace(id: string, reason: string): Promise<OverflowPlace> {
  return apiFetch(`${idPath('overflow-places', id)}/retire`, parsePlace, { method: 'POST', body: { reason } });
}

export function listTariffs(cursor?: string | null, limit?: number, signal?: AbortSignal): Promise<Paged<TariffVersion>> {
  return apiFetch(`${BASE}/tariffs${queryString({ cursor, limit: limitParam(limit) })}`, parseTariffs, { signal });
}

export function createTariff(body: CreateTariffRequest): Promise<TariffVersion> {
  return apiFetch(`${BASE}/tariffs`, parseTariff, { method: 'POST', body });
}

export function listPolicies(cursor?: string | null, limit?: number, signal?: AbortSignal): Promise<Paged<PolicyVersion>> {
  return apiFetch(`${BASE}/policies${queryString({ cursor, limit: limitParam(limit) })}`, parsePolicies, { signal });
}

export function createPolicy(body: CreatePolicyRequest): Promise<PolicyVersion> {
  return apiFetch(`${BASE}/policies`, parsePolicy, { method: 'POST', body });
}

export function listDevices(params: DeviceFilters & Cursor = {}): Promise<Paged<AdminDevice>> {
  const { signal, cursor, limit, ...filters } = params;
  return apiFetch(`${BASE}/devices${queryString({ ...filters, cursor, limit: limitParam(limit) })}`, parseDevices, { signal });
}

/** The result holds the device secret, shown once: never put it in a query cache, a key, a URL or a log. */
export function createDevice(body: CreateDeviceRequest): Promise<DeviceSecretResult> {
  return apiFetch(`${BASE}/devices`, parseDeviceSecret, { method: 'POST', body });
}

/** Same rule as `createDevice`: the new secret is shown once and kept out of every cache. */
export function rotateDeviceKey(id: string, reason: string): Promise<DeviceSecretResult> {
  return apiFetch(`${idPath('devices', id)}/rotate-key`, parseDeviceSecret, { method: 'POST', body: { reason } });
}

export function disableDevice(id: string, reason: string): Promise<AdminDevice> {
  return apiFetch(`${idPath('devices', id)}/disable`, parseDevice, { method: 'POST', body: { reason } });
}

export function listCards(params: CardFilters & Cursor = {}): Promise<Paged<EmployeeCard>> {
  const { signal, cursor, limit, ...filters } = params;
  return apiFetch(`${BASE}/employee-cards${queryString({ ...filters, cursor, limit: limitParam(limit) })}`, parseCards, { signal });
}

/** The body holds the raw card UID: send it, never put it in a key, a cache or a log. */
export function registerCard(body: RegisterCardRequest): Promise<EmployeeCard> {
  return apiFetch(`${BASE}/employee-cards`, parseCard, { method: 'POST', body });
}

export function revokeCard(id: string, reason: string): Promise<EmployeeCard> {
  return apiFetch(`${idPath('employee-cards', id)}/revoke`, parseCard, { method: 'POST', body: { reason } });
}

export function listCardStays(id: string, cursor?: string | null, limit?: number, signal?: AbortSignal): Promise<Paged<AdminStay>> {
  return apiFetch(`${idPath('employee-cards', id)}/stays${queryString({ cursor, limit: limitParam(limit) })}`, parseStays, { signal });
}

export function listUsers(params: UserFilters & Cursor = {}): Promise<Paged<AdminUserSummary>> {
  const { signal, cursor, limit, ...filters } = params;
  return apiFetch(`${BASE}/users${queryString({ ...filters, cursor, limit: limitParam(limit) })}`, parseUsers, { signal });
}

export function getUser(id: string, signal?: AbortSignal): Promise<AdminUserDetail> {
  return apiFetch(idPath('users', id), parseUser, { signal });
}

export function suspendUser(id: string, reason: string): Promise<SuspendResult> {
  return apiFetch(`${idPath('users', id)}/suspend`, parseSuspend, { method: 'POST', body: { reason } });
}

export function reactivateUser(id: string, reason: string): Promise<AdminUserDetail> {
  return apiFetch(`${idPath('users', id)}/reactivate`, parseUser, { method: 'POST', body: { reason } });
}

export function listAdmins(cursor?: string | null, limit?: number, signal?: AbortSignal): Promise<Paged<AdminUser>> {
  return apiFetch(`${BASE}/admins${queryString({ cursor, limit: limitParam(limit) })}`, parseAdmins, { signal });
}

export function inviteAdmin(body: InviteAdminRequest): Promise<InviteResult> {
  return apiFetch(`${BASE}/admins`, parseInvite, { method: 'POST', body });
}

const parseOccupancy = parseEnvelope(occupancyHistorySchema);
const parseHeatmap = parseEnvelope(heatmapSchema);
const parsePeaks = parseEnvelope(peaksSchema);
const parseReservationPeriods = parseEnvelope(reservationPeriodsSchema);
const parseRevenueSummary = parseEnvelope(revenueSummarySchema);
const parseRevenueReport = parseEnvelope(revenueReportSchema);
const rejectEnvelope = parseEnvelope(z.never());

// Every analytics read takes the search that `analyticsSearch` built ("?from=…&to=…&…"): the only builder (D14).
export function getOccupancy(search: string, signal?: AbortSignal): Promise<OccupancyHistory> {
  return apiFetch(`${BASE}/analytics/occupancy${search}`, parseOccupancy, { signal });
}

export function getHeatmap(search: string, signal?: AbortSignal): Promise<Heatmap> {
  return apiFetch(`${BASE}/analytics/heatmap${search}`, parseHeatmap, { signal });
}

export function getPeaks(search: string, signal?: AbortSignal): Promise<Peaks> {
  return apiFetch(`${BASE}/analytics/peaks${search}`, parsePeaks, { signal });
}

export function getReservationPeriods(search: string, signal?: AbortSignal): Promise<ReservationPeriods> {
  return apiFetch(`${BASE}/analytics/reservations${search}`, parseReservationPeriods, { signal });
}

/** The grouped report when the search has a `group` other than `none`, else the M4 summary (D1). */
export function getRevenue(search: string, signal?: AbortSignal): Promise<RevenueSummary | RevenueReport> {
  const group = new URLSearchParams(search).get('group');
  const grouped = group !== null && group !== 'none';
  return apiFetch(`${BASE}/analytics/revenue${search}`, grouped ? parseRevenueReport : parseRevenueSummary, { signal });
}

const FILENAME = /filename="([^"\\\r\n]{1,200})"/;

/**
 * Downloads one analytics table as CSV (A16). The server names the file; the
 * fallback is `mypark-<table>-<from>-<to>.csv`. A non-CSV answer, an error
 * envelope above all, throws the ApiError it carries. `search` is the view's, so the file has its filters.
 */
export async function downloadAnalyticsCsv(
  table: AnalyticsTable,
  search: string,
  signal?: AbortSignal,
): Promise<{ blob: Blob; filename: string }> {
  let response: Response;
  try {
    response = await fetch(`${BASE}/analytics/${table}.csv${search}`, {
      headers: { Accept: 'text/csv' },
      credentials: 'same-origin',
      signal,
      cache: 'no-store',
    });
  } catch {
    throw new ApiError({ code: 'client.network', message: 'network failure' });
  }
  const query = new URLSearchParams(search);
  const isCsv = (response.headers.get('content-type') ?? '').toLowerCase().startsWith('text/csv');
  if (!response.ok || !isCsv) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await response.text());
    } catch {
      parsed = undefined;
    }
    try {
      rejectEnvelope(parsed, response.status);
    } catch (e) {
      // Like apiFetch: keep the Retry-After header, so a 429 can say how long to wait.
      const header = response.headers.get('Retry-After');
      if (e instanceof ApiError && header !== null) {
        throw new ApiError({
          code: e.code,
          message: e.message,
          details: { ...e.details, retry_after_header: header },
          requestId: e.requestId,
          status: e.status,
        });
      }
      throw e;
    }
    throw new ApiError({ code: 'internal.unexpected', message: 'not a csv answer', status: response.status });
  }
  const filename = FILENAME.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? `mypark-${table}-${query.get('from') ?? ''}-${query.get('to') ?? ''}.csv`;
  return { blob: await response.blob(), filename };
}

const parseAlerts = parseListEnvelope(alertSummarySchema);
const parseAlert = parseEnvelope(alertDetailSchema);
const parseRefund = parseEnvelope(adminRefundResultSchema);
const parseAudit = parseListEnvelope(auditEntrySchema);

export function listAlerts(params: AlertFilters & Cursor = {}): Promise<Paged<AlertSummary>> {
  const { signal, cursor, limit, ...filters } = params;
  return apiFetch(`${BASE}/reconciliation${queryString({ ...filters, cursor, limit: limitParam(limit) })}`, parseAlerts, { signal });
}

export function getAlert(id: string, signal?: AbortSignal): Promise<AlertDetail> {
  return apiFetch(idPath('reconciliation', id), parseAlert, { signal });
}

export function resolveAlert(id: string, note: string): Promise<AlertDetail> {
  return apiFetch(`${idPath('reconciliation', id)}/resolve`, parseAlert, { method: 'POST', body: { note } });
}

/** A 409 `payment.not_refundable` carries `details.reason`; a 409 `alert.already_resolved` carries `details.resolved_at`. */
export function refundPayment(id: string, body: AdminRefundRequest): Promise<AdminRefundResult> {
  return apiFetch(`${idPath('payments', id)}/refund`, parseRefund, { method: 'POST', body });
}

export function listAuditEntries(params: AuditFilters & Cursor = {}): Promise<Paged<AuditEntry>> {
  const { signal, cursor, limit, ...filters } = params;
  return apiFetch(`${BASE}/audit${queryString({ ...filters, cursor, limit: limitParam(limit) })}`, parseAudit, { signal });
}
