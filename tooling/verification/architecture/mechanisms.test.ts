import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { REPO_ROOT } from "../../paths.ts";
import {
  classifyChangedPaths,
  formatMechanismReport,
  parseMechanismArgs,
  validateMechanismMap,
} from "./mechanisms";
import {
  MAX_INVARIANT_LENGTH,
  MAX_INVARIANTS_PER_MECHANISM,
  MAX_SUMMARY_LENGTH,
  MECHANISMS,
  type Mechanism,
} from "./mechanisms.config";

const withTempRepo = (files: Record<string, string>, run: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "merit-mechanisms-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = join(dir, relPath);
      mkdirSync(join(fullPath, ".."), { recursive: true });
      writeFileSync(fullPath, content);
    }
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const sampleMechanism = (overrides: Partial<Mechanism> = {}): Mechanism => ({
  id: "sample-mechanism",
  summary: "Short single-line summary of the shared mechanism.",
  contracts: ["foundation/sample/src/**"],
  adapters: ["interfaces/*/src/**/controllers/**"],
  docs: ["foundation/sample/README.md#overview"],
  decisions: ["docs/decisions/0001-sample.md"],
  invariants: ["Preserve the sample invariant across every caller."],
  ...overrides,
});

it("validates the repository mechanism map against files, anchors, and active decisions", () => {
  expect(validateMechanismMap(MECHANISMS, REPO_ROOT)).toEqual([]);
});

it.each([
  ["capabilities/assistant/business/src/domain/state.ts", "assistant-conversations", "extends"],
  ["app/src/worker/assistant-activities.ts", "assistant-conversations", "composes"],
  ["capabilities/reviews/business/src/domain/ai-review/ai-review.ts", "ai-review", "extends"],
  ["capabilities/organizations/business/src/server/ai-consent.ts", "ai-provider-access", "extends"],
  ["app/src/server/ai-providers/provider-request.server.ts", "ai-provider-access", "extends"],
  ["app/src/server/ai-providers/ai-reviewer.server.ts", "ai-provider-access", "composes"],
  ["foundation/storage/src/storage.server.ts", "application-pdf-storage", "extends"],
  [
    "capabilities/applications/business/src/server/persistence/commands/pdfs.ts",
    "application-pdf-storage",
    "extends",
  ],
  [
    "capabilities/applications/business/src/server/commands/reclaim-files.ts",
    "application-pdf-storage",
    "extends",
  ],
  ["app/src/server/demo/demo-cleanup.server.ts", "application-pdf-storage", "composes"],
])("identifies the mechanism affected by %s", (path, id, impact) => {
  const { matched } = classifyChangedPaths({ paths: [path] });
  expect(matched.find((entry) => entry.mechanism.id === id)?.impact).toBe(impact);
});

it("routes a provider admission change to the decisions for both callers and their shared budget", () => {
  const { matched } = classifyChangedPaths({
    paths: ["capabilities/organizations/business/src/server/persistence/provider-admission.ts"],
  });
  expect(
    matched.find(({ mechanism }) => mechanism.id === "ai-provider-access")?.mechanism.decisions,
  ).toEqual(
    expect.arrayContaining([
      "docs/decisions/0015-merit-ai-assistant.md",
      "docs/decisions/0018-ai-review.md",
      "docs/decisions/0019-provider-admission.md",
    ]),
  );
});

it("passes the CLI --check command on the repository", () => {
  const result = spawnSync("vpx", ["tooling/verification/architecture/mechanisms.ts", "--check"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 20_000,
  });

  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain("mechanisms ok");
});

it("parses one explicit CLI mode", () => {
  expect(parseMechanismArgs(["--check"])).toEqual({ mode: "check" });
  expect(parseMechanismArgs(["--paths", "a.ts", "b.ts", "--json"])).toEqual({
    mode: "paths",
    paths: ["a.ts", "b.ts"],
    json: true,
  });
  expect(parseMechanismArgs(["--base", "origin/main"])).toEqual({
    mode: "diff",
    base: "origin/main",
    head: "HEAD",
    json: false,
  });
  expect(parseMechanismArgs(["--base=main", "--head", "feature", "--json"])).toEqual({
    mode: "diff",
    base: "main",
    head: "feature",
    json: true,
  });
});

it.each([
  { args: [], error: "Choose exactly one of --check, --paths, or --base." },
  {
    args: ["--check", "--paths", "a.ts"],
    error: "Choose exactly one of --check, --paths, or --base.",
  },
  { args: ["--head", "feature"], error: "--head requires --base." },
  { args: ["--paths"], error: "--paths requires at least one path." },
  { args: ["--base", "main", "extra"], error: 'Unexpected argument "extra"' },
  { args: ["--check", "--json"], error: "--json applies to --paths or --base." },
  { args: ["--base"], error: "--base requires a value." },
  { args: ["--chek"], error: "Unknown option '--chek'" },
])("rejects mechanisms CLI arguments $args", ({ args, error }) => {
  expect(() => parseMechanismArgs(args)).toThrow(error);
});

it("rejects empty wildcard patterns, missing anchors, superseded decisions, oversized summaries, and invalid invariants", () => {
  withTempRepo(
    {
      "foundation/sample/src/index.ts": "export const value = 1;\n",
      "foundation/sample/README.md": "# Sample\n\n## Overview\n\nDetails.\n",
      "docs/decisions/0001-sample.md": "# Sample\n\nSuperseded by 0002.\n",
    },
    (dir) => {
      const errors = validateMechanismMap(
        [
          sampleMechanism({
            summary: "x".repeat(MAX_SUMMARY_LENGTH + 1),
            contracts: ["foundation/*/src/missing.ts"],
            adapters: ["interfaces/*/src/**/controllers/**"],
            docs: ["foundation/sample/README.md#missing-anchor"],
            invariants: [
              "x".repeat(MAX_INVARIANT_LENGTH + 1),
              "line one\nline two",
              "third",
              "fourth",
            ],
          }),
          sampleMechanism({ id: "sample-mechanism", adapters: [] }),
        ],
        dir,
      );

      expect(errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("duplicate mechanism id: sample-mechanism"),
          expect.stringContaining(`max ${MAX_SUMMARY_LENGTH}`),
          expect.stringContaining(`max ${MAX_INVARIANTS_PER_MECHANISM}`),
          expect.stringContaining(`max ${MAX_INVARIANT_LENGTH}`),
          expect.stringContaining("invariant must be a single line"),
          expect.stringContaining("pattern matches no files on disk: foundation/*/src/missing.ts"),
          expect.stringContaining(
            "pattern matches no files on disk: interfaces/*/src/**/controllers/**",
          ),
          expect.stringContaining("missing heading anchor #missing-anchor"),
          expect.stringContaining("is superseded"),
        ]),
      );
    },
  );
});

it("classifies contracts as extends, adapters (including zero-dir globstar) as composes, and unrelated paths as none", () => {
  const mechanisms: Mechanism[] = [sampleMechanism()];

  const contractEdit = classifyChangedPaths({
    paths: ["foundation/sample/src/index.ts"],
    mechanisms,
  });
  expect(contractEdit.risk).toBe("extends");
  expect(contractEdit.matched[0]?.impact).toBe("extends");

  const directControllerEdit = classifyChangedPaths({
    paths: [
      "interfaces/product/src/controllers/example.ts",
      "interfaces/admin/src/features/orgs/controllers/example.ts",
    ],
    mechanisms,
  });
  expect(directControllerEdit.risk).toBe("composes");
  expect(directControllerEdit.matched[0]?.matchedPaths).toEqual([
    "interfaces/admin/src/features/orgs/controllers/example.ts",
    "interfaces/product/src/controllers/example.ts",
  ]);
  const report = formatMechanismReport(directControllerEdit);
  expect(report).toContain("mechanisms: risk=composes");
  expect(report).toContain("invariants:");
  expect(report).toContain("Preserve the sample invariant across every caller.");

  const unrelatedEdit = classifyChangedPaths({
    paths: ["README.md"],
    mechanisms,
  });
  expect(unrelatedEdit.risk).toBe("none");
  expect(formatMechanismReport(unrelatedEdit)).toContain("mechanisms: risk=none");
});

it("routes feature views, stories, server commands, and schemas to their mechanisms as composes", () => {
  const cases = [
    [
      "capabilities/reviews/web/src/views/reviewer/reviewer-screen.stories.tsx",
      ["drafts-and-recovery", "shared-ui-patterns"],
    ],
    [
      "capabilities/grantmaking/web/src/views/applications/application-view.tsx",
      ["drafts-and-recovery", "shared-ui-patterns"],
    ],
    [
      "capabilities/reviews/business/src/server/persistence/commands/reviewer.ts",
      ["authorization-policy"],
    ],
    [
      "capabilities/applications/business/src/server/persistence/schema.ts",
      ["authorization-policy", "locks-and-transactions"],
    ],
  ] as const;

  for (const [path, expectedIds] of cases) {
    const result = classifyChangedPaths({ paths: [path] });
    expect(result.risk, path).toBe("composes");
    expect(
      result.matched.map((entry) => entry.mechanism.id),
      path,
    ).toEqual([...expectedIds]);
  }
});

const docMechanism = (overrides: Partial<Mechanism>) =>
  sampleMechanism({
    adapters: [],
    docs: ["docs/guide.md"],
    decisions: [],
    invariants: undefined,
    ...overrides,
  });

const guide = [
  "# Guide",
  "",
  "## Share builders and verify against `pg_catalog`",
  "",
  "## Inputs & outputs",
  "",
  "## Setup",
  "",
  "## Setup",
  "",
].join("\n");

it("accepts the anchors GitHub and remark generate for headings", () => {
  withTempRepo(
    { "foundation/sample/src/index.ts": "export {};\n", "docs/guide.md": guide },
    (dir) => {
      expect(
        validateMechanismMap(
          [
            docMechanism({
              docs: [
                "docs/guide.md#share-builders-and-verify-against-pg_catalog",
                "docs/guide.md#inputs--outputs",
                "docs/guide.md#setup-1",
              ],
            }),
          ],
          dir,
        ),
      ).toEqual([]);
    },
  );
});

it("rejects anchors GitHub does not generate for headings", () => {
  withTempRepo(
    { "foundation/sample/src/index.ts": "export {};\n", "docs/guide.md": guide },
    (dir) => {
      expect(
        validateMechanismMap(
          [
            docMechanism({
              docs: [
                "docs/guide.md#share-builders-and-verify-against-pgcatalog",
                "docs/guide.md#inputs-outputs",
              ],
            }),
          ],
          dir,
        ),
      ).toHaveLength(2);
    },
  );
});

it("rejects a decision superseded on its status line", () => {
  withTempRepo(
    {
      "foundation/sample/src/index.ts": "export {};\n",
      "docs/guide.md": guide,
      "docs/decisions/0001-sample.md":
        "# Use X\n\nAccepted 7 November 2026. Superseded by [0002](0002-y.md) on 1 December 2026.\n",
    },
    (dir) => {
      expect(
        validateMechanismMap([docMechanism({ decisions: ["docs/decisions/0001-sample.md"] })], dir),
      ).toEqual([expect.stringContaining("superseded")]);
    },
  );
});

it.each([
  "Accepted 1 December 2026. Supersedes [0003](0003-a.md).",
  "Accepted 1 December 2026. Replaces the superseded queue worker.",
  "Accepted 1 December 2026. Replaces **superseded** queue workers.",
])("keeps a decision active when its status line reads %s", (status) => {
  withTempRepo(
    {
      "foundation/sample/src/index.ts": "export {};\n",
      "docs/guide.md": guide,
      "docs/decisions/0001-sample.md": `# Use X\n\n${status}\n`,
    },
    (dir) => {
      expect(
        validateMechanismMap([docMechanism({ decisions: ["docs/decisions/0001-sample.md"] })], dir),
      ).toEqual([]);
    },
  );
});

it.each([
  "**Status:** Superseded by [0002](0002-y.md).",
  "Accepted 7 November 2026! Superseded by [0002](0002-y.md).",
  "Is this still active? Superseded by [0002](0002-y.md).",
])("reports a decision superseded when its status line reads %s", (status) => {
  withTempRepo(
    {
      "foundation/sample/src/index.ts": "export {};\n",
      "docs/guide.md": guide,
      "docs/decisions/0001-sample.md": `# Use X\n\n${status}\n`,
    },
    (dir) => {
      expect(
        validateMechanismMap([docMechanism({ decisions: ["docs/decisions/0001-sample.md"] })], dir),
      ).toEqual([expect.stringContaining("superseded")]);
    },
  );
});
