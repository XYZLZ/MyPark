'use client';

import { useTranslations } from 'next-intl';
import { Fragment } from 'react';
import { RowActions } from './RowActions';
import { detailId, type DataTableProps } from './types';

type Props<T> = Pick<DataTableProps<T>, 'caption' | 'columns' | 'rowKey' | 'actions' | 'actionsName' | 'rowDetail'> & {
  rows: readonly T[];
  listId: string;
  busy: boolean;
  minWidth: string;
};

const CELL = 'p-2.5 align-middle';

export function TableView<T>({ caption, columns, rowKey, actions, actionsName, rowDetail, rows, listId, busy, minWidth }: Props<T>) {
  const t = useTranslations('admin.table');
  const columnCount = columns.length + (actions ? 1 : 0);
  const headerClass = 'whitespace-nowrap bg-brand-sky p-2.5 text-xs font-bold uppercase tracking-wider text-brand-navy';
  return (
    <div
      role="region"
      aria-label={caption}
      aria-busy={busy || undefined}
      tabIndex={0}
      className={`overflow-x-auto rounded-control outline-none focus-visible:shadow-[0_0_0_3px_var(--color-brand-navy)] ${busy ? 'opacity-60' : ''}`}
    >
      <table className={`w-full ${minWidth} border-collapse text-left text-sm`}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.id} scope="col" className={`${headerClass} ${column.align === 'end' ? 'text-right' : ''}`}>
                {column.header}
              </th>
            ))}
            {actions ? (
              <th scope="col" className={headerClass}>
                {t('actions')}
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const key = rowKey(row);
            const detail = rowDetail?.(row) ?? null;
            return (
              <Fragment key={key}>
                <tr className="border-b border-hairline align-middle">
                  {columns.map((column) => {
                    const className = `${CELL} ${column.align === 'end' ? 'text-right' : ''} ${column.nowrap ? 'whitespace-nowrap' : ''}`;
                    return column.rowHeader ? (
                      <th key={column.id} scope="row" className={`${className} font-normal`}>
                        {column.cell(row)}
                      </th>
                    ) : (
                      <td key={column.id} className={className}>
                        {column.cell(row)}
                      </td>
                    );
                  })}
                  {actions ? (
                    <td className={CELL}>
                      <RowActions name={actionsName?.(row) ?? key} actions={actions(row)} />
                    </td>
                  ) : null}
                </tr>
                {detail !== null ? (
                  <tr className="border-b border-hairline">
                    <td id={detailId(listId, key)} colSpan={columnCount} className="bg-surface p-4">
                      {detail}
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
