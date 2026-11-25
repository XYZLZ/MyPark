import { useTranslations } from 'next-intl';

const CAMERAS = [1, 2, 3, 4] as const;

/** Four neutral placeholders: the cameras arrive in phase 2 (M4-3). No photos, nothing that looks live. */
export function CameraTiles() {
  const t = useTranslations('admin.dashboard.cameras');
  return (
    <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0">
      {CAMERAS.map((n) => (
        <li
          key={n}
          className="flex aspect-video min-w-0 flex-col items-center justify-center gap-1 rounded-control bg-surface-sunken p-2 text-center text-sm font-semibold text-ink-muted"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="7" width="13" height="10" rx="2" />
            <path d="m16 11 5-3v8l-5-3" />
          </svg>
          {t('tile', { n })}
        </li>
      ))}
    </ul>
  );
}
