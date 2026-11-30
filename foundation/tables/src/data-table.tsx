import {
  createSortedRowModel,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";

import styles from "./data-table.module.css";
import { MobileSortControl } from "./mobile-sort-control";
import { TableColumnHeader } from "./table-column-header";
import type { TableColumn, TableSorting, TableState } from "./types";

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
});

type StickyHeader =
  | { mode: "page"; top?: CSSProperties["top"] }
  | { mode: "table"; maxHeight: CSSProperties["maxHeight"] };

const TableScrollArea = ({
  stickyHeader,
  label,
  children,
}: {
  stickyHeader?: StickyHeader;
  label: string;
  children: ReactNode;
}) => (
  <div
    className={styles.scrollArea}
    data-scroll={stickyHeader?.mode}
    style={stickyHeader?.mode === "table" ? { maxHeight: stickyHeader.maxHeight } : undefined}
    role={stickyHeader?.mode === "table" ? "region" : undefined}
    aria-label={stickyHeader?.mode === "table" ? label : undefined}
    tabIndex={stickyHeader?.mode === "table" ? 0 : undefined}
  >
    {children}
  </div>
);

/**
 * A page-sticky header stays over the rows it scrolls past, so a row that scrolls or takes focus
 * has to stop below it. The header publishes its height on the table as --table-head-height for
 * the rows' scroll margins.
 */
const useStickyHeadOffset = (enabled: boolean, top: CSSProperties["top"]) => {
  const headRef = useRef<HTMLTableSectionElement>(null);
  useLayoutEffect(() => {
    const head = headRef.current;
    const element = head?.parentElement;
    if (!enabled || !element || !head || typeof ResizeObserver === "undefined") {
      return;
    }

    const publish = () =>
      element.style.setProperty("--table-head-height", `${head.getBoundingClientRect().height}px`);

    // A custom sticky top moves the head, so rows stop below it there too.
    if (top !== undefined) {
      element.style.setProperty("--table-head-top", typeof top === "number" ? `${top}px` : top);
    }

    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(head);
    return () => {
      observer.disconnect();
      element.style.removeProperty("--table-head-height");
      element.style.removeProperty("--table-head-top");
    };
  }, [enabled, top]);
  return headRef;
};

/** The header row: one sortable header per column, sticky with the table when it asks to be. */
const DataTableHead = <T extends object>({
  columns,
  activeSort,
  stickyHeader,
  showSorting,
  sorting,
  onSort,
}: {
  columns: readonly TableColumn<T>[];
  activeSort: TableSorting["value"] | null;
  stickyHeader?: StickyHeader;
  /** Whether headers offer sorting now; an empty, locally sorted table does not. */
  showSorting: boolean | undefined;
  sorting?: TableSorting;
  onSort: (columnId: string) => void;
}) => {
  const page = stickyHeader?.mode === "page" ? stickyHeader : undefined;
  const head = useStickyHeadOffset(page !== undefined, page?.top);
  return (
    <thead ref={head}>
      <tr>
        {columns.map((column) => (
          <TableColumnHeader
            key={column.id}
            column={column}
            direction={activeSort?.columnId === column.id ? activeSort.direction : undefined}
            top={stickyHeader?.mode === "page" ? stickyHeader.top : undefined}
            onSort={showSorting && sorting && column.sort ? () => onSort(column.id) : undefined}
          />
        ))}
      </tr>
    </thead>
  );
};

type DataTableProps<T extends object> = {
  /** Desktop row spacing. Mobile keeps room for touch interaction. */
  density?: "comfortable" | "compact";
  /**
   * Page mode requires columns that fit and ancestors that permit page scrolling;
   * top offsets the header below fixed navigation (default zero). Table mode owns
   * both scroll axes in a named, focusable region. Stacked layouts disable stickiness. The shapes
   * are `{ mode: "page", top? }` and `{ mode: "table", maxHeight }`.
   */
  stickyHeader?: StickyHeader;
  /** Keep the previous records during a refresh or recoverable error. */
  data: readonly T[];
  columns: readonly TableColumn<T>[];
  /** A stable, unique ID for each record. */
  getRowId: (row: T) => string;
  label: string;
  emptyMessage: string;
  state?: TableState;
  sorting?: TableSorting;
};

/**
 * A labelled table of records with stable row IDs, optional controlled single-column sorting, and
 * informational loading, error and empty states. Use it for collections people scan and compare by
 * column; give every record a stable, unique ID through `getRowId` and name the table with `label`.
 * Supply `columns` as flat TableColumn objects: a unique `id`, a text `header` and `cell(record)`.
 * Mark at most one column primary and render a real link in its cell to preserve native navigation;
 * rows themselves are not clickable. Local sorting expects a complete collection; use
 * sorting.manual for a page already ordered by its server. Supply `sorting` to enable controlled
 * single-column ordering. Missing values sort last in either direction; clearing sorting restores
 * source order without mutation. A selection for an absent or display-only column uses source order
 * until valid again. Pass `state` for informational status above the table: loading sets aria-busy
 * and an error announces as an alert, and a state without a message shows nothing, for when the
 * surrounding toolbar presents the status. Callers own loading, recovery and toolbar actions. Keep
 * data during a refresh or a recoverable error so people keep their place. Use `emptyMessage` for
 * both an empty collection and no matching results, worded for the case, such as "No projects yet."
 * or "No matching projects.". On narrow containers rows stack into labelled cards and a sort select
 * replaces the column header buttons. Text aligns with the surrounding content edges: the table is
 * outdented by its cell padding, so the first column starts and the last column ends on the
 * heading's edges while row hover and focus fills extend into the gutter, and row rules stay on the
 * content edges. Status and empty messages start on the cell text's edge.
 */
export const DataTable = <T extends object>({
  data,
  columns,
  getRowId,
  label,
  emptyMessage,
  state,
  sorting,
  density = "comfortable",
  stickyHeader,
}: DataTableProps<T>) => {
  const sortableColumns = columns.filter((column) => column.sort);
  const showSorting = data.length > 0 || sorting?.manual;
  const activeSort = sortableColumns.some((column) => column.id === sorting?.value?.columnId)
    ? (sorting?.value ?? null)
    : null;
  const tableSorting: SortingState = activeSort
    ? [{ id: activeSort.columnId, desc: activeSort.direction === "descending" }]
    : [];
  const tableColumns: ColumnDef<typeof features, T>[] = columns.map(({ id, sort }) => {
    const localSort = sort === true ? undefined : sort;
    return {
      id,
      accessorFn: localSort && ((record) => localSort.value(record) ?? undefined),
      sortFn: localSort && ((left, right) => localSort.compare(left.original, right.original)),
      enableSorting: Boolean(sorting && sort),
    };
  });
  const table = useTable({
    features,
    data,
    columns: tableColumns,
    getRowId,
    state: { sorting: tableSorting },
    onSortingChange: (update) => {
      const next = (typeof update === "function" ? update(tableSorting) : update)[0];
      sorting?.onChange(
        next ? { columnId: next.id, direction: next.desc ? "descending" : "ascending" } : null,
      );
    },
    manualSorting: sorting?.manual ?? false,
    enableMultiSort: false,
    defaultColumn: { sortDescFirst: false, sortUndefined: "last" },
  });

  return (
    <div className={styles.container}>
      <TableStatus state={state} />
      {showSorting && sortableColumns.length > 0 && sorting && (
        <MobileSortControl columns={sortableColumns} {...sorting} value={activeSort} />
      )}
      <TableScrollArea stickyHeader={stickyHeader} label={label}>
        <table
          className={styles.table}
          data-density={density}
          data-sticky={stickyHeader?.mode}
          aria-label={label}
          aria-busy={state?.type === "loading" || undefined}
        >
          <DataTableHead
            columns={columns}
            activeSort={activeSort}
            stickyHeader={stickyHeader}
            showSorting={showSorting}
            sorting={sorting}
            onSort={(columnId) => table.getColumn(columnId)?.toggleSorting()}
          />
          <tbody>
            {!state && data.length === 0 && (
              <tr className={styles.emptyRow}>
                <td className={styles.emptyCell} colSpan={columns.length}>
                  <p className={styles.message} role="status">
                    {emptyMessage}
                  </p>
                </td>
              </tr>
            )}
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id}>
                {columns.map((column, index) => (
                  <TableCell key={column.id} column={column} index={index} record={row.original} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </TableScrollArea>
    </div>
  );
};

const TableStatus = ({ state }: { state?: TableState }) =>
  state?.message ? (
    <p className={styles.message} role={state.type === "error" ? "alert" : "status"}>
      {state.message}
    </p>
  ) : null;

const TableCell = <T extends object>({
  column,
  index,
  record,
}: {
  column: TableColumn<T>;
  index: number;
  record: T;
}) => (
  <td
    data-align={column.layout?.align}
    data-wrap={column.layout?.wrap}
    data-primary={column.layout?.primary || undefined}
    data-identity={index === 0 || undefined}
    data-row-actions={column.layout?.rowActions || undefined}
  >
    {index > 0 && !column.layout?.rowActions && (
      <span className={styles.mobileLabel} aria-hidden="true">
        {column.header}
      </span>
    )}
    <div className={styles.cellContent}>{column.cell(record)}</div>
  </td>
);
