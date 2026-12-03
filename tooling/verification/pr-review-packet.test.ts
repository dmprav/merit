import { describe, expect, test } from "vite-plus/test";

import {
  buildReviewPacket,
  describeVisualChangesDisclosure,
  describeVisualChangesSummary,
  EMPTY_REVIEW_PACKET_NOTE,
  fitCommentBody,
  formatChangedPercent,
  mayAffectStorybook,
  parseAddedDiffLines,
  parseNumstatZ,
  parseReviewPacketArgs,
  renderReviewPacket,
  REVIEW_PACKET_MARKER,
  summarizeDiffSize,
  summarizePaths,
  upsertReviewPacketComment,
  type ReviewPacketCommentClient,
  type ReviewPacketInput,
} from "./pr-review-packet.ts";
import type { PrDiffManifest, PrScreenshotManifest } from "./pr-screenshots.ts";

describe("pr-review-packet", () => {
  test("parses NUL-delimited numstat output including renames and binary files", () => {
    const raw = [
      "12\t3\tcapabilities/rounds/business/src/index.ts",
      "-\t-\ttooling/storybook/snapshots/a.png",
      "5\t2\t",
      "old/path.ts",
      "new/path.ts",
      "",
    ].join("\0");

    expect(parseNumstatZ(raw)).toEqual([
      { path: "capabilities/rounds/business/src/index.ts", additions: 12, deletions: 3 },
      { path: "tooling/storybook/snapshots/a.png", additions: 0, deletions: 0 },
      { path: "new/path.ts", additions: 5, deletions: 2 },
    ]);
  });

  test("keeps tabs inside numstat paths", () => {
    expect(parseNumstatZ(["1\t0\tsrc/example\tcase.test.ts", ""].join("\0"))).toEqual([
      { path: "src/example\tcase.test.ts", additions: 1, deletions: 0 },
    ]);
  });

  test("parses added lines with accurate line numbers from unified diff", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,0 +11,2 @@",
      "+// oxlint-disable-next-line no-any",
      "+const x = value as any;",
      "diff --git a/src/deleted.ts b/src/deleted.ts",
      "--- a/src/deleted.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-export const old = 1;",
    ].join("\n");

    expect(parseAddedDiffLines(diff)).toEqual([
      { path: "src/a.ts", line: 11, text: "// oxlint-disable-next-line no-any" },
      { path: "src/a.ts", line: 12, text: "const x = value as any;" },
    ]);
  });

  test("renders an exception-only clean packet when no high-risk surfaces changed", () => {
    const input: ReviewPacketInput = {
      changedFiles: [{ status: "modified", path: "docs/README.md" }],
      numstat: [{ path: "docs/README.md", additions: 5, deletions: 2 }],
      addedLines: [],
      baseMigrationSql: "",
      headMigrationSql: "",
      recordContent: `# Verification record

## Checks run

- \`vp run check:docs\`: passed.

## Could not verify

None.

## Did not verify

None.

## Dismissed review findings

None.
`,
    };
    const markdown = renderReviewPacket(input);

    expect(markdown).toContain(REVIEW_PACKET_MARKER);
    expect(markdown).toContain("**Docs/other:** `+5/-2` (1 file)");
    expect(markdown).toContain(EMPTY_REVIEW_PACKET_NOTE);
    expect(buildReviewPacket(input).hasFindings).toBe(false);
    expect(markdown).not.toContain("### DB & Schema Delta");
    expect(markdown).not.toContain("### Verification Integrity");

    // Code that only composes a shared mechanism is routine and earns no packet.
    const composes: ReviewPacketInput = {
      ...input,
      changedFiles: [{ status: "modified", path: "capabilities/reviews/business/src/server/x.ts" }],
      recordContent: undefined,
    };
    expect(buildReviewPacket(composes).hasFindings).toBe(false);
  });

  test("flags coverage directives, fixme tests, and shared test configuration", () => {
    const configPaths = [
      "tooling/testing/web-config.ts",
      "tooling/verification/business-test-config.ts",
      "tooling/verification/checks.test.ts",
    ];
    const path = "capabilities/reviews/business/src/domain/policy.ts";
    const spec = "app/tests/browser/reviews.spec.ts";
    const start = "v8 ignore " + "start";
    const stop = "c8 ignore " + "stop";
    const markdown = renderReviewPacket({
      changedFiles: configPaths.map((path) => ({ path, status: "modified" })),
      numstat: [],
      addedLines: [
        { path, line: 1, text: "/* v8 ignore next -- @preserve */" },
        { path, line: 2, text: "// c8 ignore next" },
        { path, line: 3, text: "if (valid) /** istanbul ignore else */ accept();" },
        { path, line: 4, text: "/* node:coverage ignore file */" },
        { path, line: 10, text: `/* @preserve ${start} */` },
        { path, line: 11, text: ` * Restore coverage: ${stop} */` },
        { path, line: 5, text: `const opener = "${start}";` },
        { path, line: 12, text: `const closer = "${stop}";` },
        { path, line: 13, text: 'const example = "/* v8 ignore next */";' },
        { path: "tooling/verification/pr-review-packet.ts", line: 20, text: `// ${start}` },
        { path: "tooling/testing/helper.ts", line: 8, text: "/* v8 ignore next */" },
        { path: spec, line: 6, text: "test.fixme('later', () => {});" },
        { path: spec, line: 9, text: 'const example = "test.fixme()";' },
        { path: spec, line: 7, text: "test.skipIf(noDatabase)('offline', () => {});" },
      ],
      baseMigrationSql: "",
      headMigrationSql: "",
    });

    for (const line of [1, 2, 3, 4, 5, 10, 11, 12]) {
      expect(markdown).toContain(`coverage ignore at ${path}:${line}`);
    }
    expect(markdown).not.toContain(`${path}:13`);
    expect(markdown).toContain("coverage ignore at tooling/verification/pr-review-packet.ts:20");
    expect(markdown).toContain("coverage ignore at tooling/testing/helper.ts:8");
    expect(markdown).toContain(`${spec}:6`);
    expect(markdown).not.toContain(`${spec}:7`);
    expect(markdown).not.toContain(`${spec}:9`);
    expect(markdown).toContain(`**CI / coverage / health config:** ${summarizePaths(configPaths)}`);
  });

  test("reads added lines under the paths git writes for spaces and non-ASCII names", () => {
    // `git diff -U0` ends a path containing a space with a tab and C-quotes non-ASCII paths.
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,0 +1 @@",
      "+export const a = 1;",
      "diff --git a/src/my file.ts b/src/my file.ts",
      "--- a/src/my file.ts\t",
      "+++ b/src/my file.ts\t",
      "@@ -0,0 +1 @@",
      "+const b = value as any;",
      'diff --git "a/src/caf\\303\\251.ts" "b/src/caf\\303\\251.ts"',
      '--- "a/src/caf\\303\\251.ts"',
      '+++ "b/src/caf\\303\\251.ts"',
      "@@ -0,0 +1 @@",
      "+// @ts-ignore",
      'diff --git "a/src/ta\\tb.ts" "b/src/ta\\tb.ts"',
      '+++ "b/src/ta\\tb \\"q\\".ts"',
      "@@ -0,0 +1 @@",
      "+// eslint-disable-next-line",
    ].join("\n");

    expect(parseAddedDiffLines(diff)).toEqual([
      { path: "src/a.ts", line: 1, text: "export const a = 1;" },
      { path: "src/my file.ts", line: 1, text: "const b = value as any;" },
      { path: "src/café.ts", line: 1, text: "// @ts-ignore" },
      { path: 'src/ta\tb "q".ts', line: 1, text: "// eslint-disable-next-line" },
    ]);
  });

  test("flags chained skipped and focused Vitest tests", () => {
    const spec = "capabilities/reviews/business/src/domain/policy.test.ts";
    const markdown = renderReviewPacket({
      changedFiles: [],
      numstat: [],
      addedLines: [
        { path: spec, line: 1, text: "test.only.each([1, 2])('focus %s', () => {});" },
        { path: spec, line: 2, text: "it.skip.each([1])('later %s', () => {});" },
        { path: spec, line: 3, text: "it.concurrent.only('focus', () => {});" },
        { path: spec, line: 4, text: "describe.skip.each([1])('suite %s', () => {});" },
        { path: spec, line: 5, text: "test.skip.concurrent('later', () => {});" },
        { path: spec, line: 6, text: "describe.only.shuffle('focus', () => {});" },
        { path: spec, line: 7, text: "test.concurrent.skipIf(ci)('runs', () => {});" },
        { path: spec, line: 8, text: "it.runIf(ci)('runs', () => {});" },
      ],
      baseMigrationSql: "",
      headMigrationSql: "",
    });

    for (const line of [1, 2, 3, 4, 5, 6]) {
      expect(markdown).toContain(`${spec}:${line}`);
    }
    expect(markdown).not.toContain(`${spec}:7`);
    expect(markdown).not.toContain(`${spec}:8`);
  });

  test("orders integrity, DB, contracts, and UI sections", () => {
    const markdown = renderReviewPacket({
      changedFiles: [
        { status: "added", path: "foundation/db/database/migrations/0002_retry.sql" },
        { status: "modified", path: "capabilities/access/src/policy.ts" },
        { status: "modified", path: "capabilities/reviews/web/src/components/Banner.tsx" },
        { status: "modified", path: "capabilities/reviews/web/src/components/Banner.stories.tsx" },
        { status: "deleted", path: "capabilities/reviews/business/tests/old.test.ts" },
        { status: "modified", path: "pnpm-workspace.yaml" },
        { status: "modified", path: "app/.env.example" },
      ],
      numstat: [
        { path: "capabilities/access/src/policy.ts", additions: 20, deletions: 4 },
        { path: "capabilities/reviews/business/tests/old.test.ts", additions: 0, deletions: 40 },
        { path: "capabilities/reviews/web/src/components/Banner.tsx", additions: 15, deletions: 2 },
      ],
      addedLines: [
        { path: "capabilities/access/src/policy.ts", line: 42, text: "const raw = input as any;" },
        {
          path: "capabilities/reviews/business/tests/new.test.ts",
          line: 8,
          text: "test.skip('x', () => {});",
        },
        { path: "pnpm-workspace.yaml", line: 35, text: '  "@temporalio/client": 1.26.0' },
        { path: "app/.env.example", line: 26, text: "TEMPORAL_ADDRESS=127.0.0.1:7233" },
      ],
      baseMigrationSql: "",
      headMigrationSql:
        "CREATE FUNCTION retry_it() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$;",
      recordContent: `# Verification record

## Checks run

- \`vp run test:ci\`: passed.

## Could not verify

- Live Temporal Cloud connection: no credentials.

## Did not verify

None.

## Dismissed review findings

None.
`,
    });

    const order = [
      "### Verification Integrity",
      "### DB & Schema Delta",
      "### Contracts, Auth & Mechanisms",
      "### UI Touched",
    ].map((heading) => markdown.indexOf(heading));
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(markdown).toContain(
      "`+` `CREATE FUNCTION retry_it() RETURNS void LANGUAGE sql SECURITY DEFINER AS …`",
    );
    expect(markdown).toContain("### UI Touched");
    expect(markdown).toContain(
      "- **UI modules:** `capabilities/reviews/web/src/components/Banner.tsx`",
    );
    expect(markdown).not.toContain("Banner.stories.tsx");
    expect(markdown).toContain("### Contracts, Auth & Mechanisms");
    expect(markdown).toContain("@temporalio/client@1.26.0");
    expect(markdown).toContain("`TEMPORAL_ADDRESS`");
    expect(markdown).toMatch(
      /- \*\*Changes shared mechanism `authorization-policy`:\*\* Single policy table/u,
    );
    expect(markdown).toContain("### Verification Integrity");
    expect(markdown).toContain("`as any at capabilities/access/src/policy.ts:42`");
    expect(markdown).toContain("`capabilities/reviews/business/tests/old.test.ts`");
    expect(markdown).toContain("`capabilities/reviews/business/tests/new.test.ts:8`");
    expect(markdown).toContain("**Could not verify:**");
    expect(markdown).toContain("Live Temporal Cloud connection");
  });

  test("renders Before | After | Diff tables, new stories, and removed stories in diff mode", () => {
    const manifest: PrDiffManifest = {
      mode: "diff",
      checkedCount: 18,
      unchangedCount: 16,
      uncomparableCount: 0,
      totalChanges: 2,
      affected: { storyFiles: 5, directStoryFiles: 2 },
      changes: [
        {
          kind: "changed",
          storyId: "components-button--overview",
          title: "Components/Button",
          name: "Overview",
          storyFile: "foundation/ui/src/button/button.stories.tsx",
          direct: true,
          changedRatio: 0.014,
          dimensionChanged: true,
          beforeUrl:
            "https://raw.githubusercontent.com/dmprav/merit/abc123/pr-42/components-button--overview-before.png",
          afterUrl:
            "https://raw.githubusercontent.com/dmprav/merit/abc123/pr-42/components-button--overview-after.png",
          diffUrl:
            "https://raw.githubusercontent.com/dmprav/merit/abc123/pr-42/components-button--overview-diff.png",
        },
        {
          kind: "new",
          storyId: "components-button--loading",
          title: "Components/Button",
          name: "Loading",
          storyFile: "foundation/ui/src/button/button.stories.tsx",
          direct: true,
          afterUrl:
            "https://raw.githubusercontent.com/dmprav/merit/abc123/pr-42/components-button--loading-after.png",
        },
      ],
      removed: [
        {
          storyId: "components-button--legacy",
          title: "Components/Button",
          name: "Legacy",
          storyFile: "foundation/ui/src/button/button.stories.tsx",
        },
      ],
    };

    const markdown = renderReviewPacket({
      changedFiles: [
        { status: "modified", path: "foundation/ui/src/components/button/button.tsx" },
      ],
      numstat: [
        { path: "foundation/ui/src/components/button/button.tsx", additions: 4, deletions: 2 },
      ],
      addedLines: [],
      baseMigrationSql: "",
      headMigrationSql: "",
      screenshotManifest: manifest,
    });

    expect(markdown).toContain("#### Visual Changes");
    expect(markdown).toContain(
      "_Showing 2 visual changes across 18 checked stories (16 unchanged omitted)._",
    );
    expect(markdown).toContain(
      "<details>\n<summary>Show 2 visual changes (1 modified, 1 new)</summary>",
    );
    expect(markdown).not.toContain("<details open>");
    expect(markdown).toContain(
      "**Components/Button — Overview** (`components-button--overview` · 1.4% changed · resized)",
    );
    expect(markdown).toContain("| Before | After | Diff |");
    expect(markdown).toContain(
      "| ![Before: Components/Button — Overview](https://raw.githubusercontent.com/dmprav/merit/abc123/pr-42/components-button--overview-before.png) | ![After: Components/Button — Overview](https://raw.githubusercontent.com/dmprav/merit/abc123/pr-42/components-button--overview-after.png) | ![Diff: Components/Button — Overview](https://raw.githubusercontent.com/dmprav/merit/abc123/pr-42/components-button--overview-diff.png) |",
    );
    expect(markdown).toContain(
      "**Components/Button — Loading** (`components-button--loading` · new)",
    );
    expect(markdown).toContain(
      "![After: Components/Button — Loading](https://raw.githubusercontent.com/dmprav/merit/abc123/pr-42/components-button--loading-after.png)",
    );
    expect(markdown).toContain("- **Removed stories:** `components-button--legacy`");

    // Verify percentage formatting and capped summaries.
    expect(formatChangedPercent(0.00004)).toBe("<0.01%");
    expect(formatChangedPercent(0.0042)).toBe("0.42%");
    expect(formatChangedPercent(0.037)).toBe("3.7%");
    expect(formatChangedPercent(0.246)).toBe("25%");

    const capped: PrDiffManifest = { ...manifest, totalChanges: 14, uncomparableCount: 2 };
    expect(describeVisualChangesSummary(capped)).toBe(
      "_Showing 2 of 14 visual changes across 18 checked stories (16 unchanged omitted; 2 could not be compared), direct files and largest changes first._",
    );
    expect(describeVisualChangesDisclosure(capped)).toBe(
      "Show 2 of 14 visual changes (1 modified, 1 new)",
    );
  });

  test("renders a single-line no-differences note with zero images when unchanged and reports incomplete comparisons", () => {
    const packet = (changedPath: string, manifest: PrScreenshotManifest) =>
      renderReviewPacket({
        changedFiles: [{ status: "modified", path: changedPath }],
        numstat: [{ path: changedPath, additions: 1, deletions: 1 }],
        addedLines: [],
        baseMigrationSql: "",
        headMigrationSql: "",
        screenshotManifest: manifest,
      });

    // A shared package reaches stories without being a UI module the section lists.
    const unchanged = packet("foundation/money/src/index.ts", {
      mode: "diff",
      checkedCount: 12,
      unchangedCount: 12,
      uncomparableCount: 0,
      totalChanges: 0,
      affected: { storyFiles: 4, directStoryFiles: 1 },
      changes: [],
      removed: [],
    });
    expect(unchanged).toContain("### UI Touched");
    expect(unchanged).toContain("#### Visual Changes");
    expect(unchanged).toContain(
      "_Checked 12 candidate stories against base — no visual differences._",
    );
    expect(unchanged).not.toContain("![");
    expect(unchanged).not.toContain("<details>");

    // Incomplete comparisons are reported explicitly instead of claiming full no-differences.
    const partial = packet("foundation/money/src/index.ts", {
      mode: "diff",
      checkedCount: 1,
      unchangedCount: 1,
      uncomparableCount: 1,
      totalChanges: 0,
      affected: { storyFiles: 2, directStoryFiles: 1 },
      changes: [],
      removed: [],
    });
    expect(partial).toContain(
      "_Checked 1 candidate story against base with no visual differences; 1 story could not be compared._",
    );

    const allUncomparable = packet("foundation/money/src/index.ts", {
      mode: "diff",
      checkedCount: 0,
      unchangedCount: 0,
      uncomparableCount: 2,
      totalChanges: 0,
      affected: { storyFiles: 2, directStoryFiles: 1 },
      changes: [],
      removed: [],
    });
    expect(allUncomparable).toContain("_Could not compare 2 candidate stories against base._");

    // Head-only fallback clearly notes why base comparison was skipped.
    const fallback = packet("foundation/ui/src/components/button/button.tsx", {
      mode: "head-only",
      fallbackReason: "dependencies changed",
      checkedCount: 1,
      affected: { storyFiles: 1, directStoryFiles: 1 },
      screenshots: [
        {
          storyId: "components-button--overview",
          title: "Components/Button",
          name: "Overview",
          storyFile: "foundation/ui/src/button/button.stories.tsx",
          url: "https://raw.githubusercontent.com/dmprav/merit/abc123/pr-42/components-button--overview-desktop.png",
        },
      ],
    });
    expect(fallback).toContain("#### Desktop Screenshots");
    expect(fallback).toContain(
      "_Base Storybook could not be built for comparison (dependencies changed); showing 1 desktop screenshot from head only._",
    );
    expect(fallback).toContain("<details>\n<summary>Show 1 desktop screenshot</summary>");

    expect(
      renderReviewPacket({
        changedFiles: [{ status: "modified", path: "docs/README.md" }],
        numstat: [{ path: "docs/README.md", additions: 1, deletions: 1 }],
        addedLines: [],
        baseMigrationSql: "",
        headMigrationSql: "",
        screenshotManifest: {
          mode: "diff",
          checkedCount: 0,
          unchangedCount: 0,
          uncomparableCount: 0,
          totalChanges: 0,
          affected: { storyFiles: 0, directStoryFiles: 0 },
          changes: [],
          removed: [],
        },
      }),
    ).not.toContain("### UI Touched");
  });

  test("runs the screenshot job for any source the Storybook preview may bundle", () => {
    for (const path of [
      "tooling/storybook/.storybook/preview.tsx",
      "tooling/storybook/.storybook/styles.css",
      "foundation/forms/src/form/form.tsx",
      "foundation/money/src/index.ts",
      "capabilities/grantmaking/business/src/examples/get-example-round.ts",
      "capabilities/grantmaking/web/src/testing/providers.tsx",
      "capabilities/reviews/web/src/views/reviewer/reviewer-screen.stories.tsx",
      "interfaces/product/src/features/grantmaking/my-work.tsx",
    ]) {
      expect(mayAffectStorybook(path), path).toBe(true);
    }
    for (const path of [
      "capabilities/decisions/web/src/views/decision-editor.test.tsx",
      "foundation/ui/src/components/button/README.md",
      "foundation/ui/src/components/button/button.mdx",
      "tooling/verification/pr-screenshots.ts",
      "docs/guides/ui.md",
      "app/src/server/runtime-config.server.ts",
    ]) {
      expect(mayAffectStorybook(path), path).toBe(false);
    }
  });

  test("keeps a trailing line comment in a migration from joining the runtime grants", () => {
    const markdown = renderReviewPacket({
      changedFiles: [{ status: "modified", path: "foundation/db/database/runtime-grants.sql" }],
      numstat: [],
      addedLines: [],
      baseMigrationSql: "CREATE TABLE reviews (id uuid) -- end",
      headMigrationSql: "CREATE TABLE reviews (id uuid) -- end",
      baseRuntimeGrantsSql: "",
      headRuntimeGrantsSql: "GRANT SELECT ON reviews TO app;",
    });
    expect(markdown).toContain("- `+` `GRANT SELECT ON reviews TO app`");
  });

  test("counts a grant moved from a migration into the runtime grants as no change", () => {
    const grant = 'GRANT SELECT ON reviews TO :"runtime_role";';
    const markdown = renderReviewPacket({
      changedFiles: [
        { status: "modified", path: "foundation/db/database/migrations/0000_baseline.sql" },
        { status: "modified", path: "foundation/db/database/runtime-grants.sql" },
      ],
      numstat: [],
      addedLines: [],
      baseMigrationSql: `CREATE TABLE reviews (id uuid); ${grant}`,
      headMigrationSql: "CREATE TABLE reviews (id uuid);",
      baseRuntimeGrantsSql: "",
      headRuntimeGrantsSql: grant,
    });
    expect(markdown).toContain("### DB & Schema Delta");
    expect(markdown).toContain("- No net SQL DDL changes detected.");
  });

  test("reports a grant that moves past a revoke into the runtime grants", () => {
    const grant = 'GRANT SELECT ON reviews TO :"runtime_role";';
    const revoke = 'REVOKE SELECT ON reviews FROM :"runtime_role";';
    const markdown = renderReviewPacket({
      changedFiles: [
        { status: "modified", path: "foundation/db/database/migrations/0000_baseline.sql" },
        { status: "modified", path: "foundation/db/database/runtime-grants.sql" },
      ],
      numstat: [],
      addedLines: [],
      baseMigrationSql: `${grant} ${revoke}`,
      headMigrationSql: revoke,
      baseRuntimeGrantsSql: "",
      headRuntimeGrantsSql: grant,
    });
    // The runtime grants apply after the migration, so the grant now outlasts the revoke.
    expect(markdown).toContain('- `+` `GRANT SELECT ON reviews TO :"runtime_role"`');
    expect(markdown).toContain('- `-` `GRANT SELECT ON reviews TO :"runtime_role"`');
  });

  test("trims a packet too long for a comment and closes what it left open", () => {
    const packet = [
      "## Review Packet",
      "- <details><summary>x</summary>",
      "",
      "```sql",
      ...Array.from({ length: 50 }, (_, index) => `line ${index}`),
      "```",
      "</details>",
      "",
    ].join("\n");
    expect(fitCommentBody(packet, 10_000)).toBe(packet);
    const trimmed = fitCommentBody(packet, 260);
    expect(trimmed.length).toBeLessThanOrEqual(260);
    expect(trimmed).toMatch(
      /\n```\n<\/details>\n\n_The packet is \d+ characters, more than a comment holds; the Review Packet job summary has all of it\._\n$/u,
    );

    // A fence opened with four backticks inside a list item closes with the same run and indent.
    const nested = [
      "- <details><summary>x</summary>",
      "",
      "    ````sql",
      "    ```",
      ...Array.from({ length: 50 }, (_, index) => `    line ${index}`),
      "    ````",
      "",
      "    </details>",
    ].join("\n");
    expect(fitCommentBody(nested, 300)).toContain("\n    ````\n</details>\n");

    // A `</details>` inside the SQL does not count as closing the disclosure.
    const quoted = nested.replace("    line 0", "    '</details>'");
    expect(fitCommentBody(quoted, 300)).toContain("\n    ````\n</details>\n");
    // Nor does one in an inline access statement's code span.
    const inline = [
      "- <details><summary>x</summary>",
      "  - `+` `CREATE POLICY p ON t USING (note <> '</details>')`",
      ...Array.from({ length: 50 }, (_, index) => `  - line ${index}`),
      "</details>",
    ].join("\n");
    expect(fitCommentBody(inline, 300)).toMatch(/<\/details>\n\n_/u);

    // Without a job summary that holds it all, the note says the rest is cut instead.
    expect(fitCommentBody(packet, 260, { summaryHasAll: false })).toMatch(
      /so the rest is cut\._\n$/u,
    );
    // A single line longer than the limit is cut at the limit, not kept whole.
    expect(fitCommentBody(`## Review Packet ${"x".repeat(500)}`, 300).length).toBeLessThanOrEqual(
      300,
    );
  });

  test("names a few paths and counts many by folder", () => {
    expect(summarizePaths(["b/x.ts", "a/y.ts", "a/y.ts"])).toBe("`a/y.ts`, `b/x.ts`");
    expect(summarizePaths(["t/w/a.ts", "t/w/b.ts", "t/w/c.ts", "t/w/d.ts"])).toBe(
      "4 files in `t/w/`",
    );
    expect(
      summarizePaths(["m/a.ts", "m/b.ts", "m/c.ts", "r/a.ts", "p/a.ts", "q/a.ts", "root.ts"]),
    ).toBe("7 files in `m/` (3), `./` (1), `p/` (1), _+2 more folders_");
    expect(summarizePaths(["a/x.ts", "b/x.ts", "c/x.ts", "d/x.ts"])).toBe(
      "4 files in `a/` (1), `b/` (1), `c/` (1), _+1 more folder_",
    );
    const components = ["button", "dialog", "menu", "table"].map(
      (name) => `foundation/ui/src/components/${name}/${name}.tsx`,
    );
    expect(summarizePaths(components)).toBe("4 files under `foundation/ui/src/components/`");
  });

  test("summarizes prod, test, and docs/other buckets cleanly", () => {
    expect(
      summarizeDiffSize([
        { path: "app/src/index.ts", additions: 10, deletions: 2 },
        { path: "app/src/index.test.ts", additions: 30, deletions: 5 },
        { path: "pnpm-lock.yaml", additions: 500, deletions: 100 },
      ]),
    ).toEqual({
      prod: { files: 1, additions: 10, deletions: 2 },
      tests: { files: 1, additions: 30, deletions: 5 },
      docsOther: { files: 1, additions: 500, deletions: 100 },
    });
  });

  test("upserts the sticky PR comment by creating or updating in place", () => {
    const packet = (text: string) => `${REVIEW_PACKET_MARKER}\n${text}`;

    const fakeClient = (
      comments: Array<{ id: number; body: string; authorLogin: string | null }>,
    ) => {
      const calls: string[] = [];
      const client: ReviewPacketCommentClient = {
        listIssueCommentEntries: (number) => {
          calls.push(`list ${number}`);
          return comments;
        },
        postIssueComment: (number, body) => {
          calls.push(`create ${number} ${body}`);
          return 99;
        },
        updateIssueComment: (id, body) => {
          calls.push(`update ${id} ${body}`);
        },
      };
      return { calls, client };
    };

    // Another user quoting the marker must not be patched.
    const quoted = { id: 1, authorLogin: "dmprav", body: `quoted ${REVIEW_PACKET_MARKER}` };
    const otherBot = { id: 5, authorLogin: "github-actions[bot]", body: "other bot comment" };
    const sticky = { id: 77, authorLogin: "github-actions[bot]", body: packet("old packet") };

    const creating = fakeClient([quoted, otherBot]);
    expect(
      upsertReviewPacketComment({ client: creating.client, prNumber: 42, body: packet("hello") }),
    ).toEqual({ action: "created", id: 99 });
    expect(creating.calls).toEqual(["list 42", `create 42 ${packet("hello")}`]);

    const skipping = fakeClient([quoted, otherBot]);
    expect(
      upsertReviewPacketComment({
        client: skipping.client,
        prNumber: 42,
        body: packet("nothing"),
        createIfMissing: false,
      }),
    ).toEqual({ action: "skipped" });
    expect(skipping.calls).toEqual(["list 42"]);

    const updating = fakeClient([quoted, otherBot, sticky]);
    expect(
      upsertReviewPacketComment({
        client: updating.client,
        prNumber: 42,
        body: packet("new packet"),
        // An earlier revision's findings are still replaced when the packet has nothing to say.
        createIfMissing: false,
      }),
    ).toEqual({ action: "updated", id: 77 });
    expect(updating.calls).toEqual(["list 42", `update 77 ${packet("new packet")}`]);
  });

  test("reads flags strictly and falls back to the pull request environment", () => {
    const env = { PR_NUMBER: "42", PR_AUTHOR: "octo", PR_BASE_SHA: "base", PR_HEAD_SHA: "head" };
    expect(parseReviewPacketArgs([], {})).toEqual({
      author: "",
      baseRef: "origin/main",
      headRef: "HEAD",
      prNumber: undefined,
      screenshotsManifest: undefined,
      post: false,
    });
    expect(parseReviewPacketArgs(["--post", "--screenshots-manifest", "m.json"], env)).toEqual({
      author: "octo",
      baseRef: "base",
      headRef: "head",
      prNumber: 42,
      screenshotsManifest: "m.json",
      post: true,
    });
    expect(parseReviewPacketArgs(["--", "--pr=7", "--base", "main"], env)).toMatchObject({
      prNumber: 7,
      baseRef: "main",
    });
    expect(() => parseReviewPacketArgs(["--pr", "7abc"], {})).toThrow(
      '--pr must be a whole number of at least 1 (got "7abc").',
    );
    expect(() => parseReviewPacketArgs([], { PR_NUMBER: "0" })).toThrow("PR_NUMBER must be");
    expect(() => parseReviewPacketArgs(["--psot"], {})).toThrow("Unknown option '--psot'");
  });
});
