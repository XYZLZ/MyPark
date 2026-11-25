import { fireEvent, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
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

afterEach(() => vi.useRealTimers());

describe('FilterBar', () => {
  test('typing several characters in a text filter produces one URL update after a pause', () => {
    vi.useFakeTimers();
    usePathname.mockReturnValue('/admin/reservations');
    const onChange = vi.fn();
    renderWithProviders(<FilterBar<F> fields={FIELDS} value={{ status: 'cancelled', q: 'ab' }} onChange={onChange} />);
    const input = screen.getByLabelText('Buscar');

    for (const value of ['abc', 'abcd', 'abcde']) {
      fireEvent.change(input, { target: { value } });
      act(() => void vi.advanceTimersByTime(100));
    }
    expect(router.replace).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(400));

    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/admin/reservations?status=cancelled&q=abcde');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test('Enter and blur commit a text filter at once', () => {
    usePathname.mockReturnValue('/admin/reservations');
    renderWithProviders(<FilterBar<F> fields={FIELDS} value={{ q: 'ab' }} onChange={vi.fn()} />);
    const input = screen.getByLabelText('Buscar');

    fireEvent.change(input, { target: { value: 'xyz' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenLastCalledWith('/admin/reservations?status=cancelled&q=xyz');
  });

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
