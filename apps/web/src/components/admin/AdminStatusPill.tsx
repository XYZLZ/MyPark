import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { AdminDevice, AdminSpace, AdminStay, AdminUserSummary, EmployeeCard, LotClosure, ReservationStatus, TariffVersion } from '@mypark/contracts';
import { ReservationStatusPill } from '@/features/reservations/components/ReservationStatusPill';

type Props =
  | { kind: 'reservation'; status: ReservationStatus }
  | { kind: 'stay'; status: AdminStay['status'] }
  | { kind: 'closure'; status: LotClosure['state'] }
  | { kind: 'space'; status: AdminSpace['status'] }
  | { kind: 'user'; status: AdminUserSummary['status'] }
  | { kind: 'device'; status: AdminDevice['status'] }
  | { kind: 'card'; status: EmployeeCard['status'] }
  | { kind: 'version'; status: TariffVersion['state'] }
  | { kind: 'invite'; status: 'pending_verification' | 'active' | 'suspended' };

const OPEN = 'bg-status-open-tint text-status-open';
const STALE = 'bg-status-stale-tint text-status-stale';
const NAVY = 'bg-brand-sky-strong text-brand-navy';
const CLOSED = 'bg-status-closed-tint text-status-closed';

const CIRCLE = <circle cx="12" cy="12" r="9" />;
const CHECK = (
  <>
    {CIRCLE}
    <path d="m8 12.5 3 3 5-6" />
  </>
);
const CLOCK = (
  <>
    {CIRCLE}
    <path d="M12 7v5l3 2" />
  </>
);
const CROSS = (
  <>
    {CIRCLE}
    <path d="m6 6 12 12" />
  </>
);
const DOT = (
  <>
    {CIRCLE}
    <circle cx="12" cy="12" r="3" fill="currentColor" />
  </>
);
const OFF = (
  <>
    {CIRCLE}
    <path d="M8 12h8" />
  </>
);

type Look = { tone: string; icon: ReactNode };

const LOOKS = {
  stay: {
    entry_pending: { tone: STALE, icon: CLOCK },
    active: { tone: NAVY, icon: DOT },
    paid: { tone: OPEN, icon: CHECK },
    exited: { tone: CLOSED, icon: CHECK },
    voided: { tone: CLOSED, icon: CROSS },
  },
  closure: {
    upcoming: { tone: STALE, icon: CLOCK },
    active: { tone: NAVY, icon: DOT },
    past: { tone: CLOSED, icon: CHECK },
    cancelled: { tone: CLOSED, icon: CROSS },
  },
  space: {
    free: { tone: OPEN, icon: CHECK },
    occupied: { tone: NAVY, icon: DOT },
    out_of_service: { tone: CLOSED, icon: OFF },
  },
  user: {
    pending_verification: { tone: STALE, icon: CLOCK },
    active: { tone: OPEN, icon: CHECK },
    suspended: { tone: CLOSED, icon: OFF },
    deleted: { tone: CLOSED, icon: CROSS },
  },
  card: {
    active: { tone: OPEN, icon: CHECK },
    revoked: { tone: CLOSED, icon: CROSS },
  },
  device: {
    active: { tone: OPEN, icon: CHECK },
    revoked: { tone: CLOSED, icon: CROSS },
  },
  // A tariff or policy version, as the server computes its state.
  version: {
    current: { tone: OPEN, icon: CHECK },
    scheduled: { tone: STALE, icon: CLOCK },
    superseded: { tone: CLOSED, icon: CROSS },
    past: { tone: CLOSED, icon: OFF },
  },
  // An invited admin is pending until they accept the invitation.
  invite: {
    pending_verification: { tone: STALE, icon: CLOCK },
    active: { tone: OPEN, icon: CHECK },
    suspended: { tone: CLOSED, icon: OFF },
  },
} satisfies Record<string, Record<string, Look>>;

/** Icon plus text on a status tint, never color alone. Reservations reuse the driver's pill. */
export function AdminStatusPill(props: Props) {
  const t = useTranslations('admin.common.status');
  if (props.kind === 'reservation') return <ReservationStatusPill status={props.status} />;
  const look = (LOOKS[props.kind] as Record<string, Look>)[props.status]!;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-sm font-bold ${look.tone}`}>
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        {look.icon}
      </svg>
      {t(`${props.kind}.${props.status}`)}
    </span>
  );
}
