import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { renderWithProviders } from '@/testing/render';
import { router, usePathname } from '@/testing/navigation';
import { FilterBar, filtersFromSearchParams } from './FilterBar';

const search = 'status=cancelled&cursor=abc&q=ab';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

type F = { status?: string; q?: string };
const FIELDS = [
  { name: 'status', label: 'Estado', kind: 'select', options: [{ value: 'confirmed', label: 'Confirmada' }] },
  { name: 'q', label: 'Buscar', kind: 'text' },
] as const;

describe('FilterBar', () => {
  test('changing status replaces the URL, drops cursor and tells the parent', () => {
    usePathname.mockReturnValue('/admin/reservations');
    const onChange = vi.fn();
    renderWithProviders(<FilterBar<F> fields={FIELDS} value={{ status: 'cancelled', q: 'ab' }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'confirmed' } });

    expect(router.replace).toHaveBeenCalledWith('/admin/reservations?status=confirmed&q=ab');
    expect(onChange).toHaveBeenCalledWith({ status: 'confirmed', q: 'ab' });
  });

  test('clearing a filter removes it from the URL', () => {
    usePathname.mockReturnValue('/admin/reservations');
    const onChange = vi.fn();
    renderWithProviders(<FilterBar<F> fields={FIELDS} value={{ status: 'cancelled', q: 'ab' }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: '' } });

    expect(router.replace).toHaveBeenCalledWith('/admin/reservations?q=ab');
    expect(onChange).toHaveBeenCalledWith({ q: 'ab' });
  });

  test('filtersFromSearchParams keeps only the named, non-empty values', () => {
    const params = new URLSearchParams('status=confirmed&cursor=zz&q=');
    expect(filtersFromSearchParams(params, ['status', 'q'])).toEqual({ status: 'confirmed' });
  });
});
