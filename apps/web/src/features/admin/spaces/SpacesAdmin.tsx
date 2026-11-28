'use client';

import type { AdminSpace, ApiError, SpaceState } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, type Column, type RowAction } from '@/components/admin/DataTable';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { PageHeader } from '@/components/ui/PageHeader';
import { SpaceMap } from '@/features/lot/components/SpaceMap';
import { listSpaces, setSpaceService, type SpaceFilters } from '../api';
import { adminKeys } from '../keys';
import { useAdminLive } from '../live/useAdminLive';
import { usePagedList } from '../paging/usePagedList';

const STATUSES = ['free', 'occupied', 'out_of_service'] as const satisfies readonly AdminSpace['status'][];
const FILTER_NAMES = ['status', 'q'] as const;
/** What the API accepts as a code prefix (M4-7); anything else is never sent. */
const CODE_PREFIX = /^[A-Za-z0-9-]{0,10}$/;

type Pending = { code: string; inService: boolean; status: AdminSpace['status'] };
type Filters = { status?: string; q?: string };

const asStatus = (value: string | undefined) => STATUSES.find((status) => status === value);

const filtersFromUrl = (params: URLSearchParams): Filters => {
  const found = filtersFromSearchParams(params, FILTER_NAMES);
  return {
    status: STATUSES.find((value) => value === found.status),
    q: found.q !== undefined && CODE_PREFIX.test(found.q) ? found.q : undefined,
  };
};

/** The status the lot shows now: a live `spaces` frame beats the last list read. */
function withLive(rows: AdminSpace[], live: Map<string, SpaceState>): AdminSpace[] {
  return rows.map((row) => {
    const state = live.get(row.code)?.state;
    return state && state !== row.status ? { ...row, status: state } : row;
  });
}

/** Configuración › Espacios (§6.1, §10 rule 4, M4-7, M4-10): the live map, a filterable paged table and the service controls. */
export function SpacesAdmin() {
  const t = useTranslations('admin.spaces');
  const tStatus = useTranslations('admin.common.status.space');
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<Pending | null>(null);

  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<Filters>(() => filtersFromUrl(new URLSearchParams(urlKey)));
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(filtersFromUrl(new URLSearchParams(urlKey)));
  }

  const request: SpaceFilters = { status: asStatus(filters.status), q: filters.q };
  const list = usePagedList({
    listId: 'spaces',
    baseKey: adminKeys.spaces(request),
    fetchPage: ({ cursor, limit, signal }) => listSpaces({ ...request, cursor, limit, signal }),
  });

  // A frame also moves the sensor reading, which only the list carries: read it again after each frame.
  const live = useAdminLive();
  const liveSpaces = live.spaces;
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    void queryClient.invalidateQueries({ queryKey: adminKeys.spacesAll });
  }, [liveSpaces, queryClient]);

  // The map is the stream's full snapshot of the lot, not the page on screen (D2).
  const mapSpaces = useMemo(() => (liveSpaces.size > 0 ? [...liveSpaces.values()] : null), [liveSpaces]);
  const rows = useMemo(() => withLive(list.rows, liveSpaces), [list.rows, liveSpaces]);
  const shown = useMemo(() => ({ ...list, rows }), [list, rows]);

  const fields: ReadonlyArray<FilterField<'status' | 'q'>> = [
    { name: 'q', label: t('filters.q'), kind: 'text' },
    { name: 'status', label: t('filters.status'), kind: 'select', options: STATUSES.map((value) => ({ value, label: tStatus(value) })) },
  ];

  const columns: Column<AdminSpace>[] = [
    { id: 'code', header: t('columns.code'), rowHeader: true, priority: 1, cell: (row) => <span className="font-mono font-semibold text-ink">{row.code}</span> },
    { id: 'status', header: t('columns.status'), cell: (row) => <AdminStatusPill kind="space" status={row.status} /> },
    {
      id: 'sensor',
      header: t('columns.sensor'),
      cell: (row) =>
        row.sensor_state && row.sensor_state !== row.status && row.status !== 'out_of_service' ? (
          <span className="text-ink-muted">{t('sensor', { state: tStatus(row.sensor_state) })}</span>
        ) : null,
    },
  ];

  function actionsOf(row: AdminSpace): RowAction[] {
    const out = row.status === 'out_of_service';
    return [
      {
        id: 'service',
        label: t(out ? 'actions.backIn' : 'actions.takeOut', { code: row.code }),
        onSelect: () => setPending({ code: row.code, inService: out, status: row.status }),
      },
    ];
  }

  return (
    <div>
      <PageHeader title={t('title')} />
      <div className="flex flex-col gap-4">
        <SpaceMap spaces={mapSpaces} ready={live.status === 'live'} zoom={1} />
        <section className="rounded-panel bg-surface p-5 shadow-sm">
          <DataTable
            caption={t('title')}
            columns={columns}
            rowKey={(row) => row.code}
            list={shown}
            loadingLabel={t('loading')}
            errorText={t('error')}
            empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
            toolbar={<FilterBar<Filters> fields={fields} value={filters} onChange={setFilters} reject={(name, raw) => name === 'q' && !CODE_PREFIX.test(raw)} />}
            actions={actionsOf}
            actionsName={(row) => row.code}
          />
        </section>
        {pending ? <ServiceDialog pending={pending} onClose={() => setPending(null)} /> : null}
      </div>
    </div>
  );
}

function ServiceDialog({ pending, onClose }: { pending: Pending; onClose: () => void }) {
  const t = useTranslations('admin.spaces.dialog');
  const queryClient = useQueryClient();
  const mutation = useMutation<AdminSpace, ApiError, string>({
    mutationFn: (reason) => setSpaceService(pending.code, pending.inService, reason),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: adminKeys.spacesAll });
      void queryClient.invalidateQueries({ queryKey: adminKeys.dashboard });
      onClose();
    },
  });

  const key = pending.inService ? 'backIn' : 'takeOut';
  let consequence = t(`${key}.consequence`);
  if (!pending.inService && pending.status === 'occupied') consequence = `${t('takeOut.occupied')} ${consequence}`;
  return (
    <ReasonDialog
      title={t(`${key}.title`, { code: pending.code })}
      consequence={consequence}
      confirmLabel={t(`${key}.confirm`)}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={onClose}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}
