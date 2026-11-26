import { describe, expect, test } from 'vitest';
import { buildUpstreamQuery } from '@/lib/bff/allowlist';
import { ADMIN_BFF_ENTRIES, matchAdminRoute } from './allowlist';

const RES = '019a3f00-0000-7000-8000-000000000001';

describe('matchAdminRoute', () => {
  test('lists the 17 slice-1 and 18 slice-2 operations and never the stream', () => {
    expect(ADMIN_BFF_ENTRIES).toHaveLength(35);
    expect(ADMIN_BFF_ENTRIES.some((entry) => entry.path.startsWith('stream'))).toBe(false);
    expect(matchAdminRoute('GET', ['stream'])).toBeNull();
  });

  test('maps a path under /v1/admin', () => {
    expect(matchAdminRoute('POST', ['reservations', RES, 'cancel'])?.upstreamPath).toBe(`/v1/admin/reservations/${RES}/cancel`);
    expect(matchAdminRoute('POST', ['spaces', 'E001', 'out-of-service'])?.upstreamPath).toBe('/v1/admin/spaces/E001/out-of-service');
    expect(matchAdminRoute('POST', ['devices', RES, 'rotate-key'])?.upstreamPath).toBe(`/v1/admin/devices/${RES}/rotate-key`);
    expect(matchAdminRoute('GET', ['employee-cards', RES, 'stays'])?.upstreamPath).toBe(`/v1/admin/employee-cards/${RES}/stays`);
  });

  test.each([
    ['GET', ['reservations', 'not-a-uuid']],
    ['GET', ['reservations', `${RES}/..`]],
    ['POST', ['spaces', 'e001', 'in-service']],
    ['POST', ['spaces', 'E001%2F..', 'in-service']],
    ['POST', ['spaces', 'E0000000001', 'in-service']],
    ['DELETE', ['lot']],
    ['POST', ['devices', RES, 'delete']],
    ['DELETE', ['users', RES]],
    ['POST', ['devices', 'not-a-uuid', 'rotate-key']],
    ['GET', ['devices', RES]],
    ['PATCH', ['tariffs']],
    ['GET', ['dashboard', 'x']],
  ])('rejects %s %j', (method, segments) => {
    expect(matchAdminRoute(method, segments)).toBeNull();
  });
});

describe('admin query patterns', () => {
  const query = (segments: string[], search: string) =>
    buildUpstreamQuery(matchAdminRoute('GET', segments)!, new URLSearchParams(search));

  test.each([
    [['reservations'], 'status=expired_no_show&from=2026-11-01&to=2026-11-30&limit=100&cursor=abc_-1'],
    [['reservations'], 'plate=&q='],
    [['reservations'], 'plate=a-123%20456&q=Ana%20P%C3%A9rez%40mail.com'],
    [['stays'], 'status=paid&credential=employee_card&from=2026-11-01T00%3A00%3A00%2B04%3A00&to=2026-11-02T00%3A00%3A00Z'],
    [['lot', 'closures'], 'state=upcoming&limit=1'],
    [['devices'], 'kind=sensor_gateway&status=revoked&limit=5'],
    [['employee-cards'], 'status=active&q=Ana%20P%C3%A9rez&cursor=abc_-1'],
    [['users'], 'q=ana&status=pending_verification&role=admin'],
    [['tariffs'], 'limit=50&cursor=abc'],
    [['admins'], 'limit=1'],
  ])('forwards valid values for %j', (segments, search) => {
    expect(query(segments, search)).toEqual({ ok: true, search: new URLSearchParams(search).toString() });
  });

  test.each([
    [['reservations'], 'limit=101', 'limit', 'numeric'],
    [['reservations'], 'limit=0', 'limit', 'numeric'],
    [['reservations'], 'from=2026-1-1', 'from', 'pattern'],
    [['reservations'], 'status=paid', 'status', 'pattern'],
    [['reservations'], `q=${'a'.repeat(101)}`, 'q', 'pattern'],
    [['reservations'], 'q=a%0Ab', 'q', 'pattern'],
    [['reservations'], 'plate=ABC_123', 'plate', 'pattern'],
    [['stays'], 'status=confirmed', 'status', 'pattern'],
    [['stays'], 'credential=card', 'credential', 'pattern'],
    [['stays'], 'from=2026-11-01', 'from', 'pattern'],
    [['lot', 'closures'], 'state=soon', 'state', 'pattern'],
    [['lot', 'closures'], 'cursor=a%2Fb', 'cursor', 'cursor'],
    [['devices'], 'kind=gate', 'kind', 'pattern'],
    [['devices'], 'status=paid', 'status', 'pattern'],
    [['employee-cards'], 'q=a%0Ab', 'q', 'pattern'],
    [['users'], 'role=root', 'role', 'pattern'],
    [['users'], 'status=banned', 'status', 'pattern'],
    [['admins'], 'limit=0', 'limit', 'numeric'],
  ])('%j %s is rejected as %s %s', (segments, search, field, rule) => {
    expect(query(segments, search)).toEqual({ ok: false, field, rule });
  });

  test('drops unknown parameters', () => {
    expect(query(['reservations'], 'user_id=1&status=confirmed')).toEqual({ ok: true, search: 'status=confirmed' });
    expect(query(['users'], 'role=driver&email=a%40b.c')).toEqual({ ok: true, search: 'role=driver' });
    expect(buildUpstreamQuery(matchAdminRoute('GET', ['dashboard'])!, new URLSearchParams('limit=5'))).toEqual({ ok: true, search: '' });
  });
});
