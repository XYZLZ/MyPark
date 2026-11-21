import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { ReservationStatus } from '@mypark/contracts';

// Tones follow design §9: confirmed/completed open, pending stale, checked in navy on sky, ended closed.
const OPEN = 'bg-status-open-tint text-status-open';
const STALE = 'bg-status-stale-tint text-status-stale';
const NAVY = 'bg-brand-sky-strong text-brand-navy';
const CLOSED = 'bg-status-closed-tint text-status-closed';

const ICONS: Record<ReservationStatus, ReactNode> = {
  pending_payment: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  confirmed: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.5 3 3 5-6" />
    </>
  ),
  checked_in: (
    <>
      <path d="M5 11l1.6-4.2A2 2 0 0 1 8.5 5.5h7a2 2 0 0 1 1.9 1.3L19 11" />
      <rect x="3" y="11" width="18" height="6" rx="2" />
      <path d="M5.5 17v2M18.5 17v2" />
    </>
  ),
  completed: (
    <>
      <path d="M6 21V4" />
      <path d="M6 5h11l-2 4 2 4H6" />
    </>
  ),
  cancelled: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m6 6 12 12" />
    </>
  ),
  expired_unpaid: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5M9.5 14.5l5 5M14.5 14.5l-5 5" />
    </>
  ),
  expired_no_show: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m6 6 12 12" />
    </>
  ),
};

const TONES: Record<ReservationStatus, string> = {
  pending_payment: STALE,
  confirmed: OPEN,
  checked_in: NAVY,
  completed: OPEN,
  cancelled: CLOSED,
  expired_unpaid: CLOSED,
  expired_no_show: CLOSED,
};

/** Icon plus text on a tint: the state never rests on color alone (M2B-40). */
export function ReservationStatusPill({ status }: { status: ReservationStatus }) {
  const t = useTranslations('reservations.status');
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-sm font-bold ${TONES[status]}`}>
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        {ICONS[status]}
      </svg>
      {t(status)}
    </span>
  );
}
