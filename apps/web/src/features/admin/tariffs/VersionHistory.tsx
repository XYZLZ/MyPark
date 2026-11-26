'use client';

import type { PolicyVersion, TariffVersion } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { LoadMore } from '@/components/admin/LoadMore';
import type { Locale } from '@/i18n/routing';
import { formatWhen } from './versionForm';

type Version = TariffVersion | PolicyVersion;

export type HistoryField<V extends Version> = { label: string; read: (version: V) => number; format: (value: number) => string };

type Props<V extends Version> = {
  /** Newest saved first, as the server sends them. */
  items: V[];
  fields: ReadonlyArray<HistoryField<V>>;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
};

/** The versions of a tariff or policy, each with its state and what changed against the one saved before it (§9.4). */
export function VersionHistory<V extends Version>({ items, fields, hasMore, loadingMore, onLoadMore }: Props<V>) {
  const t = useTranslations('admin.versions.history');
  const locale = useLocale() as Locale;

  return (
    <section aria-labelledby="version-history-heading" className="rounded-panel bg-surface p-5 shadow-sm">
      <h2 id="version-history-heading" className="mb-3 text-lg font-bold text-brand-navy">
        {t('title')}
      </h2>
      {items.length === 0 ? <p className="text-ink-muted">{t('empty')}</p> : null}
      <ol className="flex flex-col divide-y divide-hairline">
        {items.map((version, index) => {
          const previous = items[index + 1];
          const changed = previous ? fields.filter((field) => field.read(version) !== field.read(previous)) : [];
          const author = version.created_by ? `${version.created_by.first_name} ${version.created_by.last_name}` : t('system');
          return (
            <li key={version.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <AdminStatusPill kind="version" status={version.state} />
                <span className="font-medium text-ink">
                  {t('effectiveFrom')}: {formatWhen(version.effective_from, locale)}
                </span>
              </div>
              <p className="text-sm text-ink-muted">
                {t('createdBy')}: {author}
              </p>
              {previous ? (
                changed.length > 0 ? (
                  <ul aria-label={t('changes')} className="flex flex-col gap-0.5 text-sm text-ink">
                    {changed.map((field) => (
                      <li key={field.label}>
                        <span className="font-medium">{field.label}:</span> {field.format(field.read(previous))} → {field.format(field.read(version))}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-ink-muted">{t('noChanges')}</p>
                )
              ) : hasMore ? null : (
                <p className="text-sm text-ink-muted">{t('initial')}</p>
              )}
            </li>
          );
        })}
      </ol>
      <LoadMore hasMore={hasMore} loading={loadingMore} onClick={onLoadMore} />
    </section>
  );
}
