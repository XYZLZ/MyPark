'use client';

import type { AuditEntry } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { DataTable, detailId, type Column } from '@/components/admin/DataTable';
import { PageHeader } from '@/components/ui/PageHeader';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { listAuditEntries, type AuditFilters as AuditQuery } from '../api';
import { adminKeys } from '../keys';
import { usePagedList } from '../paging/usePagedList';
import { AuditFilters, auditFiltersFromUrl } from './AuditFilters';

const WRAP = 'break-words [overflow-wrap:anywhere]';
const LINK =
  'rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** Entities that have an admin page. Every other type is plain text. */
const ENTITY_PAGES: Record<string, string> = {
  reservation: '/admin/reservations',
  stay: '/admin/stays',
  user: '/admin/users',
  reconciliation_alert: '/admin/alerts',
};

/** Auditoría (§9.4, M4-32): the read-only audit log with URL-synced filters and the shared paged table. */
export function AuditList() {
  const t = useTranslations('admin.audit');
  const locale = useLocale() as Locale;
  const urlKey = useSearchParams().toString();
  const [filters, setFilters] = useState<AuditQuery>(() => auditFiltersFromUrl(new URLSearchParams(urlKey)));
  // The back button changes the URL without going through the bar: follow it.
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    setFilters(auditFiltersFromUrl(new URLSearchParams(urlKey)));
  }

  const list = usePagedList({
    listId: 'audit',
    baseKey: adminKeys.audit(filters),
    fetchPage: ({ cursor, limit, signal }) => listAuditEntries({ ...filters, cursor, limit, signal }),
  });
  // The open "Ver cambios" panels, cleared when the page, the page size or the filters change.
  const scope = `${JSON.stringify(filters)}|${list.pageSize}|${list.pageIndex}`;
  const [open, setOpen] = useState<{ scope: string; ids: ReadonlySet<string> }>({ scope, ids: new Set() });
  if (open.scope !== scope) setOpen({ scope, ids: new Set() });
  const expandedIds = open.scope === scope ? open.ids : new Set<string>();
  const toggleChanges = (id: string) => {
    const ids = new Set(expandedIds);
    if (!ids.delete(id)) ids.add(id);
    setOpen({ scope, ids });
  };

  const columns: Column<AuditEntry>[] = [
    {
      id: 'date',
      header: t('table.date'),
      rowHeader: true,
      priority: 1,
      nowrap: true,
      cell: (entry) => (
        <span className="tabular-nums">
          {formatDate(entry.occurred_at, locale)}, {formatClock(entry.occurred_at, locale)}
        </span>
      ),
    },
    { id: 'actor', header: t('table.actor'), cell: (entry) => <Actor actor={entry.actor} /> },
    {
      id: 'action',
      header: t('table.action'),
      cell: (entry) => {
        const expanded = expandedIds.has(entry.id);
        const hasChanges = entry.before !== null || entry.after !== null;
        return (
          <>
            <span className={`font-mono text-xs ${WRAP}`}>{entry.action}</span>
            {hasChanges ? (
              <div className="mt-1">
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={detailId('audit', entry.id)}
                  onClick={() => toggleChanges(entry.id)}
                  className={`min-h-11 md:min-h-0 ${LINK} text-xs`}
                >
                  {expanded ? t('hideChanges') : t('showChanges')}
                </button>
              </div>
            ) : null}
          </>
        );
      },
    },
    { id: 'entity', header: t('table.entity'), cell: (entry) => <Entity type={entry.entity_type} id={entry.entity_id} /> },
    {
      id: 'reason',
      header: t('table.reason'),
      cell: (entry) => (entry.reason ? <span className={WRAP}>{entry.reason}</span> : <span className="text-ink-muted">{t('none')}</span>),
    },
  ];

  return (
    <div>
      <PageHeader title={t('title')} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">
        <DataTable
          caption={t('table.caption')}
          columns={columns}
          rowKey={(entry) => entry.id}
          list={list}
          loadingLabel={t('loading')}
          errorText={t('error')}
          empty={<p className="text-sm text-ink-muted">{t('empty')}</p>}
          toolbar={<AuditFilters value={filters} onChange={setFilters} />}
          rowDetail={(entry) => (expandedIds.has(entry.id) ? <Changes before={entry.before} after={entry.after} /> : null)}
        />
      </section>
    </div>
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
