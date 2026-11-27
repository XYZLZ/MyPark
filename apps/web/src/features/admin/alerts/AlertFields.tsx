'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';

const LINK =
  'rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

const KNOWN = ['reservation_id', 'stay_id', 'payment_id', 'refund_id', 'occupied', 'sensor_occupied', 'since', 'status', 'live_fee_status', 'reason'] as const;
const isKnown = (key: string): key is (typeof KNOWN)[number] => (KNOWN as readonly string[]).includes(key);

/** The stored details as labelled fields (N15). Unknown keys show as raw key and value; nothing is dropped. */
export function AlertFields({ details }: { details: Record<string, string> }) {
  const t = useTranslations('admin.alerts.fields');
  const locale = useLocale() as Locale;
  const entries = Object.entries(details);
  if (entries.length === 0) return null;

  function value(key: string, raw: string): ReactNode {
    if (key === 'reservation_id')
      return (
        <Link href={`/admin/reservations/${raw}`} className={LINK}>
          {raw}
        </Link>
      );
    if (key === 'stay_id')
      return (
        <Link href={`/admin/stays/${raw}`} className={LINK}>
          {raw}
        </Link>
      );
    if (key === 'since') return `${formatDate(raw, locale)}, ${formatClock(raw, locale)}`;
    return raw;
  }

  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {entries.map(([key, raw]) => (
        <div key={key} className="min-w-0">
          <dt className="text-sm break-words text-ink-muted">{isKnown(key) ? t(key) : key}</dt>
          <dd className="m-0 font-semibold break-words text-ink">{value(key, raw)}</dd>
        </div>
      ))}
    </dl>
  );
}
