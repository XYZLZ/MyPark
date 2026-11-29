'use client';

import { ApiError, type AlertDetail } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, type ReactNode } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatClock, formatDate } from '@/lib/format/time';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { getAlert } from '../api';
import { adminKeys } from '../keys';
import { alertTitleKey, RESOLUTION_NOTE_KEYS } from './alert-copy';
import { AlertFields } from './AlertFields';
import { RefundAction } from './RefundAction';
import { ResolveAction } from './ResolveAction';

const PANEL = 'min-w-0 rounded-panel bg-surface p-5 shadow-sm';
const LINK =
  'rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** One alert (§9.4): what it says, its details, who resolved it, and the resolve and refund actions. */
export function AlertDetailView({ id }: { id: string }) {
  const t = useTranslations('admin.alerts');
  const tr: Translator = useTranslations();
  const query = useQuery({ queryKey: adminKeys.alert(id), queryFn: ({ signal }) => getAlert(id, signal) });

  let body: ReactNode;
  if (query.data) body = <DetailBody alert={query.data} />;
  else if (query.isError) {
    body = (
      <div className="flex flex-col items-start gap-3">
        <Banner tone="error">{query.error instanceof ApiError ? translateError(tr, query.error) : t('errorDetail')}</Banner>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t('retry')}
        </Button>
      </div>
    );
  } else {
    body = (
      <div role="status" aria-label={t('loadingDetail')} className="flex flex-col gap-3">
        <Skeleton className="h-8 w-1/3" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Link href="/admin/alerts" className={`${LINK} self-start text-sm`}>
        {t('back')}
      </Link>
      {body}
    </div>
  );
}

function DetailBody({ alert }: { alert: AlertDetail }) {
  const t = useTranslations();
  const tA = useTranslations('admin.alerts');
  const resolutionNote = (note: string | null) => {
    return note !== null && Object.hasOwn(RESOLUTION_NOTE_KEYS, note) ? tA(`notes.${RESOLUTION_NOTE_KEYS[note]}`) : note;
  };
  const locale = useLocale() as Locale;
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const when = (at: string) => `${formatDate(at, locale)}, ${formatClock(at, locale)}`;
  const open = alert.state === 'open';
  const stayId = alert.stay_id ?? alert.details.stay_id ?? null;
  // After an action the button that had focus may be gone: land on the title.
  const settle = () => titleRef.current?.focus();

  return (
    <>
      <PageHeader title={t(alertTitleKey(alert.kind, alert.reason))} titleRef={titleRef} />
      <section aria-label={tA('detailsHeading')} className={`${PANEL} flex flex-col gap-4`}>
        <p className="text-sm text-ink-muted tabular-nums">
          <span className="font-semibold text-ink">{tA(open ? 'stateOpen' : 'stateResolved')}</span> · {tA(open ? 'openedSince' : 'opened', { at: when(alert.opened_at) })}
        </p>
        <AlertFields details={alert.details} />
        {open ? <Notes alert={alert} stayId={stayId} /> : null}
      </section>
      {open ? null : (
        <section className={PANEL}>
          <h2 className="mb-2 text-base font-bold text-ink">{tA('resolution.heading')}</h2>
          <p className="break-words text-ink">
            {alert.resolved_by ? tA('resolvedBy', { email: alert.resolved_by.email }) : tA('resolvedAuto')}
            {alert.resolved_at ? ` · ${when(alert.resolved_at)}` : ''}
          </p>
          <dl className="mt-3">
            <dt className="text-sm text-ink-muted">{tA('resolution.note')}</dt>
            <dd className="m-0 font-semibold break-words whitespace-pre-wrap text-ink">{resolutionNote(alert.resolution_note) ?? tA('resolution.noNote')}</dd>
          </dl>
        </section>
      )}
      {/* One stable tree: a refetch that resolves the alert must not unmount an open dialog or its error. */}
      <div className={open ? `${PANEL} flex flex-wrap items-center gap-3` : 'contents'}>
        <ResolveAction alert={alert} onDone={settle} />
        <RefundAction alert={alert} onDone={settle} />
      </div>
    </>
  );
}

/** Hints that depend on the kind: the U3 overrun warning, the U4 apply hint and the F23 refund hint. */
function Notes({ alert, stayId }: { alert: AlertDetail; stayId: string | null }) {
  const t = useTranslations('admin.alerts.notes');
  const cls = 'min-w-0 text-sm font-semibold break-words text-status-stale';
  return (
    <>
      {alert.kind === 'stay_overrun' ? (
        <p className={cls}>
          {t('stayOverrun')}{' '}
          {stayId ? (
            <Link href={`/admin/stays/${stayId}`} className={LINK}>
              {t('stayLink')}
            </Link>
          ) : null}
        </p>
      ) : null}
      {alert.reason === 'apply_failed' ? <p className={cls}>{t('applyFailed')}</p> : null}
      {alert.reason === 'max_attempts' ? <p className={cls}>{t('maxAttempts')}</p> : null}
    </>
  );
}
