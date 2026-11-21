import { act, fireEvent, screen } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';

import { renderScreen } from '@/testing/render';
import { useToastStore } from '@/store/toast';

import { Toast } from './Toast';

const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));

let announce: jest.SpyInstance;
const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const show = (...args: Parameters<ReturnType<typeof useToastStore.getState>['show']>) =>
  act(async () => useToastStore.getState().show(...args));

beforeEach(() => {
  jest.useFakeTimers();
  mockRouter.push.mockReset();
  announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  useToastStore.setState({ current: null });
});
afterEach(() => {
  announce.mockRestore();
  jest.useRealTimers();
});

describe('Toast', () => {
  test('shows, announces and hides after 8 s', async () => {
    await renderScreen(<Toast />);
    expect(screen.queryByText('¡Reserva confirmada!')).toBeNull();
    await show({ id: 'confirmed', message: '¡Reserva confirmada!' });
    expect(screen.getByText('¡Reserva confirmada!')).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledWith('¡Reserva confirmada!');
    await advance(7999);
    expect(screen.getByText('¡Reserva confirmada!')).toBeOnTheScreen();
    await advance(1);
    expect(screen.queryByText('¡Reserva confirmada!')).toBeNull();
  });

  test('the same id shown again replaces the toast and restarts the timer', async () => {
    await renderScreen(<Toast />);
    await show({ id: 'confirmed', message: 'First' });
    await advance(5000);
    await show({ id: 'confirmed', message: 'Second' });
    expect(screen.queryByText('First')).toBeNull();
    await advance(5000);
    expect(screen.getByText('Second')).toBeOnTheScreen();
    await advance(3000);
    expect(screen.queryByText('Second')).toBeNull();
  });

  test('the action is 48 dp, navigates and dismisses; Close dismisses', async () => {
    await renderScreen(<Toast />);
    await show({ id: 'window', message: 'Open', action: { label: 'Ver QR', href: '/reservations' } });
    const action = screen.getByRole('button', { name: 'Ver QR' });
    expect(action).toHaveProp('className', expect.stringContaining('min-h-12'));
    await fireEvent.press(action);
    expect(mockRouter.push).toHaveBeenCalledWith('/reservations');
    expect(useToastStore.getState().current).toBeNull();

    await show({ id: 'confirmed', message: 'Done' });
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('Done')).toBeNull();
  });
});
