import {
  errorBody,
  reservationCancelledNoRefundFixture,
  reservationCancelledRefundedFixture,
  reservationCheckedInFixture,
  reservationCompletedFixture,
  reservationConfirmedFixture,
  reservationExpiredUnpaidFixture,
  reservationLaterConfirmedFixture,
  reservationNoShowFixture,
  reservationPendingFixture,
  reservationQrFixture,
  successBody,
} from '@mypark/contracts/fixtures';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { MyReservations } from './MyReservations';
import { ReservationDetail } from './ReservationDetail';

vi.mock('@/features/lot/live/useLiveLot', () => ({ useLiveLot: vi.fn() }));

const STARTS = Date.parse(reservationConfirmedFixture.hold_window.starts_at); // 10:45 a. m. in Santo Domingo
const meta = { request_id: 'req-1' };
const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { ...meta, page: { limit: 20, next_cursor: nextCursor } } });

type Routes = { active?: unknown[] | Response; activeNext?: unknown[]; past?: Array<unknown[] | Response>; one?: Response };

/** Routes GETs by scope, in order for `past`; every url is recorded. */
function api({ active = [], activeNext, past = [[]], one }: Routes) {
  const pastQueue = [...past];
  let activeCalls = 0;
  return stubFetch(async (url) => {
    if (url.includes('/qr')) return jsonResponse(200, successBody(reservationQrFixture));
    if (url.includes('scope=active')) {
      activeCalls++;
      if (activeNext && activeCalls > 1) return page(activeNext);
      return active instanceof Response ? active : page(active);
    }
    if (url.includes('scope=past')) {
      const next = pastQueue.length > 1 ? pastQueue.shift()! : pastQueue[0]!;
      return next instanceof Response ? next.clone() : page(next);
    }
    return one ?? jsonResponse(404, errorBody('reservation.not_found'));
  });
}

const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const urls = (mock: ReturnType<typeof stubFetch>) => mock.mock.calls.map(([url]) => url);
const normalize = (text: string | null) => (text ?? '').replace(/[\s  ]+/g, ' ');

const past = [
  reservationCompletedFixture,
  reservationCancelledRefundedFixture,
  reservationCancelledNoRefundFixture,
  reservationNoShowFixture,
  reservationExpiredUnpaidFixture,
].map((r, i) => ({ ...r, id: `past-${i}` }));

async function show(routes: Routes) {
  const mock = api(routes);
  const view = renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
  await flush();
  return { mock, view };
}

beforeEach(() => {
  vi.useFakeTimers({ now: STARTS + 60_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('MyReservations', () => {
  test('shows the active reservation with its QR panel and the history below', async () => {
    await show({ active: [reservationConfirmedFixture], past: [past] });
    expect(screen.getByRole('heading', { name: 'Reserva activa' })).toBeInTheDocument();
    expect(screen.getByText('Confirmada')).toBeInTheDocument();
    expect(screen.getByText('Muéstralo en la barrera de entrada')).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(normalize(screen.getByText(/Puedes entrar/).textContent)).toMatch(/^Puedes entrar de las 10:45 a\. m\. a las 11:20 a\. m\.$/);
  });

  test('a checked_in reservation and a later one each get a block, checked_in first', async () => {
    await show({ active: [reservationLaterConfirmedFixture, reservationCheckedInFixture] });
    const blocks = screen.getAllByRole('article');
    expect(blocks).toHaveLength(2);
    expect(within(blocks[0]!).getByText('En el parqueo')).toBeInTheDocument();
    expect(within(blocks[1]!).getByText('Confirmada')).toBeInTheDocument();
    await advance(50); // the query cache notifies on a timer
    // Each reservation has its own QR panel (M3C-40).
    expect(screen.getAllByRole('img', { name: 'QR de tu reserva' })).toHaveLength(2);
  });

  test('no active reservation shows Reserva tu espacio', async () => {
    await show({ active: [] });
    expect(screen.getByText('Reserva tu espacio')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reservar' })).toHaveAttribute('href', '/es-DO/reservations/new');
    expect(screen.queryByRole('img', { name: 'QR de tu reserva' })).toBeNull();
  });

  test('a pending_payment reservation offers the pay link and no QR', async () => {
    await show({ active: [reservationPendingFixture] });
    expect(screen.getByRole('link', { name: 'Pagar' })).toHaveAttribute('href', `/es-DO/reservations/${reservationPendingFixture.id}/pay`);
    expect(screen.queryByRole('img', { name: 'QR de tu reserva' })).toBeNull();
  });

  test('history rows render each status with pill, fee, refund and stay', async () => {
    await show({ past: [past] });
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(5);
    const text = rows.map((row) => normalize(row.textContent));
    expect(text[0]).toContain('Completada');
    expect(text[0]).toContain('RD$150.00');
    expect(text[0]).toContain('Entraste 11:02 a. m. · Saliste 1:40 p. m. · Pagaste RD$75.00 en caja');
    expect(text[1]).toContain('Cancelada');
    expect(text[1]).toContain('Reembolsado el lun 30 nov');
    expect(text[2]).toContain('Sin reembolso (cancelada después de la llegada)');
    expect(text[3]).toContain('No llegaste');
    expect(text[4]).toContain('No pagada');
    // An unpaid reservation was never charged.
    expect(within(rows[4]!).queryByText('RD$150.00')).toBeNull();
    expect(within(rows[4]!).getAllByText('—').length).toBeGreaterThan(0);
  });

  test('the history table has a caption and the seven columns', async () => {
    await show({ past: [past] });
    expect(screen.getByRole('table', { name: 'Reservas anteriores, la más reciente primero' })).toBeInTheDocument();
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers.slice(0, 7)).toEqual(['Fecha', 'Llegada', 'Vehículo', 'Estado', 'Tarifa', 'Reembolso', 'Estadía']);
  });

  test('history loads more with the cursor', async () => {
    const second = [{ ...reservationCompletedFixture, id: 'older' }];
    const { mock } = await show({ past: [page(past, 'cur-2'), second] });
    const first = urls(mock).find((url) => url.includes('scope=past'))!;
    expect(first).not.toContain('cursor'); // an empty cursor is omitted, the BFF rejects `cursor=`
    expect(screen.getAllByRole('row')).toHaveLength(6);

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Cargar más' })));
    await flush();
    const pastCalls = urls(mock).filter((url) => url.includes('scope=past'));
    expect(pastCalls).toHaveLength(2);
    expect(pastCalls[1]).toContain('cursor=cur-2');
    expect(screen.getAllByRole('row')).toHaveLength(7);
    expect(screen.queryByRole('button', { name: 'Cargar más' })).toBeNull();
  });

  test('history empty and history error render in their own section', async () => {
    const { view } = await show({ active: [reservationConfirmedFixture], past: [[]] });
    expect(screen.getByText('Todavía no tienes reservas anteriores.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    view.unmount();

    api({ active: [reservationConfirmedFixture], past: [jsonResponse(500, errorBody('internal.unexpected'))] });
    renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
    await advance(10_000); // the default retries run their backoff first
    // The active section is unaffected by the history failure.
    expect(screen.getByText('Confirmada')).toBeInTheDocument();
    expect(screen.getByText('No pudimos cargar tus reservas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });

  test('a row returned on two pages shows once', async () => {
    await show({ past: [page(past.slice(0, 2), 'cur-2'), [past[1]!, past[2]!]] });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Cargar más' })));
    await advance(50);
    expect(screen.getAllByRole('row')).toHaveLength(4); // header + 3 distinct rows
  });

  test('a reservation that leaves the active set refetches the history and shows once', async () => {
    const done = { ...reservationCompletedFixture, id: reservationConfirmedFixture.id };
    const { mock } = await show({ active: [reservationConfirmedFixture], activeNext: [], past: [[], [done]] });
    expect(screen.queryAllByRole('row')).toHaveLength(0);
    await advance(Date.parse(reservationConfirmedFixture.hold_window.ends_at) - Date.now()); // the edge refetches the active list
    await advance(50);
    expect(urls(mock).filter((url) => url.includes('scope=past'))).toHaveLength(2);
    expect(screen.getAllByRole('row')).toHaveLength(2);
    expect(screen.getAllByText('Completada')).toHaveLength(1);
  });

  test('an active error leaves the history alone', async () => {
    api({ active: jsonResponse(500, errorBody('internal.unexpected')), past: [past] });
    renderWithProviders(<MyReservations lotId="lot-1" origin="http://api.test" />);
    await advance(10_000);
    expect(screen.getByText('No pudimos cargar tus reservas')).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
  });

  test('the row link names the date', async () => {
    await show({ past: [[past[0]!]] });
    // 2026-12-01T15:00:00Z is Tuesday 1 Dec in Santo Domingo.
    const link = screen.getByRole('link', { name: 'Ver reserva del mar 1 dic' });
    expect(link).toHaveAttribute('href', `/es-DO/reservations/${past[0]!.id}`);
    expect(link).toHaveTextContent('Ver');
  });

  test('the QR panel opens at the window edge without polling the server', async () => {
    vi.setSystemTime(STARTS - 60_000);
    const { mock } = await show({ active: [reservationConfirmedFixture] });
    expect(screen.getByText(/Abre a las 10:45/)).toBeInTheDocument();
    expect(screen.queryByText('Muéstralo en la barrera de entrada')).toBeNull();

    await advance(60_000); // starts_at
    expect(screen.getByText('Muéstralo en la barrera de entrada')).toBeInTheDocument();
    expect(screen.queryByText(/Abre a las 10:45/)).toBeNull();
    // The edge refetches the list once; there is no other polling.
    expect(urls(mock).filter((url) => url.includes('scope=active'))).toHaveLength(2);
  });

  test('the window closes at its end edge', async () => {
    const { mock } = await show({ active: [reservationConfirmedFixture] });
    expect(screen.getByText('Muéstralo en la barrera de entrada')).toBeInTheDocument();
    await advance(Date.parse(reservationConfirmedFixture.hold_window.ends_at) - Date.now());
    expect(screen.getByText('La ventana de entrada terminó')).toBeInTheDocument();
    expect(mock).toHaveBeenCalled();
  });
});

describe('ReservationDetail', () => {
  test('shows a past reservation with its stay and no actions', async () => {
    api({ one: jsonResponse(200, successBody(reservationCompletedFixture)) });
    renderWithProviders(<ReservationDetail id={reservationCompletedFixture.id} />);
    await flush();
    expect(screen.getByRole('heading', { name: 'Detalle de la reserva' })).toBeInTheDocument();
    expect(screen.getByText('Completada')).toBeInTheDocument();
    expect(screen.getByText(/Entraste/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('img', { name: 'QR de tu reserva' })).toBeNull();
  });

  test('shows Cancelada por el parqueo when an admin cancelled, and the closure line for a closure', async () => {
    const byAdmin = { ...reservationCancelledRefundedFixture, cancelled_by: 'admin' as const, refund_reason: 'admin_override' as const };
    api({ one: jsonResponse(200, successBody(byAdmin)) });
    const first = renderWithProviders(<ReservationDetail id={byAdmin.id} />);
    await flush();
    expect(screen.getByText('Cancelada por el parqueo')).toBeInTheDocument();
    first.unmount();

    const closed = { ...byAdmin, cancelled_by: 'system' as const, refund_reason: 'facility_closed' as const };
    api({ one: jsonResponse(200, successBody(closed)) });
    renderWithProviders(<ReservationDetail id={closed.id} />);
    await flush();
    expect(screen.getByText('Cancelada por cierre del parqueo')).toBeInTheDocument();
    expect(screen.queryByText('Cancelada por el parqueo')).toBeNull();
  });

  test('a physically-full system cancel keeps the old copy, with no lot line', async () => {
    const full = { ...reservationCancelledRefundedFixture, cancelled_by: 'system' as const, refund_reason: 'facility_unavailable' as const };
    api({ one: jsonResponse(200, successBody(full)) });
    renderWithProviders(<ReservationDetail id={full.id} />);
    await flush();
    expect(screen.queryByText(/Cancelada por/)).toBeNull();
  });

  test('not_found shows the message and a link back', async () => {
    api({});
    renderWithProviders(<ReservationDetail id="missing" />);
    await flush();
    expect(screen.getByText('No encontramos esa reserva')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Volver a Mis reservas' })).toHaveAttribute('href', '/es-DO/reservations');
  });
});
