'use client';

import type { Reservation } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatDate } from '@/lib/format/time';
import { RefundLine } from './RefundLine';
import { ReservationStatusPill } from './ReservationStatusPill';
import { StaySummary } from './StaySummary';

const COLUMNS = ['date', 'arrival', 'vehicle', 'status', 'fee', 'refund', 'stay'] as const;
const NONE = '—';

/**
 * The past reservations, most recent first. The table scrolls inside its own region (so the page never
 * overflows at 360 px) and the region is focusable, so a keyboard can reach the hidden columns.
 */
export function HistoryTable({
  items,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  items: Reservation[];
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  const t = useTranslations('reservations');
  const money = useTranslations('money');
  const locale = useLocale() as Locale;

  return (
    <div>
      <div role="region" aria-label={t('history')} tabIndex={0} className="overflow-x-auto rounded-control outline-none focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)]">
        <table className="w-full min-w-170 border-collapse text-left text-sm">
          <caption className="pb-2 text-left text-[13px] text-ink-muted">{t('table.caption')}</caption>
          <thead>
            <tr>
              {COLUMNS.map((column) => (
                <th key={column} scope="col" className="whitespace-nowrap bg-brand-sky p-2.5 text-xs font-bold uppercase tracking-wider text-brand-navy">
                  {t(`table.${column}`)}
                </th>
              ))}
              <th scope="col" className="bg-brand-sky p-2.5">
                <span className="sr-only">{t('table.view')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => {
              const date = formatDate(r.arrival_at, locale);
              return (
                <tr key={r.id} className="border-b border-hairline align-top">
                  <th scope="row" className="whitespace-nowrap p-2.5 font-normal">
                    {date}
                  </th>
                  <td className="whitespace-nowrap p-2.5">{formatClock(r.arrival_at, locale)}</td>
                  <td className="p-2.5 font-plate tracking-wider">{r.vehicle.plate_display}</td>
                  <td className="p-2.5">
                    <ReservationStatusPill status={r.status} />
                  </td>
                  <td className="whitespace-nowrap p-2.5">
                    {r.status === 'expired_unpaid' ? NONE : formatMoney(r.fee_cents, locale, (amount) => money('dop', { amount }))}
                  </td>
                  <td className="p-2.5">
                    <RefundLine reservation={r} empty={NONE} />
                  </td>
                  <td className="p-2.5">{r.stay ? <StaySummary stay={r.stay} empty={NONE} /> : NONE}</td>
                  <td className="p-2.5">
                    <Link
                      href={`/reservations/${encodeURIComponent(r.id)}`}
                      aria-label={t('table.viewDate', { date })}
                      className="font-semibold text-brand-navy underline underline-offset-2"
                    >
                      {t('table.view')}
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {hasMore ? (
        <Button variant="quiet" className="mt-2" loading={loadingMore} loadingLabel={t('loading')} onClick={onLoadMore}>
          {t('loadMore')}
        </Button>
      ) : null}
    </div>
  );
}
