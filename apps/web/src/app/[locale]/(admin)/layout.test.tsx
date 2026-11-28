import { adminFixture } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import { resetAdminLiveForTests } from '@/features/admin/live/useAdminLive';
import { requireAdmin } from '@/lib/auth/guards';
import { FakeEventSource } from '@/testing/event-source';
import { renderWithProviders } from '@/testing/render';
import AdminLayout from './layout';

vi.mock('@/lib/auth/guards', () => ({ requireAdmin: vi.fn() }));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) => createTranslator({ locale: 'en', messages: en, namespace: namespace as 'common' }),
}));

// The header bell opens the admin stream.
beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  cleanup();
  resetAdminLiveForTests();
  FakeEventSource.instances = [];
});

const props = { children: <p>admin content</p>, params: Promise.resolve({ locale: 'en' }) };

describe('AdminLayout', () => {
  test('a driver gets forbidden() and children never render', async () => {
    // requireAdmin calls forbidden() for a driver; the layout must let it propagate.
    vi.mocked(requireAdmin).mockRejectedValue(new Error('NEXT_HTTP_ERROR_FALLBACK;403'));

    await expect(AdminLayout(props)).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
    expect(requireAdmin).toHaveBeenCalledWith('en');
  });

  test('ready renders children', async () => {
    vi.mocked(requireAdmin).mockResolvedValue({ state: 'ready', user: adminFixture });
    renderWithProviders(await AdminLayout(props), { locale: 'en' });

    expect(screen.getByRole('main')).toHaveTextContent('admin content');
    expect(screen.getByRole('link', { name: en.common.nav.adminHome })).toHaveAttribute('href', '/en/admin');
    // The simulator lives in the collapsed Monitoring group.
    fireEvent.click(screen.getByRole('button', { name: en.common.nav.monitoring }));
    expect(screen.getByRole('link', { name: en.common.nav.simulator })).toHaveAttribute('href', '/en/admin/simulator');
    expect(screen.queryByRole('link', { name: en.common.nav.vehicle })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.common.nav.logout })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Account menu, Admin' })).toBeInTheDocument();
    expect(screen.getByText('Home', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText(en.admin.bell.unknown)).toBeInTheDocument();
  });

  test('the content area is wide: no max-w-5xl, keeps min-w-0', async () => {
    vi.mocked(requireAdmin).mockResolvedValue({ state: 'ready', user: adminFixture });
    renderWithProviders(await AdminLayout(props), { locale: 'en' });

    const content = screen.getByText('admin content').parentElement;
    expect(content).not.toHaveClass('max-w-5xl');
    expect(content).toHaveClass('min-w-0', 'w-full', 'max-w-[90rem]');
  });

  test('suspended renders the blocked panel with Log out, not children', async () => {
    vi.mocked(requireAdmin).mockResolvedValue({ state: 'suspended' });
    renderWithProviders(await AdminLayout(props), { locale: 'en' });

    expect(screen.getByRole('heading', { name: en.accountBlocked.title })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.session.logout })).toBeInTheDocument();
    expect(screen.queryByText('admin content')).not.toBeInTheDocument();
  });

  test('unavailable renders the retry panel, not a logout and not children', async () => {
    vi.mocked(requireAdmin).mockResolvedValue({ state: 'unavailable' });
    renderWithProviders(await AdminLayout(props), { locale: 'en' });

    expect(screen.getByRole('heading', { name: en.session.unavailable.title })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.session.logout })).not.toBeInTheDocument();
    expect(screen.queryByText('admin content')).not.toBeInTheDocument();
  });
});
