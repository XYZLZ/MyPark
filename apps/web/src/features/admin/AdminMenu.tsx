'use client';

import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { LogoutButtons } from '@/features/profile/LogoutButtons';

/** Header menu: the admin's name opens a panel with sign out. Escape closes it and returns focus to the button. */
export function AdminMenu({ name }: { name: string }) {
  const t = useTranslations('admin.menu');
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  return (
    <div
      className="relative"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        setOpen(false);
        buttonRef.current?.focus();
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={t('label', { name })}
        onClick={() => setOpen((value) => !value)}
        className="min-h-11 rounded-xl border border-brand-navy/30 px-4 font-semibold text-brand-navy outline-none hover:bg-brand-navy/5 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-navy"
      >
        {name}
      </button>
      <div id={panelId} hidden={!open} className="absolute right-0 z-40 mt-2 grid min-w-48 gap-1 rounded-xl border border-brand-navy/20 bg-surface p-2 shadow-lg">
        <LogoutButtons scope="this" />
      </div>
    </div>
  );
}
