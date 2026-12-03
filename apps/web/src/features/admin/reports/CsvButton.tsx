'use client';

import type { AnalyticsTable } from '@mypark/contracts';
import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { downloadAnalyticsCsv } from '../api';
import { saveBlob } from './download';
import type { Translator } from '@/lib/i18n/translate-error';
import { reportErrorMessage } from './ReportParts';
import { analyticsSearch, DEFAULT_FILTERS } from './filters';
import type { ReportRange } from './range';

/**
 * Downloads one table as CSV (A16). The file goes straight to the browser: it is
 * never put in the query cache. Failures show inline and the button stays usable.
 */
export function CsvButton({ table, range }: { table: AnalyticsTable; range: ReportRange }) {
  const t = useTranslations('admin.reports.csv');
  const tr: Translator = useTranslations();
  const nameId = useId();
  const busy = useRef(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function download() {
    if (busy.current) return;
    busy.current = true;
    setDownloading(true);
    setError(null);
    try {
      const { blob, filename } = await downloadAnalyticsCsv(table, analyticsSearch(table, range, DEFAULT_FILTERS[table]));
      saveBlob(blob, filename);
    } catch (e) {
      setError(e ?? new Error('download failed'));
    } finally {
      busy.current = false;
      setDownloading(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <span id={nameId} className="sr-only">{t(`tables.${table}`)}</span>
      <Button variant="outline" aria-describedby={nameId} disabled={downloading} loading={downloading} loadingLabel={t('downloading')} onClick={() => void download()}>
        {t('label')}
      </Button>
      <span role="status" aria-live="polite" className="sr-only">{downloading ? t('downloading') : ''}</span>
      {error ? <Banner tone="error">{reportErrorMessage(tr, error, t('error'))}</Banner> : null}
    </div>
  );
}
