'use client';

import type { AdminStay } from '@mypark/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { LoadMore } from '@/components/admin/LoadMore';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { listCardStays } from '../api';
import { adminKeys } from '../keys';

const LINK =
  'rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** The stays one employee card has made (M4-29), newest first, each linking to its detail. */
export function CardStays({ cardId, holder }: { cardId: string; holder: string }) {
  const t = useTranslations('admin.cards.stays');
  const query = useInfiniteQuery({
    queryKey: adminKeys.cardStays(cardId),
    queryFn: ({ pageParam, signal }) => listCardStays(cardId, pageParam, undefined, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  const byId = new Map<string, AdminStay>();
  for (const page of query.data?.pages ?? []) for (const item of page.items) if (!byId.has(item.id)) byId.set(item.id, item);
  const items = [...byId.values()];

  let body: ReactNode;
  if (query.status === 'pending') {
    body = (
      <div role="status" aria-label={t('loading')} className="flex flex-col gap-2">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  } else if (query.status === 'error' && items.length === 0) {
    body = (
      <div className="flex flex-col items-start gap-3">
        <Banner tone="error">{t('error')}</Banner>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t('retry')}
        </Button>
      </div>
    );
  } else if (items.length === 0) body = <p className="text-sm text-ink-muted">{t('empty')}</p>;
  else {
    body = (
      <>
        <StaysTable items={items} />
        <LoadMore hasMore={query.hasNextPage} loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} />
      </>
    );
  }

  return (
    <div>
      <h3 className="mb-2 text-sm font-bold text-brand-navy">{t('title', { name: holder })}</h3>
      {body}
    </div>
  );
}

function StaysTable({ items }: { items: AdminStay[] }) {
  const t = useTranslations('admin.cards.stays');
  const tStays = useTranslations('admin.stays.table');
  const locale = useLocale() as Locale;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-120 border-collapse text-left text-sm">
        <caption className="sr-only">{t('caption')}</caption>
        <thead>
          <tr>
            {(['code', 'entered', 'status'] as const).map((column) => (
              <th key={column} scope="col" className="whitespace-nowrap bg-brand-sky p-2 text-xs font-bold uppercase tracking-wider text-brand-navy">
                {tStays(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((s) => (
            <tr key={s.id} className="border-b border-hairline align-middle">
              <th scope="row" className="p-2 text-left font-normal">
                <Link href={`/admin/stays/${s.id}`} className={LINK}>
                  {s.id.slice(0, 8)}
                </Link>
              </th>
              <td className="whitespace-nowrap p-2 tabular-nums">
                {s.entered_at ? `${formatDate(s.entered_at, locale)}, ${formatClock(s.entered_at, locale)}` : '—'}
              </td>
              <td className="p-2">
                <AdminStatusPill kind="stay" status={s.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
