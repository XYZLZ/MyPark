import { describe, expect, test } from 'vitest';
import { currentHref, currentKey, navItems } from './nav-items';

describe('navItems', () => {
  test('driver nav is Inicio, Mis reservas, Mi Vehículo, Recibos, Perfil', () => {
    expect(navItems('driver').map((i) => i.key)).toEqual(['home', 'reservations', 'vehicle', 'receipts', 'profile']);
  });

  test('navItems per variant', () => {
    expect(navItems('guest').map((i) => i.key)).toEqual(['home']);
    expect(navItems('admin').map((i) => i.key)).toEqual(['adminHome', 'adminReservations', 'monitoring', 'users', 'reports', 'settings']);
  });
});

describe('currentHref', () => {
  test('currentHref picks the longest match', () => {
    const admin = navItems('admin');
    expect(currentHref('/admin/simulator', admin)).toBe('/admin/simulator');
    expect(currentHref('/admin', admin)).toBe('/admin');
  });

  test('home is current only on /', () => {
    const driver = navItems('driver');
    expect(currentHref('/vehicles/new', driver)).toBe('/vehicles');
    expect(currentHref('/', driver)).toBe('/');
    expect(currentHref('/login', driver)).toBeNull();
  });

  test('currentHref picks /reservations for /reservations/abc/pay', () => {
    expect(currentHref('/reservations/abc/pay', navItems('driver'))).toBe('/reservations');
    expect(currentHref('/receipts', navItems('driver'))).toBe('/receipts');
  });

  test('a sibling path that only shares a prefix does not match', () => {
    expect(currentHref('/vehicles-old', navItems('driver'))).toBeNull();
  });
});

describe('admin nav', () => {
  const admin = navItems('admin');

  test('admin nav shows Usuarios with Conductores, Administradores, Tarjetas after Monitoreo', () => {
    const keys = admin.flatMap((i) => [i.key, ...(i.children?.map((c) => c.key) ?? [])]);
    expect(keys).toEqual([
      'adminHome',
      'adminReservations',
      'monitoring',
      'alerts',
      'arrivalExceptions',
      'desk',
      'stays',
      'simulator',
      'users',
      'drivers',
      'admins',
      'cards',
      'reports',
      'settings',
      'settingsLot',
      'settingsLevels',
      'settingsSpaces',
      'settingsPlaces',
      'settingsTariffs',
      'settingsPolicies',
      'settingsDevices',
      'settingsAudit',
    ]);
    const users = admin.find((i) => i.key === 'users');
    expect(users?.children?.map((c) => c.href)).toEqual(['/admin/users', '/admin/admins', '/admin/cards']);
  });

  test('nav lists Tarifas, Políticas and Dispositivos under Configuración', () => {
    const settings = admin.find((i) => i.key === 'settings');
    expect(settings?.children?.map((c) => c.href)).toEqual([
      '/admin/settings/lot',
      '/admin/settings/levels',
      '/admin/settings/spaces',
      '/admin/settings/places',
      '/admin/settings/tariffs',
      '/admin/settings/policies',
      '/admin/settings/devices',
      '/admin/settings/audit',
    ]);
    expect(currentHref('/admin/settings/audit', admin)).toBe('/admin/settings/audit');
    expect(currentHref('/admin/settings/devices', admin)).toBe('/admin/settings/devices');
    expect(currentKey('/admin/settings/tariffs', admin)).toBe('settings');
  });

  test('currentHref marks Monitoreo for /admin/stays/123 and Estadías as the active child', () => {
    expect(currentKey('/admin/stays/123', admin)).toBe('monitoring');
    expect(currentHref('/admin/stays/123', admin)).toBe('/admin/stays');
    expect(currentKey('/admin/settings/spaces', admin)).toBe('settings');
  });

  test('Monitoreo lists Alertas, Excepciones de llegada, Mostrador, Estadías, Simulador; /admin/alerts/<id> is Alertas', () => {
    const monitoring = admin.find((i) => i.key === 'monitoring');
    expect(monitoring?.children?.map((c) => c.href)).toEqual(['/admin/alerts', '/admin/arrival-exceptions', '/admin/desk', '/admin/stays', '/admin/simulator']);
    expect(currentHref('/admin/alerts/abc', admin)).toBe('/admin/alerts');
    expect(currentKey('/admin/alerts/abc', admin)).toBe('monitoring');
  });

  test('currentHref marks Usuarios for /admin/users/<id>', () => {
    expect(currentKey('/admin/users/abc', admin)).toBe('users');
    expect(currentHref('/admin/users/abc', admin)).toBe('/admin/users');
    expect(currentKey('/admin/cards', admin)).toBe('users');
    expect(currentHref('/admin/admins', admin)).toBe('/admin/admins');
  });

  test('admin nav shows Reportes after Usuarios and before Configuración; currentHref marks it', () => {
    const keys = admin.map((i) => i.key);
    expect(keys.indexOf('reports')).toBe(keys.indexOf('users') + 1);
    expect(keys.indexOf('settings')).toBe(keys.indexOf('reports') + 1);
    expect(currentHref('/admin/reports', admin)).toBe('/admin/reports');
    expect(currentKey('/admin/reports', admin)).toBe('reports');
  });

  test('/admin matches only the home item and never an ADMIN or SIMULATOR entry for drivers', () => {
    expect(currentKey('/admin/reservations/abc', admin)).toBe('adminReservations');
    expect(navItems('driver').some((i) => i.href?.startsWith('/admin'))).toBe(false);
  });
});
