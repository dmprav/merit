import { describe, expect, test } from "vite-plus/test";

import { extractSqlDdlDelta, renderSchemaDelta, splitSqlStatements } from "./schema-delta.ts";

describe("schema-delta", () => {
  test("splits SQL statements across dollar-quoted function bodies and comments", () => {
    const sql = `
      -- Leading comment with ; semicolon
      CREATE FUNCTION demo() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        PERFORM 1;
        PERFORM 2;
      END;
      $$;
      /* block comment; */
      CREATE INDEX idx_demo ON public.demo (id);
    `;

    const statements = splitSqlStatements(sql);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain("CREATE FUNCTION demo()");
    expect(statements[0]).toContain("PERFORM 2;");
    expect(statements[1]).toBe("CREATE INDEX idx_demo ON public.demo (id)");
  });

  test("keeps quoted identifiers and dollar signs in names from opening a quote", () => {
    expect(
      splitSqlStatements(`
        CREATE TABLE audit$tag$ (id uuid);
        ALTER TABLE audit$tag$ ENABLE ROW LEVEL SECURITY;
        GRANT SELECT ON "a'b", c TO app;
        CREATE TABLE "semi;colon" (id uuid);
        CREATE TABLE café$tag$ (id uuid);
        ALTER TABLE café$tag$ ENABLE ROW LEVEL SECURITY;
        CREATE TABLE cafe\u0301$tag$ (id uuid);
        ALTER TABLE cafe\u0301$tag$ ENABLE ROW LEVEL SECURITY;
      `),
    ).toEqual([
      "CREATE TABLE audit$tag$ (id uuid)",
      "ALTER TABLE audit$tag$ ENABLE ROW LEVEL SECURITY",
      `GRANT SELECT ON "a'b", c TO app`,
      'CREATE TABLE "semi;colon" (id uuid)',
      "CREATE TABLE café$tag$ (id uuid)",
      "ALTER TABLE café$tag$ ENABLE ROW LEVEL SECURITY",
      "CREATE TABLE cafe\u0301$tag$ (id uuid)",
      "ALTER TABLE cafe\u0301$tag$ ENABLE ROW LEVEL SECURITY",
    ]);
  });

  test("reads escape strings, nested comments, and non-ASCII dollar tags as PostgreSQL does", () => {
    expect(
      splitSqlStatements(`
        COMMENT ON TABLE reviews IS E'it\\'s ready';
        ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
        /* outer /* inner */ GRANT SELECT ON t TO app; */
        DO $début$ BEGIN NULL; END; $début$;
        DO $de\u0301but$ BEGIN NULL; END; $de\u0301but$;
        ALTER/**/TABLE reviews DISABLE ROW LEVEL SECURITY;
      `),
    ).toEqual([
      "COMMENT ON TABLE reviews IS E'it\\'s ready'",
      "ALTER TABLE reviews ENABLE ROW LEVEL SECURITY",
      "DO $début$ BEGIN NULL; END; $début$",
      "DO $de\u0301but$ BEGIN NULL; END; $de\u0301but$",
      "ALTER TABLE reviews DISABLE ROW LEVEL SECURITY",
    ]);
    // A plain string ending in a backslash still closes at its quote.
    expect(
      splitSqlStatements("COMMENT ON TABLE t IS 'a\\'; GRANT SELECT ON t TO app;"),
    ).toHaveLength(2);
  });

  test("extracts only net SQL DDL changes when migrations are squashed", () => {
    const baseSql = `
      CREATE TABLE "existing" ("id" uuid PRIMARY KEY);
      CREATE INDEX "existing_idx" ON "existing" ("id");
    `;
    const headSql = `
      CREATE TABLE "existing" ("id" uuid PRIMARY KEY);
      CREATE INDEX "existing_idx" ON "existing" ("id");
      CREATE INDEX "new_pending_idx" ON "existing" ("id") WHERE "id" IS NOT NULL;
      CREATE POLICY "workspace_only" ON "existing" USING (true);
    `;

    expect(extractSqlDdlDelta(baseSql, headSql)).toEqual([
      {
        action: "added",
        kind: "table",
        summary: "CREATE INDEX",
        table: "existing",
        verb: "CREATE INDEX",
      },
      {
        action: "added",
        kind: "access",
        summary: 'CREATE POLICY "workspace_only" ON "existing" USING (true)',
        text: 'CREATE POLICY "workspace_only" ON "existing" USING (true)',
      },
    ]);
  });

  test("treats a statement edited in place as removed and added, keeping literal whitespace", () => {
    const changes = extractSqlDdlDelta(
      "CREATE POLICY p ON t USING (name = 'a  b');",
      "CREATE POLICY p ON t USING (name = 'a b');",
    );
    expect(changes.map(({ action, summary }) => [action, summary])).toEqual([
      ["added", "CREATE POLICY p ON t USING (name = 'a b')"],
      ["removed", "CREATE POLICY p ON t USING (name = 'a  b')"],
    ]);
  });

  test("quotes every access statement as written, never capped", () => {
    const head = `
      CREATE POLICY reviews_read ON reviews FOR SELECT USING (organization_id IN (SELECT merit_workspace_ids()));
      ALTER TABLE reviews ADD COLUMN note text, DISABLE ROW LEVEL SECURITY;
      ALTER TABLE reviews OWNER TO merit_owner;
      ALTER TABLE reviews DISABLE TRIGGER reviews_immutable;
      ALTER TABLE reviews ENABLE REPLICA TRIGGER reviews_authored;
      ALTER TABLE reviews ENABLE TRIGGER reviews_audited;
      ALTER TABLE review_summaries SET (security_invoker = false);
      ALTER VIEW review_totals RESET (security_barrier);
      DROP TRIGGER reviews_immutable ON reviews;
      GRANT SELECT ON audit_events TO :"runtime_role" WITH GRANT OPTION;
      REVOKE SELECT ON reviews FROM app CASCADE;
      GRANT merit_admin TO :"runtime_role";
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO reporting;
      ALTER ROLE merit_runtime BYPASSRLS;
      CREATE VIEW open_reviews AS SELECT * FROM reviews;
      ALTER FUNCTION merit_retry(uuid) SECURITY DEFINER;
      CREATE FUNCTION merit_open(id uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$ SELECT true $$;
      CREATE PROCEDURE merit_sweep() LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;
      DO LANGUAGE plpgsql $$ BEGIN ALTER TABLE reviews DISABLE ROW LEVEL SECURITY; END $$;
    `;
    expect(renderSchemaDelta({ baseSql: "", headSql: head })).toEqual([
      "- **Access:**",
      "  - `+` `CREATE POLICY reviews_read ON reviews FOR SELECT USING (organization_id IN (SELECT merit_workspace_ids()))`",
      "  - `+` `ALTER TABLE reviews ADD COLUMN note text, DISABLE ROW LEVEL SECURITY`",
      "  - `+` `ALTER TABLE reviews OWNER TO merit_owner`",
      "  - `+` `ALTER TABLE reviews DISABLE TRIGGER reviews_immutable`",
      "  - `+` `ALTER TABLE reviews ENABLE REPLICA TRIGGER reviews_authored`",
      "  - `+` `ALTER TABLE reviews ENABLE TRIGGER reviews_audited`",
      "  - `+` `ALTER TABLE review_summaries SET (security_invoker = false)`",
      "  - `+` `ALTER VIEW review_totals RESET (security_barrier)`",
      "  - `+` `DROP TRIGGER reviews_immutable ON reviews`",
      '  - `+` `GRANT SELECT ON audit_events TO :"runtime_role" WITH GRANT OPTION`',
      "  - `+` `REVOKE SELECT ON reviews FROM app CASCADE`",
      '  - `+` `GRANT merit_admin TO :"runtime_role"`',
      "  - `+` `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO reporting`",
      "  - `+` `ALTER ROLE merit_runtime BYPASSRLS`",
      "  - `+` `CREATE VIEW open_reviews AS SELECT * FROM reviews`",
      "  - `+` `ALTER FUNCTION merit_retry(uuid) SECURITY DEFINER`",
      "  - `+` `CREATE FUNCTION merit_open(id uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public AS …`",
      "  - `+` `CREATE PROCEDURE merit_sweep() LANGUAGE sql SECURITY DEFINER AS …`",
      "  - `+` `DO LANGUAGE plpgsql $$ BEGIN ALTER TABLE reviews DISABLE ROW LEVEL SECURITY; END $$`",
    ]);

    const many = Array.from({ length: 30 }, (_, index) => `GRANT SELECT ON t${index} TO app;`);
    const lines = renderSchemaDelta({ baseSql: "", headSql: many.join("\n") });
    expect(lines.filter((line) => line.includes("GRANT SELECT"))).toHaveLength(30);
  });

  test("collapses a long access statement, keeping it exactly as written", () => {
    const tables = Array.from({ length: 12 }, (_, index) => `'workspace_table_${index}'`).join(
      ", ",
    );
    const statement = [
      "DO $policies$",
      "BEGIN",
      `  FOREACH relation IN ARRAY ARRAY[${tables}] LOOP`,
      "    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation);",
      "  END LOOP;",
      "END $policies$",
    ];
    const lines = renderSchemaDelta({ baseSql: "", headSql: `${statement.join("\n")};` });
    expect(lines[0]).toBe("- **Access:**");
    expect(lines[1]).toMatch(
      /^ {2}- `\+` <details><summary><code>DO \$policies\$ BEGIN FOREACH relation .{40,}…<\/code> \(\d+ characters\)<\/summary>$/u,
    );
    expect(lines.slice(2)).toEqual([
      "",
      "    ```sql",
      ...statement.map((line) => `    ${line}`),
      "    ```",
      "",
      "    </details>",
    ]);

    // Whitespace inside a literal is content, so a multi-line string keeps its indentation.
    const policy = renderSchemaDelta({
      baseSql: "",
      headSql: "CREATE POLICY p ON t USING (name = 'a\n  b');",
    });
    expect(policy.slice(4, 6)).toEqual(["    CREATE POLICY p ON t USING (name = 'a", "      b')"]);
  });

  test("hides a single-quoted routine body too", () => {
    expect(
      renderSchemaDelta({
        baseSql: "",
        headSql: "CREATE FUNCTION f() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';",
      }),
    ).toEqual([
      "- **Access:**",
      "  - `+` `CREATE FUNCTION f() RETURNS int LANGUAGE sql SECURITY DEFINER AS …`",
    ]);
    // An escape string's `E` prefix belongs to the body it opens.
    expect(
      renderSchemaDelta({
        baseSql: "",
        headSql:
          "CREATE FUNCTION g() RETURNS text LANGUAGE sql SECURITY DEFINER AS E'SELECT \\'it\\'';",
      }),
    ).toEqual([
      "- **Access:**",
      "  - `+` `CREATE FUNCTION g() RETURNS text LANGUAGE sql SECURITY DEFINER AS …`",
    ]);
  });

  test("keeps a routine's clauses that follow its body", () => {
    const lines = renderSchemaDelta({
      baseSql: "",
      headSql:
        "CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql SECURITY DEFINER SET search_path = public;",
    });
    expect(lines).toEqual([
      "- **Access:**",
      "  - `+` `CREATE FUNCTION f() RETURNS int AS … LANGUAGE sql SECURITY DEFINER SET search_path = public`",
    ]);

    // Dropping SECURITY DEFINER after the body shows it on the removed statement.
    expect(
      renderSchemaDelta({
        baseSql: "CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql SECURITY DEFINER;",
        headSql: "CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;",
      }),
    ).toEqual([
      "- **Access:**",
      "  - `-` `CREATE FUNCTION f() RETURNS int AS … LANGUAGE sql SECURITY DEFINER`",
      "- **Other statements:**",
      "  - `+` `CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql`",
    ]);
  });

  test("keeps schema-qualified and comma-bearing table names whole", () => {
    expect(
      renderSchemaDelta({
        baseSql: "",
        headSql:
          'CREATE TABLE "public"."a" (id int); CREATE TABLE public . b (id int); CREATE TABLE "audit,logs" (id int); DROP TABLE x, "y,z";',
      }),
    ).toEqual([
      "- **Tables:**",
      '  - `"y,z"`: DROP TABLE +1',
      "  - `x`: DROP TABLE +1",
      '  - `"audit,logs"`: CREATE TABLE +1',
      "  - `public.a`: CREATE TABLE +1",
      "  - `public.b`: CREATE TABLE +1",
    ]);
    expect(renderSchemaDelta({ baseSql: "", headSql: 'DROP TABLE "legacy,a";' })).toEqual([
      "- **Tables:**",
      '  - `"legacy,a"`: DROP TABLE +1',
    ]);
  });

  test("reads SECURITY DEFINER from a routine's declaration, not its body", () => {
    const changes = extractSqlDdlDelta(
      "",
      "CREATE FUNCTION label() RETURNS text LANGUAGE sql AS $$ SELECT 'SECURITY DEFINER' $$;",
    );
    expect(changes.map(({ kind }) => kind)).toEqual(["other"]);
  });

  test("counts each table's statements on one line, dropped and new tables first", () => {
    const base = `
      CREATE TABLE "legacy_a" ("id" uuid PRIMARY KEY);
      CREATE TABLE legacy_b (id uuid);
      CREATE TABLE "assessments" ("id" uuid PRIMARY KEY, "score" integer);
      CREATE INDEX "assessments_old_idx" ON "assessments" ("id");
      CREATE FUNCTION label() RETURNS text LANGUAGE sql AS $$ SELECT 'a' $$;
    `;
    const head = `
      CREATE TABLE "legacy_a" ("id" uuid PRIMARY KEY);
      CREATE TABLE legacy_b (id uuid);
      CREATE TABLE "assessments" ("id" uuid PRIMARY KEY, "score" bigint, "note" text);
      CREATE TABLE "ai_reviews" ("id" uuid PRIMARY KEY, "organization_id" uuid);
      ALTER TABLE "ai_reviews" ADD CONSTRAINT "ai_reviews_org_fk" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");
      ALTER TABLE ONLY ai_reviews ADD COLUMN tags text[] DEFAULT ARRAY['a', 'b'];
      CREATE INDEX "ai_reviews_org_idx" ON "ai_reviews" USING btree ("organization_id");
      CREATE TRIGGER ai_reviews_immutable BEFORE UPDATE ON ai_reviews FOR EACH ROW EXECUTE FUNCTION ai_reviews_preserve();
      CREATE FUNCTION label() RETURNS text LANGUAGE sql AS $$ SELECT 'b' $$;
      CREATE TABLE "Report" (id uuid);
      DROP TABLE legacy_a, "legacy_b";
    `;

    expect(renderSchemaDelta({ baseSql: base, headSql: head })).toEqual([
      "- **Tables:**",
      "  - `legacy_a`: DROP TABLE +1",
      "  - `legacy_b`: DROP TABLE +1",
      '  - `"Report"`: CREATE TABLE +1',
      "  - `ai_reviews`: CREATE TABLE +1, ALTER TABLE +2, CREATE INDEX +1, CREATE TRIGGER +1",
      "  - `assessments`: CREATE TABLE +1 -1, CREATE INDEX -1",
      "- **Other statements:**",
      "  - `+` `CREATE FUNCTION label() RETURNS text LANGUAGE sql AS $$ SELECT 'b' $$`",
      "  - `-` `CREATE FUNCTION label() RETURNS text LANGUAGE sql AS $$ SELECT 'a' $$`",
    ]);
    expect(renderSchemaDelta({ baseSql: base, headSql: base })).toEqual([
      "- No net SQL DDL changes detected.",
    ]);
  });

  test("finds an index's table after a quoted index name", () => {
    expect(
      renderSchemaDelta({
        baseSql: "",
        headSql:
          'CREATE INDEX "idx ON archive" ON reviews (id); CREATE UNIQUE INDEX ON ONLY reviews (case_id);',
      }),
    ).toEqual(["- **Tables:**", "  - `reviews`: CREATE INDEX +2"]);
  });

  test("keeps a SQL excerpt with backticks in one code span", () => {
    expect(
      renderSchemaDelta({ baseSql: "", headSql: "COMMENT ON TABLE reviews IS 'use `id`';" }),
    ).toEqual(["- **Other statements:**", "  - `+` `` COMMENT ON TABLE reviews IS 'use `id`' ``"]);
  });

  test("caps table lines, but never access statements", () => {
    const head = Array.from(
      { length: 30 },
      (_, index) =>
        `CREATE TABLE t${index} (id uuid); ALTER TABLE t${index} ENABLE ROW LEVEL SECURITY;`,
    ).join("\n");
    const lines = renderSchemaDelta({ baseSql: "", headSql: head });
    expect(lines.filter((line) => line.includes("ENABLE ROW LEVEL SECURITY"))).toHaveLength(30);
    expect(lines).toContain("  - _+18 more tables_");
  });
});
