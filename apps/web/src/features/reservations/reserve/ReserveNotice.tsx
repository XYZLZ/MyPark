import type { ReactNode, Ref } from 'react';

// Tones follow the approved mockup: danger for a refusal, stale for "try a later time", info for a state
// to know about, closed for a time that ran out.
const TONES = {
  danger: { role: 'alert', box: 'bg-danger-tint', icon: 'bg-danger', title: 'text-danger', mark: '!' },
  stale: { role: 'alert', box: 'bg-status-stale-tint', icon: 'bg-status-stale', title: 'text-status-stale', mark: '!' },
  info: { role: 'status', box: 'bg-brand-sky', icon: 'bg-brand-navy', title: 'text-brand-navy', mark: 'i' },
  closed: { role: 'alert', box: 'bg-status-closed-tint', icon: 'bg-status-closed', title: 'text-status-closed', mark: '!' },
} as const;

/**
 * A bold title and an explanation, with an optional action. The mark is a text glyph, so the tone is
 * never colour alone. `titleRef` makes the title focusable by script, so a result can move focus there.
 */
export function ReserveNotice({
  tone,
  title,
  children,
  action,
  role,
  titleRef,
}: {
  tone: keyof typeof TONES;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  role?: 'alert' | 'status';
  titleRef?: Ref<HTMLElement>;
}) {
  const { role: toneRole, box, icon, title: titleClass, mark } = TONES[tone];
  return (
    <div role={role ?? toneRole} className={`flex gap-3 rounded-control p-3 text-sm text-ink ${box}`}>
      <span aria-hidden="true" className={`grid size-6 shrink-0 place-items-center rounded-full font-bold text-white ${icon}`}>
        {mark}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <strong ref={titleRef} tabIndex={titleRef ? -1 : undefined} className={`outline-none ${titleClass}`}>
          {title}
        </strong>
        {children ? <p>{children}</p> : null}
        {action ? <div className="mt-1">{action}</div> : null}
      </div>
    </div>
  );
}
