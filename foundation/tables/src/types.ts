import type { ReactNode } from "react";

import type { TableSort } from "./contracts";

type ColumnLayout = {
  /** Preferred CSS width. Omit on the main text column to use remaining space. */
  width?: string;
  align?: "end";
  /** Keep short values on one line on desktop; mobile content always wraps. */
  wrap?: boolean;
  /** Marks the column containing the row's primary native link; does not make the row clickable. */
  primary?: boolean;
  /** Hide the visible heading and place row actions beside the first cell on mobile. */
  rowActions?: boolean;
};

/**
 * Flat columns with unique IDs and text headings. `cell(record)` renders the content; return a
 * component from it when the content uses hooks. `layout` shapes the column: `width` is a CSS
 * width, omitted on the main text column so it takes the remaining space; `align: "end"` suits
 * numbers; `wrap: false` keeps short values on one line on desktop, while mobile always wraps;
 * `primary` marks the column holding the row's native link; `rowActions` marks the actions column,
 * whose heading is hidden and which sits beside the first cell on mobile. `sort` is `true` for
 * server sorting, `{ value, compare }` for local sorting of a complete collection, or omitted for
 * display-only columns.
 */
export type TableColumn<T> = {
  id: string;
  header: string;
  /** Render the record's content. Return a component for cells that use hooks. */
  cell: (record: T) => ReactNode;
  layout?: ColumnLayout;
  /** Use true for server sorting, a comparator for local sorting, or omit for display-only columns. */
  sort?:
    | true
    | {
        /** The value being ordered; null and undefined sort last in either direction. */
        value: (record: T) => unknown;
        /** Compare two records in ascending order. Called only when both values are present. */
        compare: (left: T, right: T) => number;
      };
};

export type { TableSort } from "./contracts";

/**
 * Controlled single-column sorting for a DataTable. `value` is a TableSort, `{ columnId, direction
 * }` with direction ascending or descending, or null for source order. `onChange` receives the next
 * selection, including null when sorting is cleared. `labels` supplies the localized text for the
 * sort controls: `by`, `original`, `ascending` and `descending`. Set `manual` for server sorting,
 * where the page is already ordered and the table only reports sort changes.
 */
export type TableSorting = {
  /** Server pages already have their global order; only emit sort changes. */
  manual?: boolean;
  value: TableSort;
  /** Receives the next selection, including null when sorting is cleared. */
  onChange: (value: TableSort) => void;
  labels: { by: string; original: string; ascending: string; descending: string };
};

/**
 * Informational loading or error status above a DataTable: `type` is "loading" or "error", with an
 * optional `message`. Omit the message when the surrounding toolbar presents the status.
 */
export type TableState = {
  type: "loading" | "error";
  /** Omit when the surrounding toolbar presents the status. */ message?: string;
};
