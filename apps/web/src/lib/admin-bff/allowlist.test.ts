import { describe, expect, test } from 'vitest';
import { buildUpstreamQuery } from '@/lib/bff/allowlist';
import { ADMIN_BFF_ENTRIES, matchAdminRoute } from './allowlist';

const RES = '019a3f00-0000-7000-8000-000000000001';

describe('matchAdminRoute', () => {
  test('lists the 17 slice-1, 18 slice-2, 10 slice-3, 5 slice-4, 14 layout and place, 2 arrival exception, 2 desk and 6 desk-history, pass and attendant operations and never the stream', () => {
    expect(ADMIN_BFF_ENTRIES).toHaveLength(74);
    expect(ADMIN_BFF_ENTRIES.some((entry) => entry.path.startsWith('stream'))).toBe(false);
    expect(matchAdminRoute('GET', ['stream'])).toBeNull();
  });

  test('maps a path under /v1/admin', () => {
    expect(matchAdminRoute('POST', ['reservations', RES, 'cancel'])?.upstreamPath).toBe(`/v1/admin/reservations/${RES}/cancel`);
    expect(matchAdminRoute('POST', ['spaces', 'E001', 'out-of-service'])?.upstreamPath).toBe('/v1/admin/spaces/E001/out-of-service');
    expect(matchAdminRoute('POST', ['devices', RES, 'rotate-key'])?.upstreamPath).toBe(`/v1/admin/devices/${RES}/rotate-key`);
    expect(matchAdminRoute('GET', ['employee-cards', RES, 'stays'])?.upstreamPath).toBe(`/v1/admin/employee-cards/${RES}/stays`);
  });

  test('layout and place routes are allow-listed', () => {
    const routes: [string, string[], string][] = [
      ['GET', ['levels'], '/v1/admin/levels'],
      ['POST', ['levels'], '/v1/admin/levels'],
      ['PATCH', ['levels', RES], `/v1/admin/levels/${RES}`],
      ['POST', ['levels', RES, 'retire'], `/v1/admin/levels/${RES}/retire`],
      ['POST', ['blocks'], '/v1/admin/blocks'],
      ['PATCH', ['blocks', RES], `/v1/admin/blocks/${RES}`],
      ['POST', ['blocks', RES, 'retire'], `/v1/admin/blocks/${RES}/retire`],
      ['POST', ['spaces'], '/v1/admin/spaces'],
      ['PATCH', ['spaces', 'E001'], '/v1/admin/spaces/E001'],
      ['POST', ['spaces', 'S-01', 'retire'], '/v1/admin/spaces/S-01/retire'],
      ['GET', ['overflow-places'], '/v1/admin/overflow-places'],
      ['POST', ['overflow-places'], '/v1/admin/overflow-places'],
      ['PATCH', ['overflow-places', RES], `/v1/admin/overflow-places/${RES}`],
      ['POST', ['overflow-places', RES, 'retire'], `/v1/admin/overflow-places/${RES}/retire`],
    ];
    for (const [method, segments, upstream] of routes) {
      expect(matchAdminRoute(method, segments)?.upstreamPath, `${method} ${upstream}`).toBe(upstream);
    }
    expect(matchAdminRoute('PATCH', ['spaces', 'e001'])).toBeNull();
    expect(matchAdminRoute('PATCH', ['levels', 'N1'])).toBeNull();
    expect(matchAdminRoute('DELETE', ['levels', RES])).toBeNull();
    expect(matchAdminRoute('GET', ['blocks'])).toBeNull();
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

  test('spaces forwards status, q, limit and cursor and refuses a bad status or q', () => {
    expect(query(['spaces'], 'status=free&q=e0&limit=50&cursor=abc_-1')).toEqual({
      ok: true,
      search: 'status=free&q=e0&limit=50&cursor=abc_-1',
    });
    expect(query(['spaces'], 'q=E%25')).toEqual({ ok: false, field: 'q', rule: 'pattern' });
    expect(query(['spaces'], 'status=busy')).toEqual({ ok: false, field: 'status', rule: 'pattern' });
  });

  test('spaces list forwards level, block and status=retired', () => {
    expect(query(['spaces'], `status=retired&level=${RES}&block=${RES}`)).toEqual({
      ok: true,
      search: `status=retired&level=${RES}&block=${RES}`,
    });
    expect(query(['spaces'], 'level=N1')).toEqual({ ok: false, field: 'level', rule: 'pattern' });
    expect(query(['spaces'], 'block=B1')).toEqual({ ok: false, field: 'block', rule: 'pattern' });
  });

  test('overflow places forward state, limit and cursor', () => {
    expect(query(['overflow-places'], 'state=retired&limit=20&cursor=abc_-1')).toEqual({
      ok: true,
      search: 'state=retired&limit=20&cursor=abc_-1',
    });
    expect(query(['overflow-places'], 'state=all')).toEqual({ ok: false, field: 'state', rule: 'pattern' });
  });

  test('every paged admin GET list accepts limit and cursor', () => {
    const paged = [
      'reservations',
      'stays',
      'lot/closures',
      'spaces',
      'overflow-places',
      'tariffs',
      'policies',
      'devices',
      'employee-cards',
      'employee-cards/:id/stays',
      'users',
      'admins',
      'reconciliation',
      'audit',
    ];
    for (const path of paged) {
      const entry = ADMIN_BFF_ENTRIES.find((e) => e.method === 'GET' && e.path === path);
      expect(entry, path).toBeDefined();
      expect(Object.keys(entry!.query ?? {}), path).toEqual(expect.arrayContaining(['limit', 'cursor']));
    }
  });

  test('drops unknown parameters', () => {
    expect(query(['reservations'], 'user_id=1&status=confirmed')).toEqual({ ok: true, search: 'status=confirmed' });
    expect(query(['users'], 'role=driver&email=a%40b.c')).toEqual({ ok: true, search: 'role=driver' });
    expect(buildUpstreamQuery(matchAdminRoute('GET', ['dashboard'])!, new URLSearchParams('limit=5'))).toEqual({ ok: true, search: '' });
  });
});


describe('analytics routes', () => {
  const query = (path: string, search: string) =>
    buildUpstreamQuery(matchAdminRoute('GET', path.split('/'))!, new URLSearchParams(search));

  test('the five reads and their .csv twins are GET only; the twins are marked csv', () => {
    for (const table of ['occupancy', 'heatmap', 'peaks', 'reservations', 'revenue']) {
      expect(matchAdminRoute('GET', ['analytics', table])).toMatchObject({ upstreamPath: `/v1/admin/analytics/${table}` });
      expect(matchAdminRoute('GET', ['analytics', table])?.csv).toBeUndefined();
      expect(matchAdminRoute('GET', ['analytics', `${table}.csv`])).toMatchObject({ upstreamPath: `/v1/admin/analytics/${table}.csv`, csv: true });
      expect(matchAdminRoute('POST', ['analytics', table])).toBeNull();
      expect(matchAdminRoute('POST', ['analytics', `${table}.csv`])).toBeNull();
    }
    expect(matchAdminRoute('GET', ['analytics', 'heatmap.xlsx'])).toBeNull();
    expect(matchAdminRoute('GET', ['analytics', 'heatmap.csv', 'x'])).toBeNull();
  });

  test('forwards from, to and (peaks only) n; drops the rest', () => {
    expect(query('analytics/heatmap', 'from=2026-11-01&to=2026-11-30&n=5&x=1')).toEqual({ ok: true, search: 'from=2026-11-01&to=2026-11-30' });
    expect(query('analytics/peaks.csv', 'from=2026-11-01&to=2026-11-30&n=20')).toEqual({ ok: true, search: 'from=2026-11-01&to=2026-11-30&n=20' });
  });

  test.each([['0'], ['21'], ['05'], ['x']])('peaks n=%s is rejected on field n', (n) => {
    expect(query('analytics/peaks', `from=2026-11-01&to=2026-11-30&n=${n}`)).toEqual({ ok: false, field: 'n', rule: 'pattern' });
  });
});

describe('analytics filters', () => {
  const query = (path: string, search: string) =>
    buildUpstreamQuery(matchAdminRoute('GET', path.split('/'))!, new URLSearchParams(search));
  const R = 'from=2026-11-01&to=2026-11-30';
  // The BFF re-encodes the query, so a comma comes out as %2C; Go decodes it back.
  const encoded = (search: string) => new URLSearchParams(search).toString();
  const CASES: Record<string, string[]> = {
    occupancy: ['bucket=1w', 'weekdays=1,3,7', 'hour_from=18', 'hour_to=24'],
    heatmap: ['weekdays=1,2,3,4,5,6,7', 'hour_from=0', 'hour_to=1'],
    peaks: ['n=10', 'weekdays=6,7'],
    reservations: ['status=completed,expired_no_show', 'refund_reason=admin_override,facility_closed', 'group=month'],
    revenue: ['source=reservation,desk_ticket', 'method=cash', 'group=week'],
  };
  const rows = Object.entries(CASES).flatMap(([table, params]) =>
    ['', '.csv'].flatMap((ext) => params.map((p) => [`analytics/${table}${ext}`, p] as const)),
  );

  test.each(rows)('every analytics filter passes on the view and its csv twin: %s ? %s', (path, param) => {
    expect(query(path, `${R}&${param}`)).toEqual({ ok: true, search: encoded(`${R}&${param}`) });
  });

  test.each([
    ['analytics/occupancy', 'weekdays=8', 'weekdays'],
    ['analytics/occupancy.csv', 'weekdays=1,,2', 'weekdays'],
    ['analytics/occupancy', 'weekdays=', 'weekdays'],
    ['analytics/occupancy', 'bucket=2h', 'bucket'],
    ['analytics/occupancy.csv', 'hour_to=25', 'hour_to'],
    ['analytics/heatmap', 'hour_from=24', 'hour_from'],
    ['analytics/heatmap.csv', 'hour_to=0', 'hour_to'],
    ['analytics/peaks', 'weekdays=0', 'weekdays'],
    ['analytics/reservations', 'status=open', 'status'],
    ['analytics/reservations.csv', 'refund_reason=none', 'refund_reason'],
    ['analytics/reservations', 'group=year', 'group'],
    ['analytics/reservations', 'group=none', 'group'],
    ['analytics/revenue', 'source=card', 'source'],
    ['analytics/revenue.csv', 'method=none', 'method'],
    ['analytics/revenue', 'group=year', 'group'],
  ])('bad analytics filter values are a pattern error at the BFF: %s ? %s', (path, param, field) => {
    expect(query(path, `${R}&${param}`)).toEqual({ ok: false, field, rule: 'pattern' });
  });

  test('a repeated list key is rejected: the server keeps only the first value', () => {
    expect(query('analytics/heatmap', `${R}&weekdays=1&weekdays=2`)).toEqual({ ok: false, field: 'weekdays', rule: 'pattern' });
  });

  test('revenue accepts group none', () => {
    expect(query('analytics/revenue', `${R}&group=none`)).toEqual({ ok: true, search: encoded(`${R}&group=none`) });
  });

  test('filters of another item are dropped by the BFF', () => {
    expect(query('analytics/heatmap', `${R}&status=completed`)).toEqual({ ok: true, search: R });
    expect(query('analytics/peaks.csv', `${R}&hour_from=3&bucket=1h`)).toEqual({ ok: true, search: R });
    expect(query('analytics/revenue', `${R}&weekdays=1`)).toEqual({ ok: true, search: R });
  });
});

describe('monitoring routes', () => {
  const ALERT = '019a3f00-0000-7000-8000-0000000000a1';
  const query = (path: string, search: string) =>
    buildUpstreamQuery(matchAdminRoute('GET', path.split('/'))!, new URLSearchParams(search));
  const rejected = (path: string, search: string) => {
    const result = query(path, search);
    return result.ok ? null : result.field;
  };

  test('the five routes map under /v1/admin; payments/:id has no GET', () => {
    expect(matchAdminRoute('GET', ['reconciliation'])?.upstreamPath).toBe('/v1/admin/reconciliation');
    expect(matchAdminRoute('GET', ['reconciliation', ALERT])?.upstreamPath).toBe(`/v1/admin/reconciliation/${ALERT}`);
    expect(matchAdminRoute('POST', ['reconciliation', ALERT, 'resolve'])?.upstreamPath).toBe(`/v1/admin/reconciliation/${ALERT}/resolve`);
    expect(matchAdminRoute('POST', ['payments', ALERT, 'refund'])?.upstreamPath).toBe(`/v1/admin/payments/${ALERT}/refund`);
    expect(matchAdminRoute('GET', ['audit'])?.upstreamPath).toBe('/v1/admin/audit');
    expect(matchAdminRoute('GET', ['payments', ALERT])).toBeNull();
    expect(matchAdminRoute('GET', ['payments', ALERT, 'refund'])).toBeNull();
    expect(matchAdminRoute('POST', ['audit'])).toBeNull();
    expect(matchAdminRoute('POST', ['reconciliation'])).toBeNull();
    expect(matchAdminRoute('GET', ['reconciliation', 'not-a-uuid'])).toBeNull();
  });

  test('state and kind pass a known value; anything else is rejected on its field', () => {
    expect(query('reconciliation', 'state=open&kind=sensor_drift&limit=20&x=1')).toEqual({ ok: true, search: 'state=open&kind=sensor_drift&limit=20' });
    expect(rejected('reconciliation', 'state=x')).toBe('state');
    expect(rejected('reconciliation', 'kind=x')).toBe('kind');
    expect(query('reconciliation', 'kind=space_unassigned')).toEqual({ ok: true, search: 'kind=space_unassigned' });
  });

  const UUID = '019a3f00-0000-7000-8000-000000000001';
  test.each([[UUID], ['admin@mypark.example']])('audit actor %s passes', (actor) => {
    expect(query('audit', `actor=${encodeURIComponent(actor)}`).ok).toBe(true);
  });

  test.each([
    ['actor=abc', 'actor'],
    ['actor=', 'actor'],
    ['action=Reservation', 'action'],
    [`action=${'a'.repeat(61)}`, 'action'],
    ['entity_type=Reservation', 'entity_type'],
    ['entity_id=a%20b', 'entity_id'],
    ['from=2026-1-1', 'from'],
  ])('audit %s is rejected on field %s', (search, field) => {
    expect(rejected('audit', search)).toBe(field);
  });

  test('audit action: 60 characters, a prefix with a dot and a full action pass; unknown params are dropped', () => {
    expect(query('audit', `action=${'a'.repeat(60)}`).ok).toBe(true);
    expect(query('audit', 'action=reservation.')).toEqual({ ok: true, search: 'action=reservation.' });
    expect(query('audit', 'action=reservation.cancelled_by_admin&entity_type=reservation&from=2026-11-01&to=2026-11-30&junk=1')).toEqual({
      ok: true,
      search: 'action=reservation.cancelled_by_admin&entity_type=reservation&from=2026-11-01&to=2026-11-30',
    });
  });
});

describe('arrival exceptions', () => {
  test('forwards the two routes and never forwards reopen_minutes in the query', () => {
    expect(matchAdminRoute('POST', ['reservations', RES, 'arrival-exceptions'])?.upstreamPath).toBe(`/v1/admin/reservations/${RES}/arrival-exceptions`);
    expect(matchAdminRoute('GET', ['reservations', RES, 'arrival-exceptions'])).toBeNull();
    expect(matchAdminRoute('POST', ['arrival-exceptions'])).toBeNull();
    const list = matchAdminRoute('GET', ['arrival-exceptions'])!;
    expect(list.upstreamPath).toBe('/v1/admin/arrival-exceptions');
    const search = 'from=2026-12-01&to=2026-12-02&limit=25&cursor=abc_-1';
    expect(buildUpstreamQuery(list, new URLSearchParams(search))).toEqual({ ok: true, search });
    expect(buildUpstreamQuery(list, new URLSearchParams(`${search}&reopen_minutes=15`))).toEqual({ ok: true, search });
    expect(buildUpstreamQuery(list, new URLSearchParams('from=2026-1-1'))).toEqual({ ok: false, field: 'from', rule: 'pattern' });
    expect(buildUpstreamQuery(list, new URLSearchParams('limit=101'))).toEqual({ ok: false, field: 'limit', rule: 'numeric' });
  });
});

describe('desk', () => {
  test('forwards only the two POST routes', () => {
    expect(matchAdminRoute('POST', ['desk', 'tickets'])?.upstreamPath).toBe('/v1/admin/desk/tickets');
    expect(matchAdminRoute('POST', ['desk', 'overflow-passes'])?.upstreamPath).toBe('/v1/admin/desk/overflow-passes');
    expect(matchAdminRoute('GET', ['desk', 'tickets'])).toBeNull();
    expect(matchAdminRoute('POST', ['desk', 'history'])).toBeNull();
  });

  test('history, place passes and attendants are allow-listed with their own methods', () => {
    expect(matchAdminRoute('GET', ['desk', 'history'])?.upstreamPath).toBe('/v1/admin/desk/history');
    expect(matchAdminRoute('GET', ['overflow-places', RES, 'passes'])?.upstreamPath).toBe(`/v1/admin/overflow-places/${RES}/passes`);
    expect(matchAdminRoute('POST', ['overflow-passes', RES, 'void'])?.upstreamPath).toBe(`/v1/admin/overflow-passes/${RES}/void`);
    expect(matchAdminRoute('GET', ['overflow-places', RES, 'attendants'])?.upstreamPath).toBe(`/v1/admin/overflow-places/${RES}/attendants`);
    expect(matchAdminRoute('POST', ['overflow-places', RES, 'attendants'])?.upstreamPath).toBe(`/v1/admin/overflow-places/${RES}/attendants`);
    expect(matchAdminRoute('POST', ['attendants', RES, 'revoke'])?.upstreamPath).toBe(`/v1/admin/attendants/${RES}/revoke`);
    // Nothing else: no pass read, no attendant read, no write on history.
    expect(matchAdminRoute('POST', ['overflow-places', RES, 'passes'])).toBeNull();
    expect(matchAdminRoute('GET', ['overflow-passes', RES])).toBeNull();
    expect(matchAdminRoute('GET', ['attendants', RES])).toBeNull();
  });

  test('history filters by kind and passes by status, nothing else', () => {
    const history = matchAdminRoute('GET', ['desk', 'history'])!;
    expect(buildUpstreamQuery(history, new URLSearchParams('kind=pass&limit=25'))).toEqual({ ok: true, search: 'kind=pass&limit=25' });
    expect(buildUpstreamQuery(history, new URLSearchParams('kind=all'))).toEqual({ ok: false, field: 'kind', rule: 'pattern' });
    const passes = matchAdminRoute('GET', ['overflow-places', RES, 'passes'])!;
    expect(buildUpstreamQuery(passes, new URLSearchParams('status=inside'))).toEqual({ ok: true, search: 'status=inside' });
    expect(buildUpstreamQuery(passes, new URLSearchParams('status=expired'))).toEqual({ ok: false, field: 'status', rule: 'pattern' });
  });
});
