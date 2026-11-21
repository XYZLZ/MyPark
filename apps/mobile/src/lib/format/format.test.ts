import vm from 'node:vm';

import { formatClock, formatClockAt, formatDate } from './time';
import { formatMoney } from './money';

// es-DO times use narrow no-break spaces (`a. m.`); compare on plain spaces.
const normalize = (text: string) => text.replace(/[\s  ]+/g, ' ');
const fallback = (amount: string) => `RD$${amount}`;

describe('formatMoney', () => {
  test('formatMoney prints RD$ in both languages', () => {
    expect(formatMoney(5000, 'es-DO', fallback)).toBe('RD$50.00');
    expect(formatMoney(5000, 'en', fallback)).toBe('RD$50.00');
    expect(formatMoney(40000, 'es-DO', fallback)).toBe('RD$400.00');
  });

  test('formatMoney uses the fallback with locale digits when the runtime prints DOP', () => {
    const seen: string[] = [];
    const record = (amount: string) => {
      seen.push(amount);
      return `RD$${amount}`;
    };
    const original = Intl.NumberFormat;
    const fake = function (locale?: string | string[], options?: Intl.NumberFormatOptions) {
      if (options?.style === 'currency') return { format: (n: number) => `DOP ${n}` } as Intl.NumberFormat;
      return new original(locale, options);
    } as unknown as typeof Intl.NumberFormat;
    Intl.NumberFormat = fake;
    try {
      expect(formatMoney(123456, 'en', record)).toBe('RD$1,234.56');
      expect(formatMoney(5000, 'es-DO', record)).toBe('RD$50.00');
    } finally {
      Intl.NumberFormat = original;
    }
    expect(seen).toEqual(['1,234.56', '50.00']);
  });
});

// Jest gives each test file a copy of `process.env`; only the real process makes the runtime re-read TZ.
const realProcess = vm.runInThisContext('process') as NodeJS.Process;

describe('formatClock', () => {
  const originalTz = realProcess.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) delete realProcess.env.TZ;
    else realProcess.env.TZ = originalTz;
  });

  test('formatClock ignores the machine time zone', () => {
    // An env prefix does not survive Git Bash and npm on Windows, so the zone is set here. The guard proves it took.
    realProcess.env.TZ = 'Europe/Madrid';
    expect(new Date('2026-11-15T14:47:00Z').getHours()).toBe(15);
    expect(normalize(formatClock('2026-11-15T14:47:00Z', 'es-DO'))).toBe('10:47 a. m.');
    expect(normalize(formatClock('2026-11-15T14:47:00Z', 'en'))).toBe('10:47 AM');
    expect(normalize(formatClock(Date.parse('2026-11-15T14:47:00Z'), 'en'))).toBe('10:47 AM');
  });

  test('formatClock gives an empty string for an invalid time instead of throwing', () => {
    expect(formatClock('not a time', 'es-DO')).toBe('');
    expect(formatClock(Number.NaN, 'en')).toBe('');
  });
});

describe('formatDate', () => {
  const originalTz = realProcess.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) delete realProcess.env.TZ;
    else realProcess.env.TZ = originalTz;
  });

  test('mobile formatDate ignores the machine time zone', () => {
    realProcess.env.TZ = 'Europe/Madrid';
    expect(new Date('2026-12-02T02:00:00Z').getDate()).toBe(2);
    // 2026-12-01 is a Tuesday; 15:00Z is 11:00 in Santo Domingo.
    expect(normalize(formatDate('2026-12-01T15:00:00Z', 'es-DO'))).toBe('mar 1 dic');
    expect(normalize(formatDate('2026-12-01T15:00:00Z', 'en'))).toBe('Tue, Dec 1');
    // 02:00Z on the 2nd is still the evening of the 1st in Santo Domingo.
    expect(normalize(formatDate('2026-12-02T02:00:00Z', 'es-DO'))).toBe('mar 1 dic');
    expect(formatDate('nope', 'en')).toBe('');
  });
});

describe('formatClockAt', () => {
  test('uses "la" for 1:xx and 13:xx and "las" for every other hour', () => {
    // Santo Domingo is UTC-4 all year.
    expect(normalize(formatClockAt('2026-12-01T05:00:00Z', 'es-DO'))).toBe('la 1:00 a. m.');
    expect(normalize(formatClockAt('2026-12-01T17:05:00Z', 'es-DO'))).toBe('la 1:05 p. m.');
    expect(normalize(formatClockAt('2026-12-01T19:00:00Z', 'es-DO'))).toBe('las 3:00 p. m.');
    expect(normalize(formatClockAt('2026-12-01T16:00:00Z', 'es-DO'))).toBe('las 12:00 p. m.');
    expect(normalize(formatClockAt('2026-12-01T04:30:00Z', 'es-DO'))).toBe('las 12:30 a. m.');
  });

  test('English has no article and an invalid time gives an empty string', () => {
    expect(normalize(formatClockAt('2026-12-01T17:00:00Z', 'en'))).toBe('1:00 PM');
    expect(formatClockAt('nope', 'es-DO')).toBe('');
  });
});
