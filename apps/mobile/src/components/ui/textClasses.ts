/*
 * Uniwind does not let the later class in `className` win: per style property it keeps the rule that comes
 * last in the generated Tailwind CSS. There `text-ink` follows `text-brand-*`, `text-danger` and
 * `text-disabled-ink`, and `text-base` follows `text-3xl`, so a component default placed next to a caller's
 * class would override it on device. Components drop their default whenever the caller sets its own.
 * Classes with a variant prefix (`active:`, `dark:`) only apply in that state, so they never count.
 */

/** Theme sizes (`text-sm`, also `text-sm/6`) and arbitrary lengths (`text-[13px]`, `text-[length:…]`). */
const SIZE = /^text-(?:xs|sm|base|lg|[2-9]?xl|\[(?:length:[^\]]+|\d*\.?\d+(?:px|rem|em)?)\])(?:\/\S+)?$/;
/** `text-*` utilities that set neither the color nor the size. */
const OTHER = /^text-(?:left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip|shadow(?:-\S+)?)$/;

/** Strips the important marker, prefix (`!text-sm`) or suffix (`text-sm!`). */
const bare = (c: string) => c.replace(/^!/, '').replace(/!$/, '');

// Both checks anchor on `text-`, so a prefixed class (`active:text-white`) is neither.
export function isTextSize(c: string): boolean {
  return SIZE.test(bare(c));
}

export function isTextColor(c: string): boolean {
  const b = bare(c);
  return b.startsWith('text-') && !SIZE.test(b) && !OTHER.test(b);
}

/** The defaults the caller does not override, then the caller's classes, as one className. */
export function withTextDefaults(defaults: { size: string; color: string }, className: string | undefined): string {
  const own = className ? className.split(/\s+/).filter(Boolean) : [];
  return [
    own.some(isTextSize) ? null : defaults.size,
    own.some(isTextColor) ? null : defaults.color,
    ...own,
  ]
    .filter(Boolean)
    .join(' ');
}
