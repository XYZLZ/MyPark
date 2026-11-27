'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import type { RowAction } from './types';

const FOCUS = 'outline-none focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/**
 * A disclosure, not an ARIA menu: the panel expands inline, because a popup would be clipped by the
 * table's scroll region. Escape closes it and refocuses the trigger. Choosing an item focuses the
 * trigger before `onSelect`, so a dialog opened by the page returns focus to it.
 */
export function RowActions({ name, actions }: { name: string; actions: readonly RowAction[] }) {
  const t = useTranslations('admin.table');
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  if (actions.length === 0) return null;

  return (
    <div
      ref={rootRef}
      onBlur={(event) => {
        // Tabbing out closes the panel. A null target (a click in Safari) is left to the pointerdown listener.
        if (open && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={t('actionsFor', { name })}
        onClick={() => setOpen((value) => !value)}
        className={`min-h-11 rounded-control border border-brand-navy/30 px-3 text-sm font-semibold text-brand-navy hover:bg-brand-sky ${FOCUS}`}
      >
        {t('actions')}
      </button>
      {open ? (
        <div id={panelId} className="mt-2 grid justify-items-start gap-1">
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              aria-label={action.ariaLabel}
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
                action.onSelect();
              }}
              className={`min-h-11 rounded-control px-3 text-left text-sm font-semibold hover:bg-brand-sky ${
                action.tone === 'danger' ? 'text-danger' : 'text-brand-navy'
              } ${FOCUS}`}
            >
              {action.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
