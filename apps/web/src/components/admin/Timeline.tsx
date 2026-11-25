import type { TimelineEvent } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDayMonth } from '@/lib/format/time';

/** A reservation's events, oldest first as the API sends them. The order is the meaning, so it is a list. */
export function Timeline({ events }: { events: TimelineEvent[] }) {
  const t = useTranslations('admin.reservations.timeline');
  const tBy = useTranslations('admin.reservations.by');
  const locale = useLocale() as Locale;
  return (
    <ol className="m-0 list-none p-0">
      {events.map((event, index) => (
        <li
          key={`${event.at}-${event.kind}-${index}`}
          className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 not-first:border-t not-first:border-hairline"
        >
          <time dateTime={event.at} className="min-w-36 text-sm text-ink-muted tabular-nums">
            {formatDayMonth(event.at, locale)} · {formatClock(event.at, locale)}
          </time>
          <span className="font-semibold text-ink">{t(`kind.${event.kind}`)}</span>
          {event.actor ? <span className="text-sm text-ink-muted">{t('actor', { actor: tBy(event.actor) })}</span> : null}
        </li>
      ))}
    </ol>
  );
}
