'use client';

import type { ReservationPeriods, RevenueLine, RevenueReport, RevenueSummary } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState, type ReactNode } from 'react';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { getReservationPeriods, getRevenue } from '../api';
import { adminKeys } from '../keys';
import { analyticsSearch, type ReservationFilters, type RevenueFilters } from './filters';
import { REPORT_QUERY } from './HistorySection';
import { ReportError, ReportPanel } from './ReportParts';
import type { ReportRange } from './range';

/** A figure that is already text (money, a percent), with an optional note on its basis (F14). */
function MetricCard({ label, value, subtitle, negative = false }: { label: string; value: string; subtitle?: string; negative?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-panel bg-brand-sky p-4">
      <p className="text-sm font-medium text-ink-muted">{label}</p>
      <p className={`text-2xl font-bold tabular-nums ${negative ? 'text-danger' : 'text-brand-navy'}`}>{value}</p>
      {subtitle ? <p className="text-sm text-ink-muted">{subtitle}</p> : null}
    </div>
  );
}

function useMoney() {
  const locale = useLocale() as Locale;
  const tMoney = useTranslations('money');
  return (cents: number) => formatMoney(cents, locale, (amount) => tMoney('dop', { amount }));
}

function Loading({ label }: { label: string }) {
  return <div role="status" aria-label={label} className="h-40 animate-pulse rounded-panel bg-hairline motion-reduce:animate-none" />;
}

function ReservationsBody({ metrics }: { metrics: ReservationPeriods }) {
  const t = useTranslations('admin.reports.reservations');
  const tr = useTranslations('admin.reports');
  const locale = useLocale() as Locale;
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const tableId = useId();
  const { totals } = metrics;
  const rate =
    totals.no_show_rate === null
      ? '—'
      : tr('percent', { n: new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(totals.no_show_rate * 100) });

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <MetricCard label={t('created')} value={String(totals.created)} />
        <MetricCard label={t('confirmed')} value={String(totals.confirmed)} />
        <MetricCard label={t('cancelledWithRefund')} value={String(totals.cancelled_with_refund)} />
        <MetricCard label={t('cancelledWithoutRefund')} value={String(totals.cancelled_without_refund)} />
        <MetricCard label={t('noShowRate')} value={rate} />
        <MetricCard label={t('feeRevenue')} value={money(totals.fee_revenue_cents)} subtitle={t('feeRevenueBasis')} />
      </div>
      <div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={tableId}
          onClick={() => setOpen((v) => !v)}
          className="h-11 rounded-full px-4 text-sm font-semibold text-brand-primary outline-none hover:bg-brand-primary-tint focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]"
        >
          {open ? t('hideDays') : t('showDays')}
        </button>
        <div id={tableId} className="min-w-0 overflow-x-auto">
          {open ? (
            metrics.periods.length === 0 ? (
              <p className="text-sm text-ink-muted">{t('empty')}</p>
            ) : (
              <table className="w-full text-sm tabular-nums">
                <caption className="sr-only">{t('daysTitle')}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="px-2 py-1 text-left">{t('date')}</th>
                    <th scope="col" className="px-2 py-1 text-right">{t('created')}</th>
                    <th scope="col" className="px-2 py-1 text-right">{t('confirmed')}</th>
                    <th scope="col" className="px-2 py-1 text-right">{t('cancelledWithRefund')}</th>
                    <th scope="col" className="px-2 py-1 text-right">{t('cancelledWithoutRefund')}</th>
                    <th scope="col" className="px-2 py-1 text-right">{t('feeRevenue')}</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.periods.map((day) => (
                    <tr key={day.period_start} className="border-t border-hairline">
                      <th scope="row" className="px-2 py-1 text-left font-normal">{day.period_start}</th>
                      <td className="px-2 py-1 text-right">{day.created}</td>
                      <td className="px-2 py-1 text-right">{day.confirmed}</td>
                      <td className="px-2 py-1 text-right">{day.cancelled_with_refund}</td>
                      <td className="px-2 py-1 text-right">{day.cancelled_without_refund}</td>
                      <td className="px-2 py-1 text-right">{money(day.fee_revenue_cents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Reservation counts and the fee revenue of the reservations created in the range (M4-24, U2). `csv` is the download slot. */
export function ReservationsSection({ range, filters, csv }: { range: ReportRange; filters: ReservationFilters; csv?: ReactNode }) {
  const t = useTranslations('admin.reports.reservations');
  const search = analyticsSearch('reservations', range, filters);
  const query = useQuery({
    queryKey: adminKeys.analytics('reservations', search),
    queryFn: ({ signal }) => getReservationPeriods(search, signal),
    ...REPORT_QUERY,
  });

  let body: ReactNode;
  if (query.data) body = <ReservationsBody metrics={query.data} />;
  else if (query.isError) body = <ReportError error={query.error} onRetry={() => void query.refetch()} />;
  else body = <Loading label={t('loading')} />;

  return (
    <ReportPanel title={t('title')} action={csv}>
      {body}
    </ReportPanel>
  );
}

function lineLabelKey(line: RevenueLine): 'reservationFee' | 'ticketStays' | 'reservationStays' {
  if (line.kind === 'reservation_fee') return 'reservationFee';
  return line.credential_kind === 'ticket' ? 'ticketStays' : 'reservationStays';
}

function RevenueBody({ summary }: { summary: RevenueSummary | RevenueReport }) {
  const t = useTranslations('admin.reports.revenue');
  const money = useMoney();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink-muted">{t('basis')}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {summary.lines.map((line) => (
          <div key={`${line.kind}:${line.credential_kind ?? ''}`} className="flex min-w-0 flex-col gap-1 rounded-panel bg-brand-sky p-4">
            <p className="text-sm font-medium text-ink-muted">{t(lineLabelKey(line))}</p>
            <p className="text-xs font-semibold text-ink-muted">{t('net')}</p>
            <p className={`text-2xl font-bold tabular-nums ${line.net_cents < 0 ? 'text-danger' : 'text-brand-navy'}`}>{money(line.net_cents)}</p>
            <dl className="grid grid-cols-[1fr_auto] gap-x-3 text-sm text-ink-muted tabular-nums">
              <dt>{t('paymentsLabel')}</dt>
              <dd className="text-right">{line.payments}</dd>
              <dt>{t('gross')}</dt>
              <dd className="text-right">{money(line.gross_cents)}</dd>
              <dt>{t('refunds')}</dt>
              <dd className="text-right">{money(line.refunds_cents)}</dd>
            </dl>
          </div>
        ))}
        <MetricCard label={t('total')} value={money(summary.total_net_cents)} negative={summary.total_net_cents < 0} />
      </div>
    </div>
  );
}

/** The cash-basis revenue summary: money in by its payment date, refunds out by theirs (M4-25, U2). `csv` is the download slot. */
export function RevenueSection({ range, filters, csv }: { range: ReportRange; filters: RevenueFilters; csv?: ReactNode }) {
  const t = useTranslations('admin.reports.revenue');
  const search = analyticsSearch('revenue', range, filters);
  const query = useQuery({
    queryKey: adminKeys.analytics('revenue', search),
    queryFn: ({ signal }) => getRevenue(search, signal),
    ...REPORT_QUERY,
  });

  let body: ReactNode;
  if (query.data) body = <RevenueBody summary={query.data} />;
  else if (query.isError) body = <ReportError error={query.error} onRetry={() => void query.refetch()} />;
  else body = <Loading label={t('loading')} />;

  return (
    <ReportPanel title={t('title')} action={csv}>
      {body}
    </ReportPanel>
  );
}
