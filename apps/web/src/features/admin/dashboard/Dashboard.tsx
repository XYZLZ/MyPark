'use client';

import type { AdminDashboard, SystemStatus } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { CameraTiles } from '@/components/admin/CameraTiles';
import { KpiCard } from '@/components/admin/KpiCard';
import { OccupancyChart } from '@/components/admin/OccupancyChart';
import { SystemStatusCard } from '@/components/admin/SystemStatusCard';
import { Button } from '@/components/ui/Button';
import { Link } from '@/i18n/navigation';
import { Icon } from '@/features/lot/components/icons';
import { MapLegend } from '@/features/lot/components/MapLegend';
import { SpaceMap } from '@/features/lot/components/SpaceMap';
import { StatusPill } from '@/features/lot/components/StatusPill';
import { getDashboard } from '../api';
import { adminKeys } from '../keys';
import { useAdminLive } from '../live/useAdminLive';
import { isNewerAvailability } from '../live/store';
import { RecentReservations } from './RecentReservations';

/** The history gains a 5-minute point; refetch at that pace so the chart keeps up while the page stays open. */
const HISTORY_REFRESH_MS = 5 * 60_000;

const PANEL = 'min-w-0 rounded-panel bg-surface p-5 shadow-sm';
const LINK =
  'inline-flex items-center gap-1 rounded-control text-sm font-semibold text-brand-primary underline-offset-2 outline-none hover:underline ' +
  'focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)]';

/** Share of effective capacity, 0..100 (§9.3). A lot with no capacity in service reads 0, never NaN. */
function percentOf(count: number, effectiveCapacity: number): number {
  if (effectiveCapacity <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((count / effectiveCapacity) * 100)));
}

function newerSystem(polled: SystemStatus, live: SystemStatus | null): SystemStatus {
  return live && Date.parse(live.as_of) > Date.parse(polled.as_of) ? live : polled;
}

function Panel({ title, action, className = '', children }: { title: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`${PANEL} ${className}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-brand-navy">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function DashboardSkeleton() {
  const t = useTranslations('admin.dashboard');
  return (
    <div role="status" aria-label={t('loading')} className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-12">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="h-24 min-w-0 animate-pulse rounded-panel bg-hairline motion-reduce:animate-none xl:col-span-3" />
      ))}
      <div className="h-80 min-w-0 animate-pulse rounded-panel bg-hairline motion-reduce:animate-none md:col-span-2 xl:col-span-8" />
      <div className="h-80 min-w-0 animate-pulse rounded-panel bg-hairline motion-reduce:animate-none md:col-span-2 xl:col-span-4" />
    </div>
  );
}

function DashboardError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('admin.dashboard.error');
  return (
    <section className={`${PANEL} flex flex-col items-start gap-4`}>
      <h2 className="text-xl font-bold text-brand-navy">{t('title')}</h2>
      <Button onClick={onRetry}>{t('retry')}</Button>
    </section>
  );
}

/** The admin home (design §9.3, mockup): the polled dashboard with the live stream laid over it. */
export function Dashboard() {
  const live = useAdminLive();
  const query = useQuery({
    queryKey: adminKeys.dashboard,
    queryFn: ({ signal }) => getDashboard(signal),
    refetchInterval: HISTORY_REFRESH_MS,
  });

  if (query.data) return <DashboardView data={query.data} live={live} fetchedAt={query.dataUpdatedAt} />;
  if (query.isError) return <DashboardError onRetry={() => void query.refetch()} />;
  return <DashboardSkeleton />;
}

function DashboardView({ data, live, fetchedAt }: { data: AdminDashboard; live: ReturnType<typeof useAdminLive>; fetchedAt: number }) {
  const t = useTranslations('admin.dashboard');
  const tLot = useTranslations('lot.hours');
  const [view, setView] = useState<'chart' | 'table'>('chart');

  const availability = live.availability && isNewerAvailability(data.availability, live.availability) ? live.availability : data.availability;
  const system = newerSystem(data.system, live.system);
  // The map is the stream's full sensor snapshot; before it arrives the map shows its skeleton.
  const spaces = live.spaces.size > 0 ? Array.from(live.spaces.values()) : null;
  const { lot } = data;
  const effective = availability.effective_capacity;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-2xl font-extrabold text-brand-navy">{lot.name}</h1>
          <p className="text-sm text-ink-muted">
            {tLot('label')}: {lot.opening_hours.always_open ? tLot('alwaysOpen') : tLot('varies')}
          </p>
        </div>
        <StatusPill status={availability.status} />
      </header>

      <div data-testid="dashboard-grid" className="grid grid-cols-1 gap-4 md:grid-flow-row-dense md:grid-cols-2 xl:grid-cols-12">
        <div className="min-w-0 xl:col-span-3">
          <KpiCard tone="navy" icon={<Icon name="car" className="size-8" />} label={t('kpi.total')} value={availability.capacity} />
        </div>
        <div className="min-w-0 xl:col-span-3">
          <KpiCard
            tone="open"
            icon={<Icon name="check" className="size-8" />}
            label={t('kpi.available')}
            value={availability.available}
            percent={percentOf(availability.available, effective)}
          />
        </div>
        <div className="min-w-0 xl:col-span-3">
          <KpiCard
            tone="occupied"
            icon={<Icon name="car" className="size-8" />}
            label={t('kpi.occupied')}
            value={availability.occupied}
            percent={percentOf(availability.occupied, effective)}
          />
        </div>
        <div className="min-w-0 xl:col-span-3">
          <KpiCard
            tone="navy"
            icon={<Icon name="cal" className="size-8" />}
            label={t('kpi.active')}
            value={data.active_reservations}
            href="/admin/reservations"
            linkLabel={t('kpi.activeLink')}
          />
        </div>

        {/* No per-space reserved color: holds are pooled (§1.4, M4-3). The badge carries the count. */}
        <Panel
          title={t('map.title')}
          className="md:col-span-2 xl:col-span-8 xl:row-span-2"
          action={
            <span className="rounded-full bg-brand-sky-strong px-3 py-1 text-sm font-bold text-brand-navy">
              {t('map.reserved', { count: availability.effective_holds })}
            </span>
          }
        >
          <SpaceMap spaces={spaces} ready={live.status === 'live'} zoom={1} />
          <MapLegend />
        </Panel>

        <Panel
          title={t('recent.title')}
          className="md:col-span-2 xl:col-span-4"
          action={
            <Link href="/admin/reservations" className={LINK}>
              {t('recent.viewAll')}
            </Link>
          }
        >
          <RecentReservations reservations={data.recent_reservations} now={fetchedAt} />
        </Panel>

        <Panel title={t('cameras.title')} className="xl:col-span-4">
          <CameraTiles />
        </Panel>

        <Panel
          title={t('history.title')}
          className="md:col-span-2 xl:col-span-8"
          action={
            <div role="group" aria-label={t('history.view')} className="inline-flex gap-1 rounded-full bg-surface-sunken p-1">
              {(['chart', 'table'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={view === option}
                  onClick={() => setView(option)}
                  className={`h-9 rounded-full px-4 text-sm font-semibold outline-none focus-visible:shadow-[0_0_0_2px_var(--color-surface),0_0_0_5px_var(--color-brand-navy)] ${
                    view === option ? 'bg-brand-navy text-brand-primary-contrast' : 'text-brand-navy hover:bg-brand-sky'
                  }`}
                >
                  {t(`history.${option}`)}
                </button>
              ))}
            </div>
          }
        >
          <OccupancyChart points={data.history_today} capacityLabel={t('history.capacity')} view={view} />
        </Panel>

        <Panel title={t('system.title')} className="xl:col-span-4">
          <SystemStatusCard system={system} />
        </Panel>
      </div>
    </div>
  );
}
