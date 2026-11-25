import type { SystemStatus } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { formatClock } from '@/lib/format/time';
import type { Locale } from '@/i18n/routing';

type Health = SystemStatus['worker']['status'];

const TONES: Record<Health, string> = {
  ok: 'text-status-open',
  down: 'text-danger',
  unknown: 'text-status-closed',
};

const MARKS: Record<Health, ReactNode> = {
  ok: <path d="m8 12.5 3 3 5-6" />,
  down: <path d="m9 9 6 6m0-6-6 6" />,
  unknown: <path d="M8 12h8" />,
};

/** Icon plus text, never color alone. `data-status` lets tests tell the marks apart. */
function HealthLine({ status }: { status: Health }) {
  const t = useTranslations('admin.dashboard.system.status');
  return (
    <span className={`inline-flex items-center gap-1.5 font-bold ${TONES[status]}`}>
      <svg data-status={status} aria-hidden="true" viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9" />
        {MARKS[status]}
      </svg>
      {t(status)}
    </span>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 not-first:border-t not-first:border-hairline">
      <dt className="text-sm font-semibold text-ink">{label}</dt>
      <dd className="m-0 text-right">{children}</dd>
    </div>
  );
}

/** API, worker and simulator health, the p50 event latency and when the status was computed (§9.3). */
export function SystemStatusCard({ system }: { system: SystemStatus }) {
  const t = useTranslations('admin.dashboard.system');
  const locale = useLocale() as Locale;
  const p50 = system.event_latency_p50_ms;

  return (
    <>
      <dl className="m-0">
        <Row label={t('api')}>
          <HealthLine status={system.api} />
        </Row>
        <Row label={t('worker')}>
          <HealthLine status={system.worker.status} />
        </Row>
        <Row label={t('simulator')}>
          <HealthLine status={system.simulator.status} />
        </Row>
        <Row label={t('latency')}>
          <span className="font-bold text-ink tabular-nums">{p50 === null ? t('noData') : t('ms', { ms: Math.round(p50) })}</span>
        </Row>
      </dl>
      <p className="mt-2 text-xs text-ink-muted">
        {t('updated', { time: formatClock(system.as_of, locale) })}
      </p>
    </>
  );
}
