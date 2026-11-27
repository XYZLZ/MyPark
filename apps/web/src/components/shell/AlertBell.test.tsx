import { screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import { AlertBell } from './AlertBell';

describe('AlertBell', () => {
  test('is a link to /admin/alerts named "Open alerts: 3" with the badge hidden from the name', () => {
    renderWithProviders(<AlertBell count={3} />, { locale: 'en' });

    const link = screen.getByRole('link', { name: 'Open alerts: 3' });
    expect(link).toHaveAttribute('href', '/en/admin/alerts');
    expect(screen.getByText('3')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  test('hides the count at 0, and an unknown count is not announced as a number', () => {
    const { unmount } = renderWithProviders(<AlertBell count={0} />, { locale: 'en' });
    expect(screen.getByRole('link', { name: 'Open alerts: 0' })).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    unmount();

    renderWithProviders(<AlertBell count={null} />, { locale: 'en' });
    expect(screen.getByRole('link', { name: 'Alerts' })).toHaveAttribute('href', '/en/admin/alerts');
    expect(screen.queryByText(/Open alerts/)).not.toBeInTheDocument();
  });

  test('caps the badge at 99+', () => {
    renderWithProviders(<AlertBell count={150} />, { locale: 'en' });
    expect(screen.getByText('99+')).toBeInTheDocument();
  });
});
