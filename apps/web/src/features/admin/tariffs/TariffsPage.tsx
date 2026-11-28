'use client';

import type { TariffVersion } from '@mypark/contracts';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/routing';
import { formatMoney } from '@/lib/format/money';
import { listTariffs } from '../api';
import { adminKeys } from '../keys';
import { TariffForm } from './TariffForm';
import type { HistoryField } from './VersionHistory';
import { VersionsPage } from './VersionsPage';

const MONEY = ['first_hour_cents', 'additional_hour_cents', 'daily_cap_cents', 'lost_ticket_cents', 'reservation_fee_cents'] as const;
const MINUTES = ['exit_grace_minutes', 'post_payment_exit_minutes'] as const;

/** Configuración › Tarifas (§9.4). */
export function TariffsPage() {
  const t = useTranslations('admin.tariffs');
  const tv = useTranslations('admin.versions.units');
  const tMoney = useTranslations('money');
  const locale = useLocale() as Locale;

  const fields: HistoryField<TariffVersion>[] = [
    ...MONEY.map((name) => ({
      label: t(`fields.${name}`),
      read: (version: TariffVersion) => version[name],
      format: (cents: number) => formatMoney(cents, locale, (amount) => tMoney('dop', { amount })),
    })),
    ...MINUTES.map((name) => ({
      label: t(`fields.${name}`),
      read: (version: TariffVersion) => version[name],
      format: (n: number) => tv('minutes', { n }),
    })),
  ];

  return (
    <VersionsPage<TariffVersion>
      title={t('title')}
      listId="tariffs"
      queryKey={adminKeys.tariffs}
      fetchPage={(req) => listTariffs(req.cursor, req.limit, req.signal)}
      fields={fields}
      renderForm={(current) => <TariffForm current={current} />}
    />
  );
}
