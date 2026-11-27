import type { EmployeeCard } from '@mypark/contracts';
import { adminStayFixture, employeeCardsFixture, errorBody, successBody, validationBody } from '@mypark/contracts/fixtures';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { jsonResponse, sentBody, stubFetch } from '@/testing/fetch';
import { router, usePathname } from '@/testing/navigation';
import { renderWithProviders } from '@/testing/render';
import { adminKeys } from '../keys';
import { CardsPage } from './CardsPage';

let search = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));

const UID = '04:A3:2B:11:9C';
const page = (items: unknown[], nextCursor: string | null = null) =>
  jsonResponse(200, { data: items, meta: { request_id: 'req-1', page: { limit: 50, next_cursor: nextCursor } } });
const [inside, outside, revoked] = employeeCardsFixture as EmployeeCard[];

let client: QueryClient | undefined;
function Probe() {
  const current = useQueryClient();
  useEffect(() => {
    client = current;
  }, [current]);
  return null;
}
const renderPage = () =>
  renderWithProviders(
    <>
      <Probe />
      <CardsPage />
    </>,
  );

beforeEach(() => {
  search = '';
  client = undefined;
  router.replace.mockClear();
  router.push.mockClear();
  usePathname.mockReturnValue('/admin/cards');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('cards list', () => {
  test('shows holder, code, status; "Dentro del parqueo" only for an open stay; revoked has no Revocar', async () => {
    stubFetch(page([inside, outside, revoked]));
    renderPage();
    expect(await screen.findByText('Juan Pérez')).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(within(rows[1]!).getByText('Dentro del parqueo')).toBeInTheDocument();
    expect(within(rows[2]!).queryByText('Dentro del parqueo')).not.toBeInTheDocument();
    expect(within(rows[1]!).getByText('Activa')).toBeInTheDocument();
    expect(within(rows[3]!).getByText('Revocada')).toBeInTheDocument();
    expect(within(rows[3]!).queryByRole('button', { name: /Revocar/ })).not.toBeInTheDocument();
  });

  test('filters go to the URL and the request; Siguiente shows the next page and Anterior goes back', async () => {
    search = 'q=ju&status=active';
    const fetchMock = stubFetch(page([inside], 'n1'), page([outside]));
    renderPage();
    expect(await screen.findByText('Juan Pérez')).toBeInTheDocument();
    const first = new URL(String(fetchMock.mock.calls[0]![0]), 'http://x');
    expect(first.pathname).toBe('/api/admin/v1/employee-cards');
    expect(first.searchParams.get('q')).toBe('ju');
    expect(first.searchParams.get('status')).toBe('active');
    expect(first.searchParams.get('limit')).toBe('25');
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('Carmen Díaz')).toBeInTheDocument();
    expect(screen.queryByText('Juan Pérez')).not.toBeInTheDocument();
    expect(new URL(String(fetchMock.mock.calls[1]![0]), 'http://x').searchParams.get('cursor')).toBe('n1');
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    expect(await screen.findByText('Juan Pérez')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'revoked' } });
    expect(router.replace).toHaveBeenLastCalledWith('/admin/cards?q=ju&status=revoked');
  });

  test('a search that looks like a card UID is never sent, put in the URL or in a query key', async () => {
    search = `q=${encodeURIComponent(UID)}`;
    const fetchMock = stubFetch(page([inside]));
    renderPage();
    expect(await screen.findByText('Juan Pérez')).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]![0])).not.toContain('q=');

    const input = screen.getByLabelText('Titular o código');
    fireEvent.change(input, { target: { value: '04A32B119C' } });
    fireEvent.blur(input);
    expect(await screen.findByText(/parece un UID de tarjeta/)).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const keys = JSON.stringify(client!.getQueryCache().getAll().map((q) => q.queryKey));
    expect(keys).not.toContain('04A32B119C');
    expect(keys).not.toContain('04:A3');
  });

  test('empty and error states', async () => {
    stubFetch(page([]));
    const view = renderPage();
    expect(await screen.findByText('No hay tarjetas con estos filtros.')).toBeInTheDocument();
    view.unmount();
    stubFetch(jsonResponse(422, errorBody('validation.failed')), page([inside]));
    renderPage();
    expect(await screen.findByText('No se pudieron cargar las tarjetas.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Juan Pérez')).toBeInTheDocument();
  });
});

describe('RegisterCardForm', () => {
  const fill = (uid = UID) => {
    fireEvent.change(screen.getByLabelText('UID de la tarjeta'), { target: { value: uid } });
    fireEvent.change(screen.getByLabelText('Titular'), { target: { value: 'Ana Gómez' } });
    fireEvent.change(screen.getByLabelText('Código de empleado'), { target: { value: 'E-200' } });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar tarjeta' }));
  };
  const confirm = async () => {
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Nueva contratación' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Registrar' }));
  };

  test('the UID field is not autofilled or spell-checked', () => {
    stubFetch(page([]));
    renderPage();
    const uid = screen.getByLabelText('UID de la tarjeta');
    expect(uid).toHaveAttribute('autocomplete', 'off');
    expect(uid).toHaveAttribute('type', 'text');
    expect(uid).toHaveAttribute('spellcheck', 'false');
  });

  test('register card: 409 card.uid_taken on the UID field', async () => {
    stubFetch(page([]), jsonResponse(409, errorBody('card.uid_taken')));
    renderPage();
    fill();
    await confirm();
    expect(await screen.findByText('Esa tarjeta ya está registrada.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('UID de la tarjeta')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('UID de la tarjeta')).toHaveValue(UID);
  });

  test('register card: success sends reason and fields, clears the UID input and refreshes the list', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const fetchMock = stubFetch(page([]), jsonResponse(201, successBody(outside)), page([outside]));
    renderPage();
    fill();
    await confirm();
    expect(await screen.findByText('Tarjeta registrada')).toBeInTheDocument();
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/admin/v1/employee-cards');
    expect(sentBody(fetchMock, 1)).toEqual({ card_uid: UID, holder_name: 'Ana Gómez', employee_code: 'E-200', reason: 'Nueva contratación' });
    expect(screen.getByLabelText('UID de la tarjeta')).toHaveValue('');
    expect(screen.queryByDisplayValue(UID)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(invalidate.mock.calls.map(([filter]) => filter?.queryKey)).toContainEqual(adminKeys.cardsAll);
  });

  test('the card UID never appears in the query cache, the mutation cache or the location', async () => {
    const fetchMock = stubFetch(page([]), jsonResponse(201, successBody(outside)), page([outside]));
    renderPage();
    fill();
    await confirm();
    await screen.findByText('Tarjeta registrada');
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3));
    const dump = JSON.stringify([
      client!.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data]),
      client!.getMutationCache().getAll().map((m) => [m.options.mutationKey, m.state.variables, m.state.data]),
      window.location.href,
      router.replace.mock.calls,
      router.push.mock.calls,
      fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === 'GET').map(([url]) => url),
    ]).toLowerCase();
    for (const needle of [UID, '04a32b119c']) expect(dump).not.toContain(needle.toLowerCase());
  });

  test('client validation: a short UID is refused before any request', async () => {
    const fetchMock = stubFetch(page([]));
    renderPage();
    fill('04A3');
    expect(await screen.findByText('Debe tener al menos 8 caracteres.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('a server pattern failure lands on the UID field', async () => {
    stubFetch(page([]), jsonResponse(422, validationBody([{ field: 'card_uid', rule: 'pattern' }])));
    renderPage();
    fill('ZZZZZZZZZZ');
    await confirm();
    expect(await screen.findByText('El formato no es válido.')).toBeInTheDocument();
    expect(screen.getByLabelText('UID de la tarjeta')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('revoke', () => {
  const open = (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: `Acciones para ${name}` }));
    fireEvent.click(screen.getByRole('button', { name: `Revocar tarjeta de ${name}` }));
  };

  test('revoke shows the inside-the-lot consequence for a card with an open stay', async () => {
    stubFetch(page([inside, outside]));
    renderPage();
    await screen.findByText('Juan Pérez');
    open('Juan Pérez');
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Si está dentro, podrá salir/)).toBeInTheDocument();
    expect(within(dialog).getByText(/estadía abierta/)).toBeInTheDocument();
  });

  test('revoke without an open stay says the card stops opening the gate', async () => {
    stubFetch(page([inside, outside]));
    renderPage();
    await screen.findByText('Carmen Díaz');
    open('Carmen Díaz');
    const text = within(screen.getByRole('dialog')).getByText(/dejará de abrir/).textContent;
    expect(text).not.toMatch(/estadía abierta/);
  });

  test('revoke posts the reason and refreshes every cards list', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const fetchMock = stubFetch(page([inside]), jsonResponse(200, successBody({ ...inside, status: 'revoked' })), page([]));
    renderPage();
    await screen.findByText('Juan Pérez');
    open('Juan Pérez');
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Tarjeta perdida' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revocar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fetchMock.mock.calls[1]![0]).toBe(`/api/admin/v1/employee-cards/${inside!.id}/revoke`);
    expect(sentBody(fetchMock, 1)).toEqual({ reason: 'Tarjeta perdida' });
    expect(invalidate.mock.calls.map(([filter]) => filter?.queryKey)).toContainEqual(adminKeys.cardsAll);
  });
});

describe('CardStays', () => {
  test('an expandable row loads the card stays and links each to its detail', async () => {
    const fetchMock = stubFetch(
      page([inside]),
      page([{ ...adminStayFixture, credential_kind: 'employee_card', employee_card_id: inside!.id }], 'c1'),
      page([]),
    );
    renderPage();
    await screen.findByText('Juan Pérez');
    const toggle = screen.getByRole('button', { name: 'Ver estadías de Juan Pérez' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const link = await screen.findByRole('link', { name: adminStayFixture.id.slice(0, 8) });
    expect(link).toHaveAttribute('href', `/es-DO/admin/stays/${adminStayFixture.id}`);
    expect(String(fetchMock.mock.calls[1]![0])).toBe(`/api/admin/v1/employee-cards/${inside!.id}/stays?limit=25`);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Paginación: Estadías de la tarjeta' })).getByRole('button', { name: 'Siguiente' }));
    await waitFor(() => expect(String(fetchMock.mock.calls[2]![0])).toBe(`/api/admin/v1/employee-cards/${inside!.id}/stays?cursor=c1&limit=25`));
    fireEvent.click(toggle);
    expect(screen.queryByRole('link', { name: adminStayFixture.id.slice(0, 8) })).not.toBeInTheDocument();
  });

  test('Estadías expands a nested table with its own paging', async () => {
    const stay = (id: string) => ({ ...adminStayFixture, id, credential_kind: 'employee_card', employee_card_id: inside!.id });
    const fetchMock = stubFetch(page([inside]), page([stay('aaaaaaaa-0000-7000-8000-000000000001')], 'c1'), page([stay('bbbbbbbb-0000-7000-8000-000000000002')]));
    renderPage();
    await screen.findByText('Juan Pérez');
    const toggle = screen.getByRole('button', { name: 'Ver estadías de Juan Pérez' });
    fireEvent.click(toggle);
    const detail = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(detail).not.toBeNull();
    const nested = within(detail);
    expect(await nested.findByRole('link', { name: 'aaaaaaaa' })).toBeInTheDocument();
    expect(nested.getByRole('region', { name: 'Estadías de la tarjeta' })).toBeInTheDocument();

    fireEvent.click(nested.getByRole('button', { name: 'Siguiente' }));
    expect(await nested.findByRole('link', { name: 'bbbbbbbb' })).toBeInTheDocument();
    expect(nested.queryByRole('link', { name: 'aaaaaaaa' })).not.toBeInTheDocument();
    fireEvent.click(nested.getByRole('button', { name: 'Anterior' }));
    expect(await nested.findByRole('link', { name: 'aaaaaaaa' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('two cards can be expanded together', async () => {
    stubFetch(page([inside, outside]), page([]), page([]));
    renderPage();
    await screen.findByText('Carmen Díaz');
    fireEvent.click(screen.getByRole('button', { name: 'Ver estadías de Juan Pérez' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ver estadías de Carmen Díaz' }));
    expect(screen.getByRole('button', { name: 'Ocultar estadías de Juan Pérez' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Ocultar estadías de Carmen Díaz' })).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(screen.getAllByText('Esta tarjeta no tiene estadías.')).toHaveLength(2));
    const ids = screen.getAllByLabelText('Filas por página').map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('the toggle name contains its visible text in both states', async () => {
    stubFetch(page([outside]), page([]));
    renderPage();
    await screen.findByText('Carmen Díaz');
    const toggle = screen.getByRole('button', { name: 'Ver estadías de Carmen Díaz' });
    expect(toggle).toHaveTextContent('Ver estadías');
    expect(toggle.getAttribute('aria-label')).toContain('Ver estadías');
    fireEvent.click(toggle);
    expect(toggle).toHaveTextContent('Ocultar estadías');
    expect(toggle.getAttribute('aria-label')).toContain('Ocultar estadías');
    expect(toggle.getAttribute('aria-label')).toContain('Carmen Díaz');
  });

  test('a card does not reopen expanded after paging back', async () => {
    stubFetch(page([inside], 'n1'), page([]), page([outside]), page([inside]));
    renderPage();
    await screen.findByText('Juan Pérez');
    fireEvent.click(screen.getByRole('button', { name: 'Ver estadías de Juan Pérez' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Siguiente' }).at(-1)!);
    await screen.findByText('Carmen Díaz');
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    expect(await screen.findByRole('button', { name: 'Ver estadías de Juan Pérez' })).toHaveAttribute('aria-expanded', 'false');
  });

  test('an empty stays list says so', async () => {
    stubFetch(page([outside]), page([]));
    renderPage();
    await screen.findByText('Carmen Díaz');
    fireEvent.click(screen.getByRole('button', { name: 'Ver estadías de Carmen Díaz' }));
    expect(await screen.findByText('Esta tarjeta no tiene estadías.')).toBeInTheDocument();
  });
});

describe('AdminStatusPill card', () => {
  test('icon plus text for active and revoked', () => {
    renderWithProviders(
      <>
        <AdminStatusPill kind="card" status="active" />
        <AdminStatusPill kind="card" status="revoked" />
      </>,
    );
    for (const label of ['Activa', 'Revocada']) expect(screen.getByText(label).querySelector('svg')).not.toBeNull();
  });
});
