import { customType, pgTable, primaryKey } from "drizzle-orm/pg-core";

// A DB-private marker for the lifetime of a version's inserting transaction.
export const versionRecordings = pgTable(
  "version_recordings",
  {
    parentTable: customType<{ data: number }>({ dataType: () => "oid" })("parent_table").notNull(),
    parentRow: customType<{ data: string }>({ dataType: () => "tid" })("parent_row").notNull(),
  },
  (row) => [primaryKey({ columns: [row.parentTable, row.parentRow] })],
).enableRLS();
