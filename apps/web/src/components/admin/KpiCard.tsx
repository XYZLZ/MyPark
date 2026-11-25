import type { ReactNode } from 'react';
import { Link } from '@/i18n/navigation';

export type KpiTone = 'navy' | 'open' | 'occupied';

type Props = {
  icon: ReactNode;
  label: string;
  value: number;
  tone: KpiTone;
  /** Share of effective capacity, 0..100, shown as text and as a bar. */
  percent?: number;
  /** An arrow link to the matching list; `linkLabel` is its accessible name. */
  href?: '/admin/reservations';
  linkLabel?: string;
};

// Full class names: Tailwind only keeps what it can read.
const TONES: Record<KpiTone, { card: string; badge: string; bar: string }> = {
  navy: { card: 'bg-brand-sky', badge: 'bg-brand-sky-strong text-brand-navy', bar: 'bg-brand-navy' },
  open: { card: 'bg-status-open-tint', badge: 'bg-status-open text-white', bar: 'bg-status-open' },
  occupied: { card: 'bg-space-occupied-tint', badge: 'bg-space-occupied text-white', bar: 'bg-space-occupied' },
};

const RING = 'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** One dashboard figure (§9.3): icon, number and label, with an optional share bar or arrow link. */
export function KpiCard({ icon, label, value, tone, percent, href, linkLabel }: Props) {
  const look = TONES[tone];
  return (
    <div className={`flex h-full min-w-0 items-center gap-4 rounded-panel p-4 shadow-sm ${look.card}`}>
      <span aria-hidden="true" className={`grid size-14 shrink-0 place-items-center rounded-full ${look.badge}`}>
        {icon}
      </span>
      <dl className="m-0 min-w-0 flex-1">
        <div className="flex flex-col-reverse">
          <dt className="text-sm font-semibold text-ink">{label}</dt>
          <dd className="m-0 flex flex-col">
            <span className="text-4xl leading-tight font-extrabold text-brand-navy tabular-nums">{value}</span>
            {percent === undefined ? null : (
              <span className="flex items-center gap-2">
                <span aria-hidden="true" className="h-2 flex-1 overflow-hidden rounded-full bg-surface">
                  <span className={`block h-full rounded-full ${look.bar}`} style={{ width: `${percent}%` }} />
                </span>
                <span className="text-sm font-bold text-ink tabular-nums">{percent}%</span>
              </span>
            )}
          </dd>
        </div>
      </dl>
      {href && linkLabel ? (
        <Link
          href={href}
          aria-label={linkLabel}
          className={`grid size-11 shrink-0 place-items-center rounded-full text-brand-navy outline-none hover:bg-brand-sky-strong ${RING}`}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </Link>
      ) : null}
    </div>
  );
}
