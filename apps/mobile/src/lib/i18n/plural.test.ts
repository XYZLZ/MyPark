import { initI18n } from './index';

describe('plural categories without their own copy', () => {
  // es-DO has a `many` category (1e6) the locale files do not spell out; it must read as `_other`, not the raw key.
  test('a million upcoming reservations uses the other form in es-DO', () => {
    const i18n = initI18n('es-DO');
    expect(new Intl.PluralRules('es-DO').select(1e6)).toBe('many');
    expect(i18n.t('availability.upcoming', { count: 1e6 })).toBe('1000000 reservas llegan en las próximas 2 h');
  });

  test('one and other still resolve to their own copy', () => {
    const i18n = initI18n('es-DO');
    expect(i18n.t('availability.upcoming', { count: 1 })).toBe('1 reserva llega en las próximas 2 h');
    expect(i18n.t('availability.upcoming', { count: 3 })).toBe('3 reservas llegan en las próximas 2 h');
    expect(initI18n('en').t('availability.upcoming', { count: 1e6 })).toBe('1000000 reservations arrive in the next 2 h');
  });
});
