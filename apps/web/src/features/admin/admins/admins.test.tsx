import { errorBody, successBody } from '@mypark/contracts/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import type { AdminUser } from '@/features/admin/api';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { renderWithProviders } from '@/testing/render';
import { adminKeys } from '../keys';
import { AdminsPage } from './AdminsPage';

const admin = (patch: Partial<AdminUser> = {}): AdminUser => ({
  id: '0191a2b3-3333-7000-8000-000000000001',
  email: 'marta.ruiz@example.com',
  first_name: 'Marta',
  last_name: 'Ruiz',
  status: 'active',
  locale: 'es-DO',
  created_at: '2026-10-01T12:00:00Z',
  ...patch,
});

const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 50, next_cursor: nextCursor } } });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AdminsPage list', () => {
  test('shows name, email and the invite state pill; Siguiente shows the next page and Anterior goes back', async () => {
    const fetchMock = stubFetch(
      page(
        [admin(), admin({ id: 'b', email: 'nuevo@example.com', first_name: 'Nuevo', last_name: 'Admin', status: 'pending_verification' })],
        'next-1',
      ),
      page([admin({ id: 'c', email: 'tercero@example.com', first_name: 'Tercero' })]),
    );
    renderWithProviders(<AdminsPage />);

    expect(await screen.findByText('marta.ruiz@example.com')).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(within(rows[1]!).getByText('Activo')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Invitación pendiente')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('tercero@example.com')).toBeInTheDocument();
    expect(screen.queryByText('marta.ruiz@example.com')).not.toBeInTheDocument();
    const second = new URL(String(fetchMock.mock.calls[1]![0]), 'http://x');
    expect(second.searchParams.get('cursor')).toBe('next-1');
    expect(second.searchParams.get('limit')).toBe('25');

    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    expect(await screen.findByText('marta.ruiz@example.com')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('empty state and error state with retry', async () => {
    stubFetch(page([]));
    const view = renderWithProviders(<AdminsPage />);
    expect(await screen.findByText('Todavía no hay administradores.')).toBeInTheDocument();
    view.unmount();

    stubFetch(jsonResponse(422, errorBody('validation.failed')), page([admin()]));
    renderWithProviders(<AdminsPage />);
    expect(await screen.findByText('No se pudieron cargar los administradores.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('marta.ruiz@example.com')).toBeInTheDocument();
  });
});

describe('InviteAdminForm', () => {
  const fill = (email = 'nuevo@example.com') => {
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: email } });
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Nuevo' } });
    fireEvent.change(screen.getByLabelText('Apellido'), { target: { value: 'Admin' } });
  };
  const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Enviar invitación' }));

  test('invite: 201 and 200 show different toasts and refresh the list; no reason is asked', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const fetchMock = stubFetch(
      page([]),
      jsonResponse(201, successBody(admin({ status: 'pending_verification' }))),
      jsonResponse(200, successBody(admin({ status: 'pending_verification' }))),
    );
    renderWithProviders(<AdminsPage />);
    await screen.findByText('Todavía no hay administradores.');

    fill();
    fireEvent.change(screen.getByLabelText('Idioma'), { target: { value: 'en' } });
    submit();
    expect(await screen.findByText('Invitación enviada')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/admin/v1/admins');
    expect(sentBody(fetchMock, 1)).toEqual({ email: 'nuevo@example.com', first_name: 'Nuevo', last_name: 'Admin', locale: 'en' });
    expect(invalidate.mock.calls.map(([filter]) => filter?.queryKey)).toContainEqual(adminKeys.admins);
    await waitFor(() => expect(screen.getByLabelText('Correo')).toHaveValue(''));

    fill();
    submit();
    expect(await screen.findByText('Invitación reenviada')).toBeInTheDocument();
    expect(screen.queryByText('Invitación enviada')).not.toBeInTheDocument();
  });

  test('user.email_taken shows on the email field', async () => {
    stubFetch(page([]), jsonResponse(409, errorBody('user.email_taken')));
    renderWithProviders(<AdminsPage />);
    await screen.findByText('Todavía no hay administradores.');
    fill('marta.ruiz@example.com');
    submit();
    expect(await screen.findByText('Ese correo ya tiene una cuenta.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Correo')).toHaveAttribute('aria-invalid', 'true'));
  });

  test('client validation shows field errors and sends nothing', async () => {
    const fetchMock = stubFetch(page([]));
    renderWithProviders(<AdminsPage />);
    await screen.findByText('Todavía no hay administradores.');
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'no-es-correo' } });
    submit();
    expect(await screen.findByText('Escribe un correo electrónico válido.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('AdminStatusPill invite', () => {
  test('icon plus text for pending, active and suspended', () => {
    renderWithProviders(
      <>
        <AdminStatusPill kind="invite" status="pending_verification" />
        <AdminStatusPill kind="invite" status="active" />
        <AdminStatusPill kind="invite" status="suspended" />
      </>,
    );
    for (const label of ['Invitación pendiente', 'Activo', 'Suspendido']) {
      expect(screen.getByText(label).querySelector('svg')).not.toBeNull();
    }
  });
});
