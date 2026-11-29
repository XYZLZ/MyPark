import {
  errorBody,
  listBody,
  reservationAssigningFixture,
  reservationCheckedInFixture,
  reservationConfirmedFixture,
  reservationLaterConfirmedFixture,
  reservationPendingFixture,
} from '@mypark/contracts/fixtures';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { router } from '@/testing/navigation';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { ActiveReservationCard } from './ActiveReservationCard';
import { DriverReservationWatch } from './DriverReservationWatch';

vi.mock('@/features/lot/live/useLiveLot', () => ({ useLiveLot: vi.fn() }));

const STARTS = Date.parse(reservationConfirmedFixture.hold_window.starts_at); // 10:45 a. m. in Santo Domingo
const ENDS = Date.parse(reservationConfirmedFixture.hold_window.ends_at);
const DUE = Date.parse(reservationPendingFixture.payment_due_at);

const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const normalize = (text: string | null) => (text ?? '').replace(/[\s  ]+/g, ' ');
const list = (...items: unknown[]) => jsonResponse(200, listBody(items as never[], 5));

async function card(response: Response, now: number) {
  vi.setSystemTime(now);
  stubFetch(response);
  const view = renderWithProviders(<ActiveReservationCard lotId="lot-1" origin="http://api.test" />);
  await flush();
  return view;
}

beforeEach(() => {
  vi.useFakeTimers({ now: STARTS - 60 * 60_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('ActiveReservationCard', () => {
  test('none: invites to reserve', async () => {
    await card(list(), STARTS);
    expect(screen.getByText('Sin reserva activa')).toBeInTheDocument();
    expect(screen.getByText('Reserva tu espacio')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reservar' })).toHaveAttribute('href', '/es-DO/reservations/new');
  });

  test('pending: the countdown and Pagar with the fee', async () => {
    await card(list(reservationPendingFixture), DUE - 331_000);
    expect(screen.getByText('Pago pendiente')).toBeInTheDocument();
    expect(screen.getByRole('timer')).toHaveTextContent('5:31');
    expect(screen.getByRole('link', { name: 'Pagar RD$150.00' })).toHaveAttribute(
      'href',
      `/es-DO/reservations/${reservationPendingFixture.id}/pay`,
    );
  });

  test('before the window: the arrival, the window and a link to the reservation', async () => {
    await card(list(reservationConfirmedFixture), STARTS - 60 * 60_000);
    expect(screen.getByText('Confirmada')).toBeInTheDocument();
    expect(screen.getByText('Llegada 11:00 a. m.')).toBeInTheDocument();
    expect(normalize(screen.getByText(/Puedes entrar/).textContent)).toBe('Puedes entrar de las 10:45 a. m. a las 11:20 a. m.');
    expect(screen.getByRole('link', { name: 'Ver mi reserva' })).toHaveAttribute('href', '/es-DO/reservations');
    expect(screen.queryByRole('link', { name: 'Ver QR' })).not.toBeInTheDocument();
  });

  test('window open: Ver QR, and the card moves there by the clock without a refetch trigger', async () => {
    stubFetch(list(reservationConfirmedFixture));
    vi.setSystemTime(STARTS - 60_000);
    renderWithProviders(<ActiveReservationCard lotId="lot-1" origin="http://api.test" />);
    await flush();
    expect(screen.queryByRole('link', { name: 'Ver QR' })).not.toBeInTheDocument();

    await advance(60_000);
    expect(normalize(screen.getByText(/Tu ventana está abierta/).textContent)).toBe('Tu ventana está abierta');
    expect(normalize(screen.getByText(/^hasta/).textContent)).toBe('hasta las 11:20 a. m.');
    expect(screen.getByRole('link', { name: 'Ver QR' })).toHaveAttribute('href', '/es-DO/reservations');
  });

  test('checked in: inside since the entry time', async () => {
    await card(list(reservationCheckedInFixture), ENDS);
    expect(screen.getByText('En el parqueo')).toBeInTheDocument();
    expect(normalize(screen.getByText(/^Dentro desde/).textContent)).toBe('Dentro desde las 11:02 a. m.');
    expect(screen.getByRole('link', { name: 'Ver QR' })).toBeInTheDocument();
    expect(screen.queryByText(/Próxima reserva/)).not.toBeInTheDocument();
  });

  test('checked in + later: the next reservation is named', async () => {
    await card(list(reservationLaterConfirmedFixture, reservationCheckedInFixture), ENDS);
    expect(normalize(screen.getByText(/^Dentro desde/).textContent)).toBe('Dentro desde las 11:02 a. m.');
    expect(normalize(screen.getByText(/Próxima reserva/).textContent)).toBe('Próxima reserva: mié 2 dic, 11:00 a. m.');
  });

  test('an error shows a card with retry', async () => {
    stubFetch(jsonResponse(500, errorBody('internal.error' as never)));
    renderWithProviders(<ActiveReservationCard lotId="lot-1" origin="http://api.test" />);
    await advance(10_000);
    expect(screen.getByText('No pudimos cargar tus reservas')).toBeInTheDocument();
    const mock = stubFetch(list());
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await flush();
    expect(mock).toHaveBeenCalled();
    expect(screen.getByText('Reserva tu espacio')).toBeInTheDocument();
  });

  test('an admin session (403) hides the card and the toast silently', async () => {
    stubFetch(jsonResponse(403, errorBody('auth.forbidden')));
    const { container } = renderWithProviders(
      <>
        <ActiveReservationCard lotId="lot-1" origin="http://api.test" />
        <DriverReservationWatch />
      </>,
    );
    await advance(10_000);
    expect(screen.queryByText('Reserva tu espacio')).not.toBeInTheDocument();
    expect(screen.queryByText('No pudimos cargar tus reservas')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(container.querySelector('section, article')).toBeNull();
  });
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

  test('card shows "Tu espacio: E087 · Nivel 2 · Bloque A", the note and a link to the map', async () => {
    await card(list(reservationConfirmedFixture), STARTS - 60 * 60_000);
    expect(normalize(screen.getByText(/Tu espacio:/).textContent)).toBe('Tu espacio: E087 · Nivel 2 · Bloque A');
    expect(screen.getByText('Si alguien lo ocupa, te asignamos otro y te avisamos')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver en el mapa: E087' })).toHaveAttribute('href', '/es-DO?level=N2&space=E087#lot-map');
  });

  test('card shows "Asignando espacio…" and the waiting note for a confirmed reservation without a space', async () => {
    await card(list(reservationAssigningFixture), STARTS - 60 * 60_000);
    expect(screen.getByText('Asignando espacio…')).toBeInTheDocument();
    expect(screen.getByText('Tu espacio se asignará al liberarse uno')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ver en el mapa: E087' })).not.toBeInTheDocument();
  });

  test('a confirmed reservation after its window shows no space line', async () => {
    await card(list(reservationConfirmedFixture), ENDS + 60_000);
    expect(screen.queryByText(/Tu espacio:|Asignando espacio/)).not.toBeInTheDocument();
  });

  test('checked-in and pending reservations show no space line', async () => {
    const view = await card(list(reservationCheckedInFixture), STARTS + 60_000);
    expect(screen.queryByText(/Tu espacio:|Asignando espacio/)).not.toBeInTheDocument();
    view.unmount();
    await card(list(reservationPendingFixture), DUE - 331_000);
    expect(screen.queryByText(/Tu espacio:|Asignando espacio/)).not.toBeInTheDocument();
  });
});
