import { act, fireEvent, screen, within } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import { clearStoredMemory } from '@/lib/storage/local';
import { ProvidersWrapper, renderWithProviders } from '@/testing/render';
import { usePathname } from '@/testing/navigation';
import { Sidebar } from './Sidebar';
import type { ShellVariant } from './nav-items';

const nav = en.common.nav;
const cleanups: (() => void)[] = [];
const afterTest = (fn: () => void) => cleanups.push(fn);
const renderWithProviders_ = (ui: React.ReactNode) => <ProvidersWrapper locale="en">{ui}</ProvidersWrapper>;
const KEY = 'mypark.admin.navGroups';

function renderSidebar(variant: ShellVariant = 'admin') {
  return renderWithProviders(<Sidebar variant={variant} footer={null} />, { locale: 'en' });
}
const group = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  window.localStorage.clear();
  clearStoredMemory();
  usePathname.mockReturnValue('/admin');
});
afterEach(() => {
  vi.restoreAllMocks();
  while (cleanups.length) cleanups.pop()?.();
});

describe('Sidebar groups', () => {
  test('each admin group is a button with aria-expanded and aria-controls; its links are hidden when closed', () => {
    renderSidebar();

    for (const name of [nav.monitoring, nav.users, nav.settings]) {
      const button = group(name);
      expect(button).toHaveAttribute('aria-expanded', 'false');
      const list = document.getElementById(button.getAttribute('aria-controls') ?? '');
      expect(list).not.toBeNull();
      expect(list).toHaveAttribute('hidden');
    }
    expect(screen.queryByRole('link', { name: nav.alerts })).not.toBeInTheDocument();

    fireEvent.click(group(nav.monitoring));
    expect(group(nav.monitoring)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: nav.alerts })).toBeVisible();
  });

  test('Arrival exceptions is listed under Monitoring', () => {
    renderSidebar();
    fireEvent.click(group(nav.monitoring));
    expect(screen.getByRole('link', { name: nav.arrivalExceptions })).toHaveAttribute('href', '/en/admin/arrival-exceptions');
  });

  test('Mostrador is listed under Monitoring', () => {
    renderSidebar();
    fireEvent.click(group(nav.monitoring));
    expect(screen.getByRole('link', { name: nav.desk })).toHaveAttribute('href', '/en/admin/desk');
  });

  test('on /admin/stays/123 Monitoreo is open, Estadías is the current page, Usuarios and Configuración are closed', () => {
    usePathname.mockReturnValue('/admin/stays/123');
    renderSidebar();

    expect(group(nav.monitoring)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: nav.stays })).toHaveAttribute('aria-current', 'page');
    expect(group(nav.users)).toHaveAttribute('aria-expanded', 'false');
    expect(group(nav.settings)).toHaveAttribute('aria-expanded', 'false');
  });

  test('a group is a native type=button that toggles on click and keeps focus', () => {
    renderSidebar();
    const button = group(nav.users);

    // A native type="button" turns Enter and Space into a click; jsdom does not synthesize that, so click stands in.
    expect(button.tagName).toBe('BUTTON');
    expect(button).toHaveAttribute('type', 'button');
    button.focus();
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });

  test('the open state survives a remount from localStorage', () => {
    const first = renderSidebar();
    fireEvent.click(group(nav.users));
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? '{}')).toEqual({ users: true });
    first.unmount();

    renderSidebar();
    expect(group(nav.users)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: nav.cards })).toBeVisible();
  });

  test('a stored closed state keeps a non-active group closed and ignores junk values', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ users: 'yes', ghost: true, monitoring: true }));
    renderSidebar();

    expect(group(nav.users)).toHaveAttribute('aria-expanded', 'false');
    expect(group(nav.monitoring)).toHaveAttribute('aria-expanded', 'true');
  });

  test('a direct load into a group stored closed shows it open', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ settings: false }));
    usePathname.mockReturnValue('/admin/settings/audit');
    renderSidebar();

    expect(group(nav.settings)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: nav.settingsAudit })).toHaveAttribute('aria-current', 'page');
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? '{}')).toEqual({ settings: true });
  });

  test('navigating into a closed group opens it', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ settings: false }));
    const { rerender } = renderSidebar();
    expect(group(nav.settings)).toHaveAttribute('aria-expanded', 'false');

    usePathname.mockReturnValue('/admin/settings/audit');
    act(() => rerender(<Sidebar variant="admin" footer={null} />));

    expect(group(nav.settings)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: nav.settingsAudit })).toBeVisible();
  });

  test('a real hydration into a group stored closed ends with it open', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ settings: false }));
    usePathname.mockReturnValue('/admin/settings/audit');
    const tree = <Sidebar variant="admin" footer={null} />;
    const container = document.createElement('div');
    document.body.appendChild(container);
    afterTest(() => container.remove());
    // Server render: storage is invisible, so the group is closed.
    container.innerHTML = renderToString(renderWithProviders_(tree));
    await act(async () => {
      hydrateRoot(container, renderWithProviders_(tree));
    });

    const button = within(container).getByRole('button', { name: nav.settings });
    expect(button).toHaveAttribute('aria-expanded', 'true');
  });

  test('closing the active group by hand sticks until the route changes', () => {
    usePathname.mockReturnValue('/admin/settings/audit');
    renderSidebar();

    fireEvent.click(group(nav.settings));
    expect(group(nav.settings)).toHaveAttribute('aria-expanded', 'false');
  });

  test('storage failure leaves the default open state', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    usePathname.mockReturnValue('/admin/stays');
    renderSidebar();

    expect(group(nav.monitoring)).toHaveAttribute('aria-expanded', 'true');
    expect(group(nav.users)).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(group(nav.users));
    expect(group(nav.users)).toHaveAttribute('aria-expanded', 'true');
  });

  test('the narrow menu lists the same collapsible groups', () => {
    renderSidebar();

    fireEvent.click(screen.getByRole('button', { name: nav.menu }));
    const menu = screen.getByRole('navigation', { name: nav.label });
    for (const name of [nav.monitoring, nav.users, nav.settings]) {
      expect(within(menu).getByRole('button', { name })).toHaveAttribute('aria-expanded');
    }
  });

  test('the driver sidebar has no group buttons', () => {
    usePathname.mockReturnValue('/');
    renderSidebar('driver');

    const menu = screen.getByRole('navigation', { name: nav.label });
    expect(within(menu).queryAllByRole('button')).toHaveLength(0);
    expect(within(menu).getAllByRole('link')).toHaveLength(5);
  });
});

describe('Sidebar settings entries', () => {
  test('Levels and blocks and Alternate places are links under Settings, and the levels page marks its own link', () => {
    usePathname.mockReturnValue('/admin/settings/levels');
    renderSidebar();

    expect(group(nav.settings)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: nav.settingsLevels })).toHaveAttribute('href', '/en/admin/settings/levels');
    expect(screen.getByRole('link', { name: nav.settingsLevels })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: nav.settingsPlaces })).toHaveAttribute('href', '/en/admin/settings/places');
    expect(screen.getByRole('link', { name: nav.settingsSpaces })).not.toHaveAttribute('aria-current');
  });
});
