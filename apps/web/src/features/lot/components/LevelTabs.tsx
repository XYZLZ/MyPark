import type { LevelView } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useRef, type KeyboardEvent } from 'react';

/** The id of a level's tab, derived from the panel id it controls so the panel can name itself after the selected tab. */
export const levelTabId = (controls: string, code: string) => `${controls}-tab-${code}`;

/**
 * The level switcher (design §7.1, D15): a tablist with a roving tabindex. Arrow keys, Home and End
 * move focus and select (automatic activation). Tabs wrap onto more rows and never scroll sideways;
 * a long name breaks inside its tab.
 */
export function LevelTabs({
  levels,
  selected,
  onSelect,
  controls,
}: {
  levels: readonly LevelView[];
  selected: string;
  onSelect: (code: string) => void;
  /** The id of the tab panel the tabs control. */
  controls: string;
}) {
  const t = useTranslations('spaces');
  const tHome = useTranslations('home'); // web-only copy: `spaces` is shared with mobile
  const tabs = useRef(new Map<string, HTMLButtonElement>());

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = levels.findIndex((level) => level.code === selected);
    let next: number;
    if (event.key === 'ArrowRight') next = (index + 1) % levels.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + levels.length) % levels.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = levels.length - 1;
    else return;
    event.preventDefault();
    const target = levels[next]!;
    onSelect(target.code);
    tabs.current.get(target.code)?.focus();
  }

  return (
    <div role="tablist" aria-label={tHome('levelsLabel')} onKeyDown={onKeyDown} className="mb-3 flex flex-wrap gap-2">
      {levels.map((level) => {
        const active = level.code === selected;
        return (
          <button
            key={level.code}
            ref={(node) => {
              if (node) tabs.current.set(level.code, node);
              else tabs.current.delete(level.code);
            }}
            id={levelTabId(controls, level.code)}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={controls}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(level.code)}
            className={`min-h-11 max-w-full min-w-0 rounded-control px-4 py-1.5 text-sm font-bold break-words outline-none focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)] ${
              active ? 'bg-brand-navy text-white' : 'bg-brand-sky text-brand-navy'
            }`}
          >
            {t('levelTab', { name: level.name, first: level.first, last: level.last })}
          </button>
        );
      })}
    </div>
  );
}
