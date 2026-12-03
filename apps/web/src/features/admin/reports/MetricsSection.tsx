'use client';

import {
  REFUND_REASONS,
  RESERVATION_GROUPS,
  RESERVATION_STATUSES,
  REVENUE_GROUPS,
  REVENUE_METHODS,
  REVENUE_SOURCES,
  type ReservationPeriods,
  type RevenueLine,
  type RevenueReport,
  type RevenueSummary,
} from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { getReservationPeriods, getRevenue } from '../api';
import { adminKeys } from '../keys';
import { analyticsSearch, type ReservationFilters, type RevenueFilters } from './filters';
import { REPORT_QUERY } from './HistorySection';
import { ChoiceSelect, FilterRow, MultiChips } from './FilterControls';
import { ReportError, ReportPanel } from './ReportParts';
import type { ReportRange } from './range';
import { useItemFilters } from './useItemFilters';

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

const COUNTERS = [
  'created',
  'confirmed',
  'pending_payment',
  'awaiting_arrival',
  'checked_in',
  'completed',
  'cancelled_with_refund',
  'cancelled_without_refund',
  'expired_unpaid',
  'expired_no_show',
] as const;

const COUNTER_KEY = {
  created: 'created',
  confirmed: 'confirmed',
  pending_payment: 'pendingPayment',
  awaiting_arrival: 'awaitingArrival',
  checked_in: 'checkedIn',
  completed: 'completed',
  cancelled_with_refund: 'cancelledWithRefund',
  cancelled_without_refund: 'cancelledWithoutRefund',
  expired_unpaid: 'expiredUnpaid',
  expired_no_show: 'expiredNoShow',
} as const;

/** One date when the period is a single day, else `start – end` (a clipped week or month shows its real days). */
const periodLabel = (p: { period_start: string; period_end: string }) =>
  p.period_start === p.period_end ? p.period_start : `${p.period_start} – ${p.period_end}`;

function ReservationsBody({ metrics }: { metrics: ReservationPeriods }) {
  const t = useTranslations('admin.reports.reservations');
  const tr = useTranslations('admin.reports');
  const locale = useLocale() as Locale;
  const money = useMoney();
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
      <div className="min-w-0 max-h-96 overflow-auto">
        {metrics.periods.length === 0 ? (
          <p className="text-sm text-ink-muted">{t('empty')}</p>
        ) : (
          <table className="w-full text-sm tabular-nums">
            <caption className="sr-only">{t('title')}</caption>
            <thead>
              <tr>
                <th scope="col" className="px-2 py-1 text-left">{t('period')}</th>
                {COUNTERS.map((key) => (
                  <th key={key} scope="col" className="px-2 py-1 text-right">{t(COUNTER_KEY[key])}</th>
                ))}
                <th scope="col" className="px-2 py-1 text-right">{t('feeRevenue')}</th>
              </tr>
            </thead>
            <tbody>
              {metrics.periods.map((period) => (
                <tr key={period.period_start} className="border-t border-hairline">
                  <th scope="row" className="px-2 py-1 text-left font-normal">{periodLabel(period)}</th>
                  {COUNTERS.map((key) => (
                    <td key={key} className="px-2 py-1 text-right">{period[key]}</td>
                  ))}
                  <td className="px-2 py-1 text-right">{money(period.fee_revenue_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/** Reservation counts and the fee revenue of the reservations created in the range (M4-24, U2). `csv` is the download slot. */
export function ReservationsSection({ range, filters, csv }: { range: ReportRange; filters: ReservationFilters; csv?: ReactNode }) {
  const t = useTranslations('admin.reports.reservations');
  const tf = useTranslations('admin.reports.filters');
  const tStatus = useTranslations('reservations.status');
  const tReason = useTranslations('admin.reservations.refunds.reason');
  const [draft, setDraft] = useItemFilters('reservations', filters);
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
      <FilterRow>
        <MultiChips
          label={tf('status')}
          value={draft.status}
          onChange={(status) => setDraft({ ...draft, status })}
          options={RESERVATION_STATUSES.map((value) => ({ value, label: tStatus(value) }))}
        />
        <MultiChips
          label={tf('refundReason')}
          value={draft.refundReason}
          onChange={(refundReason) => setDraft({ ...draft, refundReason })}
          options={REFUND_REASONS.map((value) => ({ value, label: tReason(value) }))}
        />
        <ChoiceSelect
          label={tf('group')}
          value={draft.group}
          onChange={(group) => setDraft({ ...draft, group })}
          options={RESERVATION_GROUPS.map((value) => ({ value, label: tf(`groupOption.${value}`) }))}
        />
      </FilterRow>
      {body}
    </ReportPanel>
  );
}

function lineLabelKey(line: RevenueLine): 'reservationFee' | 'ticketStays' | 'reservationStays' {
  if (line.kind === 'reservation_fee') return 'reservationFee';
  return line.credential_kind === 'ticket' ? 'ticketStays' : 'reservationStays';
}

function RevenuePeriods({ report }: { report: RevenueReport }) {
  const t = useTranslations('admin.reports.revenue');
  const tPeriod = useTranslations('admin.reports.reservations');
  const money = useMoney();
  const cell = (cents: number) => <td className={`px-2 py-1 text-right ${cents < 0 ? 'text-danger' : ''}`}>{money(cents)}</td>;
  return (
    <div className="min-w-0 max-h-96 overflow-auto">
      <table className="w-full text-sm tabular-nums">
        <caption className="sr-only">{t('periodsTitle')}</caption>
        <thead>
          <tr>
            <th scope="col" className="px-2 py-1 text-left">{tPeriod('period')}</th>
            <th scope="col" className="px-2 py-1 text-left">{t('line')}</th>
            <th scope="col" className="px-2 py-1 text-right">{t('paymentsLabel')}</th>
            <th scope="col" className="px-2 py-1 text-right">{t('gross')}</th>
            <th scope="col" className="px-2 py-1 text-right">{t('refunds')}</th>
            <th scope="col" className="px-2 py-1 text-right">{t('net')}</th>
          </tr>
        </thead>
        <tbody>
          {report.periods.flatMap((period) =>
            period.lines.map((line, index) => (
              <tr key={`${period.period_start}:${line.kind}:${line.credential_kind ?? ''}`} className="border-t border-hairline">
                {index === 0 ? (
                  <th scope="rowgroup" rowSpan={period.lines.length} className="px-2 py-1 text-left align-top font-normal">{periodLabel(period)}</th>
                ) : null}
                <td className="px-2 py-1">{t(lineLabelKey(line))}</td>
                <td className="px-2 py-1 text-right">{line.payments}</td>
                {cell(line.gross_cents)}
                {cell(line.refunds_cents)}
                {cell(line.net_cents)}
              </tr>
            )),
          )}
        </tbody>
      </table>
    </div>
  );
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
      {'periods' in summary ? <RevenuePeriods report={summary} /> : null}
    </div>
  );
}

/** The cash-basis revenue summary: money in by its payment date, refunds out by theirs (M4-25, U2). `csv` is the download slot. */
export function RevenueSection({ range, filters, csv }: { range: ReportRange; filters: RevenueFilters; csv?: ReactNode }) {
  const t = useTranslations('admin.reports.revenue');
  const tf = useTranslations('admin.reports.filters');
  const [draft, setDraft] = useItemFilters('revenue', filters);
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
      <FilterRow>
        <MultiChips
          label={tf('source')}
          value={draft.source}
          onChange={(source) => setDraft({ ...draft, source })}
          options={REVENUE_SOURCES.map((value) => ({ value, label: tf(`sourceOption.${value}`) }))}
        />
        <MultiChips
          label={tf('method')}
          value={draft.method}
          onChange={(method) => setDraft({ ...draft, method })}
          options={REVENUE_METHODS.map((value) => ({ value, label: tf(`methodOption.${value}`) }))}
        />
        <ChoiceSelect
          label={tf('group')}
          value={draft.group}
          onChange={(group) => setDraft({ ...draft, group })}
          options={REVENUE_GROUPS.map((value) => ({ value, label: tf(`groupOption.${value}`) }))}
        />
      </FilterRow>
      {body}
    </ReportPanel>
  );
}
