import type { ReactNode } from 'react';
import type { PagedList } from '@/features/admin/paging/usePagedList';

export type Column<T> = {
  id: string;
  /** Already translated by the page. */
  header: string;
  cell: (row: T) => ReactNode;
  /** One column: `<th scope="row">` in the table and the title in the card. */
  rowHeader?: boolean;
  /** Card layout: 1 title, 2 shown (default), 3 table only. */
  priority?: 1 | 2 | 3;
  align?: 'start' | 'end';
  nowrap?: boolean;
};

export type RowAction = {
  id: string;
  label: string;
  onSelect: () => void;
  tone?: 'danger';
  /** Accessible name when it must differ from the visible label. */
  ariaLabel?: string;
};

type DataTableBase<T> = {
  /** Names the table, its scroll region, the card list and the paging bar. */
  caption: string;
  columns: readonly Column<T>[];
  rowKey: (row: T) => string;
  list: PagedList<T>;
  empty: ReactNode;
  /** Default `admin.table.error`. */
  errorText?: string;
  /** Default `admin.table.loading`. */
  loadingLabel?: string;
  /** The page's FilterBar, tabs or buttons. */
  toolbar?: ReactNode;
  rowDetail?: (row: T) => ReactNode | null;
  /** The table min width class. Default `min-w-170`. */
  minWidth?: string;
};

/** Row actions come with the row's name, for "Acciones para {name}". */
type DataTableActions<T> =
  | { actions?: undefined; actionsName?: undefined }
  | { actions: (row: T) => readonly RowAction[]; actionsName: (row: T) => string };

export type DataTableProps<T> = DataTableBase<T> & DataTableActions<T>;

/** The DOM id of a row's detail container, so a page toggle can point `aria-controls` at it. */
export function detailId(listId: string, key: string): string {
  return `${listId}-detail-${key}`;
}
