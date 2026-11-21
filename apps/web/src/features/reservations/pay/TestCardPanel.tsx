import { formatCardNumber, TEST_CARDS } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { Icon } from '@/features/lot/components/icons';

/** "Pago simulado · tarjetas de prueba": each row fills the form with that card (M3C-14). */
export function TestCardPanel({ onPick }: { onPick: (digits: string) => void }) {
  const t = useTranslations('pay.testCards');
  return (
    <details open className="rounded-panel border-[1.5px] border-dashed border-control-line bg-brand-sky px-3 py-2.5">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-bold text-brand-navy">
        <Icon name="info" className="size-5" />
        {t('title')}
      </summary>
      <ul className="mt-1 grid gap-1.5">
        {TEST_CARDS.map((card) => (
          <li key={card.number}>
            <button
              type="button"
              onClick={() => onPick(card.number)}
              className="flex min-h-12 w-full flex-wrap items-center justify-between gap-2 rounded-control border border-control-line bg-surface px-2.5 py-1.5 text-left text-[13px] font-semibold text-ink"
            >
              <span className="font-mono font-bold text-brand-navy">{formatCardNumber(card.number)}</span>
              <span>{t(card.outcome)}</span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
