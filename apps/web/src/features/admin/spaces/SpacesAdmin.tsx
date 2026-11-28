'use client';

import type { AdminSpace, ApiError, SpaceState } from '@mypark/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, type Column, type RowAction } from '@/components/admin/DataTable';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { usePathname, useRouter } from '@/i18n/navigation';
import { SpaceMap } from '@/features/lot/components/SpaceMap';
import { listLevels, listSpaces, setSpaceService, type SpaceFilters } from '../api';
import { adminKeys } from '../keys';
import { useAdminLive } from '../live/useAdminLive';
import { usePagedList } from '../paging/usePagedList';
import { RetireSpaceDialog, SpaceDialog } from './SpaceDialogs';

const STATUSES = ['free', 'occupied', 'out_of_service'] as const satisfies readonly AdminSpace['status'][];
/** `retired` is not a status of the lot: it lists the retired spaces, read-only. */
const STATUS_FILTERS = [...STATUSES, 'retired'] as const;
const FILTER_NAMES = ['status', 'q', 'level', 'block'] as const;
/** What the API accepts as a code prefix (M4-7); anything else is never sent. */
const CODE_PREFIX = /^[A-Za-z0-9-]{0,10}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Pending = { code: string; inService: boolean; status: AdminSpace['status'] };
type Filters = { status?: string; q?: string; level?: string; block?: string };
type Dialog = { type: 'create' } | { type: 'edit'; space: AdminSpace } | { type: 'retire'; space: AdminSpace };

const asStatus = (value: string | undefined) => STATUS_FILTERS.find((status) => status === value);

const filtersFromUrl = (params: URLSearchParams): Filters => {
  const found = filtersFromSearchParams(params, FILTER_NAMES);
  return {
    status: asStatus(found.status),
    q: found.q !== undefined && CODE_PREFIX.test(found.q) ? found.q : undefined,
    level: found.level !== undefined && UUID.test(found.level) ? found.level : undefined,
    block: found.block !== undefined && UUID.test(found.block) ? found.block : undefined,
  };
};

/** The status the lot shows now: a live `spaces` frame beats the last list read. */
function withLive(rows: AdminSpace[], live: Map<string, SpaceState>): AdminSpace[] {
  return rows.map((row) => {
    const state = live.get(row.code)?.state;
    return state && state !== row.status && row.retired_at === null ? { ...row, status: state } : row;
  });
}

/** Configuración › Espacios (§6.1, §10 rule 4, M4-7, M4-10): the live map, a filterable paged table, the service controls and create, edit and retire. */
export function SpacesAdmin() {
  const t = useTranslations('admin.spaces');
  const tStatus = useTranslations('admin.common.status.space');
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, setPending] = useState<Pending | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // The opener row is gone after a retire: the heading takes the focus.
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const [retiredCount, setRetiredCount] = useState(0);
  useEffect(() => {
    if (retiredCount > 0) titleRef.current?.focus();
  }, [retiredCount]);

  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<Filters>(() => filtersFromUrl(new URLSearchParams(urlKey)));
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(filtersFromUrl(new URLSearchParams(urlKey)));
  }

  const levelsQuery = useQuery({ queryKey: adminKeys.levels, queryFn: ({ signal }) => listLevels(signal) });
  const levels = levelsQuery.data;
  const liveLevels = useMemo(() => (levels ?? []).filter((level) => level.retired_at === null), [levels]);
  const levelOptions = liveLevels.map((level) => ({ value: level.id, label: level.name }));
  const liveBlocksOf = (levelId: string | undefined) =>
    liveLevels
      .filter((level) => levelId === undefined || level.id === levelId)
      .flatMap((level) => level.blocks.filter((block) => block.retired_at === null).map((block) => ({ level, block })));
  const blockOptions = liveBlocksOf(filters.level).map(({ level, block }) => ({
    value: block.id,
    label: filters.level ? block.name : `${level.name} · ${block.name}`,
  }));
  // A block of another level than the chosen one is not sent.
  const block = filters.block && (!filters.level || blockOptions.some((option) => option.value === filters.block)) ? filters.block : undefined;

  const request: SpaceFilters = { status: asStatus(filters.status), q: filters.q, level: filters.level, block };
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

  const fields: ReadonlyArray<FilterField<'status' | 'q' | 'level' | 'block'>> = [
    { name: 'q', label: t('filters.q'), kind: 'text' },
    {
      name: 'status',
      label: t('filters.status'),
      kind: 'select',
      options: [...STATUSES.map((value) => ({ value, label: tStatus(value) })), { value: 'retired', label: t('filters.retired') }],
    },
    { name: 'level', label: t('filters.level'), kind: 'select', options: levelOptions },
    { name: 'block', label: t('filters.block'), kind: 'select', options: blockOptions },
  ];

  /** Choosing a level narrows the block options: a block of another level is cleared, in the URL too. */
  function onFilters(next: Filters) {
    const keeps = next.block === undefined || next.level === undefined || liveBlocksOf(next.level).some((item) => item.block.id === next.block);
    if (keeps) {
      setFilters(next);
      return;
    }
    const params = new URLSearchParams(urlKey);
    if (next.level) params.set('level', next.level);
    params.delete('block');
    params.delete('cursor');
    const query = params.toString();
    router.replace(query === '' ? pathname : `${pathname}?${query}`);
    setFilters({ ...next, block: undefined });
  }

  const columns: Column<AdminSpace>[] = [
    { id: 'code', header: t('columns.code'), rowHeader: true, priority: 1, cell: (row) => <span className="font-mono font-semibold text-ink">{row.code}</span> },
    { id: 'level', header: t('columns.level'), cell: (row) => row.level.name },
    { id: 'block', header: t('columns.block'), cell: (row) => row.block.name },
    { id: 'kind', header: t('columns.kind'), cell: (row) => t(`kind.${row.kind}`) },
    {
      id: 'status',
      header: t('columns.status'),
      cell: (row) =>
        row.retired_at !== null ? (
          <span className="rounded-full bg-hairline px-2 py-0.5 text-xs font-bold text-ink-muted">{t('retired')}</span>
        ) : (
          <AdminStatusPill kind="space" status={row.status} />
        ),
    },
    {
      id: 'sensor',
      header: t('columns.sensor'),
      cell: (row) =>
        row.retired_at === null && row.sensor_state && row.sensor_state !== row.status && row.status !== 'out_of_service' ? (
          <span className="text-ink-muted">{t('sensor', { state: tStatus(row.sensor_state) })}</span>
        ) : null,
    },
  ];

  function actionsOf(row: AdminSpace): RowAction[] {
    if (row.retired_at !== null) return [];
    const out = row.status === 'out_of_service';
    return [
      {
        id: 'service',
        label: t(out ? 'actions.backIn' : 'actions.takeOut', { code: row.code }),
        onSelect: () => setPending({ code: row.code, inService: out, status: row.status }),
      },
      { id: 'edit', label: t('actions.edit', { code: row.code }), onSelect: () => setDialog({ type: 'edit', space: row }) },
      { id: 'retire', label: t('actions.retire', { code: row.code }), onSelect: () => setDialog({ type: 'retire', space: row }) },
    ];
  }

  const close = () => setDialog(null);
  return (
    <div>
      <PageHeader
        title={t('title')}
        titleRef={titleRef}
        action={
          <Button onClick={() => setDialog({ type: 'create' })} disabled={levels === undefined}>
            {t('newSpace')}
          </Button>
        }
      />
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
            toolbar={<FilterBar<Filters> fields={fields} value={{ ...filters, block }} onChange={onFilters} reject={(name, raw) => name === 'q' && !CODE_PREFIX.test(raw)} />}
            actions={actionsOf}
            actionsName={(row) => row.code}
          />
        </section>
        {pending ? <ServiceDialog pending={pending} onClose={() => setPending(null)} /> : null}
        {dialog?.type === 'create' ? <SpaceDialog levels={levels ?? []} onClose={close} /> : null}
        {dialog?.type === 'edit' ? <SpaceDialog space={dialog.space} levels={levels ?? []} onClose={close} /> : null}
        {dialog?.type === 'retire' ? (
          <RetireSpaceDialog
            space={dialog.space}
            onClose={close}
            onRetired={() => {
              close();
              setRetiredCount((count) => count + 1);
            }}
          />
        ) : null}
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
