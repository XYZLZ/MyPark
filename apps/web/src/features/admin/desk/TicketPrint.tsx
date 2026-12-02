'use client';

import { groupCode } from '@mypark/contracts';
import { useFormatter, useTranslations } from 'next-intl';

/**
 * The ticket as paper. It exists only while the result dialog is open and the attendant asked to print;
 * the code stays in props and is never put in a URL, storage or query.
 */
export function TicketPrint({ code, enteredAt }: { code: string; enteredAt: string }) {
  const t = useTranslations('admin.desk.print');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  return (
    <article className="p-8 text-center text-black">
      <p className="text-xl font-semibold">{tCommon('location')}</p>
      <p className="my-8 font-mono text-4xl font-bold tracking-wider break-words">{groupCode(code)}</p>
      <p className="text-lg">{t('ticketLine')}</p>
      <p className="mt-2 text-base">{t('entry', { time: format.dateTime(new Date(enteredAt), { dateStyle: 'medium', timeStyle: 'short' }) })}</p>
    </article>
  );
}
