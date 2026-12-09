import { getTableName, is } from "drizzle-orm";
import { getTableConfig, PgDialect, PgTable } from "drizzle-orm/pg-core";
import { assert, expect, test } from "vite-plus/test";

import * as applicationsSchema from "@merit/applications/schema";
import * as assistantSchema from "@merit/assistant/schema";
import * as auditSchema from "@merit/audit/schema";
import * as authSchema from "@merit/auth/schema";
import * as contactsSchema from "@merit/contacts/schema";
import * as recordingSchema from "@merit/db/recording-schema";
import * as decisionsSchema from "@merit/decisions/schema";
import * as grantmakingSchema from "@merit/grantmaking/schema";
import * as organizationsSchema from "@merit/organizations/schema";
import { publicIdSchema } from "@merit/public-id";
import * as recommendationsSchema from "@merit/recommendations/schema";
import * as reviewParticipationSchema from "@merit/reviews/participation-schema";
import * as reviewsSchema from "@merit/reviews/schema";
import * as roundsSchema from "@merit/rounds/schema";
import { databaseTest as it } from "@merit/test-support/database";

it("generates public IDs accepted by the shared contract", async ({ database }) => {
  const { rows } = await database.client.query<{ id: string }>(
    "SELECT merit_public_id() AS id FROM generate_series(1, 32)",
  );
  expect(rows).toHaveLength(32);
  for (const { id } of rows) {
    expect(publicIdSchema.parse(id)).toBe(id);
  }
});

it("defines a primary key on every public table and avoids mutable email primary keys", async ({
  database,
}) => {
  const missingPrimaryKey = await database.client.query<{ table_name: string }>(`
    SELECT c.relname AS table_name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND NOT EXISTS (
        SELECT 1 FROM pg_constraint con
        WHERE con.conrelid = c.oid AND con.contype = 'p'
      )
    ORDER BY c.relname
  `);
  const emailPrimaryKeys = await database.client.query<{ table_name: string }>(`
    SELECT c.relname AS table_name
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(con.conkey)
    WHERE n.nspname = 'public'
      AND con.contype = 'p'
      AND a.attname = 'email'
    ORDER BY c.relname
  `);

  expect(missingPrimaryKey.rows).toEqual([]);
  expect(emailPrimaryKeys.rows).toEqual([]);
});

it("indexes every foreign key with a leading non-partial index and avoids duplicate parent FKs", async ({
  database,
}) => {
  const unindexedForeignKeys = await database.client.query<{
    table_name: string;
    constraint_name: string;
    columns: string[];
  }>(`
    SELECT
      c.relname AS table_name,
      con.conname AS constraint_name,
      array_agg(a.attname ORDER BY ord.n) AS columns
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS ord(attnum, n) ON true
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ord.attnum
    WHERE n.nspname = 'public'
      AND con.contype = 'f'
      AND NOT EXISTS (
        SELECT 1
        FROM pg_index idx
        WHERE idx.indrelid = con.conrelid
          AND idx.indisvalid
          AND idx.indisready
          AND idx.indpred IS NULL
          AND idx.indnkeyatts >= array_length(con.conkey, 1)
          AND (string_to_array(idx.indkey::text, ' ')::int2[])[1:array_length(con.conkey, 1)] = con.conkey
      )
    GROUP BY c.relname, con.conname
    ORDER BY c.relname, con.conname
  `);

  const duplicateParentForeignKeys = await database.client.query<{
    table_name: string;
    target_table: string;
    narrow_fk: string;
    wide_fk: string;
  }>(`
    SELECT
      c.relname AS table_name,
      t.relname AS target_table,
      narrow.conname AS narrow_fk,
      wide.conname AS wide_fk
    FROM pg_constraint narrow
    JOIN pg_constraint wide
      ON wide.conrelid = narrow.conrelid
     AND wide.confrelid = narrow.confrelid
     AND wide.oid <> narrow.oid
     AND array_length(narrow.conkey, 1) < array_length(wide.conkey, 1)
     AND NOT EXISTS (
       SELECT 1
       FROM unnest(narrow.conkey, narrow.confkey) AS np(child_col, parent_col)
       WHERE NOT EXISTS (
         SELECT 1
         FROM unnest(wide.conkey, wide.confkey) AS wp(child_col, parent_col)
         WHERE wp.child_col = np.child_col
           AND wp.parent_col = np.parent_col
       )
     )
     AND (
       wide.confmatchtype = 'f'
       OR NOT EXISTS (
         SELECT 1
         FROM unnest(wide.conkey, wide.confkey) AS wp(child_col, parent_col)
         JOIN pg_attribute a
           ON a.attrelid = wide.conrelid
          AND a.attnum = wp.child_col
          AND NOT a.attisdropped
         WHERE NOT EXISTS (
           SELECT 1
           FROM unnest(narrow.conkey, narrow.confkey) AS np(child_col, parent_col)
           WHERE np.child_col = wp.child_col
             AND np.parent_col = wp.parent_col
         )
           AND NOT a.attnotnull
       )
     )
    JOIN pg_class c ON c.oid = narrow.conrelid
    JOIN pg_class t ON t.oid = narrow.confrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND narrow.contype = 'f'
      AND wide.contype = 'f'
    ORDER BY c.relname, narrow.conname
  `);

  expect(unindexedForeignKeys.rows).toEqual([]);
  expect(duplicateParentForeignKeys.rows).toEqual([]);
});

it("anchors case and round pairs with one foreign key to application_cases", async ({
  database,
}) => {
  const { rows } = await database.client.query<{ table_name: string; round_column: string }>(`
    SELECT c.relname AS table_name, round_col.attname AS round_column
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute case_col ON case_col.attrelid = c.oid AND case_col.attname = 'case_id'
    JOIN pg_attribute round_col ON round_col.attrelid = c.oid
      AND round_col.attname IN ('round_id', 'criteria_round_id')
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND c.oid <> 'public.application_cases'::regclass
      AND NOT EXISTS (
        SELECT 1
        FROM pg_constraint fk
        WHERE fk.conrelid = c.oid
          AND fk.confrelid = 'public.application_cases'::regclass
          AND fk.contype = 'f'
          AND case_col.attnum = ANY(fk.conkey)
          AND round_col.attnum = ANY(fk.conkey)
      )
    ORDER BY c.relname, round_col.attname
  `);

  const allowedUnanchoredPairs = [
    // Audit context IDs preserve history after live records are deleted.
    { table_name: "audit_events", round_column: "round_id" },
    // Navigation pins point to exactly one round, case, or assignment.
    { table_name: "grant_navigation_pins", round_column: "round_id" },
  ];
  expect(rows).toEqual(allowedUnanchoredPairs);
});

it("enforces SQL CHECK constraints on status, kind, role, and delivery columns", async ({
  database,
}) => {
  const uncheckedColumns = await database.client.query<{
    table_name: string;
    column_name: string;
  }>(`
    SELECT c.relname AS table_name, a.attname AS column_name
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_type t ON t.oid = a.atttypid
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND t.typname = 'text'
      AND (
        a.attname ~ '^(status|kind|role|administration|delivery|intake_status|change_kind|decision_status)$'
        OR (c.relname = 'organization_invitations' AND a.attname = 'purpose')
      )
      AND NOT EXISTS (
        SELECT 1
        FROM pg_constraint con
        WHERE con.conrelid = c.oid
          AND con.contype = 'c'
          AND a.attnum = ANY(con.conkey)
      )
    ORDER BY c.relname, a.attname
  `);

  expect(uncheckedColumns.rows).toEqual([]);
});

// PostgreSQL truncates these ASCII identifiers at 63 bytes.
const postgresNames = (names: (string | undefined)[]) =>
  names.filter((name) => name !== undefined).map((name) => name.slice(0, 63));

it("installs the declared constraints and indexes in the baseline", async ({ database }) => {
  const tables = [
    applicationsSchema,
    assistantSchema,
    auditSchema,
    authSchema,
    contactsSchema,
    recordingSchema,
    decisionsSchema,
    grantmakingSchema,
    organizationsSchema,
    recommendationsSchema,
    reviewParticipationSchema,
    reviewsSchema,
    roundsSchema,
  ].flatMap((schema) => Object.values(schema).filter((value) => is(value, PgTable)));
  const { rows: installedTables } = await database.client.query<{ table_name: string }>(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `);
  expect(tables.map(getTableName).sort()).toEqual(
    installedTables.map(({ table_name }) => table_name).sort(),
  );

  const { rows } = await database.client.query<{
    table_name: string;
    name: string;
    is_index: boolean;
  }>(`
    SELECT c.relname AS table_name, con.conname AS name, false AS is_index
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    WHERE con.connamespace = 'public'::regnamespace
    UNION ALL
    SELECT tablename, indexname, true FROM pg_indexes WHERE schemaname = 'public'
  `);
  const installed = new Set(rows.map(({ table_name, name }) => `${table_name}.${name}`));
  const exactIndexTables = new Set<PgTable>([
    grantmakingSchema.navigationPins,
    organizationsSchema.aiProviderSpend,
  ]);
  const missing: string[] = [];
  for (const table of tables) {
    const { name, columns, checks, uniqueConstraints, foreignKeys, indexes } =
      getTableConfig(table);
    const declared = postgresNames([
      ...checks.map(({ name }) => name),
      ...uniqueConstraints.map((constraint) => constraint.getName()),
      ...columns.filter(({ isUnique }) => isUnique).map(({ uniqueName }) => uniqueName),
      ...foreignKeys.map((key) => key.getName()),
    ]);
    const indexNames = postgresNames(indexes.map(({ config }) => config.name));

    if (exactIndexTables.has(table)) {
      const installedIndexes = rows
        .filter(({ table_name, is_index }) => table_name === name && is_index)
        .map((row) => row.name);
      expect(new Set(installedIndexes), name).toEqual(new Set([`${name}_pkey`, ...indexNames]));
    } else {
      declared.push(...indexNames);
    }

    const qualifiedNames = declared.map((objectName) => `${name}.${objectName}`);
    missing.push(...qualifiedNames.filter((objectName) => !installed.has(objectName)));
  }
  expect(missing).toEqual([]);
});

test.each([
  {
    table: roundsSchema.fundingRounds,
    column: roundsSchema.fundingRounds.budgetMinorUnits,
    constraint: "funding_rounds_budget_check",
  },
  {
    table: applicationsSchema.materialVersions,
    column: applicationsSchema.materialVersions.requestedMinorUnits,
    constraint: "material_requested_check",
  },
  {
    table: recommendationsSchema.recommendationVersions,
    column: recommendationsSchema.recommendationVersions.allocationMinorUnits,
    constraint: "recommendation_allocation_check",
  },
])("generates a nonnegative, NaN-rejecting Drizzle CHECK for $constraint", (entry) => {
  const { checks, name } = getTableConfig(entry.table);
  const check = checks.find((candidate) => candidate.name === entry.constraint);
  assert(check);
  const qualifiedColumn = `"${name}"."${entry.column.name}"`;

  expect(new PgDialect().sqlToQuery(check.value).sql).toContain(
    `${qualifiedColumn} >= 0 AND ${qualifiedColumn} <> 'NaN'`,
  );
});

it("stores committed money as constrained numeric(30,0) minor units and checks currency columns", async ({
  database,
}) => {
  const moneyColumns = await database.client.query<{
    table_name: string;
    column_name: string;
    column_type: string;
    checks: string[];
  }>(`
    SELECT
      c.relname AS table_name,
      quote_ident(a.attname) AS column_name,
      format_type(a.atttypid, a.atttypmod) AS column_type,
      ARRAY(
        SELECT pg_get_constraintdef(con.oid)
        FROM pg_constraint con
        WHERE con.conrelid = c.oid
          AND con.contype = 'c'
          AND con.convalidated
          AND a.attnum = ANY(con.conkey)
        ORDER BY con.conname
      ) AS checks
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND (
        a.attname ~ '_minor_units$'
        OR (
          a.attname ~ '(^|_)(amount|budget|allocation|grant_amount|eur|cents)(_|$)'
          AND format_type(a.atttypid, a.atttypmod) IN ('real', 'double precision')
        )
      )
    ORDER BY c.relname, a.attname
  `);

  const uncheckedCurrencyColumns = await database.client.query<{
    table_name: string;
    column_name: string;
  }>(`
    SELECT c.relname AS table_name, a.attname AS column_name
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND a.attname ~ '(^|_)currency$'
      AND NOT EXISTS (
        SELECT 1
        FROM pg_constraint con
        WHERE con.conrelid = c.oid
          AND con.contype = 'c'
          AND a.attnum = ANY(con.conkey)
      )
    ORDER BY c.relname, a.attname
  `);

  // Matches a quoted three-letter currency code other than EUR in a constraint definition.
  const otherCurrencyCode = String.raw`'(?!EUR')[A-Z]{3}'`;
  const nonEuroCurrencyChecks = await database.client.query<{
    table_name: string;
    column_name: string;
  }>(
    `
    SELECT c.relname AS table_name, a.attname AS column_name
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND a.attname ~ '(^|_)currency$'
      AND NOT EXISTS (
        SELECT 1
        FROM pg_constraint con
        WHERE con.conrelid = c.oid
          AND con.contype = 'c'
          AND a.attnum = ANY(con.conkey)
          -- The check must pin this column to EUR and admit no other currency code.
          AND pg_get_constraintdef(con.oid) ~ ('\\m' || a.attname || ' = ''EUR''::text')
          AND pg_get_constraintdef(con.oid) !~ $1
      )
    ORDER BY c.relname, a.attname
  `,
    [otherCurrencyCode],
  );
  const admitsUsd = await database.client.query<{ matches: boolean }>(
    `SELECT 'CHECK ((amount_currency = ANY (ARRAY[''EUR''::text, ''USD''::text])))' ~ $1 AS matches`,
    [otherCurrencyCode],
  );

  expect(
    moneyColumns.rows.filter(
      ({ column_name, column_type, checks }) =>
        column_type !== "numeric(30,0)" ||
        !checks.some((check) => rejectsMoneyNaN(column_name, check)),
    ),
  ).toEqual([]);
  expect(uncheckedCurrencyColumns.rows).toEqual([]);
  expect(nonEuroCurrencyChecks.rows).toEqual([]);
  expect(admitsUsd.rows).toEqual([{ matches: true }]);
});

it("enables row-level security on every public table outside the runtime allowlist", async ({
  database,
}) => {
  const unprotectedTables = await database.client.query<{
    table_name: string;
    rls_enabled: boolean;
    policy_count: number;
  }>(`
    SELECT
      c.relname AS table_name,
      c.relrowsecurity AS rls_enabled,
      (SELECT count(*)::int FROM pg_policy pol WHERE pol.polrelid = c.oid) AS policy_count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      -- Keep this list aligned with createRuntimeDatabasePool.
      AND c.relname NOT IN ('app_users', 'guest_sessions', 'access_requests',
                            'access_request_limits', 'demo_entry_limits', 'pending_file_deletions')
      AND (
        NOT c.relrowsecurity
        -- These tables intentionally use RLS's default-deny behavior.
        OR (c.relname NOT IN ('version_recordings', 'ai_provider_spend')
          AND NOT EXISTS (SELECT 1 FROM pg_policy pol WHERE pol.polrelid = c.oid))
      )
    ORDER BY c.relname
  `);

  expect(unprotectedTables.rows).toEqual([]);
});

it("keeps version recording markers in unlogged storage", async ({ database }) => {
  const { rows } = await database.client.query(`
    SELECT relpersistence FROM pg_class WHERE oid = 'public.version_recordings'::regclass
  `);
  expect(rows).toEqual([{ relpersistence: "u" }]);
});

// RLS policies evaluate these scope helpers directly under the calling role;
// every other SECURITY DEFINER function must revoke PUBLIC execute explicitly.
const PUBLIC_RLS_SCOPE_HELPERS = new Set([
  "merit_onboarding_ids()",
  "merit_workspace_ids()",
  "merit_workspace_membership()",
  "merit_assignment_context(boolean)",
  "merit_reviewer_assignment_ids()",
  "merit_managed_assignment_ids()",
  "merit_live_invitation(text,text,text,text)",
]);

it("pins search_path on Merit routines and restricts PUBLIC execute on SECURITY DEFINER functions", async ({
  database,
}) => {
  const { rows } = await database.client.query<{
    function_name: string;
    search_path: string | null;
    security_definer: boolean;
    public_executable: boolean;
  }>(`
    SELECT
      p.oid::regprocedure::text AS function_name,
      (
        SELECT right(cfg, -length('search_path='))
        FROM unnest(p.proconfig) AS cfg
        WHERE starts_with(cfg, 'search_path=')
      ) AS search_path,
      p.prosecdef AS security_definer,
      has_function_privilege('public', p.oid, 'EXECUTE') AS public_executable
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind IN ('f', 'p', 'w')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass
          AND d.objid = p.oid
          AND d.refclassid = 'pg_extension'::regclass
          AND d.deptype = 'e'
      )
    ORDER BY function_name
  `);

  const unsafeFunctions = rows.filter(
    (fn) =>
      fn.search_path !== "pg_catalog, pg_temp" ||
      (fn.security_definer &&
        fn.public_executable &&
        !PUBLIC_RLS_SCOPE_HELPERS.has(fn.function_name)),
  );

  expect(rows.length).toBeGreaterThan(0);
  expect(unsafeFunctions).toEqual([]);
});

it("uses the statement clock for pending reviewer message discovery", async ({ database }) => {
  const { rows } = await database.client.query<{ volatility: string; source: string }>(`
    SELECT provolatile AS volatility, prosrc AS source
    FROM pg_proc
    WHERE oid = 'public.merit_pending_reviewer_messages(integer, uuid)'::regprocedure
  `);

  expect(rows).toHaveLength(1);
  expect(rows[0]?.volatility).toBe("s");
  expect(rows[0]?.source).toContain("statement_timestamp()");
  expect(rows[0]?.source).not.toContain("clock_timestamp()");
});

// `memberships.version` is a 0-based optimistic revision counter; all other `version`
// and `format_version` columns are 1-based version numbers (`> 0`).
const ZERO_BASED_VERSION_TABLES = new Set(["memberships"]);

const skipSqlQuoted = (expr: string, index: number): number => {
  const quote = expr[index];
  if (quote !== "'" && quote !== '"') {
    return index;
  }
  let i = index + 1;
  while (i < expr.length) {
    if (expr[i] === quote) {
      if (expr[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i;
    }
    i += 1;
  }
  return expr.length - 1;
};

const stripOuterParens = (expr: string): string => {
  let current = expr.trim();
  while (current.startsWith("(") && current.endsWith(")")) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < current.length; i += 1) {
      const ch = current[i];
      if (ch === "'" || ch === '"') {
        i = skipSqlQuoted(current, i);
        continue;
      }
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
        if (depth === 0 && i < current.length - 1) {
          wrapsWhole = false;
          break;
        }
      }
    }
    if (!wrapsWhole) {
      break;
    }
    current = current.slice(1, -1).trim();
  }
  return current;
};

const splitTopLevelAnd = (expr: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === "'" || ch === '"') {
      i = skipSqlQuoted(expr, i);
      continue;
    }
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
    } else if (depth === 0 && /^\s+AND\s+/iu.test(expr.slice(i))) {
      parts.push(expr.slice(start, i).trim());
      const match = /^\s+AND\s+/iu.exec(expr.slice(i));
      i += (match?.[0].length ?? 1) - 1;
      start = i + 1;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
};

const checkConjuncts = (checkDef: string) =>
  splitTopLevelAnd(stripOuterParens(checkDef.replace(/^CHECK\s*/iu, ""))).map(stripOuterParens);

const rejectsMoneyNaN = (column: string, checkDef: string) => {
  const rejectsNaN = `${column} <> 'NaN'::numeric`;
  const nullBranch = `(${column} IS NULL) OR `;
  return checkConjuncts(checkDef).some(
    (conjunct) =>
      conjunct === rejectsNaN ||
      (conjunct.startsWith(nullBranch) &&
        checkConjuncts(conjunct.slice(nullBranch.length)).includes(rejectsNaN)),
  );
};

test("allows a null-only bypass of a money NaN guard", () => {
  const rejection = "amount_minor_units <> 'NaN'::numeric";
  expect(rejectsMoneyNaN("amount_minor_units", `CHECK ((${rejection}))`)).toBe(true);
  expect(
    rejectsMoneyNaN(
      "amount_minor_units",
      `CHECK (((amount_minor_units IS NULL) OR (${rejection})))`,
    ),
  ).toBe(true);
  expect(rejectsMoneyNaN("amount_minor_units", `CHECK (((allow_any) OR (${rejection})))`)).toBe(
    false,
  );
});

const satisfiesLowerBound = (column: string, checkDef: string, requiresPositive: boolean) => {
  const quotedCol = `"?${column}"?`;
  const boundPattern = requiresPositive
    ? new RegExp(`^${quotedCol}\\s*>\\s*0$`, "iu")
    : new RegExp(`^${quotedCol}\\s*(?:>=\\s*0|>\\s*0)$`, "iu");
  return checkConjuncts(checkDef).some((conjunct) => boundPattern.test(conjunct));
};

test("recognizes top-level lower bounds while rejecting OR bypasses and ignoring quoted parens", () => {
  expect(satisfiesLowerBound("version", "CHECK (((version > 0) OR (version = 0)))", true)).toBe(
    false,
  );
  expect(satisfiesLowerBound("version", "CHECK (((version > 0) AND (version < 100)))", true)).toBe(
    true,
  );
  expect(
    satisfiesLowerBound("position", `CHECK (((label <> '('::text) AND ("position" >= 0)))`, false),
  ).toBe(true);
});

const provenanceClientIdPattern = String.raw`[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]`;

const matchesProvenanceCheck = (
  interfaceColumn: string,
  clientIdColumn: string,
  def: string,
  userColumn: string | null,
) => {
  // Match PostgreSQL's pretty-printed expression in full, including its boolean grouping.
  const missing = `${interfaceColumn} IS NULL AND ${clientIdColumn} IS NULL`;
  const withoutClient = `(${interfaceColumn} = ANY (ARRAY['web'::text, 'assistant'::text])) AND ${clientIdColumn} IS NULL`;
  const withClient = `${interfaceColumn} = 'mcp'::text AND ${clientIdColumn} ~ '${provenanceClientIdPattern}'::text`;
  const recorded = `${withoutClient} OR ${withClient}`;
  const attributed = userColumn ? `${userColumn} IS NOT NULL AND (${recorded})` : recorded;
  return def === `CHECK ((${missing} OR ${attributed}) IS TRUE)`;
};

test("recognizes provenance CHECKs and rejects weaker null, client ID, and interface rules", () => {
  const check = String.raw`CHECK ((recorder_provenance_interface IS NULL AND recorder_provenance_client_id IS NULL OR recorder_user_id IS NOT NULL AND ((recorder_provenance_interface = ANY (ARRAY['web'::text, 'assistant'::text])) AND recorder_provenance_client_id IS NULL OR recorder_provenance_interface = 'mcp'::text AND recorder_provenance_client_id ~ '[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'::text)) IS TRUE)`;

  const matches = (def: string) =>
    matchesProvenanceCheck(
      "recorder_provenance_interface",
      "recorder_provenance_client_id",
      def,
      "recorder_user_id",
    );

  expect(matches(check)).toBe(true);
  for (const drifted of [
    check.replace(" IS TRUE", ""),
    check.replace("'assistant'::text", "'desktop'::text"),
    check.replace(
      ")) AND recorder_provenance_client_id IS NULL",
      ")) OR recorder_provenance_client_id IS NULL",
    ),
    check.replace(/~ '[^']+'/u, "~ '.'"),
    check.replace("recorder_user_id IS NOT NULL", "recorder_user_id IS NULL"),
  ]) {
    expect(matches(drifted), drifted).toBe(false);
  }
});

it("enforces provenance CHECK semantics on every interface and client ID pair", async ({
  database,
}) => {
  const { rows } = await database.client.query<{
    table_name: string;
    interface_column: string;
    client_id_column: string;
    checks: Array<{ def: string; user_column: string | null }>;
  }>(`
    SELECT
      c.relname AS table_name,
      quote_ident(i.attname) AS interface_column,
      quote_ident(client.attname) AS client_id_column,
      coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'def', pg_get_constraintdef(con.oid, true),
          'user_column', quote_ident(actor.attname)
        ) ORDER BY con.conname)
        FROM pg_constraint con
        LEFT JOIN pg_attribute actor ON actor.attrelid = c.oid
          AND actor.attnum = ANY(con.conkey)
          AND actor.attnum NOT IN (i.attnum, client.attnum)
        WHERE con.conrelid = c.oid
          AND con.contype = 'c'
          AND con.convalidated
          AND i.attnum = ANY(con.conkey)
          AND client.attnum = ANY(con.conkey)
      ), '[]'::jsonb) AS checks
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute i ON i.attrelid = c.oid
    JOIN pg_attribute client ON client.attrelid = c.oid
      AND client.attname = regexp_replace(i.attname, '_interface$', '_client_id')
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND i.attnum > 0 AND NOT i.attisdropped
      AND client.attnum > 0 AND NOT client.attisdropped
      AND i.attname ~ '_interface$'
    ORDER BY c.relname, i.attname
  `);

  expect(rows.length).toBeGreaterThan(0);
  expect(
    rows.filter(({ interface_column, client_id_column, checks }) => {
      // These pairs require attribution even if the CHECK stops referencing the user column.
      const recorder = /^(recorder|closed_by)_provenance_interface$/u.exec(interface_column)?.[1];
      return !checks.some(({ def, user_column }) =>
        matchesProvenanceCheck(
          interface_column,
          client_id_column,
          def,
          recorder ? `${recorder}_user_id` : user_column,
        ),
      );
    }),
  ).toEqual([]);
});

it("enforces bounds on integer version/revision/position columns", async ({ database }) => {
  const counterColumns = await database.client.query<{
    table_name: string;
    column_name: string;
    checks: Array<{ column: string; def: string }>;
  }>(`
    SELECT
      c.relname AS table_name,
      a.attname AS column_name,
      coalesce(
        (
          SELECT jsonb_agg(entry)
          FROM (
            SELECT jsonb_build_object('column', a.attname, 'def', pg_get_constraintdef(con.oid)) AS entry
            FROM pg_constraint con
            WHERE con.conrelid = c.oid
              AND con.contype = 'c'
              AND a.attnum = ANY(con.conkey)
            UNION ALL
            SELECT jsonb_build_object('column', pa.attname, 'def', pg_get_constraintdef(parent_check.oid)) AS entry
            FROM pg_constraint fk
            JOIN LATERAL unnest(fk.conkey, fk.confkey) AS cols(child_attnum, parent_attnum)
              ON cols.child_attnum = a.attnum
            JOIN pg_attribute pa
              ON pa.attrelid = fk.confrelid
             AND pa.attnum = cols.parent_attnum
             AND NOT pa.attisdropped
            JOIN pg_constraint parent_check
              ON parent_check.conrelid = fk.confrelid
             AND parent_check.contype = 'c'
             AND cols.parent_attnum = ANY(parent_check.conkey)
            WHERE fk.conrelid = c.oid
              AND fk.contype = 'f'
              AND (
                fk.confmatchtype = 'f'
                OR NOT EXISTS (
                  SELECT 1
                  FROM pg_attribute sibling
                  WHERE sibling.attrelid = fk.conrelid
                    AND sibling.attnum = ANY(fk.conkey)
                    AND NOT sibling.attisdropped
                    AND NOT sibling.attnotnull
                )
              )
          ) entries
        ),
        '[]'::jsonb
      ) AS checks
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_type t ON t.oid = a.atttypid
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND a.attnotnull
      AND t.typname IN ('int2', 'int4', 'int8')
      AND a.attname IN ('revision', 'version', 'position', 'format_version')
    ORDER BY c.relname, a.attname
  `);

  const uncheckedCounterColumns = counterColumns.rows.filter((row) => {
    const requiresPositive =
      row.column_name === "format_version" ||
      (row.column_name === "version" && !ZERO_BASED_VERSION_TABLES.has(row.table_name));
    return !row.checks.some((check) =>
      satisfiesLowerBound(check.column, check.def, requiresPositive),
    );
  });

  expect(counterColumns.rows.length).toBeGreaterThan(0);
  expect(counterColumns.rows).toContainEqual(
    expect.objectContaining({ table_name: "review_states", column_name: "revision" }),
  );
  expect(uncheckedCounterColumns).toEqual([]);
});

it("guards audit events and immutable grantmaking and AI review records with row triggers", async ({
  database,
}) => {
  // pg_trigger.tgtype flags for row triggers before changes and after child inserts.
  const beforeUpdateOrDelete = 1 | 2 | 8 | 16;
  const afterInsert = 1 | 4;
  const versionChildren = [
    "assessment_version_observations",
    "criteria_version_items",
    "material_version_answers",
    "material_version_evidence",
  ];
  const aiReviewChildren = [
    "ai_review_citations",
    "ai_review_items",
    "ai_review_questions",
    "ai_review_sections",
  ];
  const expectedTriggers = [
    {
      functionName: "audit_preserve_event",
      type: beforeUpdateOrDelete,
      tables: ["audit_events"],
    },
    {
      functionName: "grantmaking_preserve_version",
      type: beforeUpdateOrDelete,
      tables: [
        ...versionChildren,
        "assessment_versions",
        "committee_decision_versions",
        "criteria_versions",
        "decision_condition_confirmations",
        "material_versions",
        "recommendation_versions",
      ],
    },
    {
      functionName: "grantmaking_preserve_version",
      type: afterInsert,
      tables: versionChildren,
    },
    {
      functionName: "ai_reviews_preserve",
      type: beforeUpdateOrDelete,
      tables: ["ai_reviews", ...aiReviewChildren],
    },
    {
      functionName: "ai_reviews_preserve",
      type: afterInsert,
      tables: aiReviewChildren,
    },
  ];
  const { rows } = await database.client.query<{
    table_name: string;
    function_name: string;
    trigger_type: number;
  }>(`
    SELECT c.relname AS table_name, p.proname AS function_name, tg.tgtype AS trigger_type
    FROM pg_trigger tg
    JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_proc p ON p.oid = tg.tgfoid
    WHERE c.relnamespace = 'public'::regnamespace
      AND p.pronamespace = 'public'::regnamespace
      AND NOT tg.tgisinternal
      AND tg.tgenabled IN ('O', 'A')
      AND tg.tgqual IS NULL
      AND tg.tgattr = ''::int2vector
  `);

  for (const { functionName, type, tables } of expectedTriggers) {
    expect(
      rows
        .filter((row) => row.function_name === functionName && row.trigger_type === type)
        .map((row) => row.table_name)
        .sort(),
      `${functionName}, pg_trigger.tgtype = ${type}`,
    ).toEqual(tables.toSorted());
  }
});

it("requires demo lifetime and seed metadata at the database boundary", async ({ db }) => {
  for (const metadata of [
    { demoExpiresAt: new Date(), demoSeedVersion: null },
    { demoExpiresAt: null, demoSeedVersion: 1 },
    { demoExpiresAt: new Date(), demoSeedVersion: 0 },
  ]) {
    await expect(
      db.insert(organizationsSchema.organizations).values({
        id: crypto.randomUUID(),
        slug: `demo-${crypto.randomUUID()}`,
        name: "Invalid demo",
        kind: "demo",
        ...metadata,
      }),
    ).rejects.toThrow();
  }
});

const reviewTest = it.extend("reviewCases", async ({ database }) => {
  await database.client.query(
    "INSERT INTO organizations (id,name,slug) VALUES ('alder','Alder','alder')",
  );
  await database.client.query("BEGIN");
  await database.client.query(
    "INSERT INTO funding_rounds (id,organization_id,manager_name,title,purpose,snapshot_date,decision_status,criteria_version) VALUES ('round-1','alder','Dana','Round','Purpose','2026-11-01','open',1)",
  );
  await database.client.query(
    "INSERT INTO criteria_versions (round_id,version) VALUES ('round-1',1)",
  );
  await database.client.query(
    "INSERT INTO application_cases (id,organization_id,round_id,position,material_version,intake_status,revision) VALUES ('reviewed','alder','round-1',0,1,'ready',3),('empty','alder','round-1',1,1,'in_preparation',0)",
  );
  await database.client.query(
    "INSERT INTO material_versions (case_id,version,title,change_kind,source_kind) VALUES ('reviewed',1,'Reviewed application','initial','recorded_external'),('empty',1,'Empty application','initial','recorded_external')",
  );
  await database.client.query("COMMIT");
  await database.client.query(
    "INSERT INTO review_states (case_id,revision) VALUES ('reviewed',7),('empty',0)",
  );
  return database.client;
});

reviewTest(
  "records an AI review and its child in a single writable CTE",
  async ({ reviewCases }) => {
    const runId = crypto.randomUUID();
    await reviewCases.query(
      `INSERT INTO ai_review_runs
      (organization_id, run_id, case_id, round_id, application_version, criteria_version,
       user_id, provenance_interface, provider, model, state)
    VALUES ('alder', $1, 'reviewed', 'round-1', 1, 1, 'manager', 'web', 'test', 'test', 'saved')`,
      [runId],
    );
    const { rows } = await reviewCases.query<{ ai_review_id: string }>(
      `WITH saved AS (
      INSERT INTO ai_reviews
        (organization_id, run_id, case_id, round_id, application_version, criteria_version,
         provider, model, run_by_user_id, run_by_name, provenance_interface,
         position, amount_minor_units, amount_currency, reasoning)
      VALUES ('alder', $1, 'reviewed', 'round-1', 1, 1, 'test', 'test', 'manager', 'Dana',
        'web', 'Defer', 0, 'EUR', 'Needs clarification')
      RETURNING organization_id, id
    )
    INSERT INTO ai_review_questions (organization_id, ai_review_id, ordinal, text)
    SELECT organization_id, id, 0, 'Clarify the timeline' FROM saved
    RETURNING ai_review_id`,
      [runId],
    );
    expect(rows).toHaveLength(1);
    const [question] = rows;
    assert.isDefined(question);
    await expect(
      reviewCases.query(
        "INSERT INTO ai_review_questions VALUES ('alder', $1, 1, 'A later question')",
        [question.ai_review_id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  },
);

reviewTest(
  "keeps the funding round manager name after deleting the user",
  async ({ reviewCases }) => {
    await reviewCases.query("INSERT INTO app_users (id, name) VALUES ('manager', 'Dana')");
    await reviewCases.query("UPDATE funding_rounds SET manager_user_id = 'manager'");
    await reviewCases.query("DELETE FROM app_users WHERE id = 'manager'");
    const { rows } = await reviewCases.query(
      "SELECT manager_user_id, manager_name FROM funding_rounds",
    );
    expect(rows).toEqual([{ manager_user_id: null, manager_name: "Dana" }]);
  },
);

reviewTest(
  "stores application, review, and recommendation revisions independently",
  async ({ reviewCases }) => {
    await reviewCases.query(
      "INSERT INTO recommendation_versions (case_id,revision,position,allocation_minor_units,allocation_currency,reasoning) VALUES ('reviewed',1,'Fund',1000,'EUR','First'),('reviewed',2,'Fund',2000,'EUR','Second')",
    );
    const history = (
      await reviewCases.query("SELECT * FROM recommendation_versions ORDER BY revision")
    ).rows;

    await reviewCases.query("UPDATE review_states SET revision=8 WHERE case_id='reviewed'");

    expect((await reviewCases.query("SELECT * FROM review_states ORDER BY case_id")).rows).toEqual([
      { case_id: "empty", revision: 0 },
      { case_id: "reviewed", revision: 8 },
    ]);
    expect(
      (await reviewCases.query("SELECT * FROM recommendation_versions ORDER BY revision")).rows,
    ).toEqual(history);
    expect(
      (await reviewCases.query("SELECT revision FROM application_cases WHERE id='reviewed'")).rows,
    ).toEqual([{ revision: 3 }]);
  },
);

reviewTest("rejects records tied to a case from another round", async ({ reviewCases }) => {
  await reviewCases.query("INSERT INTO app_users (id, name) VALUES ('manager', 'Dana')");
  await reviewCases.query("BEGIN");
  await reviewCases.query(`
    INSERT INTO funding_rounds (id, organization_id, manager_name, title, purpose, snapshot_date, decision_status, criteria_version)
    VALUES ('round-2', 'alder', 'Dana', 'Other round', 'Purpose', '2026-11-01', 'open', 1)
  `);
  await reviewCases.query(
    "INSERT INTO criteria_versions (round_id, version) VALUES ('round-2', 1)",
  );
  await reviewCases.query("COMMIT");
  await reviewCases.query(
    "INSERT INTO contacts (organization_id, name) VALUES ('alder', 'Reviewer')",
  );
  await reviewCases.query(`
    INSERT INTO assessments (organization_id, case_id, id, contact_id, reviewer, position)
    SELECT 'alder', 'reviewed', gen_random_uuid(), id, name, 0 FROM contacts
  `);

  const insertRun = (round: string, caseId = "reviewed") =>
    reviewCases.query<{ run_id: string }>(
      `INSERT INTO ai_review_runs (organization_id, run_id, case_id, round_id, application_version,
          criteria_version, user_id, provenance_interface, provider, model, state)
       VALUES ('alder', gen_random_uuid(), $2, $1, 1, 1, 'manager', 'web', 'openai', 'model', 'saved')
       RETURNING run_id`,
      [round, caseId],
    );

  const run = (await insertRun("round-1")).rows[0];
  assert(run);

  const cases = [
    [
      "application_pdfs_case_fk",
      `
      INSERT INTO application_pdfs (organization_id, round_id, case_id, uploader_id, filename, byte_length, sample, attached_at)
      VALUES ('alder', 'round-2', 'reviewed', 'manager', 'proposal.pdf', 100, 'proposal', now())
    `,
    ],
    [
      "review_requests_case_fk",
      `
      INSERT INTO review_requests (organization_id, case_id, id, contact_id, reviewer, material_version,
        criteria_round_id, criteria_version, status, position)
      SELECT 'alder', 'reviewed', gen_random_uuid(), id, name, 1, 'round-2', 1, 'outstanding', 0 FROM contacts
    `,
    ],
    [
      "assessment_versions_case_round_fk",
      `
      INSERT INTO assessment_versions (organization_id, case_id, assessment_id, version, criteria_round_id,
        criteria_version, reasoning, note)
      SELECT 'alder', 'reviewed', id, 1, 'round-2', 1, 'Judgment', '' FROM assessments
    `,
    ],
  ] as const;
  for (const [constraint, statement] of cases) {
    await expect(reviewCases.query(statement)).rejects.toMatchObject({ constraint });
  }
  await expect(insertRun("round-2")).rejects.toMatchObject({
    constraint: "ai_review_runs_case_fk",
  });

  const insertReview = (round: string, runId: string) =>
    reviewCases.query(
      `INSERT INTO ai_reviews (organization_id, run_id, case_id, round_id, application_version, criteria_version,
          provider, model, run_by_user_id, run_by_name, provenance_interface, position, amount_minor_units,
          amount_currency, reasoning)
       VALUES ('alder', $1, 'reviewed', $2, 1, 1, 'openai', 'model', 'manager', 'Dana', 'web', 'Fund', 1, 'EUR', 'Judgment')`,
      [runId, round],
    );

  await expect(insertReview("round-2", run.run_id)).rejects.toMatchObject({
    constraint: "ai_reviews_case_fk",
  });
  await expect(insertReview("round-1", crypto.randomUUID())).rejects.toMatchObject({
    constraint: "ai_reviews_run_fk",
  });
  const otherCaseRun = (await insertRun("round-1", "empty")).rows[0];
  assert(otherCaseRun);
  await expect(insertReview("round-1", otherCaseRun.run_id)).rejects.toMatchObject({
    constraint: "ai_reviews_run_fk",
  });
});

reviewTest(
  "checks PDF keys and attachment dates while permitting staging",
  async ({ reviewCases }) => {
    await reviewCases.query("INSERT INTO app_users (id, name) VALUES ('manager', 'Dana')");
    const pdf = await reviewCases.query<{ id: string }>(`
    INSERT INTO application_pdfs (organization_id, round_id, case_id, uploader_id, filename, byte_length, sample)
    VALUES ('alder', 'round-1', 'reviewed', 'manager', 'proposal.pdf', 100, 'proposal') RETURNING id
  `);
    const row = pdf.rows[0];
    assert(row);
    await expect(
      reviewCases.query(
        "UPDATE application_pdfs SET attached_at = created_at - interval '1 second' WHERE id = $1",
        [row.id],
      ),
    ).rejects.toMatchObject({ constraint: "application_pdfs_attachment_check" });
    await expect(
      reviewCases.query(`
      INSERT INTO application_pdfs (organization_id, round_id, uploader_id, filename, byte_length, object_key, sha256)
      VALUES ('alder', 'round-1', 'manager', 'proposal.pdf', 100, 'files/invalid', repeat('a', 64))
    `),
    ).rejects.toMatchObject({ constraint: "application_pdfs_object_key_check" });
  },
);

reviewTest(
  "links AI review leases to runs and reserves each admission once",
  async ({ reviewCases }) => {
    await reviewCases.query("INSERT INTO app_users (id, name) VALUES ('manager', 'Dana')");
    const { rows } = await reviewCases.query<{ run_id: string }>(`
    INSERT INTO ai_review_runs (organization_id, run_id, case_id, round_id, application_version,
      criteria_version, user_id, provenance_interface, provider, model, state)
    SELECT 'alder', gen_random_uuid(), 'reviewed', 'round-1', 1, 1, 'manager', 'web', 'openai', 'model', 'running'
    FROM generate_series(1,2) RETURNING run_id
  `);
    const [first, second] = rows;
    assert(first && second);
    await reviewCases.query(`
    INSERT INTO provider_admissions (organization_id, user_id, kind, started_at)
    VALUES ('alder', 'manager', 'ai_review', now())
  `);

    const lease = (id: string, caseId = "reviewed") =>
      reviewCases.query(
        `INSERT INTO ai_review_run_leases (organization_id, run_id, case_id, user_id, admission_id, claimed_at)
     SELECT 'alder', $1, $2, 'manager', id, now() FROM provider_admissions`,
        [id, caseId],
      );

    await expect(lease(crypto.randomUUID())).rejects.toMatchObject({
      constraint: "ai_review_run_leases_run_fk",
    });
    await expect(lease(first.run_id, "empty")).rejects.toMatchObject({
      constraint: "ai_review_run_leases_run_fk",
    });
    await lease(first.run_id);
    await expect(lease(second.run_id)).rejects.toMatchObject({
      constraint: "ai_review_run_leases_admission_key",
    });
    await reviewCases.query("DELETE FROM ai_review_runs WHERE run_id = $1", [first.run_id]);
    expect((await reviewCases.query("SELECT run_id FROM ai_review_run_leases")).rows).toEqual([]);
  },
);

reviewTest(
  "enforces closure attribution and causes on review requests",
  async ({ reviewCases }) => {
    await reviewCases.query(
      "INSERT INTO contacts (organization_id, name) VALUES ('alder', 'Reviewer')",
    );
    await reviewCases.query(`
    INSERT INTO review_requests (organization_id, case_id, id, contact_id, reviewer, material_version,
      criteria_round_id, criteria_version, status, position)
    SELECT 'alder', 'reviewed', gen_random_uuid(), id, name, 1, 'round-1', 1, 'outstanding', 0 FROM contacts
  `);
    const closure =
      "closed_by_user_id = 'manager', closed_by_name = 'Dana', closed_by_recorded_at = now()";
    for (const change of [
      closure,
      "status = 'cancelled'",
      `status = 'received', closed_cause = 'round_ended', ${closure}`,
    ]) {
      await expect(reviewCases.query(`UPDATE review_requests SET ${change}`)).rejects.toMatchObject(
        {
          constraint: "review_requests_closure_status_check",
        },
      );
    }
    await reviewCases.query("UPDATE review_requests SET status = 'received'");
  },
);

reviewTest("prevents self-links and forks in assessment history", async ({ reviewCases }) => {
  await reviewCases.query(
    "INSERT INTO contacts (organization_id, name) VALUES ('alder', 'Reviewer')",
  );

  const addAssessment = (id: string, previous: string | null) =>
    reviewCases.query(
      `INSERT INTO assessments (organization_id, case_id, id, previous_id, contact_id, reviewer, position)
       SELECT 'alder', 'reviewed', $1, $2, id, name, 0 FROM contacts`,
      [id, previous],
    );

  const first = crypto.randomUUID();
  await expect(addAssessment(first, first)).rejects.toMatchObject({
    constraint: "assessments_previous_check",
  });
  await addAssessment(first, null);
  await addAssessment(crypto.randomUUID(), first);
  await expect(addAssessment(crypto.randomUUID(), first)).rejects.toMatchObject({
    constraint: "assessments_previous_key",
  });
});

reviewTest(
  "ties the current budget flag to the amount even after clearing a budget",
  async ({ reviewCases }) => {
    for (const change of ["budget_minor_units = 0", "budget_established = true"]) {
      await expect(reviewCases.query(`UPDATE funding_rounds SET ${change}`)).rejects.toMatchObject({
        constraint: "funding_rounds_budget_established_check",
      });
    }
    await reviewCases.query(
      "UPDATE funding_rounds SET budget_minor_units = 0, budget_established = true",
    );
    await reviewCases.query(
      "UPDATE funding_rounds SET budget_minor_units = NULL, budget_established = false",
    );
  },
);

reviewTest(
  "allows condition confirmations only for conditional decisions",
  async ({ reviewCases }) => {
    await reviewCases.query(`
    INSERT INTO committee_decision_versions
      (case_id, revision, outcome, amount_minor_units, conditions, reason, decided_by, decision_date, actor_name)
    VALUES ('reviewed', 1, 'Fund', 1, NULL, 'Reason', 'Committee', '2026-11-02', 'Dana'),
      ('empty', 1, 'Fund with conditions', 1, 'Match funding', 'Reason', 'Committee', '2026-11-02', 'Dana')
  `);
    await expect(
      reviewCases.query(`
    INSERT INTO decision_condition_confirmations (case_id, decision_revision) VALUES ('reviewed', 1)
  `),
    ).rejects.toMatchObject({ constraint: "decision_condition_confirmations_decision_fk" });
    await expect(
      reviewCases.query(`
    INSERT INTO decision_condition_confirmations (case_id, decision_revision, outcome) VALUES ('reviewed', 1, 'Fund')
  `),
    ).rejects.toMatchObject({ constraint: "decision_condition_confirmations_outcome_check" });
    await reviewCases.query(`
    INSERT INTO decision_condition_confirmations (case_id, decision_revision) VALUES ('empty', 1)
  `);
  },
);

it("enforces assistant child keys within the conversation", async ({ database: { client } }) => {
  await client.query(
    "INSERT INTO organizations (id, name, slug) VALUES ('alder', 'Alder', 'alder')",
  );
  await client.query("INSERT INTO app_users (id, name) VALUES ('manager', 'Dana')");
  await client.query(`
    INSERT INTO assistant_conversations (id, organization_id, user_id, membership_id, status, state)
    VALUES ('first', 'alder', 'manager', gen_random_uuid(), 'idle', '{}'),
      ('second', 'alder', 'manager', gen_random_uuid(), 'idle', '{}')
  `);
  await client.query(
    "INSERT INTO assistant_messages (conversation_id, position, message) VALUES ('first', 0, '{}')",
  );

  const source = (chat: string, position: number, key: string) =>
    client.query(
      "INSERT INTO assistant_sources (conversation_id, position, source) VALUES ($1, $2, $3)",
      [chat, position, { key }],
    );

  const action = (position: number, key: string) =>
    client.query(
      "INSERT INTO assistant_actions (conversation_id, group_position, position, action_id, status, details) VALUES ('first', 0, $1, $2, 'waiting', '{}')",
      [position, key],
    );

  const cite = () =>
    client.query(
      "INSERT INTO assistant_message_citations (conversation_id, key, position) VALUES ('first', 'E1', 0)",
    );

  await source("second", 0, "E1");
  await expect(cite()).rejects.toMatchObject({
    constraint: "assistant_message_citations_source_fk",
  });
  await source("first", 0, "E1");
  await cite();
  await expect(source("first", 1, "E1")).rejects.toMatchObject({
    constraint: "assistant_sources_key_idx",
  });
  await expect(source("first", 1, " ")).rejects.toMatchObject({
    constraint: "assistant_sources_citation_key_check",
  });
  await action(0, "approve");
  await expect(action(1, "approve")).rejects.toMatchObject({
    constraint: "assistant_actions_action_key",
  });
  await expect(action(1, " ")).rejects.toMatchObject({
    constraint: "assistant_actions_action_id_check",
  });
});

reviewTest(
  "enforces canonical emails, workspace membership identity, and owner role",
  async ({ reviewCases }) => {
    await reviewCases.query(
      "INSERT INTO app_users (id, name) VALUES ('manager', 'Dana'), ('other', 'Other')",
    );
    await reviewCases.query(`
    INSERT INTO memberships (organization_id, user_id, email, role)
    VALUES ('alder', 'manager', 'dana@example.test', 'program_manager')
  `);
    await reviewCases.query(
      "INSERT INTO contacts (organization_id, name) VALUES ('alder', 'Reviewer')",
    );
    await reviewCases.query(`
    INSERT INTO review_requests (organization_id, case_id, id, contact_id, reviewer, material_version,
      criteria_round_id, criteria_version, status, position)
    SELECT 'alder', 'reviewed', gen_random_uuid(), id, name, 1, 'round-1', 1, 'outstanding', 0 FROM contacts
  `);
    const statements = [
      [
        "organization_invitations_email_check",
        `
      INSERT INTO organization_invitations (id, organization_id, email, token_hash, invited_by, expires_at)
      VALUES ('invite', 'alder', 'Dana@Example.test', 'token', 'manager', now() + interval '1 day')
    `,
      ],
      [
        "access_requests_email_check",
        "INSERT INTO access_requests (email) VALUES ('dana@example.test ')",
      ],
      ["memberships_email_check", "UPDATE memberships SET email = 'Dana@Example.test'"],
      ["contacts_email_check", "UPDATE contacts SET email = 'Reviewer@Example.test'"],
      ["contacts_identity_check", "UPDATE contacts SET name = '  '"],
      [
        "review_assignments_email_check",
        `
      INSERT INTO review_assignments (id, organization_id, case_id, request_id, email,
        membership_id, manager_user_id, manager_name, manager_email, expires_at)
      SELECT gen_random_uuid(), organization_id, case_id, id, 'Reviewer@Example.test',
        (SELECT id FROM memberships), 'manager', 'Dana', 'dana@example.test', now() + interval '1 day'
      FROM review_requests
    `,
      ],
      [
        "memberships_email_key",
        `
      INSERT INTO memberships (organization_id, user_id, email, role)
      VALUES ('alder', 'other', 'dana@example.test', 'member')
    `,
      ],
      [
        "memberships_access_check",
        "UPDATE memberships SET role = 'member', administration = 'owner'",
      ],
    ] as const;
    for (const [constraint, statement] of statements) {
      await expect(reviewCases.query(statement)).rejects.toMatchObject({ constraint });
    }
  },
);

it("rejects completion before a provider attempt started", async ({ database: { client } }) => {
  await client.query(
    "INSERT INTO organizations (id, name, slug) VALUES ('alder', 'Alder', 'alder')",
  );
  await expect(
    client.query(`
    INSERT INTO ai_provider_attempts (attempt_id, organization_id, feature, run_id, requested_model,
      started_at, completed_at, outcome, elapsed_ms)
    VALUES (gen_random_uuid(), 'alder', 'ai_review', gen_random_uuid(), 'model',
      now(), now() - interval '1 second', 'succeeded', 0)
  `),
  ).rejects.toMatchObject({ constraint: "ai_provider_attempts_completion_check" });
});

reviewTest("removes review state when its application is deleted", async ({ reviewCases }) => {
  await reviewCases.query("DELETE FROM application_cases WHERE id='empty'");

  expect(
    (await reviewCases.query("SELECT * FROM review_states WHERE case_id='empty'")).rows,
  ).toEqual([]);
});
