'use client';

import { DEVICE_KINDS, type AdminDevice } from '@mypark/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { LoadMore } from '@/components/admin/LoadMore';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import type { Locale } from '@/i18n/routing';
import { formatRelative } from '@/lib/format/time';
import { listDevices, type DeviceFilters } from '../api';
import { adminKeys } from '../keys';
import { CreateDeviceForm } from './CreateDeviceForm';
import { DisableDeviceDialog, RotateKeyDialog } from './DeviceActions';

const FILTER_NAMES = ['kind', 'status'] as const;
const STATUSES = ['active', 'revoked'] as const satisfies readonly AdminDevice['status'][];
const COLUMNS = ['name', 'kind', 'status', 'lastSeen', 'actions'] as const;

/** What the URL carries, with values the API would answer 422 for left out. */
function filtersFromUrl(params: URLSearchParams): Record<(typeof FILTER_NAMES)[number], string | undefined> {
  const found = filtersFromSearchParams(params, FILTER_NAMES);
  return {
    kind: DEVICE_KINDS.find((value) => value === found.kind),
    status: STATUSES.find((value) => value === found.status),
  };
}

type UiFilters = ReturnType<typeof filtersFromUrl>;
type Action = { type: 'rotate' | 'disable'; device: AdminDevice };

/** Configuración › Dispositivos (C8, M4-28): register a device, then the list with new key and disable. */
export function DevicesPage() {
  const t = useTranslations('admin.devices');
  const tStatus = useTranslations('admin.common.status.device');
  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<UiFilters>(() => filtersFromUrl(new URLSearchParams(urlKey)));
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(filtersFromUrl(new URLSearchParams(urlKey)));
  }
  // The dialogs hold their own device snapshot: a refetch that changes a row must not unmount an open one.
  const [action, setAction] = useState<Action | null>(null);

  const fields: ReadonlyArray<FilterField<keyof UiFilters>> = [
    { name: 'kind', label: t('filters.kind'), kind: 'select', options: DEVICE_KINDS.map((value) => ({ value, label: t(`kind.${value}`) })) },
    { name: 'status', label: t('filters.status'), kind: 'select', options: STATUSES.map((value) => ({ value, label: tStatus(value) })) },
  ];

  const request: DeviceFilters = { kind: filters.kind as DeviceFilters['kind'], status: filters.status as DeviceFilters['status'] };
  const query = useInfiniteQuery({
    queryKey: adminKeys.devices(request),
    queryFn: ({ pageParam, signal }) => listDevices({ ...request, cursor: pageParam, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of a paged query can return one row on two pages: keep the first.
  const byId = new Map<string, AdminDevice>();
  for (const page of query.data?.pages ?? []) for (const item of page.items) if (!byId.has(item.id)) byId.set(item.id, item);
  const items = [...byId.values()];

  let body: ReactNode;
  if (query.status === 'pending') body = <Loading />;
  else if (query.status === 'error' && items.length === 0) body = <LoadError onRetry={() => void query.refetch()} />;
  else if (items.length === 0) body = <p className="text-sm text-ink-muted">{t('empty')}</p>;
  else {
    body = (
      <>
        {query.isFetchNextPageError ? <LoadError onRetry={() => void query.fetchNextPage()} /> : null}
        <DevicesTable items={items} onAction={setAction} />
        <LoadMore hasMore={query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
      </>
    );
  }

  return (
    <div>
      <PageHeader title={t('title')} />
      <CreateDeviceForm />
      <FilterBar<UiFilters> fields={fields} value={filters} onChange={setFilters} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">{body}</section>
      {action?.type === 'rotate' ? <RotateKeyDialog device={action.device} onClose={() => setAction(null)} /> : null}
      {action?.type === 'disable' ? <DisableDeviceDialog device={action.device} onClose={() => setAction(null)} /> : null}
    </div>
  );
}

function DevicesTable({ items, onAction }: { items: AdminDevice[]; onAction: (action: Action) => void }) {
  const t = useTranslations('admin.devices');
  const locale = useLocale() as Locale;
  return (
    <div
      role="region"
      aria-label={t('table.caption')}
      tabIndex={0}
      className="overflow-x-auto rounded-control outline-none focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)]"
    >
      <table className="w-full min-w-170 border-collapse text-left text-sm">
        <caption className="sr-only">{t('table.caption')}</caption>
        <thead>
          <tr>
            {COLUMNS.map((column) => (
              <th key={column} scope="col" className="whitespace-nowrap bg-brand-sky p-2.5 text-xs font-bold uppercase tracking-wider text-brand-navy">
                {t(`table.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((device) => (
            <tr key={device.id} className="border-b border-hairline align-middle">
              <th scope="row" className="p-2.5 text-left font-semibold">
                <span className="break-all">{device.name}</span>
                {device.fleet ? (
                  <span className="ml-2 rounded-full bg-brand-sky-strong px-2 py-0.5 align-middle text-xs font-bold text-brand-navy">{t('fleet')}</span>
                ) : null}
              </th>
              <td className="whitespace-nowrap p-2.5">{t(`kind.${device.kind}`)}</td>
              <td className="p-2.5">
                <AdminStatusPill kind="device" status={device.status} />
              </td>
              <td className="whitespace-nowrap p-2.5">
                {device.last_seen_at ? <time dateTime={device.last_seen_at}>{formatRelative(device.last_seen_at, locale)}</time> : t('never')}
              </td>
              <td className="p-2.5">
                <div className="flex flex-wrap gap-2">
                  {device.status === 'active' && !device.fleet ? (
                    <Button variant="outline" aria-label={t('rotate.openLabel', { name: device.name })} onClick={() => onAction({ type: 'rotate', device })}>
                      {t('rotate.open')}
                    </Button>
                  ) : null}
                  {device.status === 'active' ? (
                    <Button variant="danger" aria-label={t('disable.openLabel', { name: device.name })} onClick={() => onAction({ type: 'disable', device })}>
                      {t('disable.open')}
                    </Button>
                  ) : null}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Loading() {
  const t = useTranslations('admin.devices');
  return (
    <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('admin.devices');
  return (
    <div className="flex flex-col items-start gap-3">
      <Banner tone="error">{t('error')}</Banner>
      <Button variant="outline" onClick={onRetry}>
        {t('retry')}
      </Button>
    </div>
  );
}
