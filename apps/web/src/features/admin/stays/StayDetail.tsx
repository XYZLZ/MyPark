'use client';

import { ApiError, type AdminStayDetail } from '@mypark/contracts';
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
import { getStay } from '../api';
import { adminKeys } from '../keys';
import { PaymentRow } from '../reservations/ReservationDetail';
import { StayActions } from './StayActions';

const PANEL = 'min-w-0 rounded-panel bg-surface p-5 shadow-sm';
const LINK =
  'rounded-control text-sm font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';
const FLAG = 'inline-flex rounded-full bg-status-stale-tint px-2.5 py-1 text-sm font-bold text-status-stale';

/** One stay for the admin: times, flags, amount due now, payments, with force-close and lost ticket. */
export function StayDetail({ id }: { id: string }) {
  const t = useTranslations('admin.stays');
  const tr: Translator = useTranslations();
  const query = useQuery({
    queryKey: adminKeys.stay(id),
    queryFn: ({ signal }) => getStay(id, signal),
  });

  let body: ReactNode;
  if (query.data) body = <DetailView stay={query.data} />;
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
      <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
        <Skeleton className="h-8 w-1/3" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Link href="/admin/stays" className={`${LINK} self-start`}>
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

function DetailView({ stay: s }: { stay: AdminStayDetail }) {
  const t = useTranslations('admin.stays');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
  const money = (cents: number) => formatMoney(cents, locale, (amount) => tMoney('dop', { amount }));
  const when = (at: string) => `${formatDate(at, locale)}, ${formatClock(at, locale)}`;
  const maybe = (at: string | null) => (at ? when(at) : '—');

  return (
    <>
      <PageHeader title={`${t('detailTitle')} ${s.id.slice(0, 8)}`} action={<StayActions stay={s} />} />
      <section aria-label={t('detailTitle')} className={PANEL}>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <AdminStatusPill kind="stay" status={s.status} />
          {s.lost_ticket ? <span className={FLAG}>{t('flags.lostTicket')}</span> : null}
          {s.closed_by_admin ? <span className={FLAG}>{t('flags.closedByAdmin')}</span> : null}
        </div>
        <dl className="m-0 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label={t('detail.credential')}>{t(`credential.${s.credential_kind}`)}</Field>
          <Field label={t('detail.plate')}>{s.plate_display ?? '—'}</Field>
          {s.credential_kind === 'employee_card' ? <Field label={t('detail.employeeCode')}>{s.employee_code ?? '—'}</Field> : null}
          {s.reservation_id ? (
            <Field label={t('detail.reservation')}>
              <Link href={`/admin/reservations/${s.reservation_id}`} className={LINK}>
                {s.reservation_id.slice(0, 8)}
              </Link>
            </Field>
          ) : null}
          <Field label={t('detail.amountDue')}>{s.amount_due_cents === null ? '—' : money(s.amount_due_cents)}</Field>
          <Field label={t('detail.accepted')}>{when(s.accepted_at)}</Field>
          <Field label={t('detail.entered')}>{maybe(s.entered_at)}</Field>
          <Field label={t('detail.paid')}>{maybe(s.paid_at)}</Field>
          <Field label={t('detail.exitDeadline')}>{maybe(s.exit_deadline_at)}</Field>
          <Field label={t('detail.exited')}>{maybe(s.exited_at)}</Field>
          <Field label={t('detail.voided')}>{maybe(s.voided_at)}</Field>
        </dl>
      </section>

      <section aria-labelledby="admin-stay-payments" className={PANEL}>
        <h2 id="admin-stay-payments" className="mb-3 text-lg font-bold text-brand-navy">
          {t('payments.title')}
        </h2>
        {s.payments.length === 0 ? (
          <p className="text-sm text-ink-muted">{t('payments.none')}</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {s.payments.map((p) => (
              <PaymentRow key={p.id} payment={p} money={money} when={when} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
