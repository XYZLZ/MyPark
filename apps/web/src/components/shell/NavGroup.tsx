import { useId, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { NavIcon } from './NavIcon';
import type { NavItem } from './nav-items';
import { SIDEBAR_ITEM_CLASS } from './sidebar-item';

/**
 * A collapsible sidebar group: a disclosure button over its list of links. The list stays in the
 * DOM and is `hidden` when closed, so `aria-controls` always points at an element.
 */
export function NavGroup({
  item,
  open,
  onToggle,
  active,
  children,
}: {
  item: NavItem;
  open: boolean;
  onToggle: () => void;
  active: boolean;
  children: ReactNode;
}) {
  const t = useTranslations('common');
  const id = useId();
  const buttonId = `${id}-button`;
  const listId = `${id}-list`;
  return (
    <div className="grid gap-1.5">
      <button
        id={buttonId}
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        data-active={active}
        onClick={onToggle}
        className={`${SIDEBAR_ITEM_CLASS} cursor-pointer data-[active=true]:font-bold`}
      >
        <NavIcon name={item.key} />
        <span className="flex-1">{t(`nav.${item.key}`)}</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className={`size-4 shrink-0 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <div id={listId} role="group" aria-labelledby={buttonId} hidden={!open} className="grid gap-1.5">
        {children}
      </div>
    </div>
  );
}
