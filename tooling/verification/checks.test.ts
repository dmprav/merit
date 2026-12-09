import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import stylelint from "stylelint";
import { loadConfigFromFile } from "vite-plus";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { REPO_ROOT } from "../paths.ts";
import { typecheckTask } from "./typecheck";

const lintResult = z.object({
  diagnostics: z.array(z.object({ code: z.string(), message: z.string(), filename: z.string() })),
});

// Two sequential long-running calls need a test budget above their combined 60 seconds.
const run = (args: string[], input?: string) => {
  const result = spawnSync("vp", args, {
    cwd: REPO_ROOT,
    input,
    encoding: "utf8",
    timeout: 30_000,
  });

  if (result.error) {
    throw result.error;
  }

  return result;
};

const withSource = (
  name: string,
  source: string,
  check: (path: string) => void,
  area = "interfaces/product/src",
) => {
  const directory = mkdtempSync(join(REPO_ROOT, area, "checks-fixture-"));
  const path = join(directory, name);

  try {
    writeFileSync(path, source);
    check(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

it("rechecks imported workspace types after a cached success", () => {
  const task = ["run", "@merit/recommendations-ai#typecheck"];
  withSource(
    "shared.ts",
    "export type Shared = string;",
    (provider) => {
      withSource(
        "consumer.ts",
        "",
        (consumer) => {
          const specifier = relative(dirname(consumer), provider);
          writeFileSync(
            consumer,
            `import type { Shared } from "${specifier}"; export const value: Shared = "ok";`,
          );
          const baseline = run(task);
          expect(baseline.status, baseline.stdout + baseline.stderr).toBe(0);

          writeFileSync(provider, "export type Shared = number;");
          const result = run(task);
          expect(result.status, result.stdout + result.stderr).toBe(1);
          expect(result.stdout + result.stderr).toContain("TS2322");
        },
        "capabilities/recommendations/ai/src",
      );
    },
    "foundation/money/src",
  );
}, 65_000);

it("separates exported and local arrow functions and types without separating related constants", () => {
  withSource(
    "spacing.ts",
    `import type { ReactNode } from "react";
export type Content = ReactNode;
export interface Named { name: string; }
export const first = () => 1;
export const second = () => 2;
const third = () => 3;
const fourth = () => 4;
const low = 1;
const high = 2;
export { third, fourth, low, high };
`,
    (path) => {
      const fixed = run(["lint", "--fix", "--format", "json", path]);

      expect(fixed.status, fixed.stdout + fixed.stderr).toBe(0);
      expect(run(["fmt", path]).status).toBe(0);

      const formatted = readFileSync(path, "utf8");

      expect(formatted).toContain('from "react";\n\nexport type');
      expect(formatted).toContain("ReactNode;\n\nexport interface");
      expect(formatted).toContain("() => 1;\n\nexport const second");
      expect(formatted).toContain("() => 3;\n\nconst fourth");
      expect(formatted).toContain("const low = 1;\nconst high = 2;");

      const checked = run(["lint", "--format", "json", path]);

      expect(checked.status, checked.stdout + checked.stderr).toBe(0);
    },
  );
}, 30_000);

const countedFunction = (lines: number) =>
  `export const count = () => {\nlet value = 0;\n${"value += 1;\n".repeat(lines - 4)}\n// Keep explanatory comments and spacing.\n\nreturn value;\n};\n`;

it("checks focused, disabled, duplicate and timer-based Playwright specs", () => {
  withSource(
    "browser.spec.ts",
    `import { test } from "@merit/test-support/browser";
test.only("focused", () => {});
test.skip("disabled", () => {});
test.fixme("unfinished", () => {});
test.skip(() => true, "Disables this project");
test("duplicate", () => {});
test("duplicate", async ({ page, isMobile }) => {
  test.skip(isMobile, "Only exercises the desktop layout");
  test.fixme(true, "Always disabled");
  test.info().fixme(true, "Always disabled");
  await page.waitForTimeout(500);
});`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const codes = lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code);
      expect(codes.filter((code) => code === "merit(no-always-skipped-test)")).toHaveLength(3);
      expect(codes.filter((code) => code.startsWith("playwright(")).sort()).toEqual([
        "playwright(no-focused-test)",
        "playwright(no-identical-title)",
        "playwright(no-skipped-test)",
        "playwright(no-skipped-test)",
        "playwright(no-wait-for-timeout)",
      ]);
    },
  );
}, 30_000);

it("resolves computed Playwright annotations and TestInfo callback bindings", () => {
  const source = `import { test as browser } from "@playwright/test";
import { test as workspace } from "./workspace-test.ts";
import { test as checks } from "./checks";
import { test } from "./unrelated";
const extended = browser.extend({});
const local = extended;
local("local fixture", async ({}, details) => { details.fixme(true, "disabled"); });
local.skip(true, "disabled");
browser("computed", async ({ isMobile }, info) => {
  browser.info().skip(); // "disabled"
  if (isMobile) { browser.info().fixme(); }
  browser["skip"](true, "disabled");
  info["fixme"](true, "disabled");
  browser["info"]().skip(true, "disabled");
  browser[\`fixme\`](true, "disabled");
  info.skip(isMobile, "runtime");
  browser["fixme"](() => isMobile, "runtime");
  function nested(info) { info.skip(true, "shadowed"); }
});
workspace.beforeEach(async ({}, details) => { details.skip(true, "disabled"); });
checks("fixture", async ({}, info) => { info.fixme(true, "disabled"); });
test("unrelated", async ({}, testInfo) => { testInfo.skip(true, "unrelated"); });
test.fixme(true, "unrelated");`;
  withSource(
    "annotations.spec.ts",
    source,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const { diagnostics } = z
        .object({
          diagnostics: z.array(
            z.object({
              code: z.string(),
              labels: z.array(z.object({ span: z.object({ line: z.number() }) })),
            }),
          ),
        })
        .parse(JSON.parse(result.stdout));
      const lines = source.split("\n");
      const reported = diagnostics
        .filter(({ code }) => code === "merit(no-always-skipped-test)")
        .map(({ labels }) => lines[(labels[0]?.span.line ?? 0) - 1]);
      expect(reported).toEqual(lines.filter((line) => line.includes('"disabled"')));
    },
    "app/tests/browser",
  );
}, 30_000);

it.each([
  ["length.ts", 80],
  ["length.js", 80],
  ["length.tsx", 100],
  ["length.jsx", 100],
] as const)(
  "enforces the code-line limit in %s at %i",
  (name, limit) => {
    withSource(name, countedFunction(limit), (path) => {
      const accepted = run(["lint", "--format", "json", path]);
      expect(accepted.status, accepted.stdout + accepted.stderr).toBe(0);

      writeFileSync(path, countedFunction(limit + 1));
      const rejected = run(["lint", "--format", "json", path]);
      expect(rejected.status).toBe(1);
      expect(
        lintResult.parse(JSON.parse(rejected.stdout)).diagnostics.map(({ code }) => code),
      ).toContain("eslint(max-lines-per-function)");

      writeFileSync(
        path,
        countedFunction(limit + 1)
          .replace("export const count = () => {", "export const count = (() => {")
          .replace("};\n", "})();\n"),
      );
      const invoked = run(["lint", "--format", "json", path]);
      expect(
        lintResult.parse(JSON.parse(invoked.stdout)).diagnostics.map(({ code }) => code),
      ).toContain("eslint(max-lines-per-function)");
    });
  },
  30_000,
);

it("enforces the code-line limit in repository tooling", () => {
  withSource(
    "length.ts",
    countedFunction(81),
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      expect(
        lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code),
      ).toContain("eslint(max-lines-per-function)");
    },
    "tooling/verification",
  );
}, 30_000);

it("rejects functions with more than five parameters in check:code", () => {
  withSource(
    "parameters.ts",
    "export const total = (a: number, b: number, c: number, d: number, e: number, f: number) =>\n  a + b + c + d + e + f;\n",
    (path) => {
      const result = run(["run", "--no-cache", "check:code", path]);
      const output = result.stdout + result.stderr;

      expect(result.status, output).toBe(1);
      expect(output).toContain("eslint(max-params)");
    },
  );
}, 30_000);

it("rejects explicit any in check:code, including in test files", () => {
  withSource("explicit-any.test.ts", "export const value: any = 1;\n", (path) => {
    const result = run(["run", "--no-cache", "check:code", path]);
    const output = result.stdout + result.stderr;

    expect(result.status, output).toBe(1);
    expect(output).toContain("typescript(no-explicit-any)");
  });
}, 30_000);

it("requires shared clients for git, changed files, and GitHub REST in tooling scripts", () => {
  const source = `import { execFileSync, spawnSync } from "node:child_process";
import { runGit, runGitBuffer } from "../../git.ts";

execFileSync("git", ["status"]);
spawnSync("git", ["status"]);
runGit(".", ["diff", "main..HEAD", "--name-only"]);
runGitBuffer(".", ["diff", "--name-status", "main..HEAD"]);
export const origin = "https://api.github.com";
export const endpoint = \`https://api.github.com/repos/\${process.env.GITHUB_REPOSITORY}\`;

runGit(".", ["ls-tree", "--name-only", "HEAD"]);
runGit(".", ["diff", "main..HEAD", "--", "--name-status"]);
spawnSync("pnpm", ["--version"]);
export const repositoryUrl = "https://github.com/example/repo";
`;
  withSource(
    "shared-clients.ts",
    source,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const { diagnostics } = lintResult.parse(JSON.parse(result.stdout));

      expect(result.status, result.stdout + result.stderr).toBe(1);
      expect(
        diagnostics.filter(({ code }) => code === "merit(prefer-shared-tooling-clients)"),
      ).toHaveLength(6);
      expect(result.stdout).toContain("Use runGit or runGitBuffer");
      expect(result.stdout).toContain("Use readChangedFiles");
      expect(result.stdout).toContain("Use createGitHubRestClient");
    },
    "tooling/verification",
  );
  withSource(
    "shared-clients.test.ts",
    source,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      expect(result.status, result.stdout + result.stderr).toBe(0);
    },
    "tooling/verification",
  );
}, 65_000);

const contractMembers = (count: number) =>
  Array.from({ length: count }, (_, index) => `  member${index}: string;\n`);

const serviceContract = (count: number) =>
  `export interface FooService {\n${contractMembers(count).join("")}}\n`;

const exportedContracts = (count: number) => {
  const members = contractMembers(count);
  return `${serviceContract(count)}
export type FooOperations = {
${members.slice(0, 6).join("")}} & {
${members.slice(6).join("")}};

type FooDependencies = {
${members.join("")}};

export type { FooDependencies };
`;
};

it("caps exported contract members at twelve in check:code", () => {
  withSource("contracts.ts", exportedContracts(13), (path) => {
    const task = ["run", "--no-cache", "check:code", path];
    const rejected = run(task);
    const output = rejected.stdout + rejected.stderr;

    expect(rejected.status, output).toBe(1);
    expect(output.match(/merit\(max-contract-members\)/g), output).toHaveLength(3);
    expect(output).toContain("FooService has 13 top-level members (maximum 12)");
    expect(output).toContain("FooOperations has 13 top-level members (maximum 12)");
    expect(output).toContain("FooDependencies has 13 top-level members (maximum 12)");

    writeFileSync(path, exportedContracts(12));
    const accepted = run(task);
    expect(accepted.status, accepted.stdout + accepted.stderr).toBe(0);
  });
}, 65_000);

it("counts imported and inherited contract members once", () => {
  const source = `import type { SharedFields as Base } from "./base";

type Local = Base & { member0: string };

export type AtLimitOperations = Local;

type Label = "draft" | "final";

export type LabelService = Label;

export type ComposedOperations = Local & { added: string };

export interface InheritedService extends Base {
  added: string;
}

export type AliasedDependencies = ComposedOperations;
`;
  withSource("contracts.ts", source, (path) => {
    writeFileSync(
      join(dirname(path), "base.ts"),
      `export interface SharedFields {
${contractMembers(12).join("")}}
`,
    );
    const rejected = run(["lint", "--format", "json", path]);

    expect(rejected.status, rejected.stdout + rejected.stderr).toBe(1);
    expect(rejected.stdout.match(/merit\(max-contract-members\)/g)).toHaveLength(3);
    for (const name of ["ComposedOperations", "InheritedService", "AliasedDependencies"]) {
      expect(rejected.stdout).toContain(`${name} has 13 top-level members (maximum 12)`);
    }
  });
}, 30_000);

it("counts the public members of branded, class-based, and merged contracts", () => {
  const members = contractMembers(13);
  const source = `import type { ClassBase, SharedFields } from "./base";

export type LabelService = string;

export type BrandedService = string & SharedFields;

export type AtLimitService = string & Omit<SharedFields, "member12">;

export type GenericLabelService<T extends string | number> = T;

export type GenericAtLimitService<T extends string> = T & Omit<SharedFields, "member12">;

export type GenericBrandedService<T extends string> = T & SharedFields;

export interface InheritedService extends ClassBase {}

export type AliasClassService = ClassBase;

export type PublicClassService = ClassBase & SharedFields;

export interface MergedService {
${members.slice(0, 7).join("")}}

export interface MergedService {
${members.slice(7).join("")}}
`;
  withSource("contracts.ts", source, (path) => {
    writeFileSync(
      join(dirname(path), "base.ts"),
      `export interface SharedFields {
${members.join("")}}

export declare class ClassBase {
${contractMembers(6).join("").replaceAll("  member", "  private hidden")}${contractMembers(6)
        .join("")
        .replaceAll("  member", "  protected guarded")}  #hidden;
  public label: string;
}
`,
    );
    const rejected = run(["lint", "--format", "json", path]);
    const output = rejected.stdout + rejected.stderr;
    expect(rejected.status, output).toBe(1);
    const messages = lintResult
      .parse(JSON.parse(rejected.stdout))
      .diagnostics.map(({ message }) => message);
    expect(messages, output).toEqual([
      expect.stringContaining("BrandedService has 13 top-level members (maximum 12)"),
      expect.stringContaining("GenericBrandedService has 13 top-level members (maximum 12)"),
      expect.stringContaining("PublicClassService has 14 top-level members (maximum 12)"),
      expect.stringContaining("MergedService has 13 top-level members (maximum 12)"),
    ]);
  });
}, 30_000);

it.each(["contracts.test.ts", "contracts.stories.tsx", "contracts.fixtures.ts"])(
  "excludes %s from the contract member cap",
  (name) => {
    withSource(name, serviceContract(13), (path) => {
      const result = run(["lint", "--format", "json", path]);
      expect(result.status, result.stdout + result.stderr).toBe(0);
    });
  },
  30_000,
);

it.each([
  "app/src/server",
  "app/src/worker",
  "capabilities/assistant/ai/src",
  "capabilities/access/src",
])(
  "rejects module let and allows local let and module const in %s",
  (area) => {
    withSource(
      "state.ts",
      `let internal = 0;
export let published = 0;

export const advance = () => {
  internal++;
  published += internal;
};
`,
      (path) => {
        const task = ["run", "--no-cache", "check:code", path];
        const rejected = run(task);
        const output = rejected.stdout + rejected.stderr;

        expect(rejected.status, output).toBe(1);
        expect(output.match(/merit\(no-server-module-let\)/g), output).toHaveLength(2);

        writeFileSync(
          path,
          `const start = 0;

export const advance = () => {
  let value = start;
  value++;
  return value;
};
`,
        );
        const accepted = run(task);
        expect(accepted.status, accepted.stdout + accepted.stderr).toBe(0);
      },
      area,
    );
  },
  65_000,
);

it.each(["state.test.ts", "state.fixture.ts", "state.mock.ts"])(
  "excludes %s from the server module state rule",
  (name) => {
    withSource(
      name,
      'let cache: string | undefined;\n\nexport const read = () => (cache ??= "x");\n',
      (path) => {
        const result = run(["lint", "--format", "json", path]);
        expect(result.status, result.stdout + result.stderr).toBe(0);
      },
      "app/src/worker",
    );
  },
  30_000,
);

it("rejects literal string lists in schema CHECK SQL", () => {
  withSource(
    "schema.ts",
    `import { sql } from "drizzle-orm";
import { check, pgTable, text } from "drizzle-orm/pg-core";

import { enumCheck, sqlStringList } from "@merit/db/schema";

const { role } = pgTable("members", { role: text() });
const roles = ["member", "reviewer"] as const;
export const invitation = check("invitation_role", sql\`\${role} IN ('member', 'reviewer')\`);
export const exclusion = check("excluded_status", sql\`\${role} not in (
  'accepted', 'submitted'
)\`);
export const comparison = check("allowed_role", sql\`\${role} = 'member'\`);
export const query = sql\`\${role} IN ('member', 'reviewer')\`;
export const sharedCheck = enumCheck("member_role", role, roles);
export const combinedCheck = check("team_role", sql\`\${role} IN (\${sqlStringList(roles)})\`);
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      expect(result.status, result.stdout + result.stderr).toBe(1);
      const { diagnostics } = lintResult.parse(JSON.parse(result.stdout));
      expect(diagnostics.map(({ code }) => code)).toEqual([
        "merit(no-literal-check-list)",
        "merit(no-literal-check-list)",
      ]);
    },
    "capabilities/organizations/business/src/server/persistence",
  );
}, 30_000);

it("rejects false sentinels and ambiguous positional booleans", () => {
  withSource(
    "operations.ts",
    `export const select = (value: string | false) => value;

export type Options = { value: (false) | string };

export const optional = (flag?: boolean) => flag;

export const defaultFalse = (flag = false) => flag;

export const defaultTrue = (flag = true) => flag;

export const multiple = (first: boolean, value: string, last: (boolean)) => first && last && value;

export type Operation = (flag?: boolean) => void;

export class Job {
  constructor(readonly first: boolean, readonly last: boolean) {}
}
`,
    (path) => {
      const { status, stdout, stderr } = run(["lint", "--format", "json", path]);
      expect(status, stdout + stderr).toBe(1);
      const { diagnostics } = lintResult.parse(JSON.parse(stdout));
      expect(
        diagnostics.filter(({ code }) => code === "merit(no-boolean-flag-params)"),
        stdout,
      ).toHaveLength(8);
    },
    "app/src/server",
  );
}, 30_000);

it.each([
  ["operations.ts", "capabilities/reviews/business/src"],
  ["operations.ts", "capabilities/reviews/ai/src"],
  ["operations.ts", "capabilities/access/src"],
  ["operations.ts", "foundation/telemetry/src"],
])(
  "enforces explicit operation arguments in %s under %s",
  (name, area) => {
    withSource(
      name,
      "export const operation = (flag = false) => flag;\n",
      (path) => {
        const { status, stdout, stderr } = run(["lint", "--format", "json", path]);
        expect(status, stdout + stderr).toBe(1);
        expect(stdout).toContain("merit(no-boolean-flag-params)");
      },
      area,
    );
  },
  30_000,
);

it("allows named options, discriminated unions and one required boolean domain value", () => {
  withSource(
    "operations.ts",
    `export const setConsent = (actor: string, workspace: string, enabled: boolean) =>
  ({ actor, workspace, enabled });

export const list = ({ hidden = false, archived = true }: { hidden?: boolean; archived?: boolean } = {}) =>
  ({ hidden, archived });

export type Selection = { enabled: false } | { enabled: true; value: string };
`,
    (path) => {
      const { status, stdout, stderr } = run(["lint", "--format", "json", path]);
      expect(status, stdout + stderr).toBe(0);
    },
    "app/src/server",
  );
}, 30_000);

it.each([
  ["operations.ts", "capabilities/reviews/web/src"],
  ["operations.test.ts", "app/src/server"],
  ["operations.mock.ts", "app/src/server"],
  ["operations.ts", "app/src/server/application-pdfs/fixtures"],
])(
  "exempts %s under %s from the operation argument rule",
  (name, area) => {
    withSource(
      name,
      "export const operation = (flag = false) => flag;\n",
      (path) => {
        const { status, stdout, stderr } = run(["lint", "--format", "json", path]);
        expect(status, stdout + stderr).toBe(0);
      },
      area,
    );
  },
  30_000,
);

it.each([
  ["length.test.ts", "interfaces/product/src"],
  ["length.stories.tsx", "interfaces/product/src"],
  ["length.story-fixtures.tsx", "interfaces/product/src"],
  ["length.ts", "app/tests"],
])(
  "excludes function length for %s in %s",
  (name, area) => {
    withSource(
      name,
      countedFunction(101),
      (path) => {
        const result = run(["lint", "--format", "json", path]);
        expect(
          lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code),
        ).not.toContain("eslint(max-lines-per-function)");
      },
      area,
    );
  },
  30_000,
);

it("rejects script URLs, raw HTML, and unsafe iframe sandboxing", () => {
  withSource(
    "security.tsx",
    `const Link = ({ to }: { to: string }) => <a href={to}>Link</a>;
export const scriptUrl = "javascript:alert(1)";
export const unsafe = <>
  <a href="javascript:alert(1)">Native link</a>
  <Link to="javascript:alert(1)" />
  <div dangerouslySetInnerHTML={{ __html: "<p>raw</p>" }} />
  <iframe title="Missing sandbox" />
  <iframe title="Unsafe sandbox" sandbox="allow-scripts allow-same-origin" />
</>;
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const codes = lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code);

      expect(result.status).toBe(1);
      expect(codes).toEqual(
        expect.arrayContaining([
          "eslint(no-script-url)",
          "react(jsx-no-script-url)",
          "react(no-danger)",
          "react(iframe-missing-sandbox)",
        ]),
      );
      expect(codes.filter((code) => code === "react(jsx-no-script-url)")).toHaveLength(2);
      expect(codes.filter((code) => code === "react(iframe-missing-sandbox)")).toHaveLength(2);

      writeFileSync(
        path,
        `export const safe = <>
  <a href="https://example.test">Link</a>
  <p>{"<untrusted content>"}</p>
  <iframe title="Sandboxed content" sandbox="" />
</>;\n`,
      );
      const clean = run(["lint", "--format", "json", path]);
      expect(clean.status, clean.stdout + clean.stderr).toBe(0);
    },
  );
}, 30_000);

it("rejects raw product route literals in AI source", () => {
  const source = [
    "export const links = {",
    '  literal: "/app/alder/rounds",',
    "  template: `/app/alder/rounds`,",
    "  route: (slug: string) => `/app/${slug}/rounds`,",
    '  unrelated: "Use /app/alder/rounds in examples",',
    "};",
  ].join("\n");

  withSource(
    "routes.ts",
    source,
    (path) => {
      const result = run(["lint", "--format", "json", path]);

      expect(result.status, result.stderr).toBe(1);
      expect(
        lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code),
      ).toEqual(Array<string>(3).fill("merit(no-raw-app-route-literals)"));
    },
    "capabilities/recommendations/ai/src",
  );
  withSource(
    "routes.test.ts",
    source,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      expect(result.status, result.stdout + result.stderr).toBe(0);
    },
    "capabilities/recommendations/ai/src",
  );
}, 65_000);

/** Writes `source` to each `[area, name]`, then lints them together and returns each file's codes. */
const lintEach = (source: string, files: (readonly [area: string, name: string])[]) => {
  const codes = new Map<string, string[]>();

  const write = (index: number, paths: string[]) => {
    const file = files[index];
    if (!file) {
      const result = run(["lint", "--format", "json", ...paths]);
      const { diagnostics } = lintResult.parse(JSON.parse(result.stdout));
      for (const [position, path] of paths.entries()) {
        const name = relative(REPO_ROOT, path);
        codes.set(
          `${files[position]?.[0]}/${files[position]?.[1]}`,
          diagnostics.filter(({ filename }) => filename.endsWith(name)).map(({ code }) => code),
        );
      }
      return;
    }
    withSource(file[1], source, (path) => write(index + 1, [...paths, path]), file[0]);
  };

  write(0, []);
  return codes;
};

it("keeps a divider from opening a section in product and shared UI", () => {
  // Shaped like the withdrawal, historical summary and round budget sections that led with a rule,
  // and the ways a leading rule hides: behind a comment, a condition, or a fragment.
  const source = `import { Divider } from "@merit/ui/divider";
import { Stack } from "@merit/ui/layout";
import { Section } from "@merit/ui/sections";

export const Withdrawal = () => (
  <Stack as="section" gap={4} aria-label="Withdrawn">
    <Divider spacing={4} />
    <p>Withdrawn on 3 March</p>
    <Divider spacing={4} />
  </Stack>
);

export const Summary = () => (
  <section aria-label="Summary">
    <Divider />
    <p>Summary</p>
  </section>
);

export const Budget = () => (
  <Section title="Budget">
    <Divider />
    <p>Committed</p>
  </Section>
);

export const Commented = () => (
  <Section title="Commented">
    {/* The rule sets the section apart. */}
    <Divider />
    <p>Commented</p>
  </Section>
);

export const Conditional = ({ ruled }: { ruled: boolean }) => (
  <Stack as={"section"} gap={4} aria-label="Conditional">
    {ruled && <Divider />}
    <p>Conditional</p>
  </Stack>
);

export const Wrapped = () => (
  <section aria-label="Wrapped">
    <>
      <Divider />
      <p>Wrapped</p>
    </>
  </section>
);

// A plain container and a trailing rule keep their dividers.
export const Participation = () => (
  <Stack gap={4}>
    <Divider />
    <p>Participation</p>
  </Stack>
);

export const Footer = () => (
  <section aria-label="Footer">
    <p>Closing note</p>
    <Divider />
  </section>
);
`;
  const leading = Array<string>(6).fill("merit(no-leading-section-divider)");

  const codes = lintEach(source, [
    ["capabilities/applications/web/src", "withdrawal.tsx"],
    ["interfaces/product/src", "summary.tsx"],
    ["interfaces/admin/src", "summary.tsx"],
    ["app/src", "summary.tsx"],
    ["foundation/ui/src", "budget.tsx"],
    ["capabilities/applications/web/src", "withdrawal.stories.tsx"],
    ["capabilities/applications/web/src", "withdrawal.test.tsx"],
    ["interfaces/site/src", "summary.tsx"],
  ]);

  expect(codes.get("capabilities/applications/web/src/withdrawal.tsx")).toEqual(leading);
  expect(codes.get("interfaces/product/src/summary.tsx")).toEqual(leading);
  expect(codes.get("interfaces/admin/src/summary.tsx")).toEqual(leading);
  expect(codes.get("app/src/summary.tsx")).toEqual(leading);
  expect(codes.get("foundation/ui/src/budget.tsx")).toEqual(leading);
  expect(codes.get("capabilities/applications/web/src/withdrawal.stories.tsx")).toEqual([]);
  expect(codes.get("capabilities/applications/web/src/withdrawal.test.tsx")).toEqual([]);
  expect(codes.get("interfaces/site/src/summary.tsx")).toEqual([]);
}, 60_000);

it("heads product and admin sections with the shared heading components", () => {
  // Shaped like the round closure and preparation sections that set their own heading, and the
  // version history's visually hidden title.
  const source = `import { Stack } from "@merit/ui/layout";
import { Text } from "@merit/ui/text";
import { VisuallyHidden } from "@merit/ui/visually-hidden";

export const Unresolved = () => (
  <Stack as="section" gap={2}>
    <h3>
      <Text variant="emphasis">Unresolved applications</Text>
    </h3>
  </Stack>
);

export const Edit = () => <h3>Edit budget</h3>;

export const Hidden = () => <VisuallyHidden as="h2">Version history</VisuallyHidden>;

export const Levels = () => (
  <>
    <h1>Page</h1>
    <h2>Round</h2>
    <h4>Question</h4>
    <h5>Detail</h5>
    <h6>Aside</h6>
    <VisuallyHidden as={"h3"}>Criterion</VisuallyHidden>
    <VisuallyHidden as="span">Description</VisuallyHidden>
  </>
);
`;
  const raw = Array<string>(7).fill("merit(no-raw-section-heading)");

  const codes = lintEach(source, [
    ["capabilities/grantmaking/web/src", "closure.tsx"],
    ["interfaces/admin/src", "closure.tsx"],
    ["app/src", "closure.tsx"],
    // Tests, stories, fixtures, testing helpers and development tools may set their own levels.
    ["capabilities/grantmaking/web/src", "closure.test.tsx"],
    ["capabilities/grantmaking/web/src", "closure.stories.tsx"],
    ["capabilities/grantmaking/web/src", "closure.story-fixtures.tsx"],
    ["capabilities/grantmaking/web/src/testing", "preview.tsx"],
    ["capabilities/grantmaking/web/src", "testing.tsx"],
    ["interfaces/product/tests", "closure.tsx"],
    ["app/src/development", "closure.tsx"],
    ["interfaces/site/src", "closure.tsx"],
    ["foundation/ui/src", "closure.tsx"],
  ]);

  expect(codes.get("capabilities/grantmaking/web/src/closure.tsx")).toEqual(raw);
  expect(codes.get("interfaces/admin/src/closure.tsx")).toEqual(raw);
  expect(codes.get("app/src/closure.tsx")).toEqual(raw);
  for (const excluded of [
    "capabilities/grantmaking/web/src/closure.test.tsx",
    "capabilities/grantmaking/web/src/closure.stories.tsx",
    "capabilities/grantmaking/web/src/closure.story-fixtures.tsx",
    "capabilities/grantmaking/web/src/testing/preview.tsx",
    "capabilities/grantmaking/web/src/testing.tsx",
    "interfaces/product/tests/closure.tsx",
    "app/src/development/closure.tsx",
    "interfaces/site/src/closure.tsx",
    "foundation/ui/src/closure.tsx",
  ]) {
    expect(codes.get(excluded), excluded).toEqual([]);
  }
}, 60_000);

it("rejects hardcoded membership-role comparisons and SQL predicates", () => {
  withSource(
    "authorization.ts",
    `import { eq, inArray, ne, notInArray, sql } from "drizzle-orm";

import { memberships } from "@merit/organizations/schema";

declare const member: { role: string } | undefined;
export const reviewer = member?.role === "reviewer";
export const manager = "program_manager" !== member?.["role"];
export const assessors = inArray(memberships.role, ["reviewer", "program_manager"]);
export const notReviewer = ne(memberships.role, "reviewer");
export const owner = eq(memberships.administration, "owner");
export const notAdmin = notInArray(memberships.administration, ["administrator"]);
export const rawList = sql\`role IN ('reviewer', 'program_manager')\`;
export const rawReviewer = sql\`memberships."role" = 'reviewer'\`;
export const rawManager = sql\`role = 'program_manager'\`;
export const boundReviewer = sql\`\${memberships.role} = \${"reviewer"}\`;
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);

      expect(result.status, result.stdout + result.stderr).toBe(1);
      expect(
        lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code),
      ).toEqual(Array<string>(10).fill("merit(no-hardcoded-membership-role-check)"));
    },
    "capabilities/assistant/business/src/server",
  );
}, 30_000);

it("allows message roles, policy bindings, and assistant dependency kinds", () => {
  withSource(
    "authorization.ts",
    `import { sql } from "drizzle-orm";

import { memberships } from "@merit/organizations/schema";

declare const message: { role: string };
export const isAssistant = message.role === "assistant";
export const attributes = { "subject.role": memberships.role };
export const reviewer = sql\`kind = 'reviewer'\`;
export const otherIdentifier = sql\`roleIn('reviewer')\`;

export const dependencyAllowed = (dependency: { kind: string }, workspace: { canAssessGrants: boolean }) => {
  switch (dependency.kind) {
    case "reviewer":
      return workspace.canAssessGrants;
    default:
      return false;
  }
};
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);

      expect(result.status, result.stdout + result.stderr).toBe(0);
    },
    "capabilities/assistant/business/src/server",
  );
}, 30_000);

it.each([
  ["capabilities/recommendations/ai/src", "authorization.ts", true],
  ["app/src/server", "authorization.ts", true],
  ["interfaces/mcp/src", "authorization.ts", true],
  ["capabilities/access/src", "authorization.ts", false],
  ["capabilities/organizations/business/src/server", "authorization.ts", false],
  ["capabilities/recommendations/ai/src", "authorization.test.ts", false],
  ["app/src/server", "authorization.fixture.server.ts", false],
])(
  "scopes the membership-role rule to production in %s (%s)",
  (area, filename, enforced) => {
    withSource(
      filename,
      'declare const member: { role: string };\nexport const reviewer = member.role === "reviewer";\n',
      (path) => {
        const result = run(["lint", "--format", "json", path]);

        expect(result.status, result.stdout + result.stderr).toBe(enforced ? 1 : 0);
        expect(
          lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code),
        ).toEqual(enforced ? ["merit(no-hardcoded-membership-role-check)"] : []);
      },
      area,
    );
  },
  30_000,
);

it("checks disabled and commented tests in integration and eval suites", () => {
  withSource(
    "fixture.integration.ts",
    `import { it } from "vite-plus/test";

it.skip("disabled", () => {});
// it("commented", () => {});
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const codes = lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code);

      expect(codes).toEqual(
        expect.arrayContaining(["vitest(no-disabled-tests)", "vitest(no-commented-out-tests)"]),
      );
    },
    "tooling/testing/database",
  );
  withSource(
    "fixture.eval.ts",
    `import { test } from "vite-plus/test";
import { catalogTest as trial } from "../catalog-trial";

const extended = trial.extend("extra", async () => 1);
const local = test.extend("extra", () => 1);

trial.only("focused", () => {});
extended["skip"]("disabled", () => {});
extended[\`skip\`]("disabled", () => {});
local.only("locally focused", () => {});
// trial("removed", () => {});
// trial.each([
//   "item",
// ])("removed parameterized case", () => {});
/* helper("setup", () => {});
 * trial("removed block case", () => {});
 */
// Call trial("some title", ...) when using catalog fixtures.
// trial("title") registers a catalog test.
export const example = '// trial("example", () => {});';
trial.skipIf(process.platform === "win32")("conditional", () => {});
export const other = (trial: { skip(): void }) => {
  // trial("unrelated", () => {});
  return trial.skip();
};
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const codes = lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code);

      expect(codes.filter((code) => code === "merit(no-fixture-test-modifiers)")).toHaveLength(7);
    },
    "app/tests/evals/mcp",
  );
}, 30_000);

it("accepts assertion messages and returned polling helpers while rejecting focused tests", () => {
  withSource(
    "assertions.test.ts",
    `import { expect, it } from "vite-plus/test";
export const poll = () => expect.poll(() => 1).toBe(1);
it("runs a helper", async () => { await poll(); expect(1, "a useful message").toBe(1); });
it.only("must not hide other tests", () => { expect(1).toBe(1); });
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const codes = lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code);

      expect(codes).toContain("vitest(no-focused-tests)");
      expect(codes).not.toContain("vitest(valid-expect)");
      expect(codes).not.toContain("vitest(require-awaited-expect-poll)");

      // The fixture is meant to fail, so only its parent suite should report to CI.
      const tests = run(["test", "--run", "--reporter=default", path]);

      expect(tests.status).not.toBe(0);
      expect(tests.stdout + tests.stderr).toMatch(/Unexpected \.only modifier/i);
    },
  );
}, 30_000);

it("rejects node hints in comments and range hints on original source lines", () => {
  const start = "v8 ignore " + "start";
  const stop = "c8 ignore " + "stop";
  withSource(
    "coverage-hints.ts",
    [
      "/* v8 ignore next -- @preserve */",
      "export const first = 1;",
      "// c8 ignore next",
      "export const second = 2;",
      "/** istanbul ignore if */",
      "export const third = 3;",
      "/* node:coverage ignore file */",
      "export const fourth = 4;",
      `/* @preserve ${start} */`,
      "/* Kept for test coverage:",
      ` * ${stop} */`,
      `export const opener = "${start}";`,
      `export const closer = "${stop}";`,
    ].join("\n"),
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const { diagnostics } = lintResult.parse(JSON.parse(result.stdout));
      expect(diagnostics.map(({ code }) => code)).toEqual(
        Array(8).fill("merit(no-coverage-ignore)"),
      );

      writeFileSync(
        path,
        [
          'export const example = "/* v8 ignore next */";',
          "// oxlint-disable-next-line merit/no-coverage-ignore -- regression fixture for an approved range",
          `export const opener = "${start}";`,
          "/* Multiline marker below",
          ` * ${stop} */ // oxlint-disable-line merit/no-coverage-ignore -- approved range end`,
          "// Documentation mentions istanbul ignore next as an example.",
          "// oxlint-disable-next-line merit/no-coverage-ignore -- regression fixture for an approved exception",
          "/* v8 ignore next */",
          "export const approved = 1;",
        ].join("\n"),
      );
      const clean = run(["lint", "--format", "json", path]);
      expect(clean.status, clean.stdout + clean.stderr).toBe(0);
    },
  );
}, 30_000);

it("rejects non-null assertions, unsafe casts, and unreasoned suppressions in production code", () => {
  withSource(
    "type-safety.ts",
    `// @ts-nocheck
export const badNonNull = (value: string | null) => value!;

export const badCast = (value: unknown) => value as { name: string };

// @ts-ignore
export const ignored = 1;

// @ts-expect-error
export const unexplainedExpect = 1;

// oxlint-disable-next-line typescript/no-non-null-assertion
export const suppressed = (value: string | null) => value!;

/* oxlint-disable */
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const codes = lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code);

      expect(result.status).toBe(1);
      expect(codes).toEqual(
        expect.arrayContaining([
          "typescript(no-non-null-assertion)",
          "typescript(no-unsafe-type-assertion)",
          "typescript(ban-ts-comment)",
          "unicorn(no-abusive-eslint-disable)",
          "merit(require-suppression-reason)",
        ]),
      );

      writeFileSync(
        path,
        `export const literal = ["a", "b"] as const;

export const widened = "ok" as string;

// @ts-expect-error -- probe verifies inline explanation is accepted
export const explainedExpect: number = "still-checked-by-tsc";

// oxlint-disable-next-line typescript/no-non-null-assertion -- intentional probe
export const explainedDisable = (value: string | null) => value!;
`,
      );
      const clean = run(["lint", "--format", "json", path]);
      expect(clean.status, clean.stdout + clean.stderr).toBe(0);
    },
  );
}, 30_000);

it("allows ! and as in test files while still requiring suppression reasons", () => {
  withSource(
    "type-safety.test.ts",
    `export const asserted = (value: string | null) => value!;

export const cast = (value: unknown) => value as { name: string };
`,
    (path) => {
      const allowed = run(["lint", "--format", "json", path]);
      expect(allowed.status, allowed.stdout + allowed.stderr).toBe(0);

      writeFileSync(
        path,
        `// @ts-ignore
export const ignored = 1;

// oxlint-disable-next-line typescript/no-non-null-assertion
export const suppressed = (value: string | null) => value!;
`,
      );
      const rejected = run(["lint", "--format", "json", path]);
      const codes = lintResult
        .parse(JSON.parse(rejected.stdout))
        .diagnostics.map(({ code }) => code);

      expect(rejected.status).toBe(1);
      expect(codes).toEqual(
        expect.arrayContaining(["typescript(ban-ts-comment)", "merit(require-suppression-reason)"]),
      );
    },
  );
}, 30_000);

const workspaceListing = execFileSync("pnpm", ["list", "-r", "--depth=-1", "--json"], {
  cwd: REPO_ROOT,
  encoding: "utf8",
});
const workspacePackages = z
  .array(z.object({ name: z.string(), path: z.string() }))
  .parse(JSON.parse(workspaceListing))
  .map(({ name, path }) => ({ name, dir: relative(REPO_ROOT, path) }))
  .filter(({ dir }) => dir !== "");

const measuredFoundations = new Set([
  "foundation/crypto",
  "foundation/dates",
  "foundation/http",
  "foundation/identity",
  "foundation/money",
  "foundation/public-id",
  "foundation/storage",
  "foundation/telemetry",
  "foundation/workflows",
]);

// Keep the expected measurement independent of the coverage config under test.
const coverageProbeAreas = (dir: string) => {
  if (measuredFoundations.has(dir)) {
    return ["src"];
  }
  if (dir === "capabilities/access" || dir === "capabilities/audit/business") {
    return ["src/domain"];
  }
  if (dir === "capabilities/grantmaking/business") {
    return ["src/domain", "src/api", "src/examples"];
  }
  if (/^capabilities\/[^/]+\/business$/.test(dir)) {
    return ["src/domain", "src/api"];
  }
  return [];
};

const packageConfig = async (dir: string) => {
  const file = join(REPO_ROOT, dir, "vite.config.ts");
  if (!existsSync(file)) {
    return undefined;
  }
  const loaded = await loadConfigFromFile({ command: "serve", mode: "test" }, file);
  return loaded?.config;
};

const packagesWithProbeAreas = workspacePackages.map(({ name, dir }) => ({
  name,
  dir,
  sourceAreas: coverageProbeAreas(dir),
}));

it.each(packagesWithProbeAreas.filter(({ sourceAreas }) => sourceAreas.length === 0))(
  "$name has no coverage configuration outside the probed packages",
  async ({ dir }) => {
    expect((await packageConfig(dir))?.test?.coverage).toBeUndefined();
  },
);

it.each(packagesWithProbeAreas.filter(({ sourceAreas }) => sourceAreas.length > 0))(
  "$name rejects unimported executable source in every measured area",
  async ({ name, dir: packageDirectory, sourceAreas }) => {
    const config = await packageConfig(packageDirectory);
    // Batched probes must not mask a lowered threshold with more uncovered code.
    expect(config?.test?.coverage?.thresholds).toEqual({
      lines: 100,
      branches: 100,
      functions: 100,
      statements: 100,
    });

    const directories: string[] = [];
    const reports = mkdtempSync(join(tmpdir(), "merit-coverage-probe-"));

    try {
      const sources = sourceAreas.map((sourceArea) => {
        const directory = mkdtempSync(
          join(REPO_ROOT, packageDirectory, sourceArea, "coverage-probe-"),
        );
        directories.push(directory);
        const source = join(directory, "unimported.ts");
        writeFileSync(
          source,
          "export const sign = (value: number) => { if (value < 0) { return -1; } return 1; };\n",
        );
        return source;
      });

      const result = run([
        "run",
        "--no-cache",
        `${name}#test`,
        `--coverage.reportsDirectory=${reports}`,
      ]);
      const output = result.stdout + result.stderr;

      expect(result.status, output).not.toBe(0);
      expect(output).toMatch(/Coverage for .+ does not meet .+ threshold/);

      const metric = z.object({ total: z.number().positive(), covered: z.literal(0) });
      const uncovered = z.object({
        lines: metric,
        branches: metric,
        functions: metric,
        statements: metric,
      });
      const report: unknown = JSON.parse(
        readFileSync(join(reports, "coverage-summary.json"), "utf8"),
      );

      if (name === "@merit/applications") {
        for (const file of ["history-encoding.ts", "history-format.ts"]) {
          expect(report).toHaveProperty([
            join(REPO_ROOT, packageDirectory, "src/server/persistence", file),
          ]);
        }
      }
      for (const source of sources) {
        expect(
          z.object({ [source]: uncovered }).safeParse(report).success,
          `${source}\n${output}`,
        ).toBe(true);
      }
    } finally {
      for (const directory of directories) {
        rmSync(directory, { recursive: true, force: true });
      }
      rmSync(reports, { recursive: true, force: true });
    }
  },
  30_000,
);

it("reports cross-package execution and untested server code alongside the core floors", () => {
  const reports = mkdtempSync(join(tmpdir(), "merit-wide-coverage-"));
  const source = "export const sign = (value: number) => value < 0 ? -1 : 1;\n";

  const check = () =>
    run([
      "run",
      "--no-cache",
      "@merit/applications#test",
      "--coverage.allowExternal",
      "--coverage.reporter=json-summary",
      `--coverage.reportsDirectory=${reports}`,
    ]);

  vi.stubEnv("MERIT_COVERAGE", "1");
  try {
    withSource(
      "unimported.ts",
      source,
      (file) => {
        const result = check();
        expect(result.status, result.stdout + result.stderr).toBe(0);
        const report: unknown = JSON.parse(
          readFileSync(join(reports, "coverage-summary.json"), "utf8"),
        );
        expect(report).toHaveProperty([file, "functions", "covered"], 0);
        const money = join(REPO_ROOT, "foundation/money/src/index.ts");
        const measured = z
          .record(z.string(), z.object({ functions: z.object({ covered: z.number() }) }))
          .parse(report);
        expect(measured[money]?.functions.covered).toBeGreaterThan(0);
      },
      "capabilities/applications/business/src/server",
    );

    withSource(
      "unimported.ts",
      source,
      () => {
        const result = check();
        expect(result.status, result.stdout + result.stderr).not.toBe(0);
        expect(result.stdout + result.stderr).toMatch(/Coverage for .+ does not meet .+ threshold/);
      },
      "capabilities/applications/business/src/domain",
    );
  } finally {
    vi.unstubAllEnvs();
    rmSync(reports, { recursive: true, force: true });
  }
}, 65_000);

it("adds CSS rule and media spacing and catches invalid CSS without rejecting CSS Modules", async () => {
  const configFile = join(REPO_ROOT, "stylelint.config.mjs");
  const code =
    ".one { color: var(--foreground); }\n.two { color: var(--muted); }\n@media (width > 600px) {\n  :global(.control) { color: var(--action); }\n}\n";
  const fixed = await stylelint.lint({
    code,
    codeFilename: "probe.module.css",
    configFile,
    fix: true,
  });

  expect(fixed.errored).toBe(false);
  expect(fixed.code).toContain("}\n\n.two");
  expect(fixed.code).toContain("}\n\n@media");

  const formatted = run(["fmt", "--stdin-filepath", "spacing.css"], fixed.code);

  expect(formatted.status).toBe(0);

  const checked = await stylelint.lint({
    code: formatted.stdout,
    codeFilename: "probe.module.css",
    configFile,
  });

  expect(checked.errored).toBe(false);

  const invalid = await stylelint.lint({
    code: ".one { colr: #ggg; }",
    codeFilename: "probe.css",
    configFile,
  });

  expect(invalid.results.flatMap(({ warnings }) => warnings.map(({ rule }) => rule))).toEqual(
    expect.arrayContaining(["property-no-unknown", "color-no-invalid-hex"]),
  );
});

it.each([
  ["", "#fff", "--report-descriptionless-disables"],
  [" -- Probe a stale exception.", "var(--foreground)", "--report-needless-disables"],
])(
  "rejects invalid CSS suppressions (%s, %s)",
  (reason, color, diagnostic) => {
    withSource(
      "probe.module.css",
      `/* stylelint-disable-next-line color-no-hex${reason} */
.probe { color: ${color}; }
`,
      (path) => {
        const result = run(["run", "check:css"]);
        const output = result.stdout + result.stderr;
        expect(result.status, output).toBe(2);
        expect(output).toContain(relative(REPO_ROOT, path));
        expect(output).toContain(diagnostic);
      },
      "interfaces/site/src",
    );
  },
  35_000,
);

it("requires colors from tokens outside the token file", async () => {
  const configFile = join(REPO_ROOT, "stylelint.config.mjs");
  const code =
    ".one { color: #fff; background: rgb(0 0 0); border-color: white; }\n\n.two { outline-color: color-mix(in srgb, var(--foreground) 10%, transparent); }\n\n.three { caret-color: color(srgb 1 0 0); }\n";

  const rules = async (codeFilename: string) =>
    (await stylelint.lint({ code, codeFilename, configFile })).results.flatMap(({ warnings }) =>
      warnings.map(({ rule }) => rule),
    );

  expect((await rules("probe.module.css")).toSorted()).toEqual([
    "color-named",
    "color-no-hex",
    "function-disallowed-list",
    "function-disallowed-list",
  ]);
  expect(await rules(join(REPO_ROOT, "foundation/ui/src/foundations/tokens.css"))).toEqual([]);
});

it("keeps type, color, and surfaces out of feature styles", async () => {
  const configFile = join(REPO_ROOT, "stylelint.config.mjs");
  // Earlier feature styles restyled shared text, links, and buttons this way.
  const code =
    ".meta { display: grid; gap: var(--space-2); color: var(--muted); font-size: var(--text-caption); }\n\n.panel { border-top: 1px solid var(--border); }\n\n.actions > button { justify-self: start; }\n\n.choice[data-variant] { width: 100%; }\n";

  const rules = async (path: string) =>
    (
      await stylelint.lint({ code, codeFilename: join(REPO_ROOT, path), configFile })
    ).results.flatMap(({ warnings }) => warnings.map(({ rule }) => rule));

  expect((await rules("capabilities/reviews/web/src/views/probe.module.css")).toSorted()).toEqual([
    "property-disallowed-list",
    "property-disallowed-list",
    "property-disallowed-list",
    "selector-disallowed-list",
    "selector-disallowed-list",
  ]);
  expect(await rules("interfaces/product/src/features/probe.stories.module.css")).toEqual([]);
  expect(await rules("interfaces/site/src/features/probe.module.css")).toEqual([]);
  expect(await rules("foundation/ui/src/components/probe.module.css")).toEqual([]);
});

it("leaves the space between sections to Sections in feature styles", async () => {
  const configFile = join(REPO_ROOT, "stylelint.config.mjs");
  // Feature screens spaced their own sections apart with the section token this way.
  const flagged = [
    ".detailSection + .detailSection { margin-top: var(--space-section); }",
    ".sections { display: grid; gap: var(--space-section); }",
    ".sections { row-gap: var(--space-section); }",
    ".section { padding-block-start: var(--space-section); }",
  ];
  const allowed = [
    ".history { margin-top: var(--space-6); gap: var(--space-4); }",
    ".preview { min-height: var(--space-section); }",
  ];

  const warnings = async (code: string, path: string) =>
    (
      await stylelint.lint({ code, codeFilename: join(REPO_ROOT, path), configFile })
    ).results.flatMap((result) => result.warnings);

  const feature = "capabilities/rounds/web/src/views/probe.module.css";
  for (const code of flagged) {
    const found = await warnings(code, feature);
    expect(
      found.map(({ rule }) => rule),
      code,
    ).toEqual(["declaration-property-value-disallowed-list"]);
    expect(found[0]?.text, code).toContain(
      'Mark sections with Sections from @merit/ui/sections instead of setting "--space-section"',
    );
  }
  for (const code of allowed) {
    expect(await warnings(code, feature), code).toEqual([]);
  }

  // The negative-margin rule keeps its own message.
  expect((await warnings(".row { margin-inline-start: -4px; }", feature))[0]?.text).toContain(
    "Use a shared alignment option instead of a negative inline margin",
  );
  // Shared UI owns the section spacing.
  expect(
    await warnings(
      ".sections { gap: var(--space-section); }",
      "foundation/ui/src/patterns/probe/probe.module.css",
    ),
  ).toEqual([]);
});

it("keeps the base rules in examples, development tools, and third-party appearance files", async () => {
  const configFile = join(REPO_ROOT, "stylelint.config.mjs");
  const code = ".one { font-weight: 700; color: var(--muted); }\n";

  const rules = async (path: string) =>
    (
      await stylelint.lint({ code, codeFilename: join(REPO_ROOT, path), configFile })
    ).results.flatMap(({ warnings }) => warnings.map(({ rule }) => rule));

  for (const path of [
    "interfaces/product/src/features/probe.stories.module.css",
    "app/src/development/probe.module.css",
    "app/src/auth/probe.clerk.module.css",
  ]) {
    expect(await rules(path)).toEqual(["declaration-property-value-allowed-list"]);
  }
});

it("requires tokens for spacing, corners, motion, layers, and icon sizes in shared UI", async () => {
  const configFile = join(REPO_ROOT, "stylelint.config.mjs");
  const flagged = [
    ".a { padding: 6px; }",
    ".a { margin-inline: 0 -0.5rem; }",
    ".a { gap: calc(var(--space-2) + 3px); }",
    ".a { inset-block-start: 10px; }",
    ".a { border-radius: 6px; }",
    ".a { border-start-start-radius: 0.25rem; }",
    ".a { transition: opacity 160ms; }",
    ".a { animation-duration: 1s; }",
    ".a { z-index: 40; }",
    ".a svg { width: 14px; }",
    ".icon { height: 1rem; }",
    ".a > svg:not(.b) { width: 14px; }",
    ".a :is(svg, .b) { width: 14px; }",
    ".icon { &:hover { width: 14px; } }",
    ".a { & svg { height: 1rem; } }",
    ".icon { @media (pointer: coarse) { width: 14px; } }",
    "svg { min-width: 14px; max-inline-size: 1rem; }",
    ".icon { --icon-size-small: 14px; width: var(--icon-size-small); }",
    ".a { --icon-size: 1rem; }",
    ".a { --gap: 6px; gap: var(--gap); }",
    ".a { --local-radius: 7px; }",
    ".a { --d: 200ms; }",
    ".a { --enter-duration: 200ms; }",
  ];
  const allowed = [
    ".a { padding: 0 var(--space-2); margin: auto; gap: calc(var(--space-2) * 2); }",
    ".a { padding: 2%; inset-inline: clamp(var(--space-2), 5vw, var(--space-4)); }",
    ".a { border-bottom: 1px solid var(--border); inset-block-end: -1px; }",
    ".a { border-radius: var(--badge-radius) 0 50% 999px; }",
    ".a { border-radius: calc(var(--control-radius) - 2px); }",
    ".a { transition: opacity var(--motion-fast); animation-duration: var(--motion-spin); }",
    ".a { z-index: var(--z-modal); }",
    ".a { z-index: 2; }",
    ".a svg { width: var(--icon-size); height: var(--icon-size-small); }",
    ".box { width: 14px; }",
    ".button:has(svg) { width: 100%; }",
    ".icon + .label { width: 10rem; }",
    ".icon { & + .label { width: 10rem; } }",
    ".icon { &:hover { width: var(--icon-size); } }",
    "svg { min-width: var(--icon-size-small); max-block-size: var(--icon-size); }",
    ".a { --icon-size: var(--icon-size-small); }",
    ".box { min-width: 10rem; }",
    '.a[title="svg icon"] { width: 14px; }',
    ".a { --page-gutter: var(--space-gutter); --card-radius: var(--control-radius); }",
    ".a { --enter-duration: var(--motion-fast); --pane-inset: var(--space-4); }",
  ];

  const rules = async (code: string, path: string) =>
    (
      await stylelint.lint({ code, codeFilename: join(REPO_ROOT, path), configFile })
    ).results.flatMap(({ warnings }) =>
      warnings.map(({ rule }) => rule).filter((rule) => rule !== "no-duplicate-selectors"),
    );

  const component = "foundation/ui/src/components/probe/probe.module.css";

  for (const code of flagged) {
    expect(await rules(code, component), code).not.toEqual([]);
  }
  for (const code of allowed) {
    expect(await rules(code, component), code).toEqual([]);
  }
  expect(
    await rules(
      flagged.join("\n\n"),
      "foundation/ui/src/components/probe/probe.stories.module.css",
    ),
  ).toEqual([]);
  expect(await rules(flagged.join("\n\n"), "foundation/ui/src/foundations/tokens.css")).toEqual([]);
});

it.each(workspacePackages.filter(({ dir }) => /^capabilities\/[^/]+\/web$/.test(dir)))(
  "$name keeps both test projects and package-local UI setup with the shared preset",
  async ({ dir }) => {
    const config = await packageConfig(dir);
    const { workspaceUiSetup } = await import("../testing/web-config");
    expect(config).toMatchObject({
      run: {
        tasks: {
          test: "vp test",
          typecheck: typecheckTask,
        },
      },
      test: {
        allowOnly: false,
        projects: [
          { test: { name: "unit", include: ["tests/**/*.test.ts", "src/**/*.test.ts"] } },
          {
            test: {
              name: "ui",
              include: ["{src,tests}/**/*.test.tsx"],
              environment: "jsdom",
              environmentOptions: { jsdom: { url: "http://localhost:3000/" } },
              setupFiles: [workspaceUiSetup],
              env: { VITE_CLERK_PUBLISHABLE_KEY: "" },
            },
          },
        ],
      },
    });
  },
);

it("requires distinct overlay keyframe names across shorthand and longhand declarations", async () => {
  const code = `
@media (prefers-reduced-motion: no-preference) {
  .dialog {
    &[data-entering]:not([data-exiting]) {
      animation: fade-in var(--motion-medium, var(--motion-fast)) ease-out, highlight var(--motion-fast);
    }

    &[data-exiting] {
      animation-name: fade-in, none;
    }
  }
}

.unrelated:has([data-entering]) {
  animation-name: fade-out;
}
`;

  const lintCss = async (source: string) =>
    (
      await stylelint.lint({
        code: source,
        codeFilename: "overlay.module.css",
        configFile: join(REPO_ROOT, "stylelint.config.mjs"),
      })
    ).results.flatMap(({ warnings }) => warnings.map(({ rule }) => rule));

  expect(await lintCss(code)).toEqual(["merit/overlay-animation-names"]);
  expect(
    await lintCss(code.replace("animation-name: fade-in", "animation-name: fade-out")),
  ).toEqual([]);
});

it.each(["ts", "tsx"])("requires the shared fake-timer wait in .test.%s", (extension) => {
  withSource(
    `timer-poll.test.${extension}`,
    `import { beforeEach, describe, expect, it, vi as clock } from "vite-plus/test";
import { screen as page, waitFor as poll } from "@testing-library/react";
import { waitForElementToBeRemoved } from "@testing-library/dom";
import { waitForWithTimers } from "@merit/test-support/ui/timers";

describe("fake clocks in setup", () => {
  beforeEach(() => {
    clock.useFakeTimers();
  });

  it("uses the shared wait", async () => {
    await waitForWithTimers(() => expect(clock.isFakeTimers()).toBe(true));
  });

  it("rejects Vitest polling with fake timers", async () => {
    await clock.waitFor(() => expect(clock.isFakeTimers()).toBe(true));
  });

  it("allows Vitest polling after restoring real timers", async () => {
    clock.useRealTimers();
    await clock.waitFor(() => expect(clock.isFakeTimers()).toBe(false));
  });

  it("rejects Testing Library polling with fake timers", async () => {
    await poll(() => expect(page.getByText("Saved")).toBeVisible());
    await waitForElementToBeRemoved(() => page.queryByText("Saving"));
    await page.findByText("Saved");
    await page["findAllByText"]("Saved");
  });

  it("allows Testing Library polling after restoring real timers", async () => {
    clock.useRealTimers();
    await poll(() => expect(page.getByText("Saved")).toBeVisible());
    await page.findByText("Saved");
  });
});

describe("auto-advancing clocks in setup", () => {
  beforeEach(() => clock.useFakeTimers({ shouldAdvanceTime: true }));

  it("allows Testing Library polling", async () => {
    await poll(() => expect(page.getByText("Saved")).toBeVisible());
    await waitForElementToBeRemoved(() => page.queryByText("Saving"));
    await page.findByText("Saved");
  });

  it("still rejects Vitest polling", async () => {
    await clock.waitFor(() => expect(clock.isFakeTimers()).toBe(true));
  });

  it("rejects Testing Library polling after installing manual timers", async () => {
    clock.useRealTimers();
    clock.useFakeTimers({ shouldAdvanceTime: false });
    expect(await page.findByText("Saved")).toBeVisible();
  });
});

it("rejects fake-timer polling in an ad-hoc helper", async () => {
  await clock.waitFor(async () => {
    await clock.advanceTimersToNextTimerAsync();
    expect(clock.getTimerCount()).toBe(0);
  });
});

it("allows a real-timer wait before switching to fake timers", async () => {
  await clock.waitFor(() => expect(clock.isFakeTimers()).toBe(false));
  clock.useFakeTimers();
});
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const codes = lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code);
      expect(codes).toEqual(Array(8).fill("merit(prefer-shared-fake-timer-wait)"));
    },
  );
});

it.each([
  ["beforeEach(clock.useFakeTimers);", "beforeEach", 1],
  ["beforeAll(clock.useFakeTimers);", "beforeAll", 1],
  [
    "beforeAll(() => clock.useFakeTimers()); beforeEach(clock.useRealTimers);",
    "beforeAll, beforeEach",
    0,
  ],
  ["beforeAll(() => clock.useFakeTimers()); beforeAll(clock.useRealTimers);", "beforeAll", 0],
])("checks Testing Library polling after %s", (hooks, hookImports, expected) => {
  withSource(
    "timer-hook.test.tsx",
    `import { ${hookImports}, expect, it, vi as clock } from "vite-plus/test";
import { screen, waitFor } from "@testing-library/react";

${hooks}

it("waits for the saved item", async () => {
  await waitFor(() => expect(screen.getByText("Saved")).toBeVisible());
});
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      const codes = lintResult.parse(JSON.parse(result.stdout)).diagnostics.map(({ code }) => code);
      expect(codes).toEqual(Array(expected).fill("merit(prefer-shared-fake-timer-wait)"));
    },
  );
});

it("keeps Vitest polling diagnostics unchanged for a direct timer hook", () => {
  withSource(
    "vitest-timer-hook.test.ts",
    `import { beforeEach, expect, it, vi } from "vite-plus/test";

beforeEach(vi.useFakeTimers);

it("waits with Vitest", async () => {
  await vi.waitFor(() => expect(vi.isFakeTimers()).toBe(true));
});
`,
    (path) => {
      const result = run(["lint", "--format", "json", path]);
      expect(lintResult.parse(JSON.parse(result.stdout)).diagnostics).toEqual([]);
    },
  );
});
