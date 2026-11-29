import type { SpaceState } from '@mypark/contracts';

/** The top-down car: a body in the occupied token with a lighter windscreen (design §9.3). */
export function CarShape({ className = 'absolute inset-[9%_13%] size-auto' }: { className?: string }) {
  return (
    <svg data-shape="car" viewBox="0 0 12 18" aria-hidden="true" focusable="false" className={className} preserveAspectRatio="none">
      <rect x="0" y="0" width="12" height="18" rx="4" className="fill-space-occupied" />
      <rect x="3" y="4" width="6" height="3" rx="0.8" className="fill-surface/80" />
    </svg>
  );
}

/** The access symbol on an accessible space: a wheelchair on a navy disc, so it reads without color. */
export function AccessMark({ className = 'absolute top-0 right-0 size-3.5' }: { className?: string }) {
  return (
    <svg data-shape="access" viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={`rounded-full bg-brand-navy text-white ${className}`}>
      <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="11" cy="5" r="1.2" />
        <path d="M11 8.5v5h4.5l2 4.5M11 11.5h4M8.5 13.5a4.5 4.5 0 1 0 6 6" />
      </g>
    </svg>
  );
}

/** A bookmark on a violet bay: held for a reservation, free to nobody else. The shape carries it, not the color. */
export function ReservedMark({ className = 'absolute inset-[22%_26%] size-auto text-space-reserved' }: { className?: string }) {
  return (
    <svg data-shape="reserved" viewBox="0 0 12 16" aria-hidden="true" focusable="false" className={className} preserveAspectRatio="xMidYMid meet">
      <path d="M1.5 0.75h9a.75.75 0 0 1 .75.75v13.6a.4.4 0 0 1-.64.32L6 12.1l-4.61 3.31a.4.4 0 0 1-.64-.32V1.5A.75.75 0 0 1 1.5.75Z" fill="currentColor" />
    </svg>
  );
}

/** The star on the driver's own space: a disc with a star, so it reads without color. */
export function YoursMark({ className = 'absolute top-0 left-0 size-3.5' }: { className?: string }) {
  return (
    <svg data-shape="yours" viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={`rounded-full bg-space-reserved text-white ${className}`}>
      <path d="m12 4.5 2.2 4.7 5.1.6-3.8 3.5 1 5.1L12 15.8l-4.5 2.6 1-5.1-3.8-3.5 5.1-.6L12 4.5Z" fill="currentColor" />
    </svg>
  );
}

const HATCH =
  'repeating-linear-gradient(45deg, var(--color-surface) 0 3px, var(--color-hairline) 3px 5px)';

const BAY = 'relative block aspect-[3/4] w-full rounded-[3px]';

type BayState = SpaceState['state'] | 'reserved';

/** The bay drawing for a state. */
function Bay({ state }: { state: BayState }) {
  switch (state) {
    case 'reserved':
      return (
        <i className={`${BAY} bg-space-reserved-tint shadow-[inset_0_0_0_2px_var(--color-space-reserved)]`}>
          <ReservedMark />
        </i>
      );
    case 'occupied':
      return (
        <i className={`${BAY} bg-lot-concrete`}>
          <CarShape />
        </i>
      );
    case 'out_of_service':
      return (
        <i
          style={{ backgroundImage: HATCH }}
          className={`${BAY} grid place-items-center text-[0.7rem] leading-none font-extrabold text-ink shadow-[inset_0_0_0_1px_var(--color-ink-muted)]`}
        >
          ×
        </i>
      );
    default:
      return <i className={`${BAY} bg-surface shadow-[inset_0_0_0_2px_var(--color-status-open)]`} />;
  }
}

/**
 * One bay with its code under the drawing. The shape carries the state, not the color: free is an
 * empty green outline, occupied a car, out of service a hatch with an x; an accessible space adds the
 * access mark. A free space held for a reservation is "reserved" (a bookmark on violet); the driver's own
 * space (`highlighted`) adds a ring and a star. Not interactive: the grid is hidden from assistive tech.
 */
export function SpaceCell({ space, highlighted = false }: { space: SpaceState; highlighted?: boolean }) {
  const state: BayState = space.state === 'free' && space.reserved ? 'reserved' : space.state;
  return (
    <i
      data-code={space.code}
      data-state={state}
      data-kind={space.kind}
      data-yours={highlighted ? '' : undefined}
      className={`relative flex min-w-0 flex-col items-stretch gap-0.5 ${highlighted ? 'rounded-[5px] outline-3 outline-offset-1 outline-space-reserved' : ''}`}
    >
      <Bay state={state} />
      {highlighted ? <YoursMark /> : null}
      {space.kind === 'accessible' ? <AccessMark /> : null}
      <span title={space.code} className="block text-center text-xs leading-tight font-medium break-all text-ink tabular-nums">
        {space.code}
      </span>
    </i>
  );
}
