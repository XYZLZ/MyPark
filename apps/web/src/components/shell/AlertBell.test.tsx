import { screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import { AlertBell } from './AlertBell';

describe('AlertBell', () => {
  test('shows 3 with an accessible label and is not a link', () => {
    renderWithProviders(<AlertBell count={3} />, { locale: 'en' });

    expect(screen.getByRole('status', { name: '3 open alerts' })).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  test('hides the count at 0, and an unknown count is not announced as a number', () => {
    const { unmount } = renderWithProviders(<AlertBell count={0} />, { locale: 'en' });
    expect(screen.getByRole('status', { name: '0 open alerts' })).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    unmount();

    renderWithProviders(<AlertBell count={null} />, { locale: 'en' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText('Alerts')).toBeInTheDocument();
    expect(screen.queryByText(/open alert/)).not.toBeInTheDocument();
  });

  test('caps the badge at 99+', () => {
    renderWithProviders(<AlertBell count={150} />, { locale: 'en' });
    expect(screen.getByText('99+')).toBeInTheDocument();
  });
});
