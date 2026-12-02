import { screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import Forbidden from './forbidden';

describe('Forbidden', () => {
  test('is role-neutral and lets a shared device sign out to switch accounts', () => {
    renderWithProviders(<Forbidden />);
    expect(screen.getByText(/Tu cuenta no tiene acceso a esta sección/)).toBeInTheDocument();
    expect(screen.queryByText(/administradores/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Volver al inicio' })).toBeInTheDocument();
  });
});
