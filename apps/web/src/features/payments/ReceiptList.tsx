'use client';

import { ApiError, type Receipt } from '@mypark/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { ReserveNotice } from '@/features/reservations/reserve/ReserveNotice';
import { paymentKeys } from '@/features/reservations/keys';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatDate, formatDayMonth } from '@/lib/format/time';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { listPayments } from './api';

const COLUMNS = ['date', 'concept', 'method', 'status', 'amount', 'receipt'] as const;
const NONE = '—';
const BRANDS = { visa: 'Visa', mastercard: 'Mastercard', amex: 'Amex' } as const;

// Tones follow the reservation pills: paid open, pending stale, refunded navy on sky, failed closed.
const TONES: Record<Receipt['status'], string> = {
  succeeded: 'bg-status-open-tint text-status-open',
  pending: 'bg-status-stale-tint text-status-stale',
  refunded: 'bg-brand-sky-strong text-brand-navy',
  failed: 'bg-status-closed-tint text-status-closed',
};

/** Receipts (design 4.1, M3C-25): the driver's payments, newest first. There is no detail screen. */
export function ReceiptList() {
  const t = useTranslations('receipts');
  const payments = useInfiniteQuery({
    queryKey: paymentKeys.all,
    queryFn: ({ pageParam, signal }) => listPayments({ cursor: pageParam, signal }),
    // A null cursor is the first page; the API call leaves `cursor` out then.
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.page.next_cursor,
  });
  // A refetch of the paged query can return one row on two pages: keep the first.
  const byId = new Map<string, Receipt>();
  for (const page of payments.data?.pages ?? []) for (const r of page.items) if (!byId.has(r.id)) byId.set(r.id, r);
  const items = [...byId.values()];

  let body: ReactNode;
  if (payments.status === 'pending') body = <Loading />;
  else if (payments.status === 'error' && items.length === 0) {
    body = <LoadError error={payments.error} onRetry={() => void payments.refetch()} />;
  } else if (items.length === 0) body = <p className="text-sm text-ink-muted">{t('empty')}</p>;
  else {
    body = (
      <>
        {payments.isFetchNextPageError ? <LoadError error={payments.error} onRetry={() => void payments.fetchNextPage()} /> : null}
        <ReceiptTable items={items} />
        {payments.hasNextPage ? (
          <Button variant="quiet" className="mt-2" loading={payments.isFetchingNextPage} loadingLabel={t('loading')} onClick={() => void payments.fetchNextPage()}>
            {t('loadMore')}
          </Button>
        ) : null}
      </>
    );
  }
  return (
    <div>
      <PageHeader title={t('title')} />
      <section className="rounded-panel bg-surface p-5 shadow-sm">{body}</section>
    </div>
  );
}

function ReceiptTable({ items }: { items: Receipt[] }) {
  const t = useTranslations('receipts');
  const money = useTranslations('money');
  const locale = useLocale() as Locale;
  return (
    <div role="region" aria-label={t('title')} tabIndex={0} className="overflow-x-auto rounded-control outline-none focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)]">
      <table className="w-full min-w-170 border-collapse text-left text-sm">
        <caption className="pb-2 text-left text-[13px] text-ink-muted">{t('table.caption')}</caption>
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
          {items.map((r) => (
            <tr key={r.id} className="border-b border-hairline align-top">
              <th scope="row" className="whitespace-nowrap p-2.5 font-normal">
                {formatDate(r.created_at, locale)}, {formatClock(r.created_at, locale)}
              </th>
              <td className="p-2.5">
                {t(`kind.${r.kind}`)}
                <RefundLine receipt={r} />
              </td>
              <td className="whitespace-nowrap p-2.5">{method(r, t)}</td>
              <td className="p-2.5">
                <span className={`inline-flex rounded-full px-2.5 py-1 text-sm font-bold ${TONES[r.status]}`}>{t(`status.${r.status}`)}</span>
              </td>
              <td className="whitespace-nowrap p-2.5 font-bold tabular-nums">{formatMoney(r.amount_cents, locale, (amount) => money('dop', { amount }))}</td>
              <td className="whitespace-nowrap p-2.5 font-mono">{r.receipt_no ?? NONE}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Brand and last four digits only; nothing else about the card is ever shown. */
function method(r: Receipt, t: ReturnType<typeof useTranslations<'receipts'>>): string {
  if (r.method === 'cash') return t('method.cash');
  if (r.method === 'none') return t('method.none');
  const brand = r.card_brand && r.card_brand !== 'other' ? BRANDS[r.card_brand] : t('method.card');
  return r.card_last4 ? `${brand} ···· ${r.card_last4}` : brand;
}

function RefundLine({ receipt }: { receipt: Receipt }) {
  const t = useTranslations('receipts.refund');
  const locale = useLocale() as Locale;
  const { refund } = receipt;
  if (!refund) return null;
  if (refund.status === 'succeeded' && refund.succeeded_at) {
    return <p className="text-sm font-semibold text-status-open">{t('succeededOn', { date: formatDayMonth(refund.succeeded_at, locale) })}</p>;
  }
  return <p className={`text-sm ${refund.status === 'failed' ? 'text-status-full' : 'text-ink-muted'}`}>{t(refund.status)}</p>;
}

function Loading() {
  const t = useTranslations('receipts');
  return (
    <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useTranslations('receipts');
  const translate: Translator = useTranslations();
  return (
    <ReserveNotice
      tone="danger"
      title={t('loadError')}
      action={
        <Button variant="outline" className="h-10 px-4 text-sm" onClick={onRetry}>
          {t('retry')}
        </Button>
      }
    >
      {error instanceof ApiError ? translateError(translate, error) : translate('errors.fallback')}
    </ReserveNotice>
  );
}
