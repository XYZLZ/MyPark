import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import { AdminMenu } from './AdminMenu';

describe('AdminMenu', () => {
  test('shows the name, opens a panel with sign out, and Escape closes it and returns focus', () => {
    renderWithProviders(<AdminMenu name="Ana" />, { locale: 'en' });
    const button = screen.getByRole('button', { name: 'Account menu, Ana' });

    expect(button).toHaveTextContent('Ana');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Log out' })).not.toBeInTheDocument();

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const logout = screen.getByRole('button', { name: 'Log out' });

    logout.focus();
    fireEvent.keyDown(logout, { key: 'Escape' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Log out' })).not.toBeInTheDocument();
  });
});
