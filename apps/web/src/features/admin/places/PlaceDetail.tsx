'use client';

import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/i18n/navigation';
import { getPlace } from '../api';
import { adminKeys } from '../keys';
import { PlaceAttendants } from './PlaceAttendants';
import { PlacePasses } from './PlacePasses';

/** Where the attendants sign in: the page of the web app they are sent to. */
function CheckInLink() {
  const t = useTranslations('admin.places.detail.link');
  const locale = useLocale();
  const path = `/${locale}/attendant/login`;
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  async function copy() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 3000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section aria-labelledby="place-link-heading" className="min-w-0 rounded-panel bg-surface p-4 shadow-sm sm:p-6">
      <h2 id="place-link-heading" className="text-lg font-semibold">
        {t('title')}
      </h2>
      <p className="mt-1 mb-3 text-sm text-ink-muted">{t('hint')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <code className="min-w-0 break-all rounded-control bg-brand-sky px-3 py-2 font-mono text-sm">{path}</code>
        <Button variant="outline" onClick={() => void copy()}>
          {copied ? t('copied') : t('copy')}
        </Button>
        <p role="status" className="sr-only">
          {copied ? t('copied') : ''}
        </p>
      </div>
    </section>
  );
}

/**
 * One alternate place (design §7.7): its live counts, its passes, its attendants. A retired place is
 * read-only (no invitation) but keeps its passes and the void action; an inactive one takes no new attendant.
 */
export function PlaceDetail({ id }: { id: string }) {
  const t = useTranslations('admin.places.detail');
  const tTable = useTranslations('admin.table');
  const query = useQuery({ queryKey: adminKeys.place(id), queryFn: ({ signal }) => getPlace(id, signal) });
  const place = query.data;

  const back = (
    <Link href="/admin/settings/places" className="mb-3 inline-block rounded-control font-semibold text-brand-primary underline-offset-2 outline-none hover:underline focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)]">
      {t('back')}
    </Link>
  );

  if (query.status === 'pending') {
    return (
      <div>
        {back}
        <div role="status" aria-label={t('loading')} className="grid gap-2">
          <Skeleton />
          <Skeleton />
        </div>
      </div>
    );
  }
  if (query.status === 'error') {
    return (
      <div>
        {back}
        <Banner tone="error">
          <p>{t('error')}</p>
          <Button variant="outline" className="mt-3" onClick={() => void query.refetch()}>
            {tTable('retry')}
          </Button>
        </Banner>
      </div>
    );
  }
  if (!place) {
    return (
      <div>
        {back}
        <Banner tone="error">{t('notFound')}</Banner>
      </div>
    );
  }

  const retired = place.retired_at !== null;
  return (
    <div>
      {back}
      <PageHeader title={place.name} />
      <p aria-live="polite" className="mb-4 font-semibold tabular-nums">
        {t('counts', { inside: place.inside, issued: place.issued_today, capacity: place.capacity })}
      </p>
      {retired || !place.active ? (
        <Banner tone="status">{t(retired ? 'retiredNotice' : 'inactiveNotice')}</Banner>
      ) : null}
      <div className="grid gap-6">
        <PlacePasses place={place} />
        <PlaceAttendants place={place} canInvite={!retired && place.active} />
        {retired ? null : <CheckInLink />}
      </div>
    </div>
  );
}
