'use client';

import { ApiError, type AdminPayment, type AdminReservationDetail } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { AdminStatusPill } from '@/components/admin/AdminStatusPill';
import { Timeline } from '@/components/admin/Timeline';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/i18n/navigation';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { formatClock, formatDate } from '@/lib/format/time';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { getReservation } from '../api';
import { adminKeys } from '../keys';
import { AdminCancel } from './AdminCancel';
import { ArrivalExceptionAction } from './ArrivalExceptionAction';

const PANEL = 'min-w-0 rounded-panel bg-surface p-5 shadow-sm';
const BACK =
  'rounded-control text-sm font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** One reservation for the admin: header, payments, refunds and the timeline, with the cancel action. */
export function ReservationDetail({ id }: { id: string }) {
  const t = useTranslations('admin.reservations');
  const tr: Translator = useTranslations();
  const query = useQuery({
    queryKey: adminKeys.reservation(id),
    queryFn: ({ signal }) => getReservation(id, signal),
  });

  let body: ReactNode;
  if (query.data) body = <DetailView reservation={query.data} />;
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
      <Link href="/admin/reservations" className={`${BACK} self-start`}>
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

function DetailView({ reservation: r }: { reservation: AdminReservationDetail }) {
  const t = useTranslations('admin.reservations');
  const tBy = useTranslations('admin.reservations.by');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;
  const money = (cents: number) => formatMoney(cents, locale, (amount) => tMoney('dop', { amount }));
  const when = (at: string) => `${formatDate(at, locale)}, ${formatClock(at, locale)}`;

  return (
    <>
      <PageHeader
        title={`${t('detailTitle')} ${r.id.slice(0, 8)}`}
        action={
          <div className="flex flex-wrap gap-3">
            <ArrivalExceptionAction reservation={r} />
            <AdminCancel reservation={r} />
          </div>
        }
      />
      <section aria-label={t('detailTitle')} className={PANEL}>
        <div className="mb-4">
          <AdminStatusPill kind="reservation" status={r.status} />
        </div>
        <dl className="m-0 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label={t('detail.arrival')}>{when(r.arrival_at)}</Field>
          <Field label={t('detail.window')}>
            {t('detail.windowRange', { start: formatClock(r.window_start, locale), end: formatClock(r.window_end, locale) })}
          </Field>
          <Field label={t('detail.driver')}>{r.driver ? `${r.driver.first_name} ${r.driver.last_name} · ${r.driver.email}` : t('deletedDriver')}</Field>
          <Field label={t('detail.plate')}>{r.plate_display}</Field>
          <Field label={t('detail.fee')}>{money(r.fee_cents)}</Field>
          <Field label={t('detail.space')}>
            {r.space ? t('detail.spaceValue', { code: r.space.code, level: r.space.level.name, block: r.space.block.name }) : t('detail.noSpace')}
            {r.accessible ? <span className="block text-sm font-normal text-ink-muted">{t('detail.accessible')}</span> : null}
          </Field>
          {r.cancelled_by ? <Field label={t('detail.cancelledBy')}>{tBy(r.cancelled_by)}</Field> : null}
        </dl>
      </section>

      {r.arrival_exception ? <ExceptionSection exception={r.arrival_exception} when={when} /> : null}

      <SpaceHistory history={r.space_history} when={when} />

      <section aria-labelledby="admin-res-payments" className={PANEL}>
        <h2 id="admin-res-payments" className="mb-3 text-lg font-bold text-brand-navy">
          {t('payments.title')}
        </h2>
        {r.payments.length === 0 ? (
          <p className="text-sm text-ink-muted">{t('payments.none')}</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {r.payments.map((p) => (
              <PaymentRow key={p.id} payment={p} money={money} when={when} />
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="admin-res-refunds" className={PANEL}>
        <h2 id="admin-res-refunds" className="mb-3 text-lg font-bold text-brand-navy">
          {t('refunds.title')}
        </h2>
        {r.refunds.length === 0 ? (
          <p className="text-sm text-ink-muted">{t('refunds.none')}</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {r.refunds.map((refund) => (
              <li key={refund.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2 not-first:border-t not-first:border-hairline">
                <span className="font-bold tabular-nums">{money(refund.amount_cents)}</span>
                <span className="font-semibold">{t(`refunds.status.${refund.status}`)}</span>
                <span className="text-sm text-ink-muted">{t(`refunds.reason.${refund.reason}`)}</span>
                <time dateTime={refund.created_at} className="text-sm text-ink-muted tabular-nums">
                  {when(refund.created_at)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="admin-res-timeline" className={PANEL}>
        <h2 id="admin-res-timeline" className="mb-3 text-lg font-bold text-brand-navy">
          {t('timeline.title')}
        </h2>
        <Timeline events={r.timeline} />
      </section>
    </>
  );
}

/** The late-arrival exception an admin logged: who, why, and until when the reopened window runs. */
function ExceptionSection({ exception: e, when }: { exception: NonNullable<AdminReservationDetail['arrival_exception']>; when: (at: string) => string }) {
  const t = useTranslations('admin.arrivalExceptions.section');
  const locale = useLocale() as Locale;
  return (
    <section aria-labelledby="admin-res-exception" className={PANEL}>
      <h2 id="admin-res-exception" className="mb-3 text-lg font-bold text-brand-navy">
        {t('title')}
      </h2>
      <dl className="m-0 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label={t('date')}>{when(e.created_at)}</Field>
        <Field label={t('admin')}>{e.created_by.name}</Field>
        <Field label={t('minutes')}>{e.reopen_minutes}</Field>
        <Field label={t('reason')}>{e.reason}</Field>
      </dl>
      <p className="mt-4 font-semibold text-ink">{t('reopenedUntil', { time: formatClock(e.reopened_window.end, locale) })}</p>
    </section>
  );
}

/** The changes of the assigned space since confirmation, oldest first. The confirm-time assignment is not audited, so an empty list is normal. */
function SpaceHistory({ history, when }: { history: AdminReservationDetail['space_history']; when: (at: string) => string }) {
  const t = useTranslations('admin.reservations.spaceHistory');
  const code = (value: string | null) =>
    value ?? (
      <>
        <span aria-hidden="true">{t('none')}</span>
        <span className="sr-only">{t('noSpace')}</span>
      </>
    );
  return (
    <section aria-labelledby="admin-res-space-history" className={PANEL}>
      <h2 id="admin-res-space-history" className="mb-3 text-lg font-bold text-brand-navy">
        {t('title')}
      </h2>
      {history.length === 0 ? (
        <p className="text-sm text-ink-muted">{t('empty')}</p>
      ) : (
        <table className="w-full border-collapse text-left">
          <caption className="sr-only">{t('title')}</caption>
          <thead>
            <tr className="text-sm text-ink-muted">
              <th scope="col" className="py-2 pr-3 font-semibold">
                {t('time')}
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                {t('change')}
              </th>
              <th scope="col" className="py-2 font-semibold">
                {t('reasonColumn')}
              </th>
            </tr>
          </thead>
          <tbody>
            {history.map((h, i) => (
              <tr key={`${h.at}-${i}`} className="align-top not-first:border-t not-first:border-hairline">
                <td className="py-2 pr-3 text-sm tabular-nums">
                  <time dateTime={h.at}>{when(h.at)}</time>
                </td>
                <td className="py-2 pr-3 font-semibold break-words tabular-nums">{code(h.from)} → {code(h.to)}</td>
                <td className="py-2 break-words">{t(`reason.${h.reason}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function PaymentRow({ payment: p, money, when }: { payment: AdminPayment; money: (cents: number) => string; when: (at: string) => string }) {
  const t = useTranslations('admin.reservations.payments');
  const brand = p.card_brand && p.card_brand !== 'other' ? p.card_brand : null;
  return (
    <li className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2 not-first:border-t not-first:border-hairline">
      <span className="font-bold tabular-nums">{money(p.amount_cents)}</span>
      <span>{t(`kind.${p.kind}`)}</span>
      <span className="font-semibold">{t(`status.${p.status}`)}</span>
      {p.card_last4 ? <span className="text-sm text-ink-muted">{t('card', { brand: brand ?? '', last4: p.card_last4 }).trim()}</span> : null}
      {p.failure_code ? <span className="text-sm text-status-full">{t(`failure.${p.failure_code}`)}</span> : null}
      {p.receipt_no ? <span className="font-mono text-sm text-ink-muted">{t('receipt')} {p.receipt_no}</span> : null}
      <time dateTime={p.created_at} className="text-sm text-ink-muted tabular-nums">
        {when(p.created_at)}
      </time>
    </li>
  );
}
