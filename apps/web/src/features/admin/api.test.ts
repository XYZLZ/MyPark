import {
  analyticsRangeInvalidErrorFixture,
  heatmapFixture,
  occupancyHistoryFixture,
  peaksFixture,
  reservationPeriodsFixture,
  revenueReportFixture,
  revenueSummaryFixture,
  adminSpacesFixture,
  adminLevelsFixture,
  overflowPlacesFixture,
  adminReservationDetailFixture,
  adminReservationFixture,
  adminDevicesFixture,
  adminRefundResultFixture,
  alertDetailDuplicateChargeFixture,
  alertListFixture,
  auditPageFixture,
  paymentNotRefundableErrorFixture,
  adminStayDetailFixture,
  adminUserDetailFixture,
  adminUsersFixture,
  deviceSecretResultFixture,
  employeeCardsFixture,
  listBody,
  successBody,
} from '@mypark/contracts/fixtures';
import { ApiError } from '@mypark/contracts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import {
  cancelReservation,
  downloadAnalyticsCsv,
  getAlert,
  getHeatmap,
  listAlerts,
  listAuditEntries,
  refundPayment,
  resolveAlert,
  getOccupancy,
  getPeaks,
  getReservationPeriods,
  getRevenue,
  createDevice,
  getUser,
  inviteAdmin,
  listAdmins,
  listCards,
  listCardStays,
  listDevices,
  listReservations,
  listTariffs,
  listUsers,
  markStayLost,
  registerCard,
  rotateDeviceKey,
  listSpaces,
  listLevels,
  createLevel,
  updateLevel,
  retireLevel,
  createBlock,
  updateBlock,
  retireBlock,
  createSpace,
  updateSpace,
  retireSpace,
  listPlaces,
  createPlace,
  updatePlace,
  retirePlace,
  setSpaceService,
  suspendUser,
} from './api';
import { adminKeys } from './keys';

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = 'mp_csrf=; max-age=0';
});

describe('admin api', () => {
  test('listReservations builds /api/admin/v1/reservations?status=confirmed&q=abc and parses the page', async () => {
    const fetchMock = stubFetch(jsonResponse(200, listBody([adminReservationFixture], 20)));

    const result = await listReservations({ status: 'confirmed', q: 'abc', plate: '', cursor: undefined });

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/reservations?status=confirmed&q=abc');
    expect(result.items).toHaveLength(1);
    expect(result.page.limit).toBe(20);
  });

  test('listReservations carries the cursor', async () => {
    const fetchMock = stubFetch(jsonResponse(200, listBody([adminReservationFixture], 20)));

    await listReservations({ cursor: 'abc_-9' });

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/reservations?cursor=abc_-9');
  });

  test('cancelReservation sends X-CSRF-Token and the body', async () => {
    document.cookie = 'mp_csrf=tok123';
    const fetchMock = stubFetch(jsonResponse(200, successBody(adminReservationDetailFixture)));

    await cancelReservation('4f0a3f0e-8b1c-4e6e-9d2a-1c2b3d4e5f60', { reason: 'Barrier broken', refund: 'full' });

    const [url, init = {}] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/admin/v1/reservations/4f0a3f0e-8b1c-4e6e-9d2a-1c2b3d4e5f60/cancel');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('X-CSRF-Token')).toBe('tok123');
    expect(sentBody(fetchMock)).toEqual({ reason: 'Barrier broken', refund: 'full' });
  });

  test('setSpaceService picks the route from inService and sends only the reason', async () => {
    const space = { ...adminSpacesFixture[0]!, status: 'out_of_service', sensor_state: null, sensor_updated_at: null };
    const fetchMock = stubFetch(jsonResponse(200, successBody(space)));

    await setSpaceService('E001', false, 'Pole down');

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/spaces/E001/out-of-service');
    expect(sentBody(fetchMock)).toEqual({ reason: 'Pole down' });
  });

  test('listSpaces sends status, q, limit and cursor and parses the list envelope', async () => {
    const fetchMock = stubFetch(
      jsonResponse(200, { data: [{ ...adminSpacesFixture[9]!, kind: 'standard', status: 'occupied', sensor_state: 'occupied', sensor_updated_at: null }], meta: { request_id: 'req-1', page: { limit: 25, next_cursor: 'E010' } } }),
    );

    const result = await listSpaces({ status: 'occupied', q: 'E01', cursor: 'E009', limit: 25 });

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/spaces?status=occupied&q=E01&cursor=E009&limit=25');
    expect(result.items.map((space) => space.code)).toEqual(['E010']);
    expect(result.page.next_cursor).toBe('E010');
  });

  test('markStayLost returns the ticket code from the response', async () => {
    stubFetch(jsonResponse(200, successBody({ stay: adminStayDetailFixture, ticket_code: 'TK-123' })));

    const result = await markStayLost('4f0a3f0e-8b1c-4e6e-9d2a-1c2b3d4e5f60', 'Driver lost it');

    expect(result.ticket_code).toBe('TK-123');
  });
});

describe('admin api, config slice', () => {
  const ID = '4f0a3f0e-8b1c-4e6e-9d2a-1c2b3d4e5f60';

  test('createDevice returns the secret and sends X-CSRF-Token', async () => {
    document.cookie = 'mp_csrf=tok123';
    const fetchMock = stubFetch(jsonResponse(201, successBody(deviceSecretResultFixture)));

    const result = await createDevice({ kind: 'podium', name: 'Podium 2', reason: 'New unit' });

    const [url, init = {}] = fetchMock.mock.calls[0]!;
    expect([url, init.method]).toEqual(['/api/admin/v1/devices', 'POST']);
    expect(new Headers(init.headers).get('X-CSRF-Token')).toBe('tok123');
    expect(result.secret).toBe(deviceSecretResultFixture.secret);
  });

  test('rotateDeviceKey posts only the reason to the device path', async () => {
    const fetchMock = stubFetch(jsonResponse(200, successBody(deviceSecretResultFixture)));

    await rotateDeviceKey(ID, 'Leaked');

    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/admin/v1/devices/${ID}/rotate-key`);
    expect(sentBody(fetchMock)).toEqual({ reason: 'Leaked' });
  });

  test('list calls build their query strings and drop empty values', async () => {
    const fetchMock = stubFetch(
      jsonResponse(200, listBody(adminDevicesFixture, 50)),
      jsonResponse(200, listBody(employeeCardsFixture, 50)),
      jsonResponse(200, listBody(adminUsersFixture, 50)),
    );

    await listDevices({ kind: 'podium', status: 'active', cursor: 'abc' });
    await listCards({ status: 'revoked', q: '' });
    await listUsers({ q: 'ana', role: 'admin', status: undefined });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/admin/v1/devices?kind=podium&status=active&cursor=abc',
      '/api/admin/v1/employee-cards?status=revoked',
      '/api/admin/v1/users?q=ana&role=admin',
    ]);
  });

  test('user, admin and card calls hit their routes', async () => {
    const fetchMock = stubFetch(
      jsonResponse(200, successBody(adminUserDetailFixture)),
      jsonResponse(200, successBody({ user: adminUserDetailFixture, cancelled_reservation_id: null, refund_id: null })),
      jsonResponse(200, listBody([], 50)),
      jsonResponse(200, listBody([], 50)),
      jsonResponse(201, successBody(employeeCardsFixture[0])),
      jsonResponse(
        201,
        successBody({ id: ID, email: 'a@b.co', first_name: 'A', last_name: 'B', status: 'pending_verification', locale: 'en', created_at: '2026-11-01T00:00:00Z' }),
      ),
    );

    await getUser(ID);
    await suspendUser(ID, 'Abuse');
    await listAdmins('c1');
    await listCardStays(ID, 'c2');
    await registerCard({ card_uid: '04A1B2C3D4', holder_name: 'Ana', employee_code: 'E1', reason: 'Hired' });
    await inviteAdmin({ email: 'a@b.co', first_name: 'A', last_name: 'B' });

    expect(fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}`)).toEqual([
      `GET /api/admin/v1/users/${ID}`,
      `POST /api/admin/v1/users/${ID}/suspend`,
      'GET /api/admin/v1/admins?cursor=c1',
      `GET /api/admin/v1/employee-cards/${ID}/stays?cursor=c2`,
      'POST /api/admin/v1/employee-cards',
      'POST /api/admin/v1/admins',
    ]);
  });

  test('no query key holds a secret, a card UID or a reason', () => {
    const keys = JSON.stringify([
      adminKeys.tariffs,
      adminKeys.policies,
      adminKeys.devices({ kind: 'podium' }),
      adminKeys.cards({ status: 'active', q: 'Ana' }),
      adminKeys.cardStays(ID),
      adminKeys.users({ role: 'driver' }),
      adminKeys.user(ID),
      adminKeys.admins,
    ]);
    expect(keys).not.toContain(deviceSecretResultFixture.secret);
    expect(keys).not.toContain('04A1B2C3D4');
  });
});


describe('analytics api', () => {
  const S = '?from=2026-11-01&to=2026-11-30';
  const csv = (headers: Record<string, string> = {}) =>
    new Response('﻿a,b\r\n1,2\r\n', { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8', ...headers } });

  test.each([
    ['getOccupancy', () => getOccupancy(S), 'occupancy', occupancyHistoryFixture],
    ['getHeatmap', () => getHeatmap(S), 'heatmap', heatmapFixture],
    ['getReservationPeriods', () => getReservationPeriods(`${S}&group=week`), 'reservations', reservationPeriodsFixture],
    ['getRevenue', () => getRevenue(S), 'revenue', revenueSummaryFixture],
    ['getRevenue (group=none)', () => getRevenue(`${S}&group=none`), 'revenue', revenueSummaryFixture],
    ['getRevenue (grouped)', () => getRevenue(`${S}&group=week`), 'revenue', revenueReportFixture],
  ] as const)('%s sends the search as given and parses the answer', async (_name, run, table, fixture) => {
    const fetchMock = stubFetch(jsonResponse(200, successBody(fixture)));
    await expect(run()).resolves.toBeDefined();
    expect(String(fetchMock.mock.calls[0]![0]).startsWith(`/api/admin/v1/analytics/${table}${S}`)).toBe(true);
  });

  test('getPeaks sends the search it is given', async () => {
    const fetchMock = stubFetch(jsonResponse(200, successBody(peaksFixture)));
    await getPeaks(`${S}&n=8&weekdays=6,7`);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([`/api/admin/v1/analytics/peaks${S}&n=8&weekdays=6,7`]);
  });

  test('a getter throws the ApiError of a 422 analytics.range_invalid', async () => {
    stubFetch(jsonResponse(422, analyticsRangeInvalidErrorFixture));
    await expect(getHeatmap(S)).rejects.toMatchObject({ code: 'analytics.range_invalid', details: { reason: 'too_long' } });
  });

  test('downloadAnalyticsCsv returns the blob and the server filename', async () => {
    const fetchMock = stubFetch(csv({ 'Content-Disposition': 'attachment; filename="mypark-peaks-2026-11-01-2026-11-30-n8.csv"' }));
    const { blob, filename } = await downloadAnalyticsCsv('peaks', `${S}&n=8`);
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/analytics/peaks.csv?from=2026-11-01&to=2026-11-30&n=8');
    expect(new Headers(fetchMock.mock.calls[0]![1]!.headers).get('accept')).toBe('text/csv');
    expect(filename).toBe('mypark-peaks-2026-11-01-2026-11-30-n8.csv');
    expect(blob.size).toBeGreaterThan(0);
    expect(blob.type).toMatch(/^text\/csv/);
  });

  test('downloadAnalyticsCsv falls back to mypark-<table>-<from>-<to>.csv from the search', async () => {
    const fetchMock = stubFetch(csv());
    const { filename } = await downloadAnalyticsCsv('heatmap', S);
    expect(filename).toBe('mypark-heatmap-2026-11-01-2026-11-30.csv');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/analytics/heatmap.csv?from=2026-11-01&to=2026-11-30');
  });

  test('downloadAnalyticsCsv throws ApiError analytics.range_invalid on a 422', async () => {
    stubFetch(jsonResponse(422, analyticsRangeInvalidErrorFixture));
    const error = await downloadAnalyticsCsv('revenue', S).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'analytics.range_invalid', status: 422, details: { reason: 'too_long' } });
  });

  test('a 200 that is not CSV, and a network failure, are ApiErrors', async () => {
    stubFetch(jsonResponse(200, successBody(heatmapFixture)));
    await expect(downloadAnalyticsCsv('heatmap', S)).rejects.toMatchObject({ code: 'internal.unexpected' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('down'); }));
    await expect(downloadAnalyticsCsv('heatmap', S)).rejects.toMatchObject({ code: 'client.network' });
  });

  test('adminKeys.analytics keys each item by its table and whole search', () => {
    expect(adminKeys.analytics('peaks', `${S}&n=8`)).toEqual(['admin', 'analytics', 'peaks', `${S}&n=8`]);
    expect(adminKeys.analytics('heatmap', S)).toEqual(['admin', 'analytics', 'heatmap', S]);
  });
});

describe('monitoring api', () => {
  const ID = alertListFixture[0]!.id;

  test('listAlerts and listAuditEntries drop empty filters and parse the page', async () => {
    const fetchMock = stubFetch(
      jsonResponse(200, listBody(alertListFixture, 20)),
      jsonResponse(200, listBody(auditPageFixture, 20)),
    );
    const alerts = await listAlerts({ state: 'open', kind: undefined, cursor: null });
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/reconciliation?state=open');
    expect(alerts.items).toHaveLength(alertListFixture.length);
    const audit = await listAuditEntries({ actor: '', action: 'reservation.', entity_type: '', from: '2026-11-01', cursor: 'abc' });
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/admin/v1/audit?action=reservation.&from=2026-11-01&cursor=abc');
    expect(audit.items).toHaveLength(auditPageFixture.length);
  });

  test('getAlert, resolveAlert and refundPayment parse their results', async () => {
    const fetchMock = stubFetch(
      jsonResponse(200, successBody(alertDetailDuplicateChargeFixture)),
      jsonResponse(200, successBody(alertDetailDuplicateChargeFixture)),
      jsonResponse(200, successBody(adminRefundResultFixture)),
    );
    expect((await getAlert(ID)).id).toBe(alertDetailDuplicateChargeFixture.id);
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/admin/v1/reconciliation/${ID}`);
    await resolveAlert(ID, 'Handled by hand');
    expect(fetchMock.mock.calls[1]![0]).toBe(`/api/admin/v1/reconciliation/${ID}/resolve`);
    expect(sentBody(fetchMock, 1)).toEqual({ note: 'Handled by hand' });
    const body = { reason: 'Duplicate charge', alert_id: ID };
    const refund = await refundPayment(adminRefundResultFixture.payment_id, body);
    expect(refund.refund.status).toBe('pending');
    expect(fetchMock.mock.calls[2]![0]).toBe(`/api/admin/v1/payments/${adminRefundResultFixture.payment_id}/refund`);
    expect(sentBody(fetchMock, 2)).toEqual(body);
  });

  test('a 409 payment.not_refundable throws an ApiError with details.reason', async () => {
    stubFetch(jsonResponse(409, paymentNotRefundableErrorFixture));
    const error = await refundPayment(adminRefundResultFixture.payment_id, { reason: 'Try it' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'payment.not_refundable', status: 409, details: { reason: 'history' } });
  });

  test('the alert detail key sits under alertsAll (F18)', () => {
    expect(adminKeys.alerts({ state: 'open' })).toEqual(['admin', 'alerts', 'list', { state: 'open' }]);
    expect(adminKeys.alert(ID).slice(0, adminKeys.alertsAll.length)).toEqual([...adminKeys.alertsAll]);
    expect(adminKeys.audit({ actor: 'x' })).toEqual(['admin', 'audit', { actor: 'x' }]);
  });
});

describe('admin api, paging', () => {
  test('list functions send limit when given, after the filters and the cursor', async () => {
    const fetchMock = stubFetch(jsonResponse(200, listBody([], 25)));

    await listUsers({ limit: 25 });
    await listUsers({ q: 'ana', limit: 10, cursor: 'c1' });
    await listTariffs(null, 10);
    await listTariffs('c2', undefined, new AbortController().signal);
    await listCardStays('4f0a3f0e-8b1c-4e6e-9d2a-1c2b3d4e5f60', 'c3', 50);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/admin/v1/users?limit=25',
      '/api/admin/v1/users?q=ana&cursor=c1&limit=10',
      '/api/admin/v1/tariffs?limit=10',
      '/api/admin/v1/tariffs?cursor=c2',
      '/api/admin/v1/employee-cards/4f0a3f0e-8b1c-4e6e-9d2a-1c2b3d4e5f60/stays?cursor=c3&limit=50',
    ]);
  });
});

describe('admin api, layout and places', () => {
  const LEVEL = adminLevelsFixture[0]!;
  const BLOCK = LEVEL.blocks[0]!;
  const PLACE = overflowPlacesFixture[0]!;
  const bodyOfCall = (mock: ReturnType<typeof stubFetch>) => JSON.parse(String((mock.mock.calls[0]![1] as RequestInit).body));
  const methodOfCall = (mock: ReturnType<typeof stubFetch>) => (mock.mock.calls[0]![1] as RequestInit).method;

  test('listLevels reads the unpaged list envelope and returns the tree', async () => {
    const fetchMock = stubFetch(jsonResponse(200, listBody(adminLevelsFixture, 6)));

    const levels = await listLevels();

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/levels');
    expect(levels.map((level) => level.code)).toEqual(['N1', 'N2', 'N3', 'N4', 'N5']);
    expect(levels[0]!.blocks[0]!.first_code).toBe('E001');
  });

  test('createLevel and createBlock POST their body as given', async () => {
    const level = stubFetch(jsonResponse(201, successBody(LEVEL)));
    await createLevel({ code: 'n9', name: 'Nivel 9', sort: 9, reason: 'Nuevo nivel' });
    expect(level.mock.calls[0]![0]).toBe('/api/admin/v1/levels');
    expect(methodOfCall(level)).toBe('POST');
    expect(bodyOfCall(level)).toEqual({ code: 'n9', name: 'Nivel 9', sort: 9, reason: 'Nuevo nivel' });

    const block = stubFetch(jsonResponse(201, successBody(BLOCK)));
    await createBlock({ level_id: LEVEL.id, code: 'c', name: 'Bloque C', sort: 3, reason: 'Nuevo bloque' });
    expect(block.mock.calls[0]![0]).toBe('/api/admin/v1/blocks');
    expect(bodyOfCall(block)).toEqual({ level_id: LEVEL.id, code: 'c', name: 'Bloque C', sort: 3, reason: 'Nuevo bloque' });
  });

  test('updateLevel and updateBlock PATCH by id and send no code', async () => {
    const level = stubFetch(jsonResponse(200, successBody(LEVEL)));
    await updateLevel(LEVEL.id, { name: 'Sótano', sort: 2, reason: 'Renombrar' });
    expect(level.mock.calls[0]![0]).toBe(`/api/admin/v1/levels/${LEVEL.id}`);
    expect(methodOfCall(level)).toBe('PATCH');
    expect(Object.keys(bodyOfCall(level)).sort()).toEqual(['name', 'reason', 'sort']);

    const block = stubFetch(jsonResponse(200, successBody(BLOCK)));
    await updateBlock(BLOCK.id, { name: 'Ala norte', sort: 1, reason: 'Renombrar' });
    expect(block.mock.calls[0]![0]).toBe(`/api/admin/v1/blocks/${BLOCK.id}`);
    expect(Object.keys(bodyOfCall(block)).sort()).toEqual(['name', 'reason', 'sort']);
  });

  test('retire calls POST /retire with only the reason', async () => {
    const level = stubFetch(jsonResponse(200, successBody(LEVEL)));
    await retireLevel(LEVEL.id, 'Ya no se usa');
    expect(level.mock.calls[0]![0]).toBe(`/api/admin/v1/levels/${LEVEL.id}/retire`);
    expect(bodyOfCall(level)).toEqual({ reason: 'Ya no se usa' });

    const block = stubFetch(jsonResponse(200, successBody(BLOCK)));
    await retireBlock(BLOCK.id, 'Ya no se usa');
    expect(block.mock.calls[0]![0]).toBe(`/api/admin/v1/blocks/${BLOCK.id}/retire`);

    const space = stubFetch(jsonResponse(200, successBody({ ...adminSpacesFixture[0]!, retired_at: '2026-11-28T12:00:00Z' })));
    await retireSpace('E001', 'Ya no se usa');
    expect(space.mock.calls[0]![0]).toBe('/api/admin/v1/spaces/E001/retire');
    expect(bodyOfCall(space)).toEqual({ reason: 'Ya no se usa' });
  });

  test('createSpace and updateSpace send the block and kind, never the code on update', async () => {
    const create = stubFetch(jsonResponse(201, successBody(adminSpacesFixture[0]!)));
    await createSpace({ code: 'e281', block_id: BLOCK.id, kind: 'standard', reason: 'Nuevo espacio' });
    expect(create.mock.calls[0]![0]).toBe('/api/admin/v1/spaces');
    expect(bodyOfCall(create)).toEqual({ code: 'e281', block_id: BLOCK.id, kind: 'standard', reason: 'Nuevo espacio' });

    const update = stubFetch(jsonResponse(200, successBody(adminSpacesFixture[0]!)));
    await updateSpace('E001', { block_id: BLOCK.id, kind: 'accessible', reason: 'Mover' });
    expect(update.mock.calls[0]![0]).toBe('/api/admin/v1/spaces/E001');
    expect(methodOfCall(update)).toBe('PATCH');
    expect(Object.keys(bodyOfCall(update)).sort()).toEqual(['block_id', 'kind', 'reason']);
  });

  test('listSpaces sends level, block and the retired status', async () => {
    const fetchMock = stubFetch(jsonResponse(200, listBody([], 50)));
    await listSpaces({ status: 'retired', level: LEVEL.id, block: BLOCK.id, limit: 50 });
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/admin/v1/spaces?status=retired&level=${LEVEL.id}&block=${BLOCK.id}&limit=50`);
  });

  test('the overflow places functions use state, cursor and limit and PATCH a full body', async () => {
    const list = stubFetch(jsonResponse(200, listBody(overflowPlacesFixture, 25)));
    const result = await listPlaces({ state: 'retired', cursor: 'c1', limit: 25 });
    expect(list.mock.calls[0]![0]).toBe('/api/admin/v1/overflow-places?state=retired&cursor=c1&limit=25');
    expect(result.items).toHaveLength(overflowPlacesFixture.length);

    const body = { name: 'Plaza', address: 'Calle Hostos 120', capacity: 60, active: true, reason: 'Alta' };
    const create = stubFetch(jsonResponse(201, successBody(PLACE)));
    await createPlace(body);
    expect(create.mock.calls[0]![0]).toBe('/api/admin/v1/overflow-places');
    expect(bodyOfCall(create)).toEqual(body);

    const update = stubFetch(jsonResponse(200, successBody(PLACE)));
    await updatePlace(PLACE.id, body);
    expect(update.mock.calls[0]![0]).toBe(`/api/admin/v1/overflow-places/${PLACE.id}`);
    expect(methodOfCall(update)).toBe('PATCH');

    const retire = stubFetch(jsonResponse(200, successBody(PLACE)));
    await retirePlace(PLACE.id, 'Cerrado');
    expect(retire.mock.calls[0]![0]).toBe(`/api/admin/v1/overflow-places/${PLACE.id}/retire`);
  });

  test('the layout keys', () => {
    expect(adminKeys.levels).toEqual(['admin', 'levels']);
    expect(adminKeys.places('retired').slice(0, 2)).toEqual([...adminKeys.placesAll]);
  });
});
