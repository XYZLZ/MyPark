'use client';

import { groupCode, type OverflowPassResult } from '@mypark/contracts';
import { useFormatter, useTranslations } from 'next-intl';

/** The pass as paper: QR, code, place, map link as text, plate and validity. Rendered only inside the once-dialog's state. */
export function PassPrint({ result, qr }: { result: OverflowPassResult; qr: string | null }) {
  const t = useTranslations('admin.desk');
  const format = useFormatter();
  const { place, pass } = result;
  return (
    <article className="p-8 text-center text-black">
      {qr ? (
        // A data URL: next/image adds nothing here.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={qr} alt={t('pass.qrAlt')} width={256} height={256} className="mx-auto" />
      ) : null}
      <p className="my-4 font-mono text-3xl font-bold tracking-wider break-words">{groupCode(result.pass_code)}</p>
      <p className="text-xl font-semibold">{place.name}</p>
      <p>{place.address}</p>
      <p className="text-sm break-all">{place.map_url}</p>
      <p className="mt-4 text-lg font-semibold">{pass.plate_display}</p>
      <p className="mt-2">{t('print.passValid', { time: format.dateTime(new Date(pass.expires_at), { dateStyle: 'medium', timeStyle: 'short' }) })}</p>
    </article>
  );
}
