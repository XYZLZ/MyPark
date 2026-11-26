'use client';

import { ApiError, type AdminUserDetail } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatDate } from '@/lib/format/time';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { getUser } from '../api';
import { adminKeys } from '../keys';
import { SuspendAction } from './SuspendAction';

const PANEL = 'min-w-0 rounded-panel bg-surface p-5 shadow-sm';
const LINK =
  'rounded-control text-sm font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';
const TH = 'whitespace-nowrap bg-brand-sky p-2.5 text-xs font-bold uppercase tracking-wider text-brand-navy';
const FLAG = 'inline-flex rounded-full bg-status-stale-tint px-2.5 py-1 text-sm font-bold text-status-stale';
const REGION = 'overflow-x-auto rounded-control outline-none focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)]';

/** One driver for the admin: profile, no-show block, vehicles and recent reservations, with suspend and reactivate. */
export function UserDetail({ id }: { id: string }) {
  const t = useTranslations('admin.users');
  const tr: Translator = useTranslations();
  const query = useQuery({
    queryKey: adminKeys.user(id),
    queryFn: ({ signal }) => getUser(id, signal),
  });

  let body: ReactNode;
  if (query.data) body = <DetailView user={query.data} />;
  else if (query.isError) {
    body = (
      <div className="flex flex-col items-start gap-3">
        <Banner tone="error">{query.error instanceof ApiError ? translateError(tr, query.error) : t('error')}</Banner>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t('retry')}
        </Button>
      </div>
    );
  } else {
    body = (
      <div role="status" aria-label={t('detailLoading')} className="flex flex-col gap-3">
        <Skeleton className="h-8 w-1/3" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Link href="/admin/users" className={`${LINK} self-start`}>
        {t('back')}
      </Link>
      {body}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className="m-0 font-semibold break-words text-ink">{children}</dd>
    </div>
  );
}

function DetailView({ user: u }: { user: AdminUserDetail }) {
  const t = useTranslations('admin.users');
  const locale = useLocale() as Locale;
  const when = (at: string) => `${formatDate(at, locale)}, ${formatClock(at, locale)}`;

  return (
    <>
      <PageHeader title={`${u.first_name} ${u.last_name}`} action={<SuspendAction user={u} />} />
      <section aria-label={t('profile.title')} className={PANEL}>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <AdminStatusPill kind="user" status={u.status} />
          {u.reservation_blocked_until ? <span className={FLAG}>{t('block.title')}</span> : null}
        </div>
        <dl className="m-0 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label={t('profile.email')}>{u.email ?? t('deletedAccount')}</Field>
          <Field label={t('profile.phone')}>{u.phone ?? '—'}</Field>
          <Field label={t('profile.locale')}>{t(`locale.${u.locale}`)}</Field>
          <Field label={t('profile.verified')}>{u.email_verified_at ? when(u.email_verified_at) : t('profile.notVerified')}</Field>
          <Field label={t('profile.created')}>{when(u.created_at)}</Field>
          <Field label={t('block.title')}>
            {u.reservation_blocked_until ? t('block.until', { date: when(u.reservation_blocked_until) }) : t('block.none')}
          </Field>
        </dl>
      </section>

      <section aria-labelledby="admin-user-vehicles" className={PANEL}>
        <h2 id="admin-user-vehicles" className="mb-3 text-lg font-bold text-brand-navy">
          {t('vehicles.title')}
        </h2>
        {u.vehicles.length === 0 ? <p className="text-sm text-ink-muted">{t('vehicles.none')}</p> : <VehiclesTable user={u} />}
      </section>

      <section aria-labelledby="admin-user-reservations" className={PANEL}>
        <h2 id="admin-user-reservations" className="mb-3 text-lg font-bold text-brand-navy">
          {t('reservations.title')}
        </h2>
        {u.reservations.length === 0 ? <p className="text-sm text-ink-muted">{t('reservations.none')}</p> : <ReservationsTable user={u} />}
      </section>
    </>
  );
}

function VehiclesTable({ user }: { user: AdminUserDetail }) {
  const t = useTranslations('admin.users.vehicles');
  return (
    <div role="region" aria-label={t('title')} tabIndex={0} className={REGION}>
      <table className="w-full min-w-120 border-collapse text-left text-sm">
        <caption className="sr-only">{t('title')}</caption>
        <thead>
          <tr>
            {(['plate', 'make', 'model', 'color'] as const).map((column) => (
              <th key={column} scope="col" className={TH}>
                {t(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {user.vehicles.map((v) => (
            <tr key={v.id} className="border-b border-hairline">
              <th scope="row" className="p-2.5 text-left font-bold tabular-nums">
                {v.plate_display}
              </th>
              <td className="p-2.5">{v.make ?? '—'}</td>
              <td className="p-2.5">{v.model ?? '—'}</td>
              <td className="p-2.5">{v.color ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReservationsTable({ user }: { user: AdminUserDetail }) {
  const t = useTranslations('admin.users.reservations');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
  return (
    <div role="region" aria-label={t('caption')} tabIndex={0} className={REGION}>
      <table className="w-full min-w-170 border-collapse text-left text-sm">
        <caption className="sr-only">{t('caption')}</caption>
        <thead>
          <tr>
            {(['code', 'plate', 'arrival', 'status', 'fee'] as const).map((column) => (
              <th key={column} scope="col" className={TH}>
                {t(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {user.reservations.map((r) => (
            <tr key={r.id} className="border-b border-hairline align-middle">
              <th scope="row" className="p-2.5 text-left font-normal">
                <Link href={`/admin/reservations/${r.id}`} className={`${LINK} font-mono`}>
                  {r.id.slice(0, 8)}
                </Link>
              </th>
              <td className="whitespace-nowrap p-2.5 font-bold tabular-nums">{r.plate_display}</td>
              <td className="whitespace-nowrap p-2.5 tabular-nums">{`${formatDate(r.arrival_at, locale)}, ${formatClock(r.arrival_at, locale)}`}</td>
              <td className="p-2.5">
                <AdminStatusPill kind="reservation" status={r.status} />
              </td>
              <td className="whitespace-nowrap p-2.5 tabular-nums">{formatMoney(r.fee_cents, locale, (amount) => tMoney('dop', { amount }))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
