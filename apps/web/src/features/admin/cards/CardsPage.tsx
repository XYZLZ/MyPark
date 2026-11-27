'use client';

import type { ApiError, EmployeeCard } from '@mypark/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { DataTable, detailId, type Column } from '@/components/admin/DataTable';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import type { Locale } from '@/i18n/routing';
import { formatDate } from '@/lib/format/time';
import { useToast } from '@/providers/toast-provider';
import { listCards, revokeCard, type CardFilters } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';
import { CardStays } from './CardStays';
import { RegisterCardForm } from './RegisterCardForm';

const FILTER_NAMES = ['q', 'status'] as const;
const STATUSES = ['active', 'revoked'] as const satisfies readonly EmployeeCard['status'][];

/**
 * The search is by holder or code. A card UID (8 to 20 hex digits, with or without the `:`, `-` and space
 * separators) must not reach the URL, a query key or a request, so a search that looks like one is dropped.
 * Cost: an employee code made only of 8 or more hex digits cannot be searched; the list still shows it.
 */
function looksLikeCardUid(raw: string): boolean {
  return /^[0-9a-f]{8,20}$/i.test(raw.replace(/[:\-\s]/g, ''));
}

/** What the URL carries, with values the API would answer 422 for, or a UID-like search, left out. */
function filtersFromUrl(params: URLSearchParams): Record<(typeof FILTER_NAMES)[number], string | undefined> {
  const found = filtersFromSearchParams(params, FILTER_NAMES);
  return {
    q: found.q !== undefined && looksLikeCardUid(found.q) ? undefined : found.q,
    status: STATUSES.find((value) => value === found.status),
  };
}

type UiFilters = ReturnType<typeof filtersFromUrl>;

/** Usuarios › Tarjetas (C20): register a card, then the list with its revoke action and each card's stays. */
export function CardsPage() {
  const t = useTranslations('admin.cards');
  const tStatus = useTranslations('admin.common.status.card');
  const locale = useLocale() as Locale;
  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<UiFilters>(() => filtersFromUrl(new URLSearchParams(urlKey)));
  const [uidNote, setUidNote] = useState(false);
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(filtersFromUrl(new URLSearchParams(urlKey)));
  }

  const fields: ReadonlyArray<FilterField<keyof UiFilters>> = [
    { name: 'q', label: t('filters.q'), kind: 'text' },
    {
      name: 'status',
      label: t('filters.status'),
      kind: 'select',
      options: STATUSES.map((value) => ({ value, label: tStatus(value) })),
    },
  ];

  const request: CardFilters = {
    q: filters.q,
    status: filters.status as CardFilters['status'],
  };
  const list = usePagedList({
    listId: 'cards',
    baseKey: adminKeys.cards(request),
    fetchPage: ({ cursor, limit, signal }) => listCards({ ...request, cursor, limit, signal }),
  });
  // The open stays panels, cleared when the page, the page size or the filters change.
  const scope = `${JSON.stringify(request)}|${list.pageSize}|${list.pageIndex}`;
  const [open, setOpen] = useState<{ scope: string; ids: ReadonlySet<string> }>({ scope, ids: new Set() });
  if (open.scope !== scope) setOpen({ scope, ids: new Set() });
  const expandedIds = open.scope === scope ? open.ids : new Set<string>();
  const toggleStays = (id: string) => {
    const ids = new Set(expandedIds);
    if (!ids.delete(id)) ids.add(id);
    setOpen({ scope, ids });
  };
  const [revoking, setRevoking] = useState<EmployeeCard | null>(null);

  const columns: Column<EmployeeCard>[] = [
    {
      id: 'holder',
      header: t('table.holder'),
      rowHeader: true,
      priority: 1,
      cell: (card) => <span className="break-words font-semibold">{card.holder_name}</span>,
    },
    {
      id: 'code',
      header: t('table.code'),
      nowrap: true,
      cell: (card) => <span className="tabular-nums">{card.employee_code}</span>,
    },
    {
      id: 'status',
      header: t('table.status'),
      cell: (card) => (
        <div className="flex flex-wrap items-center gap-2">
          <AdminStatusPill kind="card" status={card.status} />
          {card.open_stay_id ? <span className="text-sm font-semibold text-brand-navy">{t('insideLot')}</span> : null}
        </div>
      ),
    },
    {
      id: 'created',
      header: t('table.created'),
      nowrap: true,
      cell: (card) => <span className="tabular-nums">{formatDate(card.created_at, locale)}</span>,
    },
    {
      id: 'stays',
      header: t('table.stays'),
      cell: (card) => {
        const expanded = expandedIds.has(card.id);
        return (
          <Button
            variant="outline"
            aria-expanded={expanded}
            aria-controls={detailId('cards', card.id)}
            aria-label={t(expanded ? 'stays.hideLabel' : 'stays.showLabel', {
              name: card.holder_name,
            })}
            onClick={() => toggleStays(card.id)}
          >
            {t(expanded ? 'stays.hide' : 'stays.show')}
          </Button>
        );
      },
    },
  ];

  return (
    <div>
      <PageHeader title={t('title')} />
      <RegisterCardForm />
      <section className="rounded-panel bg-surface p-5 shadow-sm">
        <DataTable
          caption={t('table.caption')}
          columns={columns}
          rowKey={(card) => card.id}
          list={list}
          loadingLabel={t('loading')}
          errorText={t('error')}
          empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
          toolbar={
            <>
              <FilterBar<UiFilters>
                fields={fields}
                value={filters}
                onChange={(next) => {
                  setUidNote(false);
                  setFilters(next);
                }}
                reject={(name, raw) => {
                  const rejected = name === 'q' && looksLikeCardUid(raw);
                  if (rejected) setUidNote(true);
                  return rejected;
                }}
              />
              {uidNote ? (
                <p role="status" className="mb-3 text-sm text-ink-muted">
                  {t('uidLike')}
                </p>
              ) : null}
            </>
          }
          actions={(card) =>
            card.status === 'active'
              ? [
                  {
                    id: 'revoke',
                    label: t('revoke.open'),
                    tone: 'danger',
                    ariaLabel: t('revoke.openLabel', {
                      name: card.holder_name,
                    }),
                    onSelect: () => setRevoking(card),
                  },
                ]
              : []
          }
          actionsName={(card) => card.holder_name}
          rowDetail={(card) => (expandedIds.has(card.id) ? <CardStays cardId={card.id} holder={card.holder_name} /> : null)}
        />
      </section>
      {revoking ? <RevokeDialog card={revoking} onClose={() => setRevoking(null)} /> : null}
    </div>
  );
}

function RevokeDialog({ card, onClose }: { card: EmployeeCard; onClose: () => void }) {
  const t = useTranslations('admin.cards.revoke');
  const queryClient = useQueryClient();
  const toast = useToast();
  const mutation = useMutation<EmployeeCard, ApiError, string>({
    mutationFn: (reason) => revokeCard(card.id, reason),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: adminKeys.cardsAll });
      toast.show({ id: 'card-revoked', message: t('revoked') });
      onClose();
    },
    // The card may have changed under the admin (already revoked, or its stay ended): show the real state.
    onError: () => void queryClient.invalidateQueries({ queryKey: adminKeys.cardsAll }),
  });
  return (
    <ReasonDialog
      title={t('title')}
      consequence={card.open_stay_id ? t('consequenceInside') : t('consequence')}
      confirmLabel={t('confirm')}
      onConfirm={(reason) => mutation.mutate(reason)}
      onClose={() => {
        mutation.reset();
        onClose();
      }}
      pending={mutation.isPending}
      error={mutation.error}
    />
  );
}
