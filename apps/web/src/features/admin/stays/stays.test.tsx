import type { AdminStayDetail } from '@mypark/contracts';
import { adminStayDetailFixture, adminStayFixture, errorBody, successBody } from '@mypark/contracts/fixtures';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach,beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { router, usePathname } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { adminKeys } from '../keys';
import { StayActions } from './StayActions';
import { StayDetail } from './StayDetail';
import { StaysList } from './StaysList';

let search = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 50, next_cursor: nextCursor } } });

const row = (n: number) => ({ ...adminStayFixture, id: `0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a${String(n).padStart(2, '0')}` });

const active: AdminStayDetail = { ...adminStayDetailFixture };
const NEW_CODE = 'LOST-7Q4K-ZZ91';

let client: QueryClient;
function Probe() {
  const current = useQueryClient();
  useEffect(() => {
    client = current;
  }, [current]);
  return null;
}
const renderActions = (stay: AdminStayDetail) =>
  renderWithProviders(
    <>
      <Probe />
      <StayActions stay={stay} />
    </>,
  );

beforeEach(() => {
  search = '';
  window.localStorage.clear();
  usePathname.mockReturnValue('/admin/stays');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('StaysList', () => {
  test('filters come from the URL (dates as lot-time instants), and Siguiente shows the next page', async () => {
    search = 'status=active&credential=ticket&from=2026-12-01&to=2026-12-02&cursor=old';
    const fetchMock = stubFetch(page([row(1)], 'next-1'), page([{ ...row(2), plate_display: 'A000002' }]));
    renderWithProviders(<StaysList />);

    expect(await screen.findByText('0191a2b3')).toBeInTheDocument();
    const first = new URL(String(fetchMock.mock.calls[0]![0]), 'http://x');
    expect(first.pathname).toBe('/api/admin/v1/stays');
    expect(first.searchParams.get('status')).toBe('active');
    expect(first.searchParams.get('credential')).toBe('ticket');
    expect(first.searchParams.get('from')).toBe('2026-12-01T00:00:00-04:00');
    expect(first.searchParams.get('to')).toBe('2026-12-02T23:59:59.999-04:00');
    expect(first.searchParams.has('cursor')).toBe(false);
    expect(screen.getByLabelText('Desde')).toHaveValue('2026-12-01');
    // No plate on a ticket stay: a dash.
    expect(within(screen.getAllByRole('row')[1]!).getByText('—').closest('td')).not.toBeNull();
    expect(screen.getAllByRole('link', { name: '0191a2b3' })[0]).toHaveAttribute('href', `/es-DO/admin/stays/${row(1).id}`);

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));

    expect(await screen.findByText('A000002')).toBeInTheDocument();
    expect(new URL(String(fetchMock.mock.calls[1]![0]), 'http://x').searchParams.get('cursor')).toBe('next-1');
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled();
  });

  test('the URL filters seed the first request and survive paging', async () => {
    search = 'status=active&credential=ticket&from=2026-12-01';
    const fetchMock = stubFetch(page([row(1)], 'next-1'), page([{ ...row(2), plate_display: 'A000002' }]));
    renderWithProviders(<StaysList />);
    await screen.findByText('0191a2b3');
    const first = new URL(String(fetchMock.mock.calls[0]![0]), 'http://x');
    expect(first.searchParams.get('status')).toBe('active');
    expect(first.searchParams.get('from')).toBe('2026-12-01T00:00:00-04:00');

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await screen.findByText('A000002');

    const second = new URL(String(fetchMock.mock.calls[1]![0]), 'http://x');
    expect(second.searchParams.get('status')).toBe('active');
    expect(second.searchParams.get('credential')).toBe('ticket');
    expect(second.searchParams.get('from')).toBe('2026-12-01T00:00:00-04:00');
    expect(second.searchParams.get('cursor')).toBe('next-1');
    expect(screen.getByLabelText('Desde')).toHaveValue('2026-12-01');
  });

  test('picking a status writes it to the URL and refetches', async () => {
    const fetchMock = stubFetch(page([row(1)]));
    renderWithProviders(<StaysList />);
    await screen.findByText('0191a2b3');

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'paid' } });

    expect(router.replace).toHaveBeenLastCalledWith('/admin/stays?status=paid');
    await waitFor(() => expect(fetchMock.mock.calls.at(-1)![0]).toBe('/api/admin/v1/stays?status=paid&limit=25'));
  });

  test('an unknown status or a malformed date in the URL is ignored', async () => {
    search = 'status=bogus&from=yesterday';
    const fetchMock = stubFetch(page([row(1)]));
    renderWithProviders(<StaysList />);
    await screen.findByText('0191a2b3');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/v1/stays?limit=25');
  });

  test('empty state and error state with retry', async () => {
    stubFetch(page([]));
    const view = renderWithProviders(<StaysList />);
    expect(screen.getByRole('status', { name: 'Cargando estadías…' })).toBeInTheDocument();
    expect(await screen.findByText('No hay estadías con estos filtros.')).toBeInTheDocument();
    view.unmount();

    stubFetch(jsonResponse(422, errorBody('validation.failed')), page([row(1)]));
    renderWithProviders(<StaysList />);
    expect(await screen.findByText('No se pudieron cargar las estadías.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('0191a2b3')).toBeInTheDocument();
  });
});

describe('StayDetail', () => {
  test('shows times, flags, the amount due and the employee code of a card stay', async () => {
    const card: AdminStayDetail = {
      ...active,
      credential_kind: 'employee_card',
      employee_code: 'EMP-0042',
      lost_ticket: true,
      closed_by_admin: true,
      amount_due_cents: 0,
    };
    stubFetch(jsonResponse(200, successBody(card)));
    renderWithProviders(<StayDetail id={card.id} />);

    expect(await screen.findByRole('heading', { level: 1, name: /Estadía 0191a2b3/ })).toBeInTheDocument();
    expect(screen.getByText('EMP-0042')).toBeInTheDocument();
    expect(screen.getByText('Ticket perdido')).toBeInTheDocument();
    expect(screen.getByText('Cerrada por administración')).toBeInTheDocument();
    expect(screen.getByText('RD$0.00')).toBeInTheDocument();
    expect(screen.getByText('Sin pagos.')).toBeInTheDocument();
  });

  test('a missing stay shows the translated error', async () => {
    stubFetch(jsonResponse(404, errorBody('stay.not_found')));
    renderWithProviders(<StayDetail id="nope" />);
    expect(await screen.findByText('No encontramos esa estadía.')).toBeInTheDocument();
  });
});

describe('StayActions', () => {
  test('actions appear only for allowed states and credentials', () => {
    const buttons = () => ({
      close: screen.queryByRole('button', { name: 'Cerrar estadía' }),
      lost: screen.queryByRole('button', { name: 'Marcar ticket perdido' }),
    });
    const cases: Array<[Partial<AdminStayDetail>, boolean, boolean]> = [
      [{ status: 'active', credential_kind: 'ticket' }, true, true],
      [{ status: 'paid', credential_kind: 'ticket' }, true, true],
      [{ status: 'active', credential_kind: 'reservation' }, true, false],
      [{ status: 'paid', credential_kind: 'employee_card' }, true, false],
      [{ status: 'entry_pending', credential_kind: 'ticket' }, false, false],
      [{ status: 'exited', credential_kind: 'ticket' }, false, false],
      [{ status: 'voided', credential_kind: 'ticket' }, false, false],
    ];
    for (const [patch, close, lost] of cases) {
      const view = renderActions({ ...active, ...patch });
      expect(Boolean(buttons().close), JSON.stringify(patch)).toBe(close);
      expect(Boolean(buttons().lost), JSON.stringify(patch)).toBe(lost);
      view.unmount();
    }
  });

  test('force-close shows the uncollected amount, sends the reason and refreshes the detail', async () => {
    const closed: AdminStayDetail = { ...active, status: 'exited', closed_by_admin: true, exited_at: '2026-12-01T16:00:00Z' };
    const fetchMock = stubFetch(jsonResponse(200, successBody(closed)));
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    renderActions(active);

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar estadía' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/No se cobrarán RD\$50\.00/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: '  Barrera averiada ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar estadía' }));

    await waitFor(() => expect(invalidate).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/admin/v1/stays/${active.id}/force-close`);
    expect(sentBody(fetchMock)).toEqual({ reason: 'Barrera averiada' });
    expect(client.getQueryData(adminKeys.stay(active.id))).toEqual(closed);
    const keys = invalidate.mock.calls.map(([filter]) => filter?.queryKey);
    expect(keys).toEqual(expect.arrayContaining([adminKeys.stay(active.id), adminKeys.staysAll, adminKeys.dashboard]));
  });

  test('force-close with nothing due does not mention an uncollected amount', () => {
    renderActions({ ...active, amount_due_cents: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar estadía' }));
    expect(within(screen.getByRole('dialog')).queryByText(/No se cobrarán/)).not.toBeInTheDocument();
  });

  test('the detail refreshes after a force-close: the action goes away', async () => {
    const closed: AdminStayDetail = { ...active, status: 'exited', closed_by_admin: true };
    stubFetch(jsonResponse(200, successBody(active)), jsonResponse(200, successBody(closed)), jsonResponse(200, successBody(closed)));
    renderWithProviders(<StayDetail id={active.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cerrar estadía' }));
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Barrera averiada' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cerrar estadía' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cerrar estadía' })).not.toBeInTheDocument());
    expect(screen.getByText('Cerrada por administración')).toBeInTheDocument();
  });

  test('lost ticket shows the new code once; it is not in any cache after close', async () => {
    const updated: AdminStayDetail = { ...active, lost_ticket: true };
    const fetchMock = stubFetch(jsonResponse(200, successBody({ stay: updated, ticket_code: NEW_CODE })));
    renderActions(active);

    fireEvent.click(screen.getByRole('button', { name: 'Marcar ticket perdido' }));
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'El conductor lo perdió' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Marcar como perdido' }));

    expect(await screen.findByText(NEW_CODE)).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/admin/v1/stays/${active.id}/lost-ticket`);
    expect(sentBody(fetchMock)).toEqual({ reason: 'El conductor lo perdió' });
    expect(screen.getByText('No volverá a mostrarse')).toBeInTheDocument();
    // The refreshed stay is cached, the code is not (P5).
    expect(client.getQueryData(adminKeys.stay(active.id))).toEqual(updated);

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));

    await waitFor(() => expect(screen.queryByText(NEW_CODE)).not.toBeInTheDocument());
    const dump = JSON.stringify([
      client.getQueryCache().getAll().map((q) => q.state),
      client.getMutationCache().getAll().map((m) => ({ variables: m.state.variables, data: m.state.data })),
    ]);
    expect(dump).not.toContain(NEW_CODE);
  });

  test('409 stay.not_closable shows the translated error in the dialog', async () => {
    stubFetch(jsonResponse(409, errorBody('stay.not_closable')));
    renderActions(active);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar estadía' }));
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Barrera averiada' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cerrar estadía' }));

    expect(
      await within(screen.getByRole('dialog')).findByText('Esta estadía no se puede cerrar en su estado actual.'),
    ).toBeInTheDocument();
  });

  test('a refetch that closes the stay keeps the 409 error visible in the dialog', async () => {
    const exited: AdminStayDetail = { ...active, status: 'exited' };
    stubFetch(jsonResponse(200, successBody(active)), jsonResponse(409, errorBody('stay.not_closable')), jsonResponse(200, successBody(exited)));
    renderWithProviders(<StayDetail id={active.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cerrar estadía' }));
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Barrera averiada' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cerrar estadía' }));

    // The detail now says exited (the buttons are gone) but the dialog still explains the failure.
    await waitFor(() => expect(screen.getByText('Salió')).toBeInTheDocument());
    expect(within(screen.getByRole('dialog')).getByText('Esta estadía no se puede cerrar en su estado actual.')).toBeInTheDocument();
  });

  test('a refetch that closes the stay keeps the lost-ticket code open until it is dismissed', async () => {
    const exited: AdminStayDetail = { ...active, status: 'exited' };
    stubFetch(
      jsonResponse(200, successBody(active)),
      jsonResponse(200, successBody({ stay: active, ticket_code: NEW_CODE })),
      jsonResponse(200, successBody(exited)),
    );
    renderWithProviders(<StayDetail id={active.id} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar ticket perdido' }));
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'El conductor lo perdió' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Marcar como perdido' }));

    expect(await screen.findByText(NEW_CODE)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Salió')).toBeInTheDocument());
    expect(screen.getByText(NEW_CODE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(screen.queryByText(NEW_CODE)).not.toBeInTheDocument());
  });
});
