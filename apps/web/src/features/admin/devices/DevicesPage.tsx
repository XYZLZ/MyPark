'use client';

import { DEVICE_KINDS, type AdminDevice } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, type Column, type RowAction } from '@/components/admin/DataTable';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { PageHeader } from '@/components/ui/PageHeader';
import type { Locale } from '@/i18n/routing';
import { formatRelative } from '@/lib/format/time';
import { listDevices, type DeviceFilters } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';
import { CreateDeviceForm } from './CreateDeviceForm';
import { DisableDeviceDialog, RotateKeyDialog } from './DeviceActions';

const FILTER_NAMES = ['kind', 'status'] as const;
const STATUSES = ['active', 'revoked'] as const satisfies readonly AdminDevice['status'][];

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
  const locale = useLocale() as Locale;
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
  const list = usePagedList({
    listId: 'devices',
    baseKey: adminKeys.devices(request),
    fetchPage: ({ cursor, limit, signal }) => listDevices({ ...request, cursor, limit, signal }),
  });

  const columns: Column<AdminDevice>[] = [
    {
      id: 'name',
      header: t('table.name'),
      rowHeader: true,
      priority: 1,
      cell: (device) => (
        <span className="font-semibold">
          <span className="break-all">{device.name}</span>
          {device.fleet ? (
            <span className="ml-2 rounded-full bg-brand-sky-strong px-2 py-0.5 align-middle text-xs font-bold text-brand-navy">{t('fleet')}</span>
          ) : null}
        </span>
      ),
    },
    { id: 'kind', header: t('table.kind'), nowrap: true, cell: (device) => t(`kind.${device.kind}`) },
    { id: 'status', header: t('table.status'), cell: (device) => <AdminStatusPill kind="device" status={device.status} /> },
    {
      id: 'lastSeen',
      header: t('table.lastSeen'),
      nowrap: true,
      cell: (device) =>
        device.last_seen_at ? <time dateTime={device.last_seen_at}>{formatRelative(device.last_seen_at, locale)}</time> : t('never'),
    },
  ];

  // Rotate is for active, non-fleet devices (a fleet device's key belongs to the simulator); disable for any active one.
  function actionsOf(device: AdminDevice): RowAction[] {
    if (device.status !== 'active') return [];
    const result: RowAction[] = [];
    if (!device.fleet) {
      result.push({
        id: 'rotate',
        label: t('rotate.open'),
        ariaLabel: t('rotate.openLabel', { name: device.name }),
        onSelect: () => setAction({ type: 'rotate', device }),
      });
    }
    result.push({
      id: 'disable',
      label: t('disable.open'),
      tone: 'danger',
      ariaLabel: t('disable.openLabel', { name: device.name }),
      onSelect: () => setAction({ type: 'disable', device }),
    });
    return result;
  }

  return (
    <div>
      <PageHeader title={t('title')} />
      <CreateDeviceForm />
      <section className="rounded-panel bg-surface p-5 shadow-sm">
        <DataTable
          caption={t('table.caption')}
          columns={columns}
          rowKey={(device) => device.id}
          list={list}
          loadingLabel={t('loading')}
          errorText={t('error')}
          empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
          toolbar={<FilterBar<UiFilters> fields={fields} value={filters} onChange={setFilters} />}
          actions={actionsOf}
          actionsName={(device) => device.name}
        />
      </section>
      {action?.type === 'rotate' ? <RotateKeyDialog device={action.device} onClose={() => setAction(null)} /> : null}
      {action?.type === 'disable' ? <DisableDeviceDialog device={action.device} onClose={() => setAction(null)} /> : null}
    </div>
  );
}
