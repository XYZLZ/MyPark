import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { usePagedList, type PagedList } from '@/features/admin/paging/usePagedList';
import { clearStoredMemory } from '@/lib/storage/local';
import { jsonResponse, stubFetch } from '@/testing/fetch';
import { mockViewport } from '@/testing/media';
import { renderWithProviders } from '@/testing/render';
import { DataTable } from './DataTable';
import { detailId, type Column, type DataTableProps, type RowAction } from './types';

type Row = { id: string; code: string; plate: string; note: string };

const rows: Row[] = [
  { id: 'a', code: 'E010', plate: 'A-1', note: 'Near the lift' },
  { id: 'b', code: 'E011', plate: 'B-2', note: 'Covered' },
];

const columns: Column<Row>[] = [
  { id: 'code', header: 'Code', cell: (r) => r.code, rowHeader: true, priority: 1 },
  { id: 'plate', header: 'Plate', cell: (r) => r.plate },
  { id: 'note', header: 'Note', cell: (r) => r.note, priority: 3 },
];

function fakeList(overrides: Partial<PagedList<Row>> = {}): PagedList<Row> {
  return {
    listId: 'things',
    rows,
    status: 'success',
    pageIndex: 0,
    pageSize: 25,
    setPageSize: vi.fn(),
    firstRow: 1,
    lastRow: 2,
    hasPrevious: false,
    hasNext: false,
    previous: vi.fn(),
    next: vi.fn(async () => {}),
    isFetching: false,
    isPlaceholder: false,
    isPaging: false,
    nextError: false,
    retry: vi.fn(),
    ...overrides,
  };
}

type Extra = Partial<Omit<DataTableProps<Row>, 'actions' | 'actionsName'>> & {
  actions?: (row: Row) => readonly RowAction[];
  actionsName?: (row: Row) => string;
};
function table(list: PagedList<Row>, extra: Extra = {}) {
  const props = {
    caption: 'Spaces',
    columns,
    rowKey: (r: Row) => r.id,
    list,
    empty: <p>Nothing here</p>,
    ...extra,
  } as DataTableProps<Row>;
  return <DataTable<Row> {...props} />;
}

beforeEach(() => {
  window.localStorage.clear();
  clearStoredMemory();
});
afterEach(() => vi.restoreAllMocks());

describe('DataTable', () => {
  test('renders a captioned table with column headers scoped col and one row header per row', () => {
    renderWithProviders(table(fakeList()));
    expect(screen.getByRole('table', { name: 'Spaces' })).toBeInTheDocument();
    const headers = screen.getAllByRole('columnheader');
    expect(headers.map((h) => [h.textContent, h.getAttribute('scope')])).toEqual([
      ['Code', 'col'],
      ['Plate', 'col'],
      ['Note', 'col'],
    ]);
    const rowHeaders = screen.getAllByRole('rowheader');
    expect(rowHeaders.map((h) => h.textContent)).toEqual(['E010', 'E011']);
    expect(rowHeaders[0]).toHaveAttribute('scope', 'row');
    expect(screen.getByText('Spaces', { selector: 'caption' })).toHaveClass('sr-only');
  });

  test('the scroll region is focusable and labelled by the caption; the page itself never scrolls', () => {
    renderWithProviders(table(fakeList()));
    const region = screen.getByRole('region', { name: 'Spaces' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toHaveClass('overflow-x-auto');
    expect(within(region).getByRole('table')).toHaveClass('min-w-170');
  });

  test('below md each row is a card whose labels are visible and not aria-hidden', () => {
    mockViewport(360);
    renderWithProviders(table(fakeList()));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const cards = within(screen.getByRole('list', { name: 'Spaces' })).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    const label = within(cards[0]!).getByText('Plate');
    expect(label.tagName).toBe('DT');
    expect(label.closest('[aria-hidden="true"]')).toBeNull();
    expect(within(cards[0]!).getByText('A-1').tagName).toBe('DD');
  });

  test('priority 3 columns are table only; priority 1 is the card title', () => {
    mockViewport(360);
    const { unmount } = renderWithProviders(table(fakeList()));
    const card = screen.getAllByRole('listitem')[0]!;
    expect(within(card).queryByText('Note')).not.toBeInTheDocument();
    expect(within(card).queryByText('Near the lift')).not.toBeInTheDocument();
    expect(within(card).queryByText('Code')).not.toBeInTheDocument();
    expect(within(card).getByText('E010')).toBeInTheDocument();
    unmount();

    mockViewport(1024);
    renderWithProviders(table(fakeList()));
    expect(screen.getByText('Near the lift')).toBeInTheDocument();
  });

  test('Previous is disabled on the first page and Next on the last; the range reads Filas 26–50', () => {
    const { rerender } = renderWithProviders(table(fakeList({ hasNext: true })));
    const nav = screen.getByRole('navigation', { name: 'Paginación: Spaces' });
    expect(within(nav).getByRole('button', { name: 'Anterior' })).toBeDisabled();
    expect(within(nav).getByRole('button', { name: 'Siguiente' })).toBeEnabled();

    rerender(table(fakeList({ pageIndex: 1, firstRow: 26, lastRow: 50, hasPrevious: true, hasNext: false })));
    expect(within(nav).getByRole('button', { name: 'Anterior' })).toBeEnabled();
    expect(within(nav).getByRole('button', { name: 'Siguiente' })).toBeDisabled();
    expect(within(nav).getByText('Filas 26–50')).toBeInTheDocument();
  });

  test('the range is a polite atomic live region', () => {
    renderWithProviders(table(fakeList({ hasNext: true })));
    const nav = screen.getByRole('navigation');
    const live = within(nav).getByText('Filas 1–2');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveAttribute('aria-atomic', 'true');
    expect(nav.querySelectorAll('.sr-only')).toHaveLength(0);
  });

  test('rows per page lists 10, 25, 50, 100 and calls setPageSize', () => {
    const list = fakeList();
    renderWithProviders(table(list));
    const select = screen.getByRole('combobox', { name: 'Filas por página' });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['10', '25', '50', '100']);
    expect(select).toHaveValue('25');
    fireEvent.change(select, { target: { value: '50' } });
    expect(list.setPageSize).toHaveBeenCalledWith(50);
  });

  test('loading, empty, error with retry, and next-page error keeping the rows', async () => {
    const { rerender } = renderWithProviders(table(fakeList({ status: 'pending', rows: [], firstRow: 0, lastRow: 0 }), { loadingLabel: 'Cargando espacios…' }));
    expect(screen.getByRole('status', { name: 'Cargando espacios…' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    rerender(table(fakeList({ status: 'pending', rows: [] })));
    expect(screen.getByRole('status', { name: 'Cargando…' })).toBeInTheDocument();

    rerender(table(fakeList({ rows: [], firstRow: 0, lastRow: 0 })));
    expect(within(screen.getByRole('status')).getByText('Nothing here')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();

    const list = fakeList({ status: 'error', rows: [], firstRow: 0, lastRow: 0 });
    rerender(table(list));
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar esta lista.');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(list.retry).toHaveBeenCalledTimes(1);
    rerender(table(list, { errorText: 'Boom' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');

    const failing = fakeList({ nextError: true, hasNext: true });
    rerender(table(failing));
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar la página siguiente.');
    expect(screen.getAllByRole('rowheader')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(failing.retry).toHaveBeenCalled();
  });

  test('rows are busy only while showing the previous key; a background refetch is not busy', () => {
    const { rerender } = renderWithProviders(table(fakeList()));
    expect(screen.getByRole('region', { name: 'Spaces' })).not.toHaveAttribute('aria-busy');
    // A background refetch of the current page: rows are current, Next stays usable.
    rerender(table(fakeList({ isFetching: true, hasNext: true })));
    expect(screen.getByRole('region', { name: 'Spaces' })).not.toHaveAttribute('aria-busy');
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Siguiente' })).not.toHaveAttribute('aria-busy');
    // Rows of the previous key while the new page loads.
    rerender(table(fakeList({ isFetching: true, isPlaceholder: true })));
    expect(screen.getByRole('region', { name: 'Spaces' })).toHaveAttribute('aria-busy', 'true');
    // A Next fetch spins the button.
    rerender(table(fakeList({ isFetching: true, isPaging: true, hasNext: true })));
    expect(screen.getByRole('button', { name: 'Siguiente' })).toHaveAttribute('aria-busy', 'true');
  });

  test('row actions: Acciones para E010 expands the items, Escape closes and refocuses the trigger', () => {
    const actions = (): RowAction[] => [{ id: 'open', label: 'Open it', onSelect: vi.fn() }];
    renderWithProviders(table(fakeList(), { actions, actionsName: (r) => r.code }));
    const trigger = screen.getByRole('button', { name: 'Acciones para E010' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Open it' })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(trigger.getAttribute('aria-controls')!)).toContainElement(screen.getAllByRole('button', { name: 'Open it' })[0]!);
    const item = screen.getAllByRole('button', { name: 'Open it' })[0]!;
    item.focus();
    fireEvent.keyDown(item, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  test('a row with no actions has no trigger; ariaLabel names the item', () => {
    const actions = (r: Row): RowAction[] =>
      r.id === 'a' ? [{ id: 'rotate', label: 'Rotate', ariaLabel: 'New key for E010', onSelect: vi.fn() }] : [];
    renderWithProviders(table(fakeList(), { actions, actionsName: (r) => r.code }));
    expect(screen.getAllByRole('button', { name: /^Acciones para/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Acciones para E010' }));
    expect(screen.getByRole('button', { name: 'New key for E010' })).toHaveTextContent('Rotate');
  });

  test('choosing an action focuses the trigger before onSelect', async () => {
    let focusedInside: Element | null = null;
    const actions = (): RowAction[] => [
      {
        id: 'x',
        label: 'Do it',
        tone: 'danger',
        onSelect: () => {
          focusedInside = document.activeElement;
        },
      },
    ];
    renderWithProviders(table(fakeList(), { actions, actionsName: (r) => r.code }));
    const trigger = screen.getByRole('button', { name: 'Acciones para E010' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getAllByRole('button', { name: 'Do it' })[0]!);
    expect(focusedInside).toBe(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  test('rowDetail renders a full-width row in the table and a section in the card', () => {
    const rowDetail = (r: Row) => (r.id === 'a' ? <p>Detail for {r.code}</p> : null);
    const { unmount } = renderWithProviders(table(fakeList(), { rowDetail }));
    const detail = screen.getByText('Detail for E010');
    const cell = detail.closest('td')!;
    expect(cell).toHaveAttribute('colspan', '3');
    expect(cell.id).toBe(detailId('things', 'a'));
    expect(screen.getAllByRole('row')).toHaveLength(4);
    unmount();

    mockViewport(360);
    renderWithProviders(table(fakeList(), { rowDetail }));
    const inCard = screen.getByText('Detail for E010');
    expect(inCard.closest('li')).toBe(screen.getAllByRole('listitem')[0]);
    expect(inCard.parentElement!.id).toBe(detailId('things', 'a'));
  });

  test('the toolbar wraps above the page-size select on narrow screens', () => {
    renderWithProviders(table(fakeList(), { toolbar: <button>Filter</button> }));
    const slot = screen.getByRole('button', { name: 'Filter' }).parentElement!;
    expect(slot).toHaveClass('basis-full', 'sm:flex-1', 'sm:basis-0');
    expect(slot.parentElement).toHaveClass('flex-wrap');
  });

  test('the actions panel closes when focus tabs out and aria-controls exists only while open', () => {
    const actions = (): RowAction[] => [{ id: 'open', label: 'Open it', onSelect: vi.fn() }];
    renderWithProviders(
      <>
        {table(fakeList(), { actions, actionsName: (r) => r.code })}
        <button>Elsewhere</button>
      </>,
    );
    const trigger = screen.getByRole('button', { name: 'Acciones para E010' });
    expect(trigger).not.toHaveAttribute('aria-controls');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-controls');
    const item = screen.getAllByRole('button', { name: 'Open it' })[0]!;
    item.focus();
    fireEvent.blur(item, { relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }) });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).not.toHaveAttribute('aria-controls');
  });

  test('with the real hook and a deferred fetch: Next announces the new range once, never the old one', async () => {
    let release: () => void = () => {};
    stubFetch((url) => {
      const params = new URL(url, 'http://x').searchParams;
      const offset = Number(params.get('cursor') ?? 0);
      const limit = Number(params.get('limit'));
      const items = Array.from({ length: Math.min(limit, 60 - offset) }, (_, i) => ({ id: `r${offset + i}`, code: `E${offset + i}`, plate: 'P', note: 'n' }));
      const body = jsonResponse(200, { items, page: { next_cursor: offset + limit < 60 ? String(offset + limit) : null } });
      return offset === 0 ? body : new Promise<Response>((resolve) => (release = () => resolve(body)));
    });
    function Harness() {
      const list = usePagedList<Row>({
        listId: 'things',
        baseKey: ['things'],
        fetchPage: async ({ cursor, limit, signal }) => {
          const q = new URLSearchParams({ ...(cursor === null ? {} : { cursor }), limit: String(limit) });
          return (await (await fetch(`/things?${q.toString()}`, { signal })).json()) as { items: Row[]; page: { next_cursor: string | null } };
        },
      });
      return table(list);
    }
    renderWithProviders(<Harness />);
    const live = (await screen.findByText('Filas 1–25')) as HTMLElement;
    const seen: string[] = [];
    new MutationObserver(() => seen.push(live.textContent ?? '')).observe(live, { childList: true, characterData: true, subtree: true });

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Siguiente' })).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByRole('region', { name: 'Spaces' })).not.toHaveAttribute('aria-busy');
    expect(seen).toEqual([]);
    release();
    await waitFor(() => expect(live).toHaveTextContent('Filas 26–50'));
    expect(seen).toEqual(['Filas 26–50']);
  });

  test('with the real hook: Next then a filter change returns to Filas 1–25', async () => {
    stubFetch((url) => {
      const params = new URL(url, 'http://x').searchParams;
      const offset = Number(params.get('cursor') ?? 0);
      const limit = Number(params.get('limit'));
      const items = Array.from({ length: Math.min(limit, 60 - offset) }, (_, i) => {
        const n = offset + i;
        return { id: `r${n}`, code: `E${n}`, plate: 'P', note: 'n' };
      });
      return jsonResponse(200, { items, page: { next_cursor: offset + limit < 60 ? String(offset + limit) : null } });
    });
    function Harness() {
      const [status, setStatus] = useState('all');
      const list = usePagedList<Row>({
        listId: 'things',
        baseKey: ['things', { status }],
        fetchPage: async ({ cursor, limit, signal }) => {
          const q = new URLSearchParams({ status, ...(cursor === null ? {} : { cursor }), limit: String(limit) });
          return (await (await fetch(`/things?${q.toString()}`, { signal })).json()) as { items: Row[]; page: { next_cursor: string | null } };
        },
      });
      return table(list, { toolbar: <button onClick={() => setStatus('free')}>Filter</button> });
    }
    renderWithProviders(<Harness />);
    expect(await screen.findByText('Filas 1–25')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('Filas 26–50')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    expect(await screen.findByText('Filas 1–25')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled());
  });

  test('with the real hook: a filter change after an empty result shows loading, not the empty copy, until the new rows arrive', async () => {
    let release: () => void = () => {};
    stubFetch((url) => {
      const params = new URL(url, 'http://x').searchParams;
      if (params.get('status') === 'none') return jsonResponse(200, { items: [], page: { next_cursor: null } });
      return new Promise<Response>((resolve) => (release = () => resolve(jsonResponse(200, { items: rows, page: { next_cursor: null } }))));
    });
    function Harness() {
      const [status, setStatus] = useState('none');
      const list = usePagedList<Row>({
        listId: 'things',
        baseKey: ['things', { status }],
        fetchPage: async ({ limit, signal }) => {
          const q = new URLSearchParams({ status, limit: String(limit) });
          return (await (await fetch(`/things?${q.toString()}`, { signal })).json()) as { items: Row[]; page: { next_cursor: string | null } };
        },
      });
      return table(list, { toolbar: <button onClick={() => setStatus('free')}>Filter</button> });
    }
    renderWithProviders(<Harness />);
    expect(await screen.findByText('Nothing here')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    await waitFor(() => expect(screen.queryByText('Nothing here')).not.toBeInTheDocument());
    expect(screen.getByRole('status', { name: 'Cargando…' })).toBeInTheDocument();
    release();
    expect(await screen.findByText('E010')).toBeInTheDocument();
    expect(screen.queryByText('Nothing here')).not.toBeInTheDocument();
  });

  test('two tables with the same listId build unique ids and each label points at its own select', () => {
    renderWithProviders(
      <>
        {table(fakeList(), { caption: 'First' })}
        {table(fakeList(), { caption: 'Second' })}
      </>,
    );
    const selects = screen.getAllByLabelText('Filas por página');
    expect(selects).toHaveLength(2);
    expect(selects[0]!.id).not.toBe(selects[1]!.id);
    for (const select of selects) expect(document.querySelectorAll(`[id="${select.id}"]`)).toHaveLength(1);
  });
});
