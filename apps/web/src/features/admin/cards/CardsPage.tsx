'use client';

import type { ApiError, EmployeeCard } from '@mypark/contracts';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import { LoadMore } from '@/components/admin/LoadMore';
import { ReasonDialog } from '@/components/admin/ReasonDialog';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import type { Locale } from '@/i18n/routing';
import { formatDate } from '@/lib/format/time';
import { useToast } from '@/providers/toast-provider';
import { listCards, revokeCard, type CardFilters } from '../api';
import { adminKeys } from '../keys';
import { CardStays } from './CardStays';
import { RegisterCardForm } from './RegisterCardForm';

const FILTER_NAMES = ['q', 'status'] as const;
const STATUSES = ['active', 'revoked'] as const satisfies readonly EmployeeCard['status'][];
const COLUMNS = ['holder', 'code', 'status', 'created', 'actions'] as const;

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
    { name: 'status', label: t('filters.status'), kind: 'select', options: STATUSES.map((value) => ({ value, label: tStatus(value) })) },
  ];

  const request: CardFilters = { q: filters.q, status: filters.status as CardFilters['status'] };
  const query = useInfiniteQuery({
    queryKey: adminKeys.cards(request),
    queryFn: ({ pageParam, signal }) => listCards({ ...request, cursor: pageParam, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of a paged query can return one row on two pages: keep the first.
  const byId = new Map<string, EmployeeCard>();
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
        <CardsTable items={items} />
        <LoadMore hasMore={query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
      </>
    );
  }

  return (
    <div>
      <PageHeader title={t('title')} />
      <RegisterCardForm />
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
      <section className="rounded-panel bg-surface p-5 shadow-sm">{body}</section>
    </div>
  );
}

function CardsTable({ items }: { items: EmployeeCard[] }) {
  const t = useTranslations('admin.cards');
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
          {items.map((card) => (
            <CardRow key={card.id} card={card} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CardRow({ card }: { card: EmployeeCard }) {
  const t = useTranslations('admin.cards');
  const locale = useLocale() as Locale;
  const [expanded, setExpanded] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const panelId = `card-stays-${card.id}`;
  return (
    <>
      <tr className="border-b border-hairline align-middle">
        <th scope="row" className="p-2.5 text-left font-semibold">
          {card.holder_name}
        </th>
        <td className="whitespace-nowrap p-2.5 tabular-nums">{card.employee_code}</td>
        <td className="p-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <AdminStatusPill kind="card" status={card.status} />
            {card.open_stay_id ? <span className="text-sm font-semibold text-brand-navy">{t('insideLot')}</span> : null}
          </div>
        </td>
        <td className="whitespace-nowrap p-2.5 tabular-nums">{formatDate(card.created_at, locale)}</td>
        <td className="p-2.5">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              aria-expanded={expanded}
              aria-controls={panelId}
              aria-label={t(expanded ? 'stays.hideLabel' : 'stays.showLabel', { name: card.holder_name })}
              onClick={() => setExpanded((open) => !open)}
            >
              {t('stays.show')}
            </Button>
            {card.status === 'active' ? (
              <Button variant="danger" aria-label={t('revoke.openLabel', { name: card.holder_name })} onClick={() => setRevoking(true)}>
                {t('revoke.open')}
              </Button>
            ) : null}
          </div>
          {revoking ? <RevokeDialog card={card} onClose={() => setRevoking(false)} /> : null}
        </td>
      </tr>
      {expanded ? (
        <tr id={panelId} className="border-b border-hairline bg-surface-sunken">
          <td colSpan={COLUMNS.length} className="p-3">
            <CardStays cardId={card.id} holder={card.holder_name} />
          </td>
        </tr>
      ) : null}
    </>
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

function Loading() {
  const t = useTranslations('admin.cards');
  return (
    <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('admin.cards');
  return (
    <div className="flex flex-col items-start gap-3">
      <Banner tone="error">{t('error')}</Banner>
      <Button variant="outline" onClick={onRetry}>
        {t('retry')}
      </Button>
    </div>
  );
}
