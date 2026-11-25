import {
  adminReservationDetailFixture,
  adminReservationFixture,
  adminStayDetailFixture,
  listBody,
  successBody,
} from '@mypark/contracts/fixtures';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { cancelReservation, listReservations, markStayLost, setSpaceService } from './api';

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
    const space = { code: 'E001', kind: 'standard', status: 'out_of_service', sensor_state: null, sensor_updated_at: null };
    const fetchMock = stubFetch(jsonResponse(200, successBody(space)));

    await setSpaceService('E001', false, 'Pole down');

    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/spaces/E001/out-of-service');
    expect(sentBody(fetchMock)).toEqual({ reason: 'Pole down' });
  });

  test('markStayLost returns the ticket code from the response', async () => {
    stubFetch(jsonResponse(200, successBody({ stay: adminStayDetailFixture, ticket_code: 'TK-123' })));

    const result = await markStayLost('4f0a3f0e-8b1c-4e6e-9d2a-1c2b3d4e5f60', 'Driver lost it');

    expect(result.ticket_code).toBe('TK-123');
  });
});
