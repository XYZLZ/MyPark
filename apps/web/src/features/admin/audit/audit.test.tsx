import { auditPageFixture, errorBody } from '@mypark/contracts/fixtures';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { router, usePathname } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { AuditList } from './AuditList';

let search = '';
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(search),
}));

const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, {
    data: items,
    meta: { request_id: 'req-1', page: { limit: 50, next_cursor: nextCursor } },
  });
const urlOf = (call: unknown[]) => new URL(String(call[0]), 'http://x');

beforeEach(() => {
  search = '';
  window.localStorage.clear();
  usePathname.mockReturnValue('/admin/settings/audit');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AuditList', () => {
  test('the audit page lists the fixture: admin email, Conductor with a user link, Sistema', async () => {
    const fetchMock = stubFetch(page(auditPageFixture));
    renderWithProviders(<AuditList />);

    expect(await screen.findByText('admin@mypark.example')).toBeInTheDocument();
    expect(urlOf(fetchMock.mock.calls[0]!).pathname).toBe('/api/admin/v1/audit');
    const rows = screen.getAllByRole('row');
    const driver = rows.find((row) => within(row).queryByText('auth.login'))!;
    const link = within(driver).getByRole('link', { name: /Conductor/ });
    expect(link).toHaveAttribute('href', `/es-DO/admin/users/${auditPageFixture[1]!.actor.id}`);
    const system = rows.find((row) => within(row).queryByText('reservation.expired_no_show'))!;
    expect(within(system).getByText('Sistema')).toBeInTheDocument();
    expect(screen.getByText('reservation.cancelled_by_admin').className).toMatch(/font-mono/);
    expect(screen.getByText('Driver called: the car broke down.')).toBeInTheDocument();
  });

  test('an anonymous actor has its own label and an admin without email falls back to the id', async () => {
    const [first] = auditPageFixture;
    const anonymous = {
      ...first!,
      id: 'anon',
      action: 'auth.login_failed',
      actor: { kind: 'anonymous', id: null, email: null },
    };
    const noEmail = {
      ...first!,
      id: 'noemail',
      action: 'admin.odd',
      actor: { kind: 'admin', id: first!.actor.id, email: null },
    };
    stubFetch(page([anonymous, noEmail]));
    renderWithProviders(<AuditList />);
    expect(await screen.findByText('Anónimo')).toBeInTheDocument();
    expect(screen.getByText(first!.actor.id!)).toBeInTheDocument();
  });

  test('filters write the URL and request action=reservation.&entity_type=reservation', async () => {
    const fetchMock = stubFetch(page(auditPageFixture));
    renderWithProviders(<AuditList />);
    await screen.findByText('admin@mypark.example');

    fireEvent.change(screen.getByLabelText('Acción'), {
      target: { value: 'reservation.' },
    });
    fireEvent.change(screen.getByLabelText('Tipo de entidad'), {
      target: { value: 'reservation' },
    });

    await waitFor(() => {
      const url = urlOf(fetchMock.mock.calls.at(-1)!);
      expect(url.searchParams.get('action')).toBe('reservation.');
      expect(url.searchParams.get('entity_type')).toBe('reservation');
    });
    expect(router.replace).toHaveBeenCalledWith(expect.stringContaining('action=reservation.'));
  });

  test('values in the URL seed the request; values the API would refuse are dropped', async () => {
    search = 'action=reservation.&entity_type=Bad%20Type&actor=not-an-email';
    const fetchMock = stubFetch(page([]));
    renderWithProviders(<AuditList />);
    await screen.findByText('No hay registros con estos filtros');
    const url = urlOf(fetchMock.mock.calls[0]!);
    expect(url.searchParams.get('action')).toBe('reservation.');
    expect(url.searchParams.has('entity_type')).toBe(false);
    expect(url.searchParams.has('actor')).toBe(false);
  });

  test('from after to shows an inline error without a request', async () => {
    const fetchMock = stubFetch(page(auditPageFixture));
    renderWithProviders(<AuditList />);
    await screen.findByText('admin@mypark.example');

    fireEvent.change(screen.getByLabelText('Desde'), {
      target: { value: '2026-11-20' },
    });
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(2));
    router.replace.mockClear();
    fireEvent.change(screen.getByLabelText('Hasta'), {
      target: { value: '2026-11-10' },
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('La fecha inicial no puede ser posterior a la final.');
    expect(fetchMock.mock.calls.length).toBe(2);
    expect(router.replace).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Hasta'), {
      target: { value: '2026-11-25' },
    });
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  test('a malformed actor shows an inline error without a request', async () => {
    const fetchMock = stubFetch(page(auditPageFixture));
    renderWithProviders(<AuditList />);
    await screen.findByText('admin@mypark.example');

    const actor = screen.getByLabelText('Actor (correo o id)');
    fireEvent.change(actor, { target: { value: 'half an email' } });
    fireEvent.blur(actor);
    expect(await screen.findByRole('alert')).toHaveTextContent('Escribe un correo completo');
    expect(fetchMock.mock.calls.length).toBe(1);
  });

  test('Ver cambios toggles before and after with aria-expanded', async () => {
    stubFetch(page(auditPageFixture));
    renderWithProviders(<AuditList />);
    await screen.findByText('admin@mypark.example');

    const [toggle] = screen.getAllByRole('button', { name: 'Ver cambios' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const controls = toggle!.getAttribute('aria-controls')!;
    fireEvent.click(toggle!);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveTextContent('Ocultar cambios');
    const region = document.getElementById(controls)!;
    expect(region.textContent).toMatch(/"status": "confirmed"/);
    expect(region.textContent).toMatch(/"refund": "full"/);
    fireEvent.click(toggle!);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(controls)).toBeNull();
  });

  test('entity links go to the reservation, stay, user and alert pages; other types are plain text', async () => {
    const [base] = auditPageFixture;
    const entry = (id: string, entity_type: string, entity_id: string | null) => ({ ...base!, id, entity_type, entity_id });
    stubFetch(
      page([
        entry('a', 'reservation', 'res-1'),
        entry('b', 'stay', 'stay-1'),
        entry('c', 'user', 'user-1'),
        entry('d', 'reconciliation_alert', 'alert-1'),
        entry('e', 'device', 'dev-1'),
      ]),
    );
    renderWithProviders(<AuditList />);
    await screen.findByRole('link', { name: 'res-1' });
    expect(screen.getByRole('link', { name: 'res-1' })).toHaveAttribute('href', '/es-DO/admin/reservations/res-1');
    expect(screen.getByRole('link', { name: 'stay-1' })).toHaveAttribute('href', '/es-DO/admin/stays/stay-1');
    expect(screen.getByRole('link', { name: 'user-1' })).toHaveAttribute('href', '/es-DO/admin/users/user-1');
    expect(screen.getByRole('link', { name: 'alert-1' })).toHaveAttribute('href', '/es-DO/admin/alerts/alert-1');
    expect(screen.getByText('dev-1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'dev-1' })).not.toBeInTheDocument();
  });

  test('rows stack as cards below 640 px; the table shows at 1280 px', async () => {
    stubFetch(page(auditPageFixture));
    renderWithProviders(<AuditList />);
    await screen.findByText('admin@mypark.example');
    const table = screen.getByRole('table');
    expect(table.className).toMatch(/\bblock\b/);
    expect(table.className).toMatch(/sm:table\b/);
    const row = screen.getAllByRole('row')[1]!;
    expect(row.className).toMatch(/\bblock\b/);
    expect(row.className).toMatch(/sm:table-row\b/);
    expect(table.querySelector('thead')!.className).toMatch(/sr-only/);
    expect(table.querySelector('thead')!.className).toMatch(/sm:table-header-group/);
  });

  test('long text wraps instead of overflowing', async () => {
    stubFetch(page(auditPageFixture));
    renderWithProviders(<AuditList />);
    const email = await screen.findByText('admin@mypark.example');
    expect(email.className).toMatch(/break-words|overflow-wrap:anywhere/);
    expect(screen.getByText('Driver called: the car broke down.').className).toMatch(/break-words|overflow-wrap:anywhere/);
  });

  test('empty, error with retry, and Cargar más', async () => {
    stubFetch(page([]));
    const first = renderWithProviders(<AuditList />);
    expect(await screen.findByText('No hay registros con estos filtros')).toBeInTheDocument();
    first.unmount();

    stubFetch(jsonResponse(422, errorBody('validation.failed')));
    const second = renderWithProviders(<AuditList />);
    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    second.unmount();

    const fetchMock = stubFetch(page(auditPageFixture, 'next-1'), page([{ ...auditPageFixture[0]!, id: 'more', action: 'lot.updated' }]));
    renderWithProviders(<AuditList />);
    await screen.findByText('admin@mypark.example');
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    expect(await screen.findByText('lot.updated')).toBeInTheDocument();
    expect(urlOf(fetchMock.mock.calls[1]!).searchParams.get('cursor')).toBe('next-1');
  });
});
