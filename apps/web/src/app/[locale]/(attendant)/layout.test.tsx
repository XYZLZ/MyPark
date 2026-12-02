import { attendantMeFixture } from '@mypark/contracts/fixtures';
import { screen } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { describe, expect, test, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import { requireAttendant } from '@/lib/auth/guards';
import { renderWithProviders } from '@/testing/render';
import AttendantLayout from './attendant/layout';

vi.mock('@/lib/auth/guards', () => ({ requireAttendant: vi.fn() }));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => createTranslator({ locale: 'en', messages: en }),
}));

const props = { children: <p>desk content</p>, params: Promise.resolve({ locale: 'en' }) };
const render = async () => renderWithProviders(await AttendantLayout(props), { locale: 'en' });

describe('AttendantLayout', () => {
  test('a driver or admin gets forbidden() and children never render', async () => {
    vi.mocked(requireAttendant).mockRejectedValue(new Error('NEXT_HTTP_ERROR_FALLBACK;403'));
    await expect(AttendantLayout(props)).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
    expect(requireAttendant).toHaveBeenCalledWith('en');
  });

  test('ready shows the brand line, the place name and sign-out, and no navigation', async () => {
    vi.mocked(requireAttendant).mockResolvedValue({ state: 'ready', me: attendantMeFixture });
    await render();

    expect(screen.getByRole('main')).toHaveTextContent('desk content');
    expect(screen.getByText(en.common.appName)).toBeInTheDocument();
    expect(screen.getByText(attendantMeFixture.place.name)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.session.logout })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  test('place_unavailable explains it and keeps sign-out, with no children', async () => {
    vi.mocked(requireAttendant).mockResolvedValue({ state: 'place_unavailable' });
    await render();

    expect(screen.getByRole('heading', { name: en.attendant.layout.placeUnavailableTitle })).toBeInTheDocument();
    expect(screen.getByText(en.errors.attendant.place_unavailable)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.session.logout })).toBeInTheDocument();
    expect(screen.queryByText('desk content')).not.toBeInTheDocument();
  });

  test('suspended renders the blocked panel and unavailable the retry panel', async () => {
    vi.mocked(requireAttendant).mockResolvedValue({ state: 'suspended' });
    const first = await render();
    expect(screen.getByRole('heading', { name: en.accountBlocked.title })).toBeInTheDocument();
    first.unmount();

    vi.mocked(requireAttendant).mockResolvedValue({ state: 'unavailable' });
    await render();
    expect(screen.getByRole('heading', { name: en.session.unavailable.title })).toBeInTheDocument();
    expect(screen.queryByText('desk content')).not.toBeInTheDocument();
  });
});
