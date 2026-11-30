import { describe, expect, test } from 'vitest';
import { ADMIN_BFF_ENTRIES } from '@/lib/admin-bff/allowlist';
import { ATTENDANT_BFF_ENTRIES, matchAttendantRoute } from './allowlist';

const ID = '019a3f00-0000-7000-8000-000000000001';

describe('matchAttendantRoute', () => {
  test('lists exactly the four entries', () => {
    expect(ATTENDANT_BFF_ENTRIES.map((e) => `${e.method} ${e.path}`)).toEqual([
      'GET me',
      'POST passes/scan',
      'POST passes/:id/check-in',
      'POST passes/:id/check-out',
    ]);
  });

  test.each([
    ['GET', ['me'], '/v1/attendant/me'],
    ['POST', ['passes', 'scan'], '/v1/attendant/passes/scan'],
    ['POST', ['passes', ID, 'check-in'], `/v1/attendant/passes/${ID}/check-in`],
    ['POST', ['passes', ID, 'check-out'], `/v1/attendant/passes/${ID}/check-out`],
  ])('%s %j maps to %s', (method, segments, upstreamPath) => {
    expect(matchAttendantRoute(method, segments)).toMatchObject({ upstreamPath });
  });

  test.each([
    ['POST', ['me']],
    ['GET', ['passes', 'scan']],
    ['DELETE', ['me']],
    ['PATCH', ['me']],
    ['POST', ['passes', 'not-a-uuid', 'check-in']],
    ['POST', ['passes', '..', 'check-in']],
    ['POST', ['passes', ID, 'void']],
    ['GET', ['passes']],
    ['GET', ['me', 'extra']],
    ['GET', ['dashboard']],
    ['GET', ['..', 'admin', 'dashboard']],
    ['GET', ['me.csv']],
  ])('unknown path or method is null: %s %j', (method, segments) => {
    expect(matchAttendantRoute(method, segments)).toBeNull();
  });

  test('no admin path is reachable through the attendant BFF', () => {
    for (const entry of ADMIN_BFF_ENTRIES) {
      const segments = entry.path.replace(':id', ID).replace(':code', 'E001').split('/');
      if (segments.join('/') === 'me') continue;
      expect(matchAttendantRoute(entry.method, segments)).toBeNull();
    }
  });
});
