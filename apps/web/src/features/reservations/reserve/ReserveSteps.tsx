import { useTranslations } from 'next-intl';

/** "1 Llegada y vehículo · 2 Pago": the flow has two steps and this page is the first (M3C-2). */
export function ReserveSteps() {
  const t = useTranslations('reserve.step');
  const mark = 'inline-grid size-6.5 place-items-center rounded-full text-[13px]';
  return (
    <ol aria-label={t('label')} className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink-muted">
      <li aria-current="step" className="flex items-center gap-2 text-brand-navy">
        <b className={`${mark} bg-brand-navy text-white`}>1</b>
        {t('arrival')}
      </li>
      <li aria-hidden="true" className="h-0.5 w-7 rounded-sm bg-control-line" />
      <li className="flex items-center gap-2">
        <b className={`${mark} bg-brand-sky-strong text-brand-navy`}>2</b>
        {t('payment')}
      </li>
    </ol>
  );
}
