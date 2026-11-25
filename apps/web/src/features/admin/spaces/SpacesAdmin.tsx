'use client';

import { ApiError, type AdminSpace, type SpaceState } from '@mypark/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { SpaceMap } from '@/features/lot/components/SpaceMap';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { listSpaces, setSpaceService } from '../api';
import { adminKeys } from '../keys';
import { useAdminLive } from '../live/useAdminLive';

const STATUSES = ['free', 'occupied', 'out_of_service'] as const satisfies readonly AdminSpace['status'][];
const COLUMNS = ['code', 'status', 'sensor', 'actions'] as const;
const FILTER_NAMES = ['status'] as const;

type Pending = { code: string; inService: boolean; status: AdminSpace['status'] };
type Filters = { status?: string };

const statusFromUrl = (params: URLSearchParams): Filters => ({
  status: STATUSES.find((value) => value === filtersFromSearchParams(params, FILTER_NAMES).status),
});

/** The status the lot shows now: a live `spaces` frame beats the last list read. */
function withLive(rows: AdminSpace[], live: Map<string, SpaceState>): AdminSpace[] {
  return rows.map((row) => {
    const state = live.get(row.code)?.state;
    return state && state !== row.status ? { ...row, status: state } : row;
  });
}

/** Configuración › Espacios (§6.1, §10 rule 4, M4-7, M4-10): the map, a filterable table and the service controls. */
export function SpacesAdmin() {
  const t = useTranslations('admin.spaces');
  const tStatus = useTranslations('admin.common.status.space');
  const tr: Translator = useTranslations();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: adminKeys.spaces, queryFn: ({ signal }) => listSpaces(signal) });
  const [pending, setPending] = useState<Pending | null>(null);

  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<Filters>(() => statusFromUrl(new URLSearchParams(urlKey)));
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(statusFromUrl(new URLSearchParams(urlKey)));
  }

  // A frame also moves the sensor reading, which only the list carries: read it again after each frame.
  const liveSpaces = useAdminLive().spaces;
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    void queryClient.invalidateQueries({ queryKey: adminKeys.spaces });
  }, [liveSpaces, queryClient]);

  const rows = useMemo(() => (query.data ? withLive(query.data, liveSpaces) : null), [query.data, liveSpaces]);
  const mapSpaces = useMemo(() => rows?.map((row) => ({ code: row.code, state: row.status })) ?? null, [rows]);

  const fields: ReadonlyArray<FilterField<'status'>> = [
    { name: 'status', label: t('filters.status'), kind: 'select', options: STATUSES.map((value) => ({ value, label: tStatus(value) })) },
  ];
  const visible = rows?.filter((row) => !filters.status || row.status === filters.status) ?? [];

  let body: ReactNode;
  if (rows) {
    body = (
      <div className="flex flex-col gap-4">
        <SpaceMap spaces={mapSpaces} ready zoom={1} />
        <FilterBar fields={fields} value={filters} onChange={setFilters} />
        {visible.length === 0 ? (
          <p role="status" className="rounded-panel bg-surface p-5 text-ink-muted shadow-sm">
            {t('empty')}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-panel bg-surface shadow-sm">
            <table className="w-full text-left">
              <caption className="sr-only">{t('title')}</caption>
              <thead>
                <tr className="border-b border-hairline">
                  {COLUMNS.map((column) => (
                    <th key={column} scope="col" className="px-4 py-3 text-sm font-semibold text-ink-muted">
                      {t(`columns.${column}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => {
                  const out = row.status === 'out_of_service';
                  return (
                    <tr key={row.code} className="border-b border-hairline last:border-0">
                      <th scope="row" className="px-4 py-3 font-mono font-semibold text-ink">
                        {row.code}
                      </th>
                      <td className="px-4 py-3">
                        <AdminStatusPill kind="space" status={row.status} />
                      </td>
                      <td className="px-4 py-3 text-ink-muted">
                        {row.sensor_state && row.sensor_state !== row.status && !out
                          ? t('sensor', { state: tStatus(row.sensor_state) })
                          : null}
                      </td>
                      <td className="px-4 py-3">
                        <Button variant="outline" onClick={() => setPending({ code: row.code, inService: out, status: row.status })}>
                          {t(out ? 'actions.backIn' : 'actions.takeOut', { code: row.code })}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {pending ? <ServiceDialog pending={pending} onClose={() => setPending(null)} /> : null}
      </div>
    );
  } else if (query.isError) {
    body = (
      <div className="flex flex-col items-start gap-3">
        <Banner tone="error">{query.error instanceof ApiError ? translateError(tr, query.error) : t('error')}</Banner>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t('retry')}
        </Button>
      </div>
    );
  } else {
    body = (
      <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title={t('title')} />
      {body}
    </div>
  );
}

function ServiceDialog({ pending, onClose }: { pending: Pending; onClose: () => void }) {
  const t = useTranslations('admin.spaces.dialog');
  const queryClient = useQueryClient();
  const mutation = useMutation<AdminSpace, ApiError, string>({
    mutationFn: (reason) => setSpaceService(pending.code, pending.inService, reason),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: adminKeys.spaces });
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
