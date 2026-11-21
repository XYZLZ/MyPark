import type { ReactNode } from 'react';

// Tones follow the approved mockup: danger for a refusal, stale for "try a later time", info for a state to know about.
const TONES = {
  danger: { role: 'alert', box: 'bg-danger-tint', icon: 'bg-danger', title: 'text-danger', mark: '!' },
  stale: { role: 'alert', box: 'bg-status-stale-tint', icon: 'bg-status-stale', title: 'text-status-stale', mark: '!' },
  info: { role: 'status', box: 'bg-brand-sky', icon: 'bg-brand-navy', title: 'text-brand-navy', mark: 'i' },
} as const;

/** A bold title and an explanation, with an optional action. The mark is a text glyph, so the tone is never colour alone. */
export function ReserveNotice({
  tone,
  title,
  children,
  action,
}: {
  tone: keyof typeof TONES;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const { role, box, icon, title: titleClass, mark } = TONES[tone];
  return (
    <div role={role} className={`flex gap-3 rounded-control p-3 text-sm text-ink ${box}`}>
      <span aria-hidden="true" className={`grid size-6 shrink-0 place-items-center rounded-full font-bold text-white ${icon}`}>
        {mark}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <strong className={titleClass}>{title}</strong>
        {children ? <p>{children}</p> : null}
        {action ? <div className="mt-1">{action}</div> : null}
      </div>
    </div>
  );
}
