import type { AdminLot } from '@mypark/contracts';
import { adminLotFixture, errorBody, lotClosureFixture, successBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { lotLocalToIso } from './lotTime';
import { LotSettings } from './LotSettings';

let liveStatus: 'open' | 'closed' | null = null;
vi.mock('../live/useAdminLive', () => ({
  useAdminLive: () => ({ availability: liveStatus ? { status: liveStatus } : null }),
}));

const WEEKLY = {
  mon: { open: '08:00', close: '20:00' },
  tue: { open: '08:00', close: '20:00' },
  wed: { open: '08:00', close: '20:00' },
  thu: { open: '08:00', close: '20:00' },
  fri: { open: '08:00', close: '20:00' },
  sat: { closed: true as const },
  sun: { closed: true as const },
};

const weeklyLot: AdminLot = { ...adminLotFixture, opening_hours: { always_open: false, weekly: WEEKLY }, next_closure: null };

const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 50, next_cursor: nextCursor } } });

type Handler = () => Response;
/** Routes by method and path; anything not listed answers an empty page. */
function stubApi(routes: Record<string, Handler | Response>) {
  return stubFetch(async (url, init) => {
    const path = new URL(url, 'http://x').pathname;
    const found = routes[`${init.method ?? 'GET'} ${path}`];
    if (found === undefined) return page([]);
    return typeof found === 'function' ? found() : found.clone();
  });
}
const keyOf = (call: unknown[]) => `${(call[1] as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(call[0]), 'http://x').pathname}`;
const calls = (mock: ReturnType<typeof stubFetch>, key: string) => mock.mock.calls.filter((call) => keyOf(call) === key);
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;

async function confirmWithReason(buttonName: string, reason = 'Mantenimiento programado') {
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: reason } });
  fireEvent.click(within(dialog).getByRole('button', { name: buttonName }));
}

beforeEach(() => {
  liveStatus = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('lotLocalToIso', () => {
  test('datetime-local values are converted from America/Santo_Domingo to UTC ISO', () => {
    const iso = lotLocalToIso('2026-12-05T10:00');
    expect(iso).toBe('2026-12-05T10:00:00-04:00');
    expect(new Date(iso!).toISOString()).toBe('2026-12-05T14:00:00.000Z');
    expect(lotLocalToIso('')).toBeNull();
    expect(lotLocalToIso('2026-12-05')).toBeNull();
  });
});

describe('hours editor', () => {
  test('24 horas hides the rows; close before open shows validation.after', async () => {
    stubApi({ 'GET /api/admin/v1/lot': jsonResponse(200, successBody(weeklyLot)) });
    renderWithProviders(<LotSettings />);

    expect(await screen.findByLabelText('Lunes: Abre')).toHaveValue('08:00');
    expect(screen.getByLabelText('Sábado: Cerrado')).toBeChecked();
    expect(screen.queryByLabelText('Sábado: Abre')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Lunes: Cierra'), { target: { value: '07:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('La hora de cierre debe ser posterior a la de apertura.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('24 horas'));
    expect(screen.queryByLabelText('Lunes: Abre')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Sábado: Cerrado')).not.toBeInTheDocument();
  });

  test('an empty time shows the pattern error inline', async () => {
    stubApi({ 'GET /api/admin/v1/lot': jsonResponse(200, successBody(weeklyLot)) });
    renderWithProviders(<LotSettings />);
    fireEvent.change(await screen.findByLabelText('Martes: Abre'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('El formato no es válido.')).toBeInTheDocument();
  });
});

describe('LotForm', () => {
  test('saving the lot sends opening_hours.weekly with 7 days and a reason', async () => {
    const saved = { ...weeklyLot, name: 'Parqueo Zona Colonial' };
    const mock = stubApi({
      'GET /api/admin/v1/lot': jsonResponse(200, successBody(weeklyLot)),
      'PATCH /api/admin/v1/lot': jsonResponse(200, successBody(saved)),
    });
    renderWithProviders(<LotSettings />);

    fireEvent.change(await screen.findByLabelText('Nombre'), { target: { value: '  Parqueo Zona Colonial ' } });
    fireEvent.click(screen.getByLabelText('Domingo: Cerrado'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await confirmWithReason('Guardar', '  Cambio de horario ');

    await waitFor(() => expect(calls(mock, 'PATCH /api/admin/v1/lot')).toHaveLength(1));
    const body = bodyOf(calls(mock, 'PATCH /api/admin/v1/lot')[0]!);
    expect(body.reason).toBe('Cambio de horario');
    expect(body.name).toBe('Parqueo Zona Colonial');
    expect(body.latitude).toBe(18.473);
    const hours = body.opening_hours as { always_open: boolean; weekly: Record<string, unknown> };
    expect(hours.always_open).toBe(false);
    expect(Object.keys(hours.weekly)).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
    expect(hours.weekly.sat).toEqual({ closed: true });
    expect(hours.weekly.sun).toEqual({ open: '08:00', close: '20:00' });
    expect(await screen.findByText('Cambios guardados.')).toBeInTheDocument();
  });

  test('24 horas is sent without weekly, and an empty coordinate is null', async () => {
    const mock = stubApi({
      'GET /api/admin/v1/lot': jsonResponse(200, successBody(adminLotFixture)),
      'PATCH /api/admin/v1/lot': jsonResponse(200, successBody(adminLotFixture)),
    });
    renderWithProviders(<LotSettings />);
    fireEvent.change(await screen.findByLabelText('Latitud'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await confirmWithReason('Guardar');
    await waitFor(() => expect(calls(mock, 'PATCH /api/admin/v1/lot')).toHaveLength(1));
    const body = bodyOf(calls(mock, 'PATCH /api/admin/v1/lot')[0]!);
    expect(body.opening_hours).toEqual({ always_open: true });
    expect(body.latitude).toBeNull();
  });
});

describe('closures', () => {
  const active = { ...lotClosureFixture, state: 'active' as const, ends_at: null };

  test('schedule now: sends the instant at confirm, the banner turns Cerrado, the toast counts cancelled reservations', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T14:00:00Z'));
    const closedLot: AdminLot = { ...adminLotFixture, status: 'closed', active_closure: active, next_closure: null };
    let scheduled = false;
    const mock = stubApi({
      'GET /api/admin/v1/lot': () => jsonResponse(200, successBody(scheduled ? closedLot : { ...adminLotFixture, next_closure: null })),
      'POST /api/admin/v1/lot/closures': () => {
        scheduled = true;
        return jsonResponse(201, successBody({ closure: active, cancelled_confirmed: 2, cancelled_pending: 1 }));
      },
    });
    renderWithProviders(<LotSettings />);

    expect(await screen.findByText('Abierto')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Programar cierre' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Se cancelarán y reembolsarán las reservas confirmadas que se crucen con este cierre.')).toBeInTheDocument();
    // The reason takes time to type; the instant is read at confirm, not when the form opened.
    vi.setSystemTime(new Date('2026-12-01T14:03:30Z'));
    await confirmWithReason('Programar cierre', 'Avería eléctrica');

    await waitFor(() => expect(calls(mock, 'POST /api/admin/v1/lot/closures')).toHaveLength(1));
    expect(bodyOf(calls(mock, 'POST /api/admin/v1/lot/closures')[0]!)).toEqual({ starts_at: '2026-12-01T14:03:30.000Z', reason: 'Avería eléctrica' });
    expect(await screen.findByText('3 reservas canceladas')).toBeInTheDocument();
    expect(await screen.findByText('Cerrado sin fecha de reapertura')).toBeInTheDocument();
  });

  test('a start and an end are read in the lot time zone', async () => {
    const mock = stubApi({
      'GET /api/admin/v1/lot': jsonResponse(200, successBody(adminLotFixture)),
      'POST /api/admin/v1/lot/closures': jsonResponse(201, successBody({ closure: lotClosureFixture, cancelled_confirmed: 0, cancelled_pending: 0 })),
    });
    renderWithProviders(<LotSettings />);
    await screen.findByText('Abierto');
    fireEvent.click(screen.getByLabelText('Empieza ahora'));
    fireEvent.change(screen.getByLabelText('Inicio'), { target: { value: '2999-12-05T10:00' } });
    fireEvent.change(screen.getByLabelText('Fin (opcional)'), { target: { value: '2999-12-05T18:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Programar cierre' }));
    await confirmWithReason('Programar cierre');
    await waitFor(() => expect(calls(mock, 'POST /api/admin/v1/lot/closures')).toHaveLength(1));
    const body = bodyOf(calls(mock, 'POST /api/admin/v1/lot/closures')[0]!);
    expect(body.starts_at).toBe('2999-12-05T10:00:00-04:00');
    expect(body.ends_at).toBe('2999-12-05T18:30:00-04:00');
    expect(await screen.findByText('Ninguna reserva cancelada')).toBeInTheDocument();
  });

  test('an end before the start is refused before any request', async () => {
    const mock = stubApi({ 'GET /api/admin/v1/lot': jsonResponse(200, successBody(adminLotFixture)) });
    renderWithProviders(<LotSettings />);
    await screen.findByText('Abierto');
    fireEvent.click(screen.getByLabelText('Empieza ahora'));
    fireEvent.change(screen.getByLabelText('Inicio'), { target: { value: '2999-12-05T10:00' } });
    fireEvent.change(screen.getByLabelText('Fin (opcional)'), { target: { value: '2999-12-05T09:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Programar cierre' }));
    expect(await screen.findByText('El fin debe ser posterior al inicio.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(calls(mock, 'POST /api/admin/v1/lot/closures')).toHaveLength(0);
  });

  test('409 lot.closure_overlaps is shown on the form', async () => {
    stubApi({
      'GET /api/admin/v1/lot': jsonResponse(200, successBody(adminLotFixture)),
      'POST /api/admin/v1/lot/closures': jsonResponse(409, errorBody('lot.closure_overlaps')),
    });
    renderWithProviders(<LotSettings />);
    await screen.findByText('Abierto');
    fireEvent.click(screen.getByRole('button', { name: 'Programar cierre' }));
    await confirmWithReason('Programar cierre');

    expect(await screen.findByText('Ya hay un cierre programado en ese horario.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('lot.closure_invalid with a field lands on that field', async () => {
    stubApi({
      'GET /api/admin/v1/lot': jsonResponse(200, successBody(adminLotFixture)),
      'POST /api/admin/v1/lot/closures': jsonResponse(422, errorBody('lot.closure_invalid', { field: 'starts_at' })),
    });
    renderWithProviders(<LotSettings />);
    await screen.findByText('Abierto');
    fireEvent.click(screen.getByLabelText('Empieza ahora'));
    fireEvent.change(screen.getByLabelText('Inicio'), { target: { value: '2999-12-05T10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Programar cierre' }));
    await confirmWithReason('Programar cierre');
    expect(await screen.findByText('Las fechas del cierre no son válidas.')).toBeInTheDocument();
    expect(screen.getByLabelText('Inicio')).toBeInvalid();
  });

  test('Reabrir ahora calls end and refreshes; the banner says Cerrado hasta for a closure with an end', async () => {
    const until = { ...active, ends_at: '2026-12-02T18:00:00Z' };
    const closedLot: AdminLot = { ...adminLotFixture, status: 'closed', active_closure: until, next_closure: null };
    let ended = false;
    const endKey = `POST /api/admin/v1/lot/closures/${until.id}/end`;
    const mock = stubApi({
      'GET /api/admin/v1/lot': () => jsonResponse(200, successBody(ended ? { ...adminLotFixture, next_closure: null } : closedLot)),
      [endKey]: () => {
        ended = true;
        return jsonResponse(200, successBody({ ...until, state: 'past' }));
      },
    });
    renderWithProviders(<LotSettings />);

    expect(await screen.findByText(/Cerrado hasta/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reabrir ahora' }));
    await confirmWithReason('Reabrir', 'Se resolvió la avería');

    await waitFor(() => expect(calls(mock, endKey)).toHaveLength(1));
    expect(bodyOf(calls(mock, endKey)[0]!)).toEqual({ reason: 'Se resolvió la avería' });
    expect(await screen.findByText('Abierto')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reabrir ahora' })).not.toBeInTheDocument();
  });

  test('Cancelar on an upcoming row calls cancel; tabs switch lists', async () => {
    const cancelKey = `POST /api/admin/v1/lot/closures/${lotClosureFixture.id}/cancel`;
    const mock = stubApi({
      'GET /api/admin/v1/lot': jsonResponse(200, successBody(adminLotFixture)),
      'GET /api/admin/v1/lot/closures': page([lotClosureFixture]),
      [cancelKey]: jsonResponse(200, successBody({ ...lotClosureFixture, state: 'cancelled' })),
    });
    renderWithProviders(<LotSettings />);

    expect(await screen.findByText('Mantenimiento del pavimento')).toBeInTheDocument();
    expect(new URL(String(calls(mock, 'GET /api/admin/v1/lot/closures')[0]![0]), 'http://x').searchParams.get('state')).toBe('upcoming');
    fireEvent.click(screen.getByRole('button', { name: 'Acciones para Mantenimiento del pavimento' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await confirmWithReason('Cancelar cierre', 'Ya no hace falta');

    await waitFor(() => expect(calls(mock, cancelKey)).toHaveLength(1));
    expect(bodyOf(calls(mock, cancelKey)[0]!)).toEqual({ reason: 'Ya no hace falta' });

    fireEvent.click(screen.getByRole('tab', { name: 'Pasados' }));
    await waitFor(() =>
      expect(calls(mock, 'GET /api/admin/v1/lot/closures').some((call) => new URL(String(call[0]), 'http://x').searchParams.get('state') === 'past')).toBe(true),
    );
  });

  test('closures: switching tabs resets paging; Cancelar is in the row actions', async () => {
    const second = { ...lotClosureFixture, id: '9d5f7a52-2f0c-4a43-9a4e-0c3f3b1f6a11', reason: 'Segunda página' };
    const mock = stubFetch(async (url) => {
      const target = new URL(url, 'http://x');
      if (target.pathname === '/api/admin/v1/lot') return jsonResponse(200, successBody(adminLotFixture));
      const state = target.searchParams.get('state');
      const cursor = target.searchParams.get('cursor');
      if (state === 'upcoming' && cursor === null) return page([lotClosureFixture], 'c1');
      if (state === 'upcoming') return page([second]);
      return page([{ ...lotClosureFixture, state: 'past', reason: 'Cierre pasado' }]);
    });
    renderWithProviders(<LotSettings />);

    expect(await screen.findByText('Mantenimiento del pavimento')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('Segunda página')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Pasados' }));
    expect(await screen.findByText('Cierre pasado')).toBeInTheDocument();
    // A past closure cannot be cancelled: no actions column.
    expect(screen.queryByRole('columnheader', { name: 'Acciones' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Acciones para/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Próximos' }));
    // Back on the first page of the new state, not on page 2.
    expect(await screen.findByText('Mantenimiento del pavimento')).toBeInTheDocument();
    expect(screen.queryByText('Segunda página')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Acciones para Mantenimiento del pavimento' })).toBeInTheDocument();
    expect(mock.mock.calls.some((call) => new URL(String(call[0]), 'http://x').searchParams.get('cursor') === 'c1')).toBe(true);
  });

  test('a lot status change from the live stream refetches the lot', async () => {
    const mock = stubApi({ 'GET /api/admin/v1/lot': jsonResponse(200, successBody(adminLotFixture)) });
    const view = renderWithProviders(<LotSettings />);
    await screen.findByText('Abierto');
    expect(calls(mock, 'GET /api/admin/v1/lot')).toHaveLength(1);
    liveStatus = 'closed';
    view.rerender(<LotSettings />);
    await waitFor(() => expect(calls(mock, 'GET /api/admin/v1/lot').length).toBeGreaterThan(1));
  });
});
