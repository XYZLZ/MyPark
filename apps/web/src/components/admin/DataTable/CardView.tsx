'use client';

import { RowActions } from './RowActions';
import { detailId, type Column, type DataTableProps } from './types';

type Props<T> = Pick<DataTableProps<T>, 'caption' | 'columns' | 'rowKey' | 'actions' | 'actionsName' | 'rowDetail'> & {
  rows: readonly T[];
  listId: string;
  busy: boolean;
};

function titleColumn<T>(columns: readonly Column<T>[]): Column<T> | undefined {
  return columns.find((c) => c.rowHeader) ?? columns.find((c) => c.priority === 1) ?? columns[0];
}

/** One card per row. The labels are real `dt` elements, always visible to everyone. */
export function CardView<T>({ caption, columns, rowKey, actions, actionsName, rowDetail, rows, listId, busy }: Props<T>) {
  const title = titleColumn(columns);
  const shown = columns.filter((c) => c !== title && (c.priority ?? 2) !== 3);
  return (
    <ul aria-label={caption} aria-busy={busy || undefined} className={`grid gap-3 ${busy ? 'opacity-60' : ''}`}>
      {rows.map((row) => {
        const key = rowKey(row);
        const detail = rowDetail?.(row) ?? null;
        const rowActions = actions?.(row) ?? [];
        return (
          <li key={key} className="grid gap-3 rounded-panel border border-hairline bg-surface p-4">
            {title ? <div className="font-semibold break-words text-ink">{title.cell(row)}</div> : null}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              {shown.map((column) => (
                <div key={column.id} className="contents">
                  <dt className="text-xs font-bold uppercase tracking-wider text-ink-muted">{column.header}</dt>
                  <dd className="min-w-0 break-words">{column.cell(row)}</dd>
                </div>
              ))}
            </dl>
            {rowActions.length > 0 ? <RowActions name={actionsName?.(row) ?? key} actions={rowActions} /> : null}
            {detail !== null ? <div id={detailId(listId, key)}>{detail}</div> : null}
          </li>
        );
      })}
    </ul>
  );
}
