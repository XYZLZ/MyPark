'use client';

import { ApiError, type AdminBlock, type AdminLevel } from '@mypark/contracts';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useId, useState, type ReactNode } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { translateError, type Translator } from '@/lib/i18n/translate-error';
import { listLevels } from '../api';
import { adminKeys } from '../keys';
import { BlockDialog, LevelDialog, RetireBlockDialog, RetireLevelDialog } from './LevelDialogs';

type Dialog =
  | { type: 'newLevel' }
  | { type: 'editLevel'; level: AdminLevel }
  | { type: 'retireLevel'; level: AdminLevel }
  | { type: 'newBlock'; level: AdminLevel }
  | { type: 'editBlock'; level: AdminLevel; block: AdminBlock }
  | { type: 'retireBlock'; block: AdminBlock };

const nextSort = (items: readonly { sort: number }[]) => Math.min(999, items.reduce((top, item) => Math.max(top, item.sort), 0) + 1);

/** Configuración › Niveles y bloques (design D2, D8, D9): the lot's levels with their blocks, and the writes on both. */
export function LevelsPage() {
  const t = useTranslations('admin.levels');
  const tr: Translator = useTranslations();
  const [showRetired, setShowRetired] = useState(false);
  // The dialogs hold their own snapshot: a refetch that changes a row must not unmount an open one.
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const query = useQuery({ queryKey: adminKeys.levels, queryFn: ({ signal }) => listLevels(signal) });
  const levels = query.data;
  const close = () => setDialog(null);

  let body: ReactNode;
  if (levels) {
    const visible = levels.filter((level) => showRetired || level.retired_at === null);
    body =
      visible.length === 0 ? (
        <p className="text-ink-muted">{t('empty')}</p>
      ) : (
        <div className="flex flex-col gap-4">
          {visible.map((level) => (
            <LevelSection key={level.id} level={level} showRetired={showRetired} onOpen={setDialog} />
          ))}
        </div>
      );
  } else if (query.isError) {
    body = (
      <div className="flex flex-col items-start gap-3">
        <Banner tone="error">{query.error instanceof ApiError ? translateError(tr, query.error) : t('error')}</Banner>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t('retry')}
        </Button>
      </div>
    );
  } else {
    body = (
      <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title={t('title')} action={levels ? <Button onClick={() => setDialog({ type: 'newLevel' })}>{t('newLevel')}</Button> : undefined} />
      {levels ? (
        <div className="mb-3">
          <Checkbox label={t('showRetired')} checked={showRetired} onChange={(event) => setShowRetired(event.target.checked)} />
        </div>
      ) : null}
      {body}
      {dialog?.type === 'newLevel' ? <LevelDialog defaultSort={nextSort(levels ?? [])} onClose={close} /> : null}
      {dialog?.type === 'editLevel' ? <LevelDialog level={dialog.level} defaultSort={dialog.level.sort} onClose={close} /> : null}
      {dialog?.type === 'retireLevel' ? <RetireLevelDialog level={dialog.level} onClose={close} /> : null}
      {dialog?.type === 'newBlock' ? <BlockDialog level={dialog.level} defaultSort={nextSort(dialog.level.blocks)} onClose={close} /> : null}
      {dialog?.type === 'editBlock' ? (
        <BlockDialog level={dialog.level} block={dialog.block} defaultSort={dialog.block.sort} onClose={close} />
      ) : null}
      {dialog?.type === 'retireBlock' ? <RetireBlockDialog block={dialog.block} onClose={close} /> : null}
    </div>
  );
}

function RetiredMark() {
  const t = useTranslations('admin.levels');
  return <span className="rounded-full bg-hairline px-2 py-0.5 align-middle text-xs font-bold text-ink-muted">{t('retired')}</span>;
}

function LevelSection({ level, showRetired, onOpen }: { level: AdminLevel; showRetired: boolean; onOpen: (dialog: Dialog) => void }) {
  const t = useTranslations('admin.levels');
  const headingId = useId();
  const retired = level.retired_at !== null;
  const blocks = level.blocks.filter((block) => showRetired || block.retired_at === null);
  const name = t('level.heading', { name: level.name, code: level.code });

  return (
    <section
      aria-labelledby={headingId}
      className={`rounded-panel bg-surface p-5 shadow-sm ${retired ? 'text-ink-muted' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <h2 id={headingId} className="text-lg font-bold">
            {name}
          </h2>
          <p className="text-sm text-ink-muted">
            {retired ? <RetiredMark /> : t('liveSpaces', { count: level.live_spaces })}
          </p>
        </div>
        {retired ? null : (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" aria-label={t('level.editLabel', { name: level.name })} onClick={() => onOpen({ type: 'editLevel', level })}>
              {t('edit')}
            </Button>
            <Button variant="outline" aria-label={t('level.retireLabel', { name: level.name })} onClick={() => onOpen({ type: 'retireLevel', level })}>
              {t('retire')}
            </Button>
            <Button onClick={() => onOpen({ type: 'newBlock', level })}>{t('newBlock')}</Button>
          </div>
        )}
      </div>
      {blocks.length === 0 ? (
        <p className="mt-3 text-sm text-ink-muted">{t('blocks.empty')}</p>
      ) : (
        <div role="region" aria-label={t('blocks.caption', { name: level.name })} tabIndex={0} className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">{t('blocks.caption', { name: level.name })}</caption>
            <thead>
              <tr className="border-b border-hairline text-ink-muted">
                <th scope="col" className="py-2 pr-3 font-semibold">
                  {t('blocks.code')}
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  {t('blocks.name')}
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  {t('blocks.range')}
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  {t('blocks.spaces')}
                </th>
                <th scope="col" className="py-2 font-semibold">
                  <span className="sr-only">{t('blocks.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {blocks.map((block) => {
                const blockRetired = block.retired_at !== null;
                return (
                  <tr key={block.id} className={`border-b border-hairline last:border-0 ${blockRetired || retired ? 'text-ink-muted' : ''}`}>
                    <th scope="row" className="py-2 pr-3 font-semibold">
                      {block.code}
                    </th>
                    <td className="py-2 pr-3">{block.name}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {block.first_code !== null && block.last_code !== null ? `${block.first_code}–${block.last_code}` : t('blocks.noSpaces')}
                    </td>
                    <td className="py-2 pr-3">{blockRetired ? <RetiredMark /> : block.live_spaces}</td>
                    <td className="py-2">
                      {blockRetired || retired ? null : (
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button variant="outline" aria-label={t('block.editLabel', { name: block.name })} onClick={() => onOpen({ type: 'editBlock', level, block })}>
                            {t('edit')}
                          </Button>
                          <Button variant="outline" aria-label={t('block.retireLabel', { name: block.name })} onClick={() => onOpen({ type: 'retireBlock', block })}>
                            {t('retire')}
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
