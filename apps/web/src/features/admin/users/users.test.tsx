import type { AdminUserDetail } from '@mypark/contracts';
import { adminReservationFixture, adminUserDetailFixture, adminUsersFixture, errorBody, successBody } from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { router, usePathname } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { adminKeys } from '../keys';
import { SuspendAction } from './SuspendAction';
import { UserDetail } from './UserDetail';
import { UsersList } from './UsersList';

let search = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 50, next_cursor: nextCursor } } });

const detail = (patch: Partial<AdminUserDetail> = {}): AdminUserDetail => ({ ...adminUserDetailFixture, ...patch });
const pendingReservation = { ...adminReservationFixture, status: 'pending_payment' as const };

beforeEach(() => {
  search = '';
  usePathname.mockReturnValue('/admin/users');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('UsersList', () => {
  test('list filters go to the URL and the request; Siguiente shows the next page and Anterior goes back', async () => {
    search = 'q=ana&status=active&role=driver&cursor=old';
    const fetchMock = stubFetch(page([adminUsersFixture[0]], 'next-1'), page([adminUsersFixture[1]]));
    renderWithProviders(<UsersList />);

    expect(await screen.findByText(adminUsersFixture[0]!.email!)).toBeInTheDocument();
    const first = new URL(String(fetchMock.mock.calls[0]![0]), 'http://x');
    expect(first.pathname).toBe('/api/admin/v1/users');
    expect(first.searchParams.get('q')).toBe('ana');
    expect(first.searchParams.get('status')).toBe('active');
    expect(first.searchParams.get('role')).toBe('driver');
    expect(first.searchParams.has('cursor')).toBe(false);
    expect(screen.getByLabelText('Correo, nombre o código')).toHaveValue('ana');

    expect(first.searchParams.get('limit')).toBe('25');

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('pedro.lora@example.com')).toBeInTheDocument();
    expect(screen.queryByText(adminUsersFixture[0]!.email!)).not.toBeInTheDocument();
    expect(new URL(String(fetchMock.mock.calls[1]![0]), 'http://x').searchParams.get('cursor')).toBe('next-1');
    expect(screen.getByText('Filas 26–26')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    expect(await screen.findByText(adminUsersFixture[0]!.email!)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'suspended' } });
    expect(router.replace).toHaveBeenLastCalledWith('/admin/users?q=ana&status=suspended&role=driver');
  });

  test('changing a filter on page 2 requests the first page with the filter', async () => {
    const fetchMock = stubFetch(page([adminUsersFixture[0]], 'next-1'), page([adminUsersFixture[1]]), page([adminUsersFixture[0]]));
    const view = renderWithProviders(<UsersList />);
    expect(await screen.findByText(adminUsersFixture[0]!.email!)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('pedro.lora@example.com')).toBeInTheDocument();

    search = 'status=suspended';
    view.rerender(<UsersList />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const url = new URL(String(fetchMock.mock.calls[2]![0]), 'http://x');
    expect(url.searchParams.get('status')).toBe('suspended');
    expect(url.searchParams.has('cursor')).toBe(false);
    expect(await screen.findByText('Filas 1–1')).toBeInTheDocument();
  });

  test('deleted account shows "Cuenta eliminada" instead of an email', async () => {
    stubFetch(page([adminUsersFixture[2]]));
    renderWithProviders(<UsersList />);
    expect((await screen.findByText('Cuenta eliminada')).closest('td')).not.toBeNull();
    expect(within(screen.getAllByRole('row')[1]!).getByText('Eliminada')).toBeInTheDocument();
  });

  test('empty state and error state with retry', async () => {
    stubFetch(page([]));
    const view = renderWithProviders(<UsersList />);
    expect(await screen.findByText('No hay conductores con estos filtros.')).toBeInTheDocument();
    view.unmount();

    stubFetch(jsonResponse(422, errorBody('validation.failed')), page([adminUsersFixture[0]]));
    renderWithProviders(<UsersList />);
    expect(await screen.findByText('No se pudieron cargar los conductores.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText(adminUsersFixture[0]!.email!)).toBeInTheDocument();
  });
});

describe('UserDetail', () => {
  test('shows the profile, the no-show block, vehicles and reservations linking to their detail', async () => {
    stubFetch(jsonResponse(200, successBody(detail({ reservation_blocked_until: '2026-12-05T16:00:00Z' }))));
    renderWithProviders(<UserDetail id={adminUserDetailFixture.id} />);

    expect(await screen.findByText('+18095551234')).toBeInTheDocument();
    expect(screen.getByText(/Sin poder reservar hasta/)).toBeInTheDocument();
    expect(screen.getByText('Corolla')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: adminReservationFixture.id.slice(0, 8) });
    expect(link).toHaveAttribute('href', `/es-DO/admin/reservations/${adminReservationFixture.id}`);
  });

  test('a failed load shows the error with retry', async () => {
    stubFetch(jsonResponse(404, errorBody('user.not_found')));
    renderWithProviders(<UserDetail id="nope" />);
    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });
});

describe('SuspendAction', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Suspender' }));
  const submit = () => {
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: '  Fraude confirmado ' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Suspender' }));
  };

  test('suspend consequence names the refund amount for a confirmed reservation', () => {
    renderWithProviders(<SuspendAction user={detail()} />);
    open();
    expect(within(screen.getByRole('dialog')).getByText(/se reembolsarán RD\$150\.00/)).toBeInTheDocument();
  });

  test('suspend consequence for a pending reservation and for none', () => {
    const view = renderWithProviders(
      <SuspendAction user={detail({ reservations: [pendingReservation], active_reservation_id: pendingReservation.id })} />,
    );
    open();
    expect(within(screen.getByRole('dialog')).getByText(/sin cobro/)).toBeInTheDocument();
    view.unmount();
    renderWithProviders(<SuspendAction user={detail({ reservations: [], active_reservation_id: null })} />);
    open();
    expect(within(screen.getByRole('dialog')).getByText('Se cerrarán todas sus sesiones.')).toBeInTheDocument();
  });

  test('suspend sends the reason and invalidates user, users, reservations and dashboard', async () => {
    const result = { user: detail({ status: 'suspended', active_reservation_id: null }), cancelled_reservation_id: null, refund_id: null };
    const fetchMock = stubFetch(jsonResponse(200, successBody(result)));
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    renderWithProviders(<SuspendAction user={detail()} />);
    open();
    submit();

    await waitFor(() => expect(invalidate).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/admin/v1/users/${adminUserDetailFixture.id}/suspend`);
    expect(sentBody(fetchMock)).toEqual({ reason: 'Fraude confirmado' });
    const keys = invalidate.mock.calls.map(([filter]) => filter?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([adminKeys.user(adminUserDetailFixture.id), adminKeys.usersAll, adminKeys.reservationsAll, adminKeys.dashboard]),
    );
  });

  test('suspend 409 payment.in_progress shows the retry hint', async () => {
    stubFetch(jsonResponse(409, errorBody('payment.in_progress')));
    renderWithProviders(<SuspendAction user={detail()} />);
    open();
    submit();
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText('Hay un pago en proceso; espera a que termine.')).toBeInTheDocument();
    expect(within(dialog).getByText('Prueba de nuevo cuando termine el cobro.')).toBeInTheDocument();
  });

  test('reactivate appears only for suspended and posts the reason', async () => {
    const fetchMock = stubFetch(jsonResponse(200, successBody(detail({ status: 'active' }))));
    renderWithProviders(<SuspendAction user={detail({ status: 'suspended' })} />);
    expect(screen.queryByRole('button', { name: 'Suspender' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reactivar' }));
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Revisado' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reactivar' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/admin/v1/users/${adminUserDetailFixture.id}/reactivate`);
  });

  test('admins and other states have no actions', () => {
    const cases: Array<Partial<AdminUserDetail>> = [
      { role: 'admin' },
      { role: 'admin', status: 'suspended' },
      { status: 'deleted' },
      { status: 'pending_verification' },
    ];
    for (const patch of cases) {
      const view = renderWithProviders(<SuspendAction user={detail(patch)} />);
      expect(screen.queryByRole('button'), JSON.stringify(patch)).not.toBeInTheDocument();
      view.unmount();
    }
  });
});
