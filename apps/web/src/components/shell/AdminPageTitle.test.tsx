import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, test } from 'vitest';
import { usePathname } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { AdminPageTitle } from './AdminPageTitle';

describe('AdminPageTitle', () => {
  beforeEach(() => usePathname.mockReturnValue('/admin'));

  test('names the active section, using the child inside a group', () => {
    usePathname.mockReturnValue('/admin/stays/123');
    renderWithProviders(<AdminPageTitle />, { locale: 'en' });
    expect(screen.getByText('Stays')).toBeInTheDocument();
  });

  test('is Home on /admin', () => {
    renderWithProviders(<AdminPageTitle />, { locale: 'en' });
    expect(screen.getByText('Home')).toBeInTheDocument();
  });
});
