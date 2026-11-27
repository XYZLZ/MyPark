'use client';

import { AUDIT_ACTION_PREFIXES, AUDIT_ENTITY_TYPES } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FilterBar, filtersFromSearchParams, type FilterField } from '@/components/admin/FilterBar';
import type { AuditFilters as AuditQuery } from '../api';

const FILTER_NAMES = ['actor', 'action', 'entity_type', 'entity_id', 'from', 'to'] as const;
type FilterName = (typeof FILTER_NAMES)[number];

// These mirror the admin BFF allow-list for `GET /audit`: a value it would refuse never leaves the browser.
const ACTOR = /^([0-9a-f-]{36}|[^\s@\u0000-\u001f]{1,64}@[^\s@\u0000-\u001f]{1,189})$/i;
const ENTITY_ID = /^[A-Za-z0-9_.:-]{1,100}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

type FilterError = 'actor' | 'entityId' | 'range';

/** `from` and `to` are lot-local `YYYY-MM-DD` dates, so a string comparison orders them. */
function rangeBroken(from: string | undefined, to: string | undefined): boolean {
  return from !== undefined && to !== undefined && from > to;
}

/** What the URL carries: values the API would answer 422 for are left out. */
export function auditFiltersFromUrl(params: URLSearchParams): AuditQuery {
  const found = filtersFromSearchParams(params, FILTER_NAMES);
  const next: AuditQuery = {};
  if (found.actor && ACTOR.test(found.actor)) next.actor = found.actor;
  if (found.action && AUDIT_ACTION_PREFIXES.some((prefix) => prefix === found.action)) next.action = found.action;
  if (found.entity_type && AUDIT_ENTITY_TYPES.some((type) => type === found.entity_type)) next.entity_type = found.entity_type;
  if (found.entity_id && ENTITY_ID.test(found.entity_id)) next.entity_id = found.entity_id;
  if (found.from && DATE.test(found.from)) next.from = found.from;
  if (found.to && DATE.test(found.to)) next.to = found.to;
  if (rangeBroken(next.from, next.to)) delete next.to;
  return next;
}

/** Why a typed value goes nowhere, or null when it may be applied. */
function refusal(name: string, raw: string, value: AuditQuery): FilterError | null {
  if (raw === '') return null;
  if (name === 'actor' && !ACTOR.test(raw)) return 'actor';
  if (name === 'entity_id' && !ENTITY_ID.test(raw)) return 'entityId';
  if (name === 'from' && rangeBroken(raw, value.to)) return 'range';
  if (name === 'to' && rangeBroken(value.from, raw)) return 'range';
  return null;
}

/** The audit filters (N17) on the shared bar. A value the API would refuse shows an inline error and sends no request. */
export function AuditFilters({ value, onChange }: { value: AuditQuery; onChange: (next: AuditQuery) => void }) {
  const t = useTranslations('admin.audit');
  const [error, setError] = useState<FilterError | null>(null);

  const fields: ReadonlyArray<FilterField<FilterName>> = [
    { name: 'actor', label: t('filters.actor'), kind: 'text' },
    {
      name: 'action',
      label: t('filters.action'),
      kind: 'select',
      options: AUDIT_ACTION_PREFIXES.map((prefix) => ({
        value: prefix,
        label: prefix,
      })),
    },
    {
      name: 'entity_type',
      label: t('filters.entityType'),
      kind: 'select',
      options: AUDIT_ENTITY_TYPES.map((type) => ({ value: type, label: type })),
    },
    { name: 'entity_id', label: t('filters.entityId'), kind: 'text' },
    { name: 'from', label: t('filters.from'), kind: 'date' },
    { name: 'to', label: t('filters.to'), kind: 'date' },
  ];

  return (
    <>
      <FilterBar<AuditQuery>
        fields={fields}
        value={value}
        onChange={onChange}
        reject={(name, raw) => {
          const found = refusal(name, raw, value);
          setError(found);
          return found !== null;
        }}
      />
      {error ? (
        <p role="alert" className="-mt-2 mb-4 text-sm font-medium text-danger">
          {t(`errors.${error}`)}
        </p>
      ) : null}
    </>
  );
}
