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

const HATCH =
  'repeating-linear-gradient(45deg, var(--color-surface) 0 3px, var(--color-hairline) 3px 5px)';

const BAY = 'relative block aspect-[3/4] w-full rounded-[3px]';

/** The bay drawing for a state. A fourth state ("reserved", slice 2) is one more case here. */
function Bay({ state }: { state: SpaceState['state'] }) {
  switch (state) {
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
 * access mark. Not interactive: the grid is hidden from assistive tech.
 */
export function SpaceCell({ space }: { space: SpaceState }) {
  return (
    <i data-code={space.code} data-state={space.state} data-kind={space.kind} className="relative flex min-w-0 flex-col items-stretch gap-0.5">
      <Bay state={space.state} />
      {space.kind === 'accessible' ? <AccessMark /> : null}
      <span title={space.code} className="block text-center text-xs leading-tight font-medium break-all text-ink tabular-nums">
        {space.code}
      </span>
    </i>
  );
}
