'use client';

import type { PolicyVersion } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { listPolicies } from '../api';
import { adminKeys } from '../keys';
import type { HistoryField } from '../tariffs/VersionHistory';
import { VersionsPage } from '../tariffs/VersionsPage';
import { PolicyForm } from './PolicyForm';

type Numeric = Exclude<keyof PolicyVersion, 'id' | 'effective_from' | 'created_at' | 'created_by' | 'state'>;
const UNITS: Record<Numeric, 'percent' | 'days' | 'minutes' | null> = {
  max_reservable_pct: 'percent',
  booking_horizon_days: 'days',
  arrival_grace_min: 'minutes',
  early_arrival_min: 'minutes',
  payment_timeout_min: 'minutes',
  max_active_per_user: null,
  slot_min: 'minutes',
  noshow_block_threshold: null,
  noshow_window_days: 'days',
  noshow_block_days: 'days',
};

/** Configuración › Políticas (§9.4). */
export function PoliciesPage() {
  const t = useTranslations('admin.policies');
  const tu = useTranslations('admin.versions.units');

  const fields: HistoryField<PolicyVersion>[] = (Object.keys(UNITS) as Numeric[]).map((name) => ({
    label: t(`fields.${name}`),
    read: (version) => version[name],
    format: (n) => (UNITS[name] ? tu(UNITS[name], { n }) : String(n)),
  }));

  return (
    <VersionsPage<PolicyVersion>
      title={t('title')}
      listId="policies"
      queryKey={adminKeys.policies}
      fetchPage={(req) => listPolicies(req.cursor, req.limit, req.signal)}
      fields={fields}
      renderForm={(current) => <PolicyForm current={current} />}
    />
  );
}
