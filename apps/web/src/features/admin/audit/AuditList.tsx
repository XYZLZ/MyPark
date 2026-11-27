'use client';

import type { AuditEntry } from '@mypark/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useId, useState, type ReactNode } from 'react';
import { LoadMore } from '@/components/admin/LoadMore';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { listAuditEntries, type AuditFilters as AuditQuery } from '../api';
import { adminKeys } from '../keys';
import { AuditFilters, auditFiltersFromUrl } from './AuditFilters';

const COLUMNS = ['date', 'actor', 'action', 'entity', 'reason'] as const;
const WRAP = 'break-words [overflow-wrap:anywhere]';
const LINK =
  'rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';
// Below 640 px a row is a card: every table part is a block and each cell carries its own column label.
const CELL = 'block px-0 py-1 text-left font-normal sm:table-cell sm:p-2.5 sm:align-top';

/** Entities that have an admin page. Every other type is plain text. */
const ENTITY_PAGES: Record<string, string> = {
  reservation: '/admin/reservations',
  stay: '/admin/stays',
  user: '/admin/users',
  reconciliation_alert: '/admin/alerts',
};

/** Auditoría (§9.4, M4-32): the read-only audit log with URL-synced filters and keyset "Cargar más". */
export function AuditList() {
  const t = useTranslations('admin.audit');
  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<AuditQuery>(() => auditFiltersFromUrl(new URLSearchParams(urlKey)));
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(auditFiltersFromUrl(new URLSearchParams(urlKey)));
  }

  const query = useInfiniteQuery({
    queryKey: adminKeys.audit(filters),
    queryFn: ({ pageParam, signal }) => listAuditEntries({ ...filters, cursor: pageParam, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of a paged query can return one row on two pages: keep the first.
  const byId = new Map<string, AuditEntry>();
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
        <AuditTable items={items} />
        <LoadMore hasMore={query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
      </>
    );
  }

  return (
    <div>
      <PageHeader title={t('title')} />
      <AuditFilters value={filters} onChange={setFilters} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">{body}</section>
    </div>
  );
}

function AuditTable({ items }: { items: AuditEntry[] }) {
  const t = useTranslations('admin.audit');
  return (
    <table className="block w-full border-collapse text-left text-sm sm:table">
      <caption className="sr-only">{t('table.caption')}</caption>
      <thead className="sr-only sm:not-sr-only sm:table-header-group">
        <tr className="block sm:table-row">
          {COLUMNS.map((column) => (
            <th
              key={column}
              scope="col"
              className="whitespace-nowrap bg-brand-sky p-2.5 text-left text-xs font-bold uppercase tracking-wider text-brand-navy"
            >
              {t(`table.${column}`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="block sm:table-row-group">
        {items.map((entry) => (
          <AuditRow key={entry.id} entry={entry} />
        ))}
      </tbody>
    </table>
  );
}

function CellLabel({ column }: { column: (typeof COLUMNS)[number] }) {
  const t = useTranslations('admin.audit.table');
  return (
    <span aria-hidden="true" className="block text-xs font-bold uppercase tracking-wider text-ink-muted sm:hidden">
      {t(column)}
    </span>
  );
}

function AuditRow({ entry }: { entry: AuditEntry }) {
  const t = useTranslations('admin.audit');
  const locale = useLocale() as Locale;
  const [open, setOpen] = useState(false);
  const changesId = useId();
  const hasChanges = entry.before !== null || entry.after !== null;
  return (
    <>
      <tr className="mb-3 block rounded-control border border-hairline p-3 sm:mb-0 sm:table-row sm:rounded-none sm:border-0 sm:border-b sm:p-0">
        <th scope="row" className={`${CELL} tabular-nums sm:whitespace-nowrap`}>
          <CellLabel column="date" />
          {formatDate(entry.occurred_at, locale)}, {formatClock(entry.occurred_at, locale)}
        </th>
        <td className={CELL}>
          <CellLabel column="actor" />
          <Actor actor={entry.actor} />
        </td>
        <td className={CELL}>
          <CellLabel column="action" />
          <span className={`font-mono text-xs ${WRAP}`}>{entry.action}</span>
          {hasChanges ? (
            <div className="mt-1">
              <button
                type="button"
                aria-expanded={open}
                aria-controls={changesId}
                onClick={() => setOpen((value) => !value)}
                className={`min-h-11 sm:min-h-0 ${LINK} text-xs`}
              >
                {open ? t('hideChanges') : t('showChanges')}
              </button>
            </div>
          ) : null}
        </td>
        <td className={CELL}>
          <CellLabel column="entity" />
          <Entity type={entry.entity_type} id={entry.entity_id} />
        </td>
        <td className={CELL}>
          <CellLabel column="reason" />
          {entry.reason ? <span className={WRAP}>{entry.reason}</span> : <span className="text-ink-muted">{t('none')}</span>}
        </td>
      </tr>
      {open ? (
        <tr className="-mt-1 mb-3 block rounded-control border border-hairline p-3 sm:mb-0 sm:table-row sm:rounded-none sm:border-0 sm:border-b sm:p-0">
          <td id={changesId} className="block sm:table-cell sm:p-2.5" colSpan={5}>
            <Changes before={entry.before} after={entry.after} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function Actor({ actor }: { actor: AuditEntry['actor'] }) {
  const t = useTranslations('admin.audit.actor');
  if (actor.kind === 'admin') return <span className={WRAP}>{actor.email ?? actor.id ?? ''}</span>;
  if (actor.kind === 'system') return <span>{t('system')}</span>;
  if (actor.kind === 'anonymous') return <span>{t('anonymous')}</span>;
  if (actor.id === null) return <span>{t('user')}</span>;
  return (
    <Link href={`/admin/users/${actor.id}`} className={`${LINK} ${WRAP}`}>
      {t('user')} <span className="font-mono text-xs font-normal">{actor.id.slice(0, 8)}</span>
    </Link>
  );
}

function Entity({ type, id }: { type: string | null; id: string | null }) {
  const t = useTranslations('admin.audit');
  if (type === null) return <span className="text-ink-muted">{t('none')}</span>;
  const base = ENTITY_PAGES[type];
  return (
    <span className={`flex flex-col ${WRAP}`}>
      <span className="font-mono text-xs text-ink-muted">{type}</span>
      {id === null ? null : base ? (
        <Link href={`${base}/${id}`} className={`${LINK} font-mono text-xs`}>
          {id}
        </Link>
      ) : (
        <span className="font-mono text-xs">{id}</span>
      )}
    </span>
  );
}

function Changes({ before, after }: { before: AuditEntry['before']; after: AuditEntry['after'] }) {
  const t = useTranslations('admin.audit');
  const blocks = [
    ['before', before],
    ['after', after],
  ] as const;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {blocks.map(([name, data]) => (
        <div key={name} className="min-w-0">
          <p className="mb-1 text-xs font-bold uppercase tracking-wider text-ink-muted">{t(name)}</p>
          <pre className={`whitespace-pre-wrap rounded-control bg-brand-sky/40 p-2 font-mono text-xs ${WRAP}`}>
            {data === null ? t('none') : JSON.stringify(data, null, 2)}
          </pre>
        </div>
      ))}
    </div>
  );
}

function Loading() {
  const t = useTranslations('admin.audit');
  return (
    <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('admin.audit');
  return (
    <div className="flex flex-col items-start gap-3">
      <Banner tone="error">{t('error')}</Banner>
      <Button variant="outline" onClick={onRetry}>
        {t('retry')}
      </Button>
    </div>
  );
}
