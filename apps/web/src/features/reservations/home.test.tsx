import {
  errorBody,
  listBody,
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationPendingFixture,
} from '@mypark/contracts/fixtures';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { router } from '@/testing/navigation';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { DriverReservationWatch } from './DriverReservationWatch';

vi.mock('@/features/lot/live/useLiveLot', () => ({ useLiveLot: vi.fn() }));

const STARTS = Date.parse(reservationConfirmedFixture.hold_window.starts_at); // 10:45 a. m. in Santo Domingo
const ENDS = Date.parse(reservationConfirmedFixture.hold_window.ends_at);

const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const list = (...items: unknown[]) => jsonResponse(200, listBody(items as never[], 5));

beforeEach(() => {
  vi.useFakeTimers({ now: STARTS - 60 * 60_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('window toast', () => {
  // The shown-set is module level and lives for the page session, so each test uses its own id.
  const reservation = (id: string) => ({ ...reservationConfirmedFixture, id });

  test('fires at starts_at once per reservation per session', async () => {
    const item = reservation('toast-at-start');
    stubFetch(list(item));
    vi.setSystemTime(STARTS - 5 * 60_000);
    const first = renderWithProviders(<DriverReservationWatch />);
    await flush();
    expect(screen.queryByText(/Tu ventana está abierta/)).not.toBeInTheDocument();

    await advance(5 * 60_000);
    expect(screen.getByText('Tu ventana está abierta. Muestra tu QR en la entrada.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ver QR' }));
    expect(router.push).toHaveBeenCalledWith('/reservations');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    // A remount (navigation, refocus) inside the same window does not repeat it.
    first.unmount();
    renderWithProviders(<DriverReservationWatch />);
    await flush();
    expect(screen.queryByText(/Tu ventana está abierta/)).not.toBeInTheDocument();
  });

  test('fires on mount inside the window, and refetches the active list', async () => {
    const mock = stubFetch(list(reservation('toast-on-mount')));
    vi.setSystemTime(STARTS + 60_000);
    renderWithProviders(<DriverReservationWatch />);
    await flush();
    expect(screen.getByText('Tu ventana está abierta. Muestra tu QR en la entrada.')).toBeInTheDocument();
    expect(mock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  test('stays silent after the window, for checked in and for pending reservations', async () => {
    stubFetch(list({ ...reservationCheckedInFixture, id: 'toast-inside' }, { ...reservationPendingFixture, id: 'toast-pending' }, reservation('toast-late')));
    vi.setSystemTime(ENDS + 60_000);
    renderWithProviders(<DriverReservationWatch />);
    await flush();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  test('a 403 (an admin session) shows no toast', async () => {
    stubFetch(jsonResponse(403, errorBody('auth.forbidden')));
    vi.setSystemTime(STARTS + 60_000);
    renderWithProviders(<DriverReservationWatch />);
    await advance(10_000);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  test('a 403 (an admin session) shows no toast', async () => {
    stubFetch(jsonResponse(403, errorBody('auth.forbidden')));
    vi.setSystemTime(STARTS + 60_000);
    renderWithProviders(<DriverReservationWatch />);
    await advance(10_000);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
