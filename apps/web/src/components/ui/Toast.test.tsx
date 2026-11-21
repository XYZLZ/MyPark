import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ToastProvider, useToast } from '@/providers/toast-provider';
import { renderWithProviders } from '@/testing/render';
import { Toast } from './Toast';

const push = vi.fn();
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ push }) }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  push.mockReset();
});

describe('Toast', () => {
  test('Toast hides after 8 s, not while focused, and dismisses by button', () => {
    const onDismiss = vi.fn();
    renderWithProviders(<Toast message="Hola" onDismiss={onDismiss} />);
    expect(screen.getByRole('status')).toHaveTextContent('Hola');

    act(() => void vi.advanceTimersByTime(7999));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    onDismiss.mockClear();
    const dismiss = screen.getByRole('button', { name: 'Cerrar' });
    fireEvent.focus(dismiss);
    act(() => void vi.advanceTimersByTime(20_000));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.blur(dismiss);
    act(() => void vi.advanceTimersByTime(8000));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    onDismiss.mockClear();
    fireEvent.click(dismiss);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  test('hover pauses the timer too, and the dismiss target is 44 px', () => {
    const onDismiss = vi.fn();
    renderWithProviders(<Toast message="Hola" onDismiss={onDismiss} />);
    fireEvent.mouseEnter(screen.getByRole('status'));
    act(() => void vi.advanceTimersByTime(20_000));
    expect(onDismiss).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Cerrar' }).className).toContain('size-11');
  });
});

function Trigger({ id, message, href }: { id: string; message: string; href?: string }) {
  const { show } = useToast();
  return (
    <button type="button" onClick={() => show({ id, message, action: href ? { label: 'Ver QR', href } : undefined })}>
      {`show ${id}-${message}`}
    </button>
  );
}

describe('useToast', () => {
  test('useToast replaces a toast with the same id', () => {
    renderWithProviders(
      <ToastProvider>
        <Trigger id="a" message="one" />
        <Trigger id="a" message="two" />
        <Trigger id="b" message="three" />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('show a-one'));
    fireEvent.click(screen.getByText('show a-two'));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('two');
    fireEvent.click(screen.getByText('show b-three'));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('three');
  });

  test('an action navigates to its href and closes the toast', () => {
    renderWithProviders(
      <ToastProvider>
        <Trigger id="a" message="one" href="/reservations/r1" />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('show a-one'));
    fireEvent.click(screen.getByRole('button', { name: 'Ver QR' }));
    expect(push).toHaveBeenCalledWith('/reservations/r1');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
