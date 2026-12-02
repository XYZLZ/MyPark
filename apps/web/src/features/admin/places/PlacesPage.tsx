'use client';

import type { OverflowPlace } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { DataTable, type Column, type RowAction } from '@/components/admin/DataTable';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Link } from '@/i18n/navigation';
import { listPlaces, type PlaceState } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';
import { PlaceForm, RetirePlaceDialog } from './PlaceForm';

const TABS = ['live', 'retired'] as const satisfies readonly PlaceState[];
type Dialog = { type: 'create' } | { type: 'edit'; place: OverflowPlace } | { type: 'retire'; place: OverflowPlace };

const linkClass =
  'rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)]';

/** Configuración › Lugares alternos (design D12): where drivers are sent when the lot is full. */
export function PlacesPage() {
  const t = useTranslations('admin.places');
  const tabsId = useId();
  const [state, setState] = useState<PlaceState>('live');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // The opener row is gone after a retire: the heading takes the focus.
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const [retiredCount, setRetiredCount] = useState(0);
  useEffect(() => {
    if (retiredCount > 0) titleRef.current?.focus();
  }, [retiredCount]);

  // Another state is another key, so the list starts again at its first page.
  const list = usePagedList({
    listId: 'places',
    baseKey: adminKeys.places(state),
    fetchPage: ({ cursor, limit, signal }) => listPlaces({ state, cursor, limit, signal }),
  });

  const tabId = (tab: PlaceState) => `${tabsId}-tab-${tab}`;
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = TABS[(TABS.indexOf(state) + step + TABS.length) % TABS.length]!;
    setState(next);
    document.getElementById(tabId(next))?.focus();
  }

  const columns: Column<OverflowPlace>[] = [
    { id: 'name', header: t('columns.name'), rowHeader: true, priority: 1, cell: (row) => (
        <Link href={`/admin/settings/places/${row.id}`} className={`${linkClass} break-words [overflow-wrap:anywhere]`}>
          {row.name}
        </Link>
      ),
    },
    { id: 'address', header: t('columns.address'), cell: (row) => <span className="break-words">{row.address}</span> },
    { id: 'capacity', header: t('columns.capacity'), align: 'end', cell: (row) => <span className="tabular-nums">{row.capacity}</span> },
    { id: 'inside', header: t('columns.inside'), align: 'end', cell: (row) => <span className="tabular-nums">{row.inside}</span> },
    { id: 'issuedToday', header: t('columns.issuedToday'), align: 'end', cell: (row) => <span className="tabular-nums">{row.issued_today}</span> },
    {
      id: 'status',
      header: t('columns.status'),
      cell: (row) =>
        row.retired_at !== null ? (
          <span className="rounded-full bg-hairline px-2 py-0.5 text-xs font-bold text-ink-muted">{t('status.retired')}</span>
        ) : (
          <span className={row.active ? 'text-ink' : 'text-ink-muted'}>{t(row.active ? 'status.active' : 'status.inactive')}</span>
        ),
    },
    {
      id: 'map',
      header: t('columns.map'),
      cell: (row) => (
        // The link is the server's: the pasted text never becomes an href here.
        <a href={row.map_url} target="_blank" rel="noopener noreferrer" aria-label={t('openMapLabel', { name: row.name })} className={linkClass}>
          {t('openMap')}
        </a>
      ),
    },
  ];

  // A retired place is read-only: its tab has no actions column.
  const actionProps =
    state === 'live'
      ? {
          actions: (row: OverflowPlace): RowAction[] => [
            { id: 'edit', label: t('actions.edit', { name: row.name }), onSelect: () => setDialog({ type: 'edit', place: row }) },
            { id: 'retire', label: t('actions.retire', { name: row.name }), onSelect: () => setDialog({ type: 'retire', place: row }) },
          ],
          actionsName: (row: OverflowPlace) => row.name,
        }
      : {};

  const close = () => setDialog(null);
  return (
    <div>
      <PageHeader title={t('title')} titleRef={titleRef} action={<Button onClick={() => setDialog({ type: 'create' })}>{t('newPlace')}</Button>} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">
        <div role="tablist" aria-label={t('tabs.label')} onKeyDown={onKeyDown} className="mb-4 flex gap-2">
          {TABS.map((tab) => (
            <button
              key={tab}
              id={tabId(tab)}
              type="button"
              role="tab"
              aria-selected={state === tab}
              aria-controls={`${tabsId}-panel`}
              tabIndex={state === tab ? 0 : -1}
              onClick={() => setState(tab)}
              className={`min-h-11 rounded-control px-4 text-sm font-bold outline-none focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)] ${
                state === tab ? 'bg-brand-navy text-white' : 'bg-brand-sky text-brand-navy'
              }`}
            >
              {t(`tabs.${tab}`)}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={tabId(state)}>
          <DataTable
            caption={t('table.caption')}
            columns={columns}
            rowKey={(row) => row.id}
            list={list}
            loadingLabel={t('loading')}
            errorText={t('error')}
            empty={<p className="text-sm text-ink-muted">{t(state === 'live' ? 'empty' : 'emptyRetired')}</p>}
            {...actionProps}
          />
        </div>
      </section>
      {dialog?.type === 'create' ? <PlaceForm onClose={close} /> : null}
      {dialog?.type === 'edit' ? <PlaceForm place={dialog.place} onClose={close} /> : null}
      {dialog?.type === 'retire' ? (
        <RetirePlaceDialog
          place={dialog.place}
          onClose={close}
          onRetired={() => {
            close();
            setRetiredCount((count) => count + 1);
          }}
        />
      ) : null}
    </div>
  );
}
