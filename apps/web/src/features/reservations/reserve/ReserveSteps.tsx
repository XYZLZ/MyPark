import { useTranslations } from 'next-intl';

const MARK = 'inline-grid size-6.5 place-items-center rounded-full text-[13px]';

/** "1 Llegada y vehículo · 2 Pago" (M3C-2). On step 2 the first step shows as done. */
export function ReserveSteps({ current }: { current: 'arrival' | 'payment' }) {
  const t = useTranslations('reserve.step');
  const onPayment = current === 'payment';
  return (
    <ol aria-label={t('label')} className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink-muted">
      <li aria-current={onPayment ? undefined : 'step'} className={`flex items-center gap-2 ${onPayment ? '' : 'text-brand-navy'}`}>
        <b aria-hidden={onPayment || undefined} className={`${MARK} ${onPayment ? 'bg-status-open' : 'bg-brand-navy'} text-white`}>
          {onPayment ? '✓' : '1'}
        </b>
        {t('arrival')}
      </li>
      <li aria-hidden="true" className="h-0.5 w-7 rounded-sm bg-control-line" />
      <li aria-current={onPayment ? 'step' : undefined} className={`flex items-center gap-2 ${onPayment ? 'text-brand-navy' : ''}`}>
        <b className={`${MARK} ${onPayment ? 'bg-brand-navy text-white' : 'bg-brand-sky-strong text-brand-navy'}`}>2</b>
        {t('payment')}
      </li>
    </ol>
  );
}
