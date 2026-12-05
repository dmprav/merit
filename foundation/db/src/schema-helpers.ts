import { sql, type AnyColumn } from "drizzle-orm";
import { check, integer, numeric, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const publicId = (name = "id") =>
  text(name)
    .primaryKey()
    .default(sql`merit_public_id()`);

export const uuidPk = (name = "id") => uuid(name).primaryKey().defaultRandom();

export const recordedAt = (name = "recorded_at") =>
  timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const optimisticRevision = (name = "revision") => integer(name).notNull().default(0);

export const moneyMinorUnits = (name: string) => numeric(name, { precision: 30, scale: 0 });

export const nonNegativeCheck = (name: string, column: AnyColumn) =>
  check(name, sql`${column} >= 0`);

export const positiveCheck = (name: string, column: AnyColumn) => check(name, sql`${column} > 0`);

export const nonBlankCheck = (name: string, column: AnyColumn) =>
  check(name, sql`length(btrim(${column})) > 0`);

export const sqlStringList = (values: readonly [string, ...string[]], separator = sql`, `) =>
  sql.join(
    values.map((value) => sql.raw(`'${value.replaceAll("'", "''")}'`)),
    separator,
  );

export const enumCheck = (
  name: string,
  column: AnyColumn,
  values: readonly [string, ...string[]],
) => check(name, sql`${column} IN (${sqlStringList(values)})`);

/**
 * JavaScript's `\s` set as PostgreSQL regex escapes. PostgreSQL's own `\s` follows the database
 * locale, so spelling the set out keeps the CHECK and the provenance schema's `\S` in agreement.
 */
const javaScriptWhitespace = String.raw`\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff`;

/**
 * Valid provenance column pairs are (NULL, NULL), ('web' or 'assistant', NULL), and ('mcp', a client id with a
 * character outside JavaScript's whitespace set, as the provenance schema requires).
 * With `user`, any recorded provenance also requires that user column to be set.
 * The `IS TRUE` wrapper makes an unknown (NULL) result reject the row instead of passing the CHECK.
 */
export const provenanceCheck = (
  name: string,
  interfaceColumn: AnyColumn,
  clientIdColumn: AnyColumn,
  options: { user?: AnyColumn } = {},
) => {
  const recorded = sql`((${interfaceColumn} IN ('web', 'assistant') AND ${clientIdColumn} IS NULL) OR (${interfaceColumn} = 'mcp' AND ${clientIdColumn} ~ ${sql.raw(`'[^${javaScriptWhitespace}]'`)}))`;
  return check(
    name,
    sql`((${interfaceColumn} IS NULL AND ${clientIdColumn} IS NULL) OR (${options.user ? sql`${options.user} IS NOT NULL AND ` : sql``}${recorded})) IS TRUE`,
  );
};
