import { describe, expect, test } from 'vitest';
import { currentHref, currentKey, navItems } from './nav-items';

describe('navItems', () => {
  test('driver nav is Inicio, Mis reservas, Mi Vehículo, Recibos, Perfil', () => {
    expect(navItems('driver').map((i) => i.key)).toEqual(['home', 'reservations', 'vehicle', 'receipts', 'profile']);
  });

  test('navItems per variant', () => {
    expect(navItems('guest').map((i) => i.key)).toEqual(['home']);
    expect(navItems('admin').map((i) => i.key)).toEqual(['adminHome', 'adminReservations', 'monitoring', 'settings']);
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

  test('lists the slice-1 sections in mockup order, with no Usuarios or Reportes', () => {
    const keys = admin.flatMap((i) => [i.key, ...(i.children?.map((c) => c.key) ?? [])]);
    expect(keys).toEqual(['adminHome', 'adminReservations', 'monitoring', 'stays', 'simulator', 'settings', 'settingsLot', 'settingsSpaces']);
  });

  test('currentHref marks Monitoreo for /admin/stays/123 and Estadías as the active child', () => {
    expect(currentKey('/admin/stays/123', admin)).toBe('monitoring');
    expect(currentHref('/admin/stays/123', admin)).toBe('/admin/stays');
    expect(currentKey('/admin/settings/spaces', admin)).toBe('settings');
  });

  test('/admin matches only the home item and never an ADMIN or SIMULATOR entry for drivers', () => {
    expect(currentKey('/admin/reservations/abc', admin)).toBe('adminReservations');
    expect(navItems('driver').some((i) => i.href?.startsWith('/admin'))).toBe(false);
  });
});
