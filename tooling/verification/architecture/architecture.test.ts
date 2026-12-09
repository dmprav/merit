import { realpathSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vite-plus/test";
import { z } from "zod";

import { runProcess } from "../../testing/process";
import architectureConfig from "./config";

const config = fileURLToPath(new URL("./config.ts", import.meta.url));
const vpPackage = fileURLToPath(import.meta.resolve("vite-plus/package.json"));
const vp = join(dirname(vpPackage), "bin/vp");
const oxlint = join(dirname(createRequire(vpPackage).resolve("oxlint/package.json")), "bin/oxlint");
const resultSchema = z.object({
  diagnostics: z.array(
    z.object({
      code: z.string(),
      filename: z.string(),
      message: z.string(),
      help: z.string().nullish(),
    }),
  ),
});
const source = "capabilities/grantmaking/web/src/views/probe.ts";
const crossCapabilityMessage =
  "Capability server imports require an approved consumer and public entry";
const schemaImportMessage = "Business persistence schemas can only be imported from persistence";
const appDemoEntryMessage =
  "Application server code accesses capability demo entries through app demo modules";
const contactPackage = {
  name: "@merit/contacts",
  type: "module",
  exports: { "./domain": "./src/domain/index.ts", "./server": "./src/server/index.ts" },
};
const baseFiles = {
  "capabilities/organizations/business/package.json": JSON.stringify({
    name: "@merit/organizations",
    type: "module",
    exports: { "./server": "./src/server/index.ts" },
  }),
  "capabilities/organizations/business/src/server/index.ts":
    "export const server = 1; export type Server = number;",
  "capabilities/contacts/business/package.json": JSON.stringify(contactPackage),
  "capabilities/contacts/business/src/domain/index.ts":
    'export { value } from "./model"; export type { Value } from "./model";',
  "capabilities/contacts/business/src/domain/model.ts":
    "export const value = 1; export type Value = number;",
  "capabilities/contacts/business/src/server/index.ts":
    "export const server = 1; export type Server = number;",
};

const grantmakingRoot = "capabilities/grantmaking/business";
const grantmakingFiles = {
  [`${grantmakingRoot}/package.json`]: JSON.stringify({
    name: "@merit/grantmaking",
    type: "module",
    exports: {
      "./domain": "./src/domain/value.ts",
      "./api": "./src/api/index.ts",
      "./server": "./src/server/index.ts",
      "./server/integrations": "./src/server/integrations.ts",
      "./server/demo": "./src/server/demo.ts",
      "./examples": "./src/examples/value.ts",
      "./testing/fixtures": "./tests/fixtures.ts",
    },
  }),
  [`${grantmakingRoot}/tests/fixtures.ts`]: "export const value = 1;",
  ...Object.fromEntries(
    [
      "domain/value.ts",
      "api/commands.ts",
      "api/commands/value.ts",
      "api/queries.ts",
      "api/queries/value.ts",
      "api/values.ts",
      "api/index.ts",
      "api/service.ts",
      "server/commands/value.ts",
      "server/queries/value.ts",
      "server/persistence/commands/value.ts",
      "server/persistence/queries/value.ts",
      "server/persistence/schema.ts",
      "server/persistence/encoding.ts",
      "server/persistence/locks.ts",
      "server/persistence/projections.ts",
      "server/index.ts",
      "server/service.ts",
      "server/integrations.ts",
      "server/demo.ts",
      "examples/value.ts",
    ].map((path) => [
      `${grantmakingRoot}/src/${path}`,
      "export const value = 1; export type Value = number;",
    ]),
  ),
};

const contactsRoot = "capabilities/contacts/business";
const contactsFiles = Object.fromEntries(
  Object.entries(grantmakingFiles).map(([path, contents]) => [
    path.replace(grantmakingRoot, contactsRoot),
    contents.replaceAll("@merit/grantmaking", "@merit/contacts"),
  ]),
);
const organizationsRoot = "capabilities/organizations/business";
const organizationsFiles = Object.fromEntries(
  Object.entries(grantmakingFiles).map(([path, contents]) => [
    path.replace(grantmakingRoot, organizationsRoot),
    contents.replaceAll("@merit/grantmaking", "@merit/organizations"),
  ]),
);
const newRoot = "capabilities/new-capability/business";
const newFiles = Object.fromEntries(
  Object.entries(grantmakingFiles).map(([path, contents]) => [
    path.replace(grantmakingRoot, newRoot),
    contents.replaceAll("@merit/grantmaking", "@merit/new-capability"),
  ]),
);
const roleFixtures = [
  { name: "New capability", root: newRoot, files: newFiles },
  { name: "Organizations", root: organizationsRoot, files: organizationsFiles },
];
const collaborationFiles = {
  ...grantmakingFiles,
  ...contactsFiles,
  ...organizationsFiles,
  [`${contactsRoot}/package.json`]: JSON.stringify({
    name: "@merit/contacts",
    type: "module",
    exports: {
      "./domain": "./src/domain/value.ts",
      "./api": "./src/api/index.ts",
      "./server": "./src/server/index.ts",
      "./server/demo": "./src/server/demo.ts",
      "./server/grant-work": "./src/server/grant-work.ts",
      "./schema": "./src/server/persistence/schema.ts",
      "./scope": "./src/server/persistence/scope.ts",
    },
  }),
  [`${organizationsRoot}/package.json`]: JSON.stringify({
    name: "@merit/organizations",
    type: "module",
    exports: {
      "./api": "./src/api/index.ts",
      "./server": "./src/server/index.ts",
      "./server/demo": "./src/server/demo.ts",
      "./schema": "./src/server/persistence/membership-schema.ts",
      "./server/ai-consent": "./src/server/ai-consent.ts",
      "./server/provider-attempts": "./src/server/persistence/commands/provider-attempts.ts",
      "./provider-admission": "./src/server/persistence/provider-admission.ts",
      "./scope": "./src/server/persistence/scope.ts",
      "./locks": "./src/server/persistence/commands/locks.ts",
    },
  }),
  "capabilities/access/package.json": JSON.stringify({
    name: "@merit/access",
    type: "module",
    exports: { ".": "./src/domain/index.ts", "./scope": "./src/persistence/scope.ts" },
  }),
  ...Object.fromEntries(
    [
      `${contactsRoot}/src/server/persistence/scope.ts`,
      `${contactsRoot}/src/server/grant-work.ts`,
      `${organizationsRoot}/src/server/persistence/membership-schema.ts`,
      `${organizationsRoot}/src/server/persistence/scope.ts`,
      `${organizationsRoot}/src/server/persistence/commands/locks.ts`,
      `${organizationsRoot}/src/server/ai-consent.ts`,
      `${organizationsRoot}/src/server/persistence/commands/assistant.ts`,
      `${organizationsRoot}/src/server/persistence/commands/provider-attempts.ts`,
      `${organizationsRoot}/src/server/persistence/provider-admission.ts`,
      "capabilities/access/src/domain/index.ts",
      "capabilities/access/src/persistence/scope.ts",
    ].map((path) => [path, "export const value = 1; export type Value = number;"]),
  ),
};

// runProcess kills the linter after linterTimeout. Vitest's 5 s default is too short on 2-vCPU
// agents, where concurrent oxlint runs compete for CPU, so each test gets that budget per check()
// plus a margin for check()'s fixture setup, which runs before the kill timer starts. A hung
// linter then fails with runProcess's "timed out" error and output, not a Vitest timeout.
const linterTimeout = 15_000;
const checkSetupMargin = 5_000;

const checkTimeout = (checks = 1) => checks * (linterTimeout + checkSetupMargin);

const check = async (files: Record<string, string>, message?: string, viaVp = false) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "merit-boundaries-"));
  const contents: Record<string, string> = {
    ".gitignore": "node_modules/\n",
    "package.json": JSON.stringify({ private: true, type: "module" }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { moduleResolution: "bundler", module: "esnext", target: "es2023" },
    }),
    ...baseFiles,
    ...files,
  };

  try {
    for (const [path, text] of Object.entries(contents)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    mkdirSync(join(root, "node_modules/@merit"), { recursive: true });
    for (const dependency of ["zod", "drizzle-orm"]) {
      symlinkSync(
        dirname(fileURLToPath(import.meta.resolve(dependency))),
        join(root, "node_modules", dependency),
        "dir",
      );
    }
    for (const [dependency, owner] of [
      ["@tanstack/ai-mcp", "interfaces/mcp"],
      ["@tanstack/react-query", "interfaces/admin"],
      ["@tanstack/react-router", "interfaces/product"],
      ["@tanstack/react-start", "app"],
      ["pg", "foundation/db"],
      ["react-aria-components", "foundation/ui"],
      ["posthog-js", "foundation/analytics"],
      ["@temporalio/workflow", "app"],
      ["@temporalio/client", "foundation/workflows"],
    ]) {
      const dependencyDirectory = fileURLToPath(
        new URL(`../../../${owner}/node_modules/${dependency}`, import.meta.url),
      );
      const target = join(root, "node_modules", dependency!);
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(dependencyDirectory, target, "dir");
    }
    // The MCP adapter now owns the installation of its underlying AI library.
    const mcpPackage = fileURLToPath(
      new URL("../../../interfaces/mcp/node_modules/@tanstack/ai-mcp", import.meta.url),
    );
    symlinkSync(
      join(dirname(realpathSync(mcpPackage)), "ai"),
      join(root, "node_modules/@tanstack/ai"),
      "dir",
    );
    for (const [path, text] of Object.entries(contents)) {
      if (path.endsWith("/package.json")) {
        const { name } = z.object({ name: z.string() }).parse(JSON.parse(text));
        symlinkSync(join(root, dirname(path)), join(root, "node_modules", name), "dir");
      }
    }

    let args: string[];
    if (viaVp) {
      args = [vp, "lint", "--config", config, "--format", "json", "."];
    } else {
      const oxlintConfig = join(root, ".oxlintrc.merit.json");
      const baseLint = architectureConfig.lint;
      if (!baseLint) {
        throw new Error("Expected architectureConfig.lint to be defined.");
      }
      writeFileSync(
        oxlintConfig,
        JSON.stringify({
          ...baseLint,
          ignorePatterns: [...(baseLint.ignorePatterns ?? []), ".oxlintrc.merit.json"],
          settings: { ...baseLint.settings, "boundaries/root-path": root },
        }),
      );
      args = [oxlint, "--config", oxlintConfig, "--format", "json", "."];
    }

    const result = await runProcess(process.execPath, args, {
      cwd: root,
      timeoutMs: linterTimeout,
    });
    const report = resultSchema.parse(JSON.parse(result.stdout));
    expect(result.status, result.stderr + result.stdout).toBe(message ? 1 : 0);
    if (message) {
      expect(
        report.diagnostics
          .map((diagnostic) => `${diagnostic.message} ${diagnostic.help ?? ""}`)
          .join("\n"),
      ).toContain(message);
    } else {
      expect(report.diagnostics).toEqual([]);
    }
    return report;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

describe.concurrent("architecture rules", { timeout: checkTimeout() }, () => {
  describe.each(["server", "shell"])("app/src/%s environment boundary", (area) => {
    test.each([
      ["process.env", "export const value = process.env.PATH;", "eslint(no-restricted-properties)"],
      ["node:process", 'export { env } from "node:process";', "eslint(no-restricted-imports)"],
    ])("rejects %s", async (_name, code, rule) => {
      const report = await check(
        { [`app/src/${area}/probe.ts`]: code },
        "Read server environment in host wiring and pass configuration explicitly.",
      );
      expect(report.diagnostics.map(({ code }) => code)).toContain(rule);
    });
  });

  test("allows environment reads in app composition roots and test setup", async () => {
    await check({
      "app/src/server.ts": 'export { env } from "node:process";',
      "app/src/worker/main.ts": "export const value = process.env.PATH;",
      "app/src/server/probe.test.ts": "export const value = process.env.PATH;",
    });
  });

  test("applies the auth library ban to the session adapter", async () => {
    const libraries = ["drizzle-orm", "pg", "react", "@tanstack/react-router", "i18next"];
    const message = "This library belongs outside this source area.";
    const report = await check(
      {
        "foundation/auth/src/session.ts": libraries
          .map((library) => `import "${library}";`)
          .join("\n"),
      },
      message,
    );
    const rejected = report.diagnostics
      .filter(
        ({ code, help }) => code === "eslint(no-restricted-imports)" && help?.includes(message),
      )
      .map((diagnostic) => diagnostic.message);
    for (const library of libraries) {
      expect(rejected).toContainEqual(expect.stringContaining(`'${library}'`));
    }
  });

  describe("feature view date formatting", () => {
    test.each([
      [source, 'new Date("2027-01-18T14:30:00Z").toLocaleString("en-GB", { timeZone: "UTC" })'],
      [
        "interfaces/product/src/features/probe/views/detail.ts",
        '(recordedAt: Date | number) => recordedAt["toLocaleString"]()',
      ],
      ["interfaces/site/src/features/probe/views/detail.ts", "new Date().toLocaleDateString()"],
      ["interfaces/admin/src/features/probe/views/detail.ts", "new Date().toLocaleTimeString()"],
    ])("rejects manual date formatting in %s", async (path, expression) => {
      const report = await check(
        { [path]: `export const value = ${expression};` },
        "Use Timestamp, CalendarDate, or useFormat for date and time formatting in views.",
      );
      expect(report.diagnostics.map(({ code }) => code)).toContain(
        "merit-architecture(feature-view-date-formatting)",
      );
    });

    test.each([
      ["parenthesized key", 'export const value = new Date()[("toLocaleString")]();'],
      [
        "constant key",
        'const method = "toLocaleString"; export const value = new Date()[method]();',
      ],
    ])("rejects manual date formatting through a %s", async (_name, code) => {
      const report = await check(
        { [source]: code },
        "Use Timestamp, CalendarDate, or useFormat for date and time formatting in views.",
      );
      expect(report.diagnostics.map(({ code }) => code)).toContain(
        "merit-architecture(feature-view-date-formatting)",
      );
    });

    test("rejects formatting UTC date slices of instants as calendar dates", async () => {
      const report = await check(
        {
          "interfaces/product/src/features/demo/views/probe.ts": `
            export const expiry = formatCalendarDate(workspace.demoExpiresAt.slice(0, 10), formatLocale);
          `,
          "capabilities/reviews/web/src/views/ai-review/probe.ts": `
            export const selectedRun = calendarDate(selected.recordedAt.slice(0, 10));
            export const reviewRun = calendarDate(review.recordedAt.slice(0, 10));
            export const latestRun = calendarDate(latest.recordedAt.slice(0, 10));
            export const recorded = format.calendarDate(recordedAt.slice(0, 10));
          `,
        },
        "Use useFormat().timestamp or Timestamp to format an instant in the viewer's time zone.",
      );
      expect(
        report.diagnostics.filter(
          ({ code }) => code === "merit-architecture(feature-view-date-formatting)",
        ),
      ).toHaveLength(5);

      await check({
        [source]: `
          export const committee = calendarDate(guide.meetingDate);
          export const day = formatCalendarDate(guide.meetingDate.slice(0, 10), formatLocale);
          export const time = timestamp(recordedAt);
          export const suffix = calendarDate(recordedAt.slice(1, 11));
        `,
        "interfaces/emails/src/features/probe/views/detail.ts":
          "export const value = formatCalendarDate(workspace.demoExpiresAt.slice(0, 10), formatLocale);",
      });
    });

    test("allows locale formatting for numbers and arrays and leaves dynamic keys alone", async () => {
      await check({
        [source]: `
          const method = "toLocaleString";
          export const amount = (42).toLocaleString();
          export const values = [1, 2].toLocaleString();
          export const computedAmount = (42)[("toLocaleString")]();
          export const computedValues = [1, 2][method]();
          export const dynamic = (key: "toLocaleString" | "toISOString") => new Date()[key]();
        `,
      });
    });

    test("allows manual formatting outside feature views and in test fixtures", async () => {
      const code = "export const value = new Date().toLocaleDateString();";
      await check({
        "capabilities/grantmaking/web/src/views/probe.test.ts": code,
        "interfaces/product/src/features/probe/data/format.ts": code,
        "interfaces/emails/src/features/probe/format.ts": code,
      });
    });
  });

  describe("shared crypto boundary", () => {
    test.each([
      ['export { createHash as makeHash } from "node:crypto";', "eslint(no-restricted-imports)"],
      ['export { hash } from "crypto";', "eslint(no-restricted-imports)"],
      [
        'export const value = crypto.subtle.digest("SHA-256", new Uint8Array());',
        "merit-architecture(subtle-digest)",
      ],
      [
        'export const value = globalThis.crypto["subtle"]["digest"]("SHA-256", new Uint8Array());',
        "merit-architecture(subtle-digest)",
      ],
    ])("rejects direct hashing in %s", async (code, rule) => {
      const report = await check(
        { "tooling/probe.ts": code },
        "Use sha256Hex from @merit/crypto or sha256HexSync from @merit/crypto/node.",
      );
      expect(report.diagnostics.map(({ code }) => code)).toContain(rule);
    });

    const cryptoFiles = {
      "foundation/crypto/package.json": JSON.stringify({
        name: "@merit/crypto",
        type: "module",
        exports: { ".": "./src/index.ts", "./node": "./src/node.server.ts" },
      }),
      "foundation/crypto/src/index.ts":
        'export const value = crypto.subtle.digest("SHA-256", new Uint8Array());',
      "foundation/crypto/src/node.server.ts": 'export { createHash } from "node:crypto";',
    };

    test("allows hashing in its owning package and public imports across the right runtimes", async () => {
      await check({
        ...cryptoFiles,
        [source]: 'export { value } from "@merit/crypto";',
        "app/src/server/probe.server.ts": 'export { createHash } from "@merit/crypto/node";',
      });
    });

    test.each([
      [source, "Browser code cannot import server implementation"],
      [
        "capabilities/contacts/business/src/domain/probe.ts",
        "Business rules and contracts cannot depend on UI or infrastructure",
      ],
    ])("keeps the synchronous entry out of %s", async (path, message) => {
      await check(
        { ...cryptoFiles, [path]: 'export { createHash } from "@merit/crypto/node";' },
        message,
      );
    });
  });

  describe("keyboard composition boundary", () => {
    test.each([
      ["app/src/shell/probe.ts", "event.isComposing"],
      [source, "event.nativeEvent.isComposing"],
      ["foundation/forms/src/form/probe.ts", "event?.isComposing"],
      ["interfaces/site/src/routes/probe.ts", 'event["isComposing"]'],
    ])("rejects %s using %s", async (path, read) => {
      const report = await check(
        { [path]: `export const check = (event: KeyboardEvent) => ${read};` },
        "Use isComposing from @merit/ui/is-composing to handle Safari IME keys.",
      );
      expect(report.diagnostics.map(({ code }) => code)).toContain(
        "merit-architecture(keyboard-composition)",
      );
    });

    test.each([
      "isComposing",
      "isComposing: active",
      '"isComposing": active',
      '["isComposing"]: active',
      "[`isComposing`]: active",
    ])("rejects destructuring %s from a keyboard event", async (property) => {
      const report = await check(
        {
          [source]: `export const check = (event: KeyboardEvent) => { const { ${property} } = event; };`,
        },
        "Use isComposing from @merit/ui/is-composing to handle Safari IME keys.",
        true,
      );
      expect(report.diagnostics.map(({ code }) => code)).toContain(
        "merit-architecture(keyboard-composition)",
      );
    });

    test("allows raw composition properties in the shared helper and test doubles", async () => {
      await check({
        "foundation/ui/src/foundations/is-composing.ts":
          "export const check = ({ isComposing }: KeyboardEvent) => isComposing;",
        "foundation/forms/src/form/probe.test.ts":
          "export const check = (event: KeyboardEvent) => event.isComposing;",
      });
    });

    test("allows creating objects and binding other properties", async () => {
      await check({
        [source]: [
          'const isComposing = "key";',
          "export const event = { isComposing: true };",
          "export const check = ({ [isComposing]: key }: KeyboardEvent) => key;",
        ].join("\n"),
      });
    });
  });

  describe("viewport media query boundary", () => {
    test.each([
      ["foundation/ui/src/patterns/probe.ts", "window.matchMedia"],
      ["app/src/shell/probe.ts", "globalThis.matchMedia"],
      ["interfaces/site/src/routes/probe.ts", "window['matchMedia']"],
      [source, "matchMedia"],
    ])("rejects %s using %s", async (path, call) => {
      const report = await check(
        { [path]: `export const value = ${call}("(width: 600px)");` },
        "Use the shared media query helpers in foundation/ui/src/foundations/viewport.ts.",
      );
      expect(report.diagnostics.map(({ code }) => code)).toContain("eslint(no-restricted-globals)");
    });

    test("allows viewport helpers and test doubles to access the browser API", async () => {
      await check({
        "foundation/ui/src/foundations/viewport.ts":
          'export const value = window.matchMedia("(width: 600px)");',
        "foundation/ui/src/foundations/viewport.test.ts":
          "export const original = window.matchMedia;",
      });
    });
  });

  test("applies the boundaries configuration through vp lint", async () => {
    await check(
      { [source]: 'export { server } from "@merit/contacts/server";' },
      "Browser code",
      true,
    );
  });

  test("business demo entries cannot import Drizzle", async () => {
    const report = await check(
      {
        ...newFiles,
        [`${newRoot}/src/server/demo.ts`]: [
          'import { eq } from "drizzle-orm"; export { eq };',
          'export type { PgTable } from "drizzle-orm/pg-core";',
          'export const load = () => import("drizzle-orm");',
        ].join("\n"),
      },
      "Drizzle belongs in business persistence",
      true,
    );
    expect(
      report.diagnostics.filter(({ code }) => code === "boundaries(dependencies)"),
    ).toHaveLength(3);
  });

  test.each(["server", "worker"])("keeps database libraries out of app/src/%s", async (area) => {
    const report = await check(
      {
        [`app/src/${area}/nested/probe.server.ts`]: [
          'export { eq } from "drizzle-orm";',
          'export type { PgTable } from "drizzle-orm/pg-core";',
          'export const load = () => import("pg");',
        ].join("\n"),
      },
      "Application server and worker code use owned database interfaces",
    );
    expect(
      report.diagnostics.filter(({ message }) => message.includes("database interfaces")),
    ).toHaveLength(3);
  });

  test("only demo modules and runtime entry points can import app demo implementation", async () => {
    const report = await check(
      {
        "app/src/server/demo/probe.server.ts": "export const value = 1;",
        "app/src/server/demo/peer.server.ts": 'export { value } from "./probe.server";',
        "app/src/server/web-runtime.server.ts": 'export { value } from "./demo/probe.server";',
        "app/src/server/mcp.server.ts": 'export { value } from "./demo/probe.server";',
        "app/src/server/assistant/mcp.server.ts": 'export { value } from "../demo/probe.server";',
        "app/src/worker/probe.ts": 'export { value } from "../server/demo/probe.server";',
      },
      "Demo implementation is private to demo modules and their runtime entry points",
    );
    expect(report.diagnostics).toHaveLength(2);
  });

  test("web and MCP runtimes cannot import capability demo entries directly", async () => {
    const report = await check(
      {
        ...grantmakingFiles,
        "app/src/server/demo/demo.server.ts":
          'export { value } from "@merit/grantmaking/server/demo";',
        "app/src/server/web-runtime.server.ts":
          'export { value } from "@merit/grantmaking/server/demo";',
        "app/src/server/mcp.server.ts": 'export { value } from "@merit/grantmaking/server/demo";',
      },
      appDemoEntryMessage,
    );
    expect(
      report.diagnostics.filter(({ message }) => message.includes(appDemoEntryMessage)),
    ).toHaveLength(2);
  });

  test.each(["assistant/operations", "application-pdfs/upload"])(
    "keeps app %s transport-free",
    async (operation) => {
      const report = await check(
        {
          "app/src/server/assistant/http.server.ts": "export type Value = number;",
          "app/src/server/http/request-host.server.ts": "export const value = 1;",
          [`app/src/server/${operation}.server.ts`]: [
            'export type { Value } from "../assistant/http.server";',
            'export { value } from "../http/request-host.server";',
            'export const load = () => import("@tanstack/react-start/server");',
          ].join("\n"),
        },
        "Transport-free operations cannot depend on HTTP adapters or React Start",
      );
      expect(report.diagnostics).toHaveLength(3);
    },
  );

  test("rejects unclassified business server files even without imports", async () => {
    const report = await check(
      {
        ...newFiles,
        [`${newRoot}/src/server/helper.ts`]: "export const value = 1;",
        [`${newRoot}/src/server/helpers/nested.ts`]: "export const value = 1;",
        [`${newRoot}/src/server/helpers/nested.test.ts`]: "export const value = 1;",
      },
      "Business server files must belong to a registered role",
    );
    expect(report.diagnostics).toHaveLength(2);
  });

  test.each([
    ["demo.ts", "./persistence/schema"],
    ["commands/value.ts", "../persistence/schema"],
    ["helper.ts", "./persistence/schema"],
  ])("business server module %s cannot import its persistence schema", async (path, schema) => {
    await check(
      { ...newFiles, [`${newRoot}/src/server/${path}`]: `export { value } from "${schema}";` },
      schemaImportMessage,
    );
  });

  test.each([
    ["serve.ts", "../dist/server/server.js", undefined],
    ["serve.ts", "../dist/server/serve.js", "Dependencies to unknown elements"],
    ["other.ts", "../dist/server/server.js", "Dependencies to unknown elements"],
  ])("checks the unbuilt server import from %s to %s", async (script, specifier, message) => {
    await check(
      {
        [`app/scripts/${script}`]: `import application from "${specifier}"; export default application;`,
        "app/scripts/server-build.d.ts": 'declare module "*/dist/server/server.js";',
      },
      message,
      true,
    );
  });

  test("public package exports authorize re-exported implementation without a second file list", async () => {
    await check({ [source]: 'export { value } from "@merit/contacts/domain";' });
  });

  test("denies an undeclared web-to-AI dependency even in a test", async () => {
    await check(
      {
        "capabilities/grantmaking/web/src/probe.test.ts": 'export { tool } from "@merit/probe-ai";',
        "capabilities/probe/ai/package.json": JSON.stringify({
          name: "@merit/probe-ai",
          type: "module",
          exports: "./src/index.ts",
        }),
        "capabilities/probe/ai/src/index.ts": "export const tool = 1;",
      },
      "There is no policy allowing dependencies",
    );
  });

  test.each(
    ["capabilities/grantmaking/web/src", "interfaces/admin/src/features/organizations"].flatMap(
      (root) =>
        ["views", "controllers"].flatMap((role) =>
          (root.startsWith("interfaces/")
            ? ["data/source", "organization.functions"]
            : ["data/source"]
          ).map((dependency) => ({ root, role, dependency })),
        ),
    ),
  )("keeps $root/$role independent of $dependency", async ({ root, role, dependency }) => {
    await check(
      {
        [`${root}/${role}/probe.ts`]: `export type { Operation } from "../${dependency}";`,
        [`${root}/${dependency}.ts`]: "export type Operation = () => Promise<void>;",
      },
      "Views and controllers receive operations through contracts",
    );
  });

  test.each([
    ["@tanstack/ai", "toolDefinition", "The MCP interface uses TanStack AI"],
    ["@tanstack/ai-mcp/server", "createMCPServer", undefined],
    ["@tanstack/react-router", "createRouter", "The MCP interface uses TanStack AI"],
  ])("checks MCP framework ownership for %s", async (library, name, message) => {
    await check(
      { "interfaces/mcp/src/probe.ts": `export { ${name} } from "${library}";` },
      message,
    );
  });

  test.each([
    ["capabilities/reviews/ai/src/probe.ts", "@tanstack/ai-mcp/server", "createMCPServer"],
    ["foundation/ai/src/probe.ts", "@tanstack/ai", "toolDefinition"],
  ])("keeps tool transport libraries out of %s", async (path, library, name) => {
    await check(
      {
        [path]: `export { ${name} } from "${library}";`,
      },
      "This library belongs outside this source area",
    );
  });

  test.each([
    ["interfaces/product/src/app/probe.ts", "Browser code cannot import server implementation"],
    [
      "capabilities/reviews/business/src/server/commands/probe.ts",
      "Business capabilities cannot depend on AI tools",
    ],
    ["app/src/server/probe.ts", undefined],
  ])("checks capability AI tool access from %s", async (consumer, message) => {
    await check(
      {
        "capabilities/reviews/ai/package.json": JSON.stringify({
          name: "@merit/reviews-ai",
          type: "module",
          exports: { ".": "./src/tools.ts" },
        }),
        "capabilities/reviews/ai/src/tools.ts": "export const value = 1;",
        [consumer]: 'export { value } from "@merit/reviews-ai";',
      },
      message,
    );
  });

  test("keeps query-cache access out of views", async () => {
    await check(
      {
        [source]: 'export { useQueryClient } from "@tanstack/react-query";',
      },
      "Views present workflow state",
    );
  });

  test.each([
    ["controllers", "views", "Controllers cannot depend on presentation"],
    ["data", "views", "Data adapters cannot depend on views or controllers"],
    ["data", "controllers", "Data adapters cannot depend on views or controllers"],
  ])("rejects %s depending on %s through a local barrel", async (from, to, message) => {
    const root = "interfaces/admin/src/features/organizations";
    await check(
      {
        [`${root}/${from}/probe.ts`]: `export { value } from "../${to}";`,
        [`${root}/${to}/index.ts`]: 'export { value } from "./private";',
        [`${root}/${to}/private.ts`]: "export const value = 1;",
      },
      message,
    );
  });

  test("allows composition to bind data, controllers, and views through browser-safe contracts", async () => {
    const root = "interfaces/admin/src/features/organizations";
    await check({
      [`${root}/contracts.ts`]: "export type Operation = () => Promise<void>;",
      [`${root}/organization.functions.ts`]: "export const operation = async () => {};",
      [`${root}/data/source.ts`]:
        'export { operation } from "../organization.functions"; export type { Operation } from "../contracts";',
      [`${root}/controllers/workflow.ts`]:
        'import type { Operation } from "../contracts"; export const workflow = (operation: Operation) => operation;',
      [`${root}/views/view.ts`]: 'export { workflow } from "../controllers/workflow";',
      [`${root}/screens.ts`]:
        'export { operation } from "./data/source"; export { workflow } from "./views/view";',
    });
  });

  test.each([
    [
      "private package subpath",
      'export { value } from "@merit/contacts/src/domain/model";',
      "unknown",
    ],
    [
      "relative package bypass",
      'export { value } from "../../../../contacts/business/src/domain/model";',
      "public @merit exports",
    ],
    ["unresolved alias", 'export { value } from "#unmapped";', "unknown"],
    ["server value", 'export { server } from "@merit/contacts/server";', "Browser code"],
    ["server type", 'export type { Server } from "@merit/contacts/server";', "Browser code"],
    [
      "dynamic server import",
      'export const load = () => import("@merit/contacts/server");',
      "Browser code",
    ],
  ])("rejects %s", async (_name, code, message) => {
    await check({ [source]: code }, message);
  });

  test.each([
    'import { value } from "../../../../contacts/business/src/domain/model"; export { value };',
    'import type { Value } from "../../../../contacts/business/src/domain/model"; export type Probe = Value;',
    'export const load = () => import("../../../../contacts/business/src/domain/model");',
  ])("rejects cross-package implementation access: %s", async (code) => {
    await check({ [source]: code }, "public @merit exports");
  });

  test("a resolved alias cannot bypass package exports", async () => {
    await check(
      {
        [source]: 'export { value } from "#contacts";',
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: { "#contacts": ["capabilities/contacts/business/src/domain/model.ts"] },
          },
        }),
      },
      "public @merit exports",
    );
  });

  test("domain code cannot import its own persistence, including types", async () => {
    await check(
      {
        "capabilities/contacts/business/src/domain/model.ts":
          'export const value = 1; export type { Value } from "../server/persistence/private";',
        "capabilities/contacts/business/src/server/persistence/private.ts":
          "export type Value = number;",
      },
      "Business domain cannot",
    );
  });

  test.each(["probe.test", "probe.story-fixtures", "probe.fixtures", "testing"])(
    "production code cannot import %s",
    async (fixture) => {
      await check(
        {
          [source]: `export { value } from "./${fixture}";`,
          [`capabilities/grantmaking/web/src/views/${fixture}.ts`]: "export const value = 1;",
        },
        "Production code",
      );
    },
  );

  test.each([
    [source, "Browser code cannot import server implementation"],
    [
      "app/src/request-context.ts",
      "Business rules and contracts cannot depend on UI or infrastructure",
    ],
    [
      "app/src/analytics-config.ts",
      "Business rules and contracts cannot depend on UI or infrastructure",
    ],
    ["app/src/server/tracing.server.ts", undefined],
  ])("checks access to the server analytics entry from %s", async (consumer, message) => {
    await check(
      {
        "foundation/analytics/package.json": JSON.stringify({
          name: "@merit/analytics",
          exports: { "./server": "./src/server.ts" },
        }),
        "foundation/analytics/src/server.ts": 'export { randomUUID } from "node:crypto";',
        [consumer]: 'export { randomUUID } from "@merit/analytics/server";',
      },
      message,
    );
  });

  test("admin controllers cannot import notice presentation", async () => {
    await check(
      {
        "foundation/ui/package.json": JSON.stringify({
          name: "@merit/ui",
          exports: { "./notice": "./src/notice.ts" },
        }),
        "foundation/ui/src/notice.ts": "export const Notice = 1;",
        "interfaces/admin/src/features/organizations/controllers/probe.ts":
          'export { Notice } from "@merit/ui/notice";',
      },
      "Controllers own workflow state",
    );
  });

  test("access domain uses the pure business allowlist", async () => {
    await check(
      {
        "capabilities/access/src/domain/value.ts": 'export { randomUUID } from "node:crypto";',
      },
      "Pure business code may use only approved",
    );
  });

  test("the Access root entry cannot re-export its persistence implementation", async () => {
    await check(
      {
        ...collaborationFiles,
        "capabilities/access/src/domain/index.ts": 'export { value } from "../persistence/scope";',
      },
      "Business domain cannot depend on this source role",
    );
  });

  test("Access domain and persistence cannot import another business capability's pure API", async () => {
    const report = await check(
      {
        ...collaborationFiles,
        "capabilities/access/src/domain/index.ts":
          'export { value } from "@merit/contacts/domain";',
        "capabilities/access/src/persistence/scope.ts":
          'export type { Value } from "@merit/contacts/domain";',
      },
      "Capability server imports require an approved consumer and public entry",
    );
    expect(report.diagnostics).toHaveLength(2);
  });

  test("Access persistence and browser consumers can use the pure Access domain", async () => {
    await check({
      ...collaborationFiles,
      "capabilities/access/src/persistence/scope.ts": 'export { value } from "../domain/index";',
      [source]: 'export { value } from "@merit/access";',
    });
  });

  test("a colocated test can import private production code", async () => {
    await check({
      [source]: "export const value = 1;",
      "capabilities/grantmaking/web/src/views/probe.test.ts": 'export { value } from "./probe";',
    });
  });

  test("foundation cannot import a capability's public API", async () => {
    await check(
      { "foundation/ui/src/probe.ts": 'export { value } from "@merit/contacts/domain";' },
      "Foundation cannot",
    );
  });

  test.each([
    ["capabilities/contacts/business/tests/probe.ts", "Capabilities cannot"],
    ["capabilities/grantmaking/web/src/controllers/probe.ts", "Capabilities cannot"],
    ["interfaces/mcp/src/probe.ts", "Interfaces cannot"],
  ])(
    "keeps %s independent of application assembly even through public exports",
    async (path, message) => {
      await check(
        {
          [path]: 'export { value } from "@merit/app";',
          "app/package.json": JSON.stringify({
            name: "@merit/app",
            type: "module",
            exports: "./src/value.ts",
          }),
          "app/src/value.ts": "export const value = 1;",
        },
        message,
      );
    },
  );

  test.each([
    ["organizations", "Business code cannot"],
    ["grantmaking", crossCapabilityMessage],
  ])("contacts business cannot import a public %s web entry", async (name, message) => {
    await check(
      {
        "capabilities/contacts/business/src/server/commands/probe.ts": `export { value } from "@merit/${name}-web";`,
        [`capabilities/${name}/web/package.json`]: JSON.stringify({
          name: `@merit/${name}-web`,
          type: "module",
          exports: "./src/value.ts",
        }),
        [`capabilities/${name}/web/src/value.ts`]: "export const value = 1;",
      },
      message,
    );
  });

  test.each(["contracts.ts", "contracts/input.ts"])(
    "keeps %s independent of browser adapters",
    async (path) => {
      await check(
        {
          [`capabilities/grantmaking/web/src/${path}`]: `export { value } from "${path.includes("/") ? "../" : "./"}data/private";`,
          "capabilities/grantmaking/web/src/data/private.ts": "export const value = 1;",
        },
        "Business rules and contracts",
      );
    },
  );

  test("a domain barrel cannot re-export server implementation", async () => {
    await check(
      {
        [source]: 'export { server } from "@merit/contacts/domain";',
        "capabilities/contacts/business/src/domain/index.ts": 'export { server } from "../server";',
      },
      "Business domain cannot",
    );
  });

  test("a new business entry is server-only until classified as a contract or domain", async () => {
    await check(
      {
        [source]: 'export { server } from "@merit/contacts/helper";',
        "capabilities/contacts/business/package.json": JSON.stringify({
          ...contactPackage,
          exports: { "./helper": "./src/helper.ts" },
        }),
        "capabilities/contacts/business/src/helper.ts": 'export { server } from "./server";',
      },
      "Browser code",
    );
  });

  test("unclassified source cannot silently escape the check", async () => {
    await check({ "unexpected/source.ts": "export const surprise = 1;" }, "known element");
  });

  test("includes root JavaScript tooling configuration", async () => {
    await check({
      "stylelint.config.mjs": 'export default { rules: { "property-no-unknown": true } };',
    });
  });

  test.each([
    ["@merit/contacts/private", "@merit/contacts/private"],
    ["@merit/contacts/domain", "@merit/contacts/domain"],
    ["@merit/*", "@merit/contacts/private"],
    ["*", "@merit/contacts/private"],
  ])("rejects a workspace export overridden by the %s alias", async (alias, specifier) => {
    await check(
      {
        [source]: `export { value } from "${specifier}";`,
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            paths: { [alias]: ["./capabilities/contacts/business/src/domain/model.ts"] },
          },
        }),
      },
      "unknown",
    );
  });

  test("checks inherited aliases in a package's own TypeScript configuration", async () => {
    await check(
      {
        [source]: 'export { value } from "@merit/contacts/domain";',
        "capabilities/grantmaking/web/tsconfig.json": '{"extends":"./aliases.json"}',
        "capabilities/grantmaking/web/aliases.json": JSON.stringify({
          compilerOptions: {
            paths: { "@merit/contacts/domain": ["../../contacts/business/src/domain/model.ts"] },
          },
        }),
      },
      "unknown",
    );
  });

  test("allows an alias to private code inside its own package", async () => {
    await check({
      [source]: 'export { value } from "#local";',
      "capabilities/grantmaking/web/src/private/value.ts": "export const value = 1;",
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          paths: { "#local": ["./capabilities/grantmaking/web/src/private/value.ts"] },
        },
      }),
    });
  });

  test.each([
    ["foundation/ui/src/probe.ts", "Foundation cannot"],
    ["capabilities/grantmaking/web/src/probe.ts", "Capabilities cannot"],
    ["capabilities/contacts/business/tests/probe.ts", "Capabilities cannot"],
  ])("keeps %s independent of interfaces", async (path, message) => {
    await check(
      {
        [path]: 'export { value } from "@merit/product";',
        "interfaces/product/package.json": JSON.stringify({
          name: "@merit/product",
          exports: "./src/index.ts",
        }),
        "interfaces/product/src/index.ts": "export const value = 1;",
      },
      message,
    );
  });

  test("the site cannot import a public entry from the product interface", async () => {
    await check(
      {
        "interfaces/site/src/features/landing/landing-page.tsx":
          'import { RequestAccess } from "@merit/product/access-request"; export { RequestAccess };',
        "interfaces/product/package.json": JSON.stringify({
          name: "@merit/product",
          exports: { "./access-request": "./src/access-request.tsx" },
        }),
        "interfaces/product/src/access-request.tsx": "export const RequestAccess = () => null;",
      },
      "Interfaces cannot depend on other interfaces.",
    );
  });

  test("email presentation can use pure business contracts", async () => {
    await check({
      "interfaces/emails/src/template.ts": 'export { value } from "@merit/contacts/domain";',
    });
  });

  const i18nFiles = {
    "foundation/i18n/package.json": JSON.stringify({
      name: "@merit/i18n",
      exports: {
        ".": "./src/index.tsx",
        "./core": "./src/core.ts",
        "./server": "./src/server.tsx",
      },
    }),
    "foundation/i18n/src/index.tsx": 'export { value } from "./core";',
    "foundation/i18n/src/core.ts": "export const value = 1;",
    "foundation/i18n/src/server.tsx": 'export { value } from "./core";',
  };

  test.each([
    ["@merit/i18n/core", undefined],
    ["@merit/i18n/server", undefined],
    ["@merit/i18n", "Email presentation"],
  ])("checks the email translation boundary for %s", async (specifier, message) => {
    await check(
      {
        ...i18nFiles,
        "interfaces/emails/src/template.ts": `export { value } from "${specifier}";`,
      },
      message,
    );
  });

  test("shared translation setup cannot pull in its browser entry", async () => {
    await check(
      {
        ...i18nFiles,
        "foundation/i18n/src/server.tsx": 'export { value } from "./index";',
      },
      "Business rules and contracts cannot depend on UI or infrastructure",
    );
  });

  test.each([
    ["business operations", "@merit/contacts/server"],
    ["browser components", "@merit/ui"],
  ])("keeps email presentation independent of %s", async (_name, specifier) => {
    await check(
      {
        "interfaces/emails/src/template.ts": `export * from "${specifier}";`,
        "foundation/ui/package.json": JSON.stringify({
          name: "@merit/ui",
          exports: "./src/index.ts",
        }),
        "foundation/ui/src/index.ts": "export const button = 1;",
      },
      "Email presentation",
    );
  });

  test.each([
    ["capabilities/contacts/business/src/server/commands/probe.ts", "Production code"],
    ["capabilities/contacts/business/tests/probe.integration.ts", undefined],
  ])("restricts repository test harnesses to tests: %s", async (path, message) => {
    await check(
      {
        [path]: 'export { fixture } from "@merit/test-support";',
        "tooling/testing/package.json": JSON.stringify({
          name: "@merit/test-support",
          exports: "./index.ts",
        }),
        "tooling/testing/index.ts": "export const fixture = 1;",
      },
      message,
    );
  });

  test("production code cannot import routing configuration", async () => {
    await check(
      {
        "interfaces/product/src/index.ts": 'export { value } from "../routing";',
        "interfaces/product/routing.ts": "export const value = 1;",
      },
      "Production code",
    );
  });

  test("browser code cannot import a server module in its own package", async () => {
    await check(
      {
        "interfaces/product/src/features/example/view.ts":
          'export { value } from "./data/private.server";',
        "interfaces/product/src/features/example/data/private.server.ts": "export const value = 1;",
      },
      "Browser code",
    );
  });

  test.each(["client.ts", "contracts.ts", "contracts/value.ts"])(
    "browser code cannot import storage implementation from %s",
    async (path) => {
      await check(
        {
          "foundation/storage/package.json": JSON.stringify({
            name: "@merit/storage",
            exports: `./src/${path}`,
          }),
          [`foundation/storage/src/${path}`]: "export const value = 1;",
          [source]: 'export { value } from "@merit/storage";',
        },
        "Browser code cannot import server implementation",
      );
    },
  );

  test("server functions can use injected API interfaces for browser callers", async () => {
    await check({
      ...contactsFiles,
      "interfaces/product/src/features/example/data/client.ts":
        'export { server } from "./server/example.functions";',
      "interfaces/product/src/features/example/data/server/example.functions.ts":
        'export type { Value } from "@merit/contacts/api"; export const server = 1;',
    });
  });

  test.each(["type", "value"])(
    "request context rejects server implementation imports: %s",
    async (kind) => {
      await check(
        {
          "interfaces/product/src/shared/request-context.ts":
            kind === "type"
              ? 'export type { Server } from "@merit/organizations/server";'
              : 'export { server } from "@merit/organizations/server";',
        },
        "Browser code",
      );
    },
  );

  test("request contexts cannot expose test-only service types", async () => {
    await check(
      {
        "interfaces/product/src/shared/request-context.ts":
          'export type { Server } from "@merit/organizations/server";',
        "capabilities/organizations/business/package.json": JSON.stringify({
          name: "@merit/organizations",
          type: "module",
          exports: { "./server": "./src/server/service.test.ts" },
        }),
        "capabilities/organizations/business/src/server/service.test.ts":
          "export type Server = number;",
      },
      "Production code",
    );
  });

  test.each([
    'fetch("/api/save")',
    'window.fetch("/api/save")',
    'globalThis.fetch("/api/save")',
    'localStorage.getItem("draft")',
    'sessionStorage.setItem("draft", "value")',
    'window.localStorage.getItem("draft")',
    'window.sessionStorage.getItem("draft")',
    'globalThis.localStorage.getItem("draft")',
    'globalThis.sessionStorage.getItem("draft")',
  ])("keeps direct I/O out of views, controllers, routes, and feature shells: %s", async (call) => {
    const report = await check(
      {
        [source]: `export const bypass = () => ${call};`,
        "capabilities/grantmaking/web/src/controllers/probe.ts": `export const bypass = () => ${call};`,
        "interfaces/product/src/features/example/controllers/probe.ts": `export const bypass = () => ${call};`,
        "interfaces/product/src/features/example/views/probe.ts": `export const bypass = () => ${call};`,
        "interfaces/product/src/routes/example/probe.tsx": `export const bypass = () => ${call};`,
        "interfaces/admin/src/features/example/probe.tsx": `export const bypass = () => ${call};`,
        "interfaces/site/src/features/example/sections/probe.tsx": `export const bypass = () => ${call};`,
      },
      "Unexpected use",
    );
    expect(report.diagnostics).toHaveLength(7);
  });

  test("data adapters, transport, and tests can access fetch and browser storage", async () => {
    await check({
      "capabilities/grantmaking/web/src/data/probe.ts": 'export const load = () => fetch("/api");',
      "interfaces/product/src/features/example/data/probe.ts":
        'export const read = () => localStorage.getItem("draft");',
      "interfaces/product/src/features/example/transport/probe.ts":
        'export const load = () => fetch("/api");',
      "interfaces/product/src/features/example/probe.functions.ts":
        'export const load = () => fetch("/api");',
      "interfaces/product/src/routes/example/probe.server.ts":
        'export const load = () => fetch("/api");',
      "interfaces/product/src/routes/example/probe.test.ts":
        'export const read = () => sessionStorage.getItem("draft");',
      "interfaces/product/src/features/example/views/probe.test.ts":
        'export const read = () => window.localStorage.getItem("draft");',
    });
  });

  test("a private implementation move preserves a public entry used by composition tests", async () => {
    await check({
      "capabilities/new-capability/business/package.json": JSON.stringify({
        name: "@merit/new-capability",
        exports: { "./server": "./src/server/index.ts" },
      }),
      "capabilities/new-capability/business/src/server/index.ts":
        'export { server } from "./commands/moved";',
      "capabilities/new-capability/business/src/server/commands/moved.ts":
        "export const server = 1;",
      "app/tests/scenario.integration.ts": 'export { server } from "@merit/new-capability/server";',
    });
  });

  test("feature entry points can compose private interface data adapters", async () => {
    await check({
      "interfaces/product/src/features/example/probe.ts":
        'export { value } from "../another/data/moved";',
      "interfaces/product/src/features/another/data/moved.ts": "export const value = 1;",
    });
  });

  const forbiddenRoleEdges: [string, string, string][] = [
    ["domain/probe.ts", "../api/commands", "domain"],
    ["domain/probe.ts", "../server/commands/value", "domain"],
    ["domain/probe.ts", "../examples/value", "domain"],
    ["api/values.ts", "../server/persistence/encoding", "api"],
    ["api/values.ts", "../examples/value", "api"],
    ["server/commands/probe.ts", "../queries/value", "commands"],
    ["server/commands/probe.ts", "../persistence/queries/value", "commands"],
    ["server/commands/probe.ts", "../service", "commands"],
    ["server/commands/probe.ts", "../integrations", "commands"],
    ["server/commands/probe.ts", "../demo", "commands"],
    ["server/queries/probe.ts", "../commands/value", "queries"],
    ["server/queries/probe.ts", "../persistence/commands/value", "queries"],
    ["server/queries/probe.ts", "../service", "queries"],
    ["server/persistence/commands/probe.ts", "../../../api/commands", "command-persistence"],
    ["server/persistence/commands/probe.ts", "../../commands/value", "command-persistence"],
    ["server/persistence/commands/probe.ts", "../../service", "command-persistence"],
    ["server/persistence/commands/probe.ts", "../queries/value", "command-persistence"],
    ["server/persistence/queries/probe.ts", "../../../api/queries", "query-persistence"],
    ["server/persistence/queries/probe.ts", "../../queries/value", "query-persistence"],
    ["server/persistence/queries/probe.ts", "../../service", "query-persistence"],
    ["server/persistence/queries/probe.ts", "../commands/value", "query-persistence"],
    ["server/persistence/schema.ts", "./commands/value", "shared-persistence"],
    ["server/persistence/projections.ts", "./queries/value", "shared-persistence"],
    ["server/persistence/encoding.ts", "../../api/values", "shared-persistence"],
    ["server/integrations.ts", "./service", "integrations"],
    ["server/ai-consent.ts", "./commands/value", "ai-consent"],
    ["server/delivery.ts", "./persistence/commands/value", "delivery"],
    ["server/demo.ts", "./queries/value", "demo"],
    ["examples/probe.ts", "../server/demo", "examples"],
  ];

  test.each(
    forbiddenRoleEdges.map(([path, target, role]) => ({
      name: "New capability",
      root: newRoot,
      files: newFiles,
      path,
      target,
      role,
    })),
  )(
    "$name rejects $path importing $target through every import form",
    async ({ root, files, path, target, role }) => {
      const report = await check(
        {
          ...files,
          [`${root}/src/${path}`]: [
            `import type { Value } from "${target}"; export type Probe = Value;`,
            `export { value } from "${target}";`,
            `export const load = () => import("${target}");`,
          ].join("\n"),
        },
        `Business ${role} cannot`,
      );
      expect(
        report.diagnostics.filter(({ code }) => code === "boundaries(dependencies)"),
      ).toHaveLength(3);
    },
  );

  test("grantmaking commands cannot reach queries through an unclassified server helper", async () => {
    await check(
      {
        ...grantmakingFiles,
        [`${grantmakingRoot}/src/server/commands/probe.ts`]: 'export { value } from "../helper";',
        [`${grantmakingRoot}/src/server/helper.ts`]: 'export { value } from "./queries/value";',
      },
      "Business commands cannot",
    );
  });

  test("grantmaking permits its intended dependency directions and privileged integrations", async () => {
    await check({
      ...grantmakingFiles,
      [`${grantmakingRoot}/src/api/commands.ts`]:
        'export { value } from "./commands/value"; export type { Value } from "./values";',
      [`${grantmakingRoot}/src/api/queries.ts`]:
        'export { value } from "./queries/value"; export type { Value } from "../domain/value";',
      [`${grantmakingRoot}/src/api/index.ts`]:
        'export { value as command } from "./commands"; export { value as query } from "./queries"; export type { Value } from "./service";',
      [`${grantmakingRoot}/src/api/service.ts`]:
        'export type { Value } from "./commands"; export { value } from "./queries";',
      [`${grantmakingRoot}/src/server/commands/value.ts`]:
        'export { value } from "../../api/commands"; export type { Value } from "../persistence/commands/value";',
      [`${grantmakingRoot}/src/server/queries/value.ts`]:
        'export { value } from "../../api/queries"; export type { Value } from "../persistence/queries/value";',
      [`${grantmakingRoot}/src/server/persistence/commands/value.ts`]:
        'export { value } from "../locks"; export type { Value } from "../../../domain/value";',
      [`${grantmakingRoot}/src/server/persistence/queries/value.ts`]:
        'export { value } from "../projections"; export type { Value } from "../encoding";',
      [`${grantmakingRoot}/src/server/persistence/projections.ts`]:
        'export { value } from "./schema";',
      [`${grantmakingRoot}/src/server/persistence/encoding.ts`]:
        'export type { Value } from "../../domain/value";',
      [`${grantmakingRoot}/src/server/service.ts`]:
        'export type { Value } from "../api/service"; export { value as command } from "./commands/value"; export { value as query } from "./queries/value";',
      [`${grantmakingRoot}/src/server/index.ts`]: 'export * from "./service";',
      [`${grantmakingRoot}/src/server/demo.ts`]:
        'export { value as example } from "../examples/value"; export { value as saved } from "./persistence/commands/value";',
      [`${grantmakingRoot}/src/examples/value.ts`]:
        'export { value } from "../api/queries/value"; export type { Value } from "../domain/value";',
      "interfaces/product/src/shared/request-context.ts":
        'export type { Value } from "@merit/grantmaking/api";',
      [source]: 'export { value } from "@merit/grantmaking/examples";',
      "app/src/server/services.server.ts": 'export * from "@merit/grantmaking/server";',
      "app/src/server/demo/demo.server.ts": 'export * from "@merit/grantmaking/server/demo";',
      "app/src/server/demo/demo-workspace.server.ts":
        'export * from "@merit/grantmaking/server/demo";',
    });
  });

  test.each(["domain/probe.ts", "api/values.ts", "examples/probe.ts"])(
    "pure grantmaking %s rejects server libraries, builtins, and unapproved workspace dependencies",
    async (path) => {
      const report = await check(
        {
          ...grantmakingFiles,
          [`${grantmakingRoot}/src/${path}`]: [
            'export { sql } from "drizzle-orm";',
            'export const load = () => import("node:fs");',
            'export type { Server } from "@merit/contacts/server";',
          ].join("\n"),
        },
        "Pure business code may use only approved browser-safe dependencies",
      );
      expect(
        report.diagnostics.filter(({ code }) => code === "boundaries(dependencies)"),
      ).toHaveLength(3);
    },
  );

  test("pure grantmaking modules can use their approved browser-safe dependencies", async () => {
    await check({
      ...collaborationFiles,
      [`${grantmakingRoot}/src/domain/probe.ts`]:
        'export { z } from "zod"; export type { Value } from "@merit/organizations/api";',
      [`${grantmakingRoot}/src/api/values.ts`]:
        'export { z } from "zod"; export type { Value } from "../domain/value";',
      [`${grantmakingRoot}/src/examples/probe.ts`]: 'export { value } from "../domain/value";',
    });
  });

  test.each(["domain", "api"])(
    "business %s can use identity but rejects auth persistence",
    async (role) => {
      const report = await check(
        {
          ...grantmakingFiles,
          "foundation/identity/package.json": JSON.stringify({
            name: "@merit/identity",
            exports: { ".": "./src/index.ts" },
          }),
          "foundation/identity/src/index.ts": "export type Actor = { userId: string };",
          "foundation/auth/package.json": JSON.stringify({
            name: "@merit/auth",
            exports: { "./persistence": "./src/persistence/provenance.ts" },
          }),
          "foundation/auth/src/persistence/provenance.ts":
            "export const decodeProvenanceColumns = () => undefined;",
          [`${grantmakingRoot}/src/${role}/probe.ts`]: [
            'export type { Actor } from "@merit/identity";',
            'export { decodeProvenanceColumns } from "@merit/auth/persistence";',
          ].join("\n"),
        },
        "Business rules and contracts cannot depend on UI or infrastructure",
      );
      expect(
        report.diagnostics.filter(({ code }) => code === "boundaries(dependencies)"),
      ).toHaveLength(1);
    },
  );

  test("checking grantmaking external dependencies preserves other packages' library ownership", async () => {
    await check({
      "capabilities/contacts/business/src/domain/probe.ts": 'export { z } from "zod";',
      "capabilities/contacts/business/src/server/persistence/probe.ts":
        'export { sql } from "drizzle-orm"; export const load = () => import("node:fs");',
    });
  });

  test.each(["server", "server/integrations", "server/demo"])(
    "grantmaking %s types cannot be imported into product request context",
    async (entry) => {
      await check(
        {
          ...grantmakingFiles,
          "interfaces/product/src/shared/request-context.ts": `export type { Value } from "@merit/grantmaking/${entry}";`,
        },
        "Browser code",
      );
    },
  );

  test.each(roleFixtures)(
    "$name API definitions can share types and assemble their interface",
    async ({ root, files }) => {
      await check({
        ...files,
        [`${root}/src/api/commands.ts`]: 'export type { Value } from "./queries/value";',
        [`${root}/src/api/queries.ts`]: 'export type { Value } from "./commands/value";',
        [`${root}/src/api/values.ts`]: 'export type { Value } from "./service";',
        [`${root}/src/server/commands/probe.ts`]: 'export type { Value } from "../../api/index";',
        [`${root}/src/server/queries/probe.ts`]:
          'export type { Value } from "../../api/commands/value";',
        [`${root}/src/examples/probe.ts`]: 'export type { Value } from "../api/commands/value";',
      });
    },
  );

  test.each(roleFixtures)(
    "$name tests can compose local layers regardless of placement",
    async ({ root, files }) => {
      await check({
        ...files,
        [`${root}/tests/fixtures.ts`]: 'export { value } from "../src/api/values";',
        [`${root}/tests/scenario.ts`]: 'export { value } from "../src/server/commands/value";',
        [`${root}/src/domain/value.test.ts`]:
          'export { value as api } from "../api/values"; export { value as fixture } from "../../tests/fixtures"; export { value as server } from "../../tests/scenario";',
        [`${root}/src/api/values.test.ts`]:
          'export { value } from "../server/persistence/encoding";',
        [`${root}/src/server/persistence/encoding.test.ts`]:
          'export { value } from "../../api/values";',
      });
    },
  );

  test(
    "contacts service interfaces are browser-safe while server types need no context exception",
    async () => {
      await check({
        ...contactsFiles,
        "interfaces/product/src/shared/request-context.ts":
          'export type { Value } from "@merit/contacts/api";',
      });
      await check(
        {
          ...contactsFiles,
          "interfaces/product/src/shared/request-context.ts":
            'export type { Value } from "@merit/contacts/server";',
        },
        "Browser code",
      );
    },
    checkTimeout(2),
  );

  test("contacts commands, queries and assembly can use the host grant-work interface", async () => {
    await check({
      ...collaborationFiles,
      [`${organizationsRoot}/src/server/persistence/commands/locks.ts`]:
        "export type LockedWorkspace = { organizationId: string };",
      [`${contactsRoot}/src/server/grant-work.ts`]:
        'import type { LockedWorkspace } from "@merit/organizations/locks"; export type GrantWork = (locked: LockedWorkspace) => void;',
      [`${contactsRoot}/src/server/commands/value.ts`]:
        'export type { GrantWork } from "../grant-work"; export { value } from "../persistence/commands/value";',
      [`${contactsRoot}/src/server/queries/value.ts`]:
        'export type { GrantWork } from "../grant-work"; export { value } from "../persistence/queries/value";',
      [`${contactsRoot}/src/server/service.ts`]:
        'export type { GrantWork } from "./grant-work"; export { value } from "./commands/value";',
    });
  });

  test("rejects raw Transaction imports in grant-work contracts", async () => {
    const report = await check(
      {
        ...newFiles,
        "foundation/db/package.json": JSON.stringify({
          name: "@merit/db",
          type: "module",
          exports: "./src/connection.ts",
        }),
        "foundation/db/src/connection.ts": "export type Transaction = { execute(): void };",
        [`${newRoot}/src/server/grant-work.ts`]:
          'import type { Transaction } from "@merit/db"; export type GrantWork = (tx: Transaction) => void;',
      },
      "Grant-work contracts must use typed Locked* handles for transaction-scoped work.",
      true,
    );
    expect(report.diagnostics.map(({ code }) => code)).toContain("eslint(no-restricted-imports)");
  });

  test.each(["domain", "server/persistence"])(
    "a grantmaking %s test can compose another capability's public API",
    async (path) => {
      await check({
        ...grantmakingFiles,
        ...contactsFiles,
        [`${grantmakingRoot}/src/${path}/value.test.ts`]:
          'export type { Value } from "@merit/contacts/api";',
      });
    },
  );

  test("a contacts API test can use local aliases to compose server behavior", async () => {
    await check({
      ...contactsFiles,
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "#query": [`${contactsRoot}/src/server/queries/value.ts`] },
        },
      }),
      [`${contactsRoot}/src/api/queries.test.ts`]: 'export { value } from "#query";',
    });
  });

  test("browser request contexts use the organization API without server types", async () => {
    await check({
      ...organizationsFiles,
      "interfaces/product/src/shared/request-context.ts":
        'export type { Value } from "@merit/organizations/api";',
      "interfaces/admin/src/app/context.ts":
        'export type { Value } from "@merit/organizations/api";',
    });
  });

  test.each([
    ["server/execution.ts", "./commands/value"],
    ["server/dependencies.ts", "./queries/value"],
    ["server/result.ts", "./persistence/commands/value"],
  ])("organization support cannot bypass role boundaries: %s -> %s", async (file, dependency) => {
    await check(
      {
        ...organizationsFiles,
        [`${organizationsRoot}/src/${file}`]: `export type { Value } from "${dependency}";`,
      },
      "Business support cannot",
    );
  });

  test("organization handlers share execution support without importing assembly", async () => {
    await check({
      ...organizationsFiles,
      [`${organizationsRoot}/src/server/execution.ts`]: 'export { value } from "../api/values";',
      [`${organizationsRoot}/src/server/commands/value.ts`]:
        'export { value } from "../execution";',
      [`${organizationsRoot}/src/server/queries/value.ts`]: 'export { value } from "../execution";',
    });
  });

  const extractedCapabilityFiles = {
    ...collaborationFiles,
    ...Object.fromEntries(
      ["rounds", "applications", "reviews", "recommendations", "assistant"].flatMap(
        (name): [string, string][] => {
          const root = `capabilities/${name}/business`;
          const exports = {
            "./domain": "./src/domain/model.ts",
            "./api": "./src/api/index.ts",
            "./server": "./src/server/index.ts",
            "./schema": "./src/server/persistence/schema.ts",
            "./scope": "./src/server/persistence/projections.ts",
            "./locks":
              name === "rounds" || name === "applications"
                ? "./src/server/persistence/commands/locks.ts"
                : "./src/server/persistence/locks.ts",
            ...(name === "applications"
              ? {
                  "./history": "./src/server/persistence/history-encoding.ts",
                  "./server/maintenance": "./src/server/commands/reclaim-files.ts",
                }
              : {}),
            "./server/grant-work": "./src/server/grant-work.ts",
            "./server/integrations": "./src/server/integrations.ts",
            ...(name === "assistant"
              ? { "./server/store": "./src/server/persistence/commands/store.ts" }
              : {}),
            ...(name === "reviews" ? { "./server/delivery": "./src/server/delivery.ts" } : {}),
          };
          return [
            [
              `${root}/package.json`,
              JSON.stringify({ name: `@merit/${name}`, type: "module", exports }),
            ],
            ...Object.values(exports).map((path): [string, string] => [
              `${root}/${path.slice(2)}`,
              "export const value = 1; export type Value = number;",
            ]),
          ];
        },
      ),
    ),
  };

  test("the assistant host and workers use their approved server entries", async () => {
    await check({
      ...extractedCapabilityFiles,
      [`${organizationsRoot}/src/server/ai-consent.ts`]:
        'export { value } from "./persistence/commands/assistant"; export type { Value } from "./persistence/scope";',
      "capabilities/reviews/business/src/server/commands/reviewer-delivery.ts":
        "export const value = 1;",
      "capabilities/reviews/business/src/server/delivery.ts":
        'export { value } from "./commands/reviewer-delivery";',
      "app/src/server/assistant/host.server.ts":
        'export { value as turns } from "@merit/assistant/server"; export { value as store } from "@merit/assistant/server/store"; export { value as deliver } from "@merit/reviews/server/delivery";',
      "app/src/worker/activities.ts": 'export { value } from "@merit/assistant/server";',
      "app/src/worker/assistant-activities.ts":
        'export type { Value } from "@merit/assistant/server";',
      "app/src/server/ai-providers/ai-provider-attempt.server.ts":
        'export { value } from "@merit/organizations/server/provider-attempts";',
      "capabilities/assistant/business/src/server/persistence/commands/store.ts":
        'export { value } from "@merit/organizations/server/ai-consent";',
      "capabilities/assistant/business/src/server/persistence/commands/turn-store.ts":
        'export { value } from "@merit/organizations/provider-admission";',
    });
  });

  test("organization queries cannot import assistant locks or writes", async () => {
    await check(
      {
        ...collaborationFiles,
        [`${organizationsRoot}/src/server/queries/probe.ts`]:
          'export { value } from "../persistence/commands/assistant";',
      },
      "Business queries cannot",
    );
  });

  test("background work and worker activities can import the reviews assembly", async () => {
    await check({
      ...extractedCapabilityFiles,
      "app/src/server/background-work.server.ts": 'export { value } from "@merit/reviews/server";',
      "app/src/worker/activities.ts": 'export { value } from "@merit/reviews/server";',
    });
  });

  test.each([
    [`${contactsRoot}/src/server/queries/probe.ts`, "@merit/assistant/server/store"],
    [`${contactsRoot}/src/server/commands/probe.ts`, "@merit/assistant/server/store"],
    ["app/src/server/mcp.server.ts", "@merit/assistant/server/store"],
    ["app/src/worker/assistant-activities.ts", "@merit/assistant/server"],
    ["app/src/server/mcp.server.ts", "@merit/organizations/server/provider-attempts"],
    ["app/src/server/services.server.ts", "@merit/assistant/server/store"],
    ["app/src/server/assistant/host.server.ts", "@merit/reviews/server"],
    [
      "capabilities/assistant/business/src/server/commands/access.ts",
      "@merit/reviews/server/delivery",
    ],
    [
      "capabilities/assistant/business/src/server/commands/access.ts",
      "@merit/organizations/provider-admission",
    ],
    ["app/src/server/assistant/host.server.ts", "@merit/organizations/server/ai-consent"],
    ["app/src/server/services.server.ts", "@merit/reviews/server/delivery"],
    ["app/src/server/background-work.server.ts", "@merit/reviews/server/delivery"],
    ["app/src/worker/activities.ts", "@merit/reviews/server/delivery"],
  ])("%s cannot use the assistant integration %s", async (path, specifier) => {
    await check(
      { ...extractedCapabilityFiles, [path]: `export { value } from "${specifier}";` },
      crossCapabilityMessage,
    );
  });

  const auditFiles = {
    ...collaborationFiles,
    "capabilities/audit/business/package.json": JSON.stringify({
      name: "@merit/audit",
      type: "module",
      exports: {
        "./server/record": "./src/server/integrations.ts",
        "./server": "./src/server/index.ts",
        "./server/demo": "./src/server/demo.ts",
        "./server/read": "./src/server/read.ts",
      },
    }),
    "capabilities/audit/business/src/server/integrations.ts": "export const value = 1;",
    "capabilities/audit/business/src/server/read.ts": "export const value = 1;",
    "capabilities/audit/business/src/server/index.ts": "export const value = 1;",
    "capabilities/audit/business/src/server/demo.ts": "export const value = 1;",
  };

  test("audit cleanup is available to the operator", async () => {
    await check({
      ...auditFiles,
      "app/src/server/demo/demo-cleanup.server.ts":
        'export { value } from "@merit/audit/server/demo";',
    });
  });

  test.each(["grantmaking", "organizations", "reviews"])(
    "%s queries read bounded history through audit's reading entry",
    async (name) => {
      await check({
        ...auditFiles,
        [`capabilities/${name}/business/src/server/queries/probe.ts`]:
          'export { value } from "@merit/audit/server/read";',
      });
    },
  );

  test.each(["applications", "rounds", "reviews", "recommendations", "decisions", "organizations"])(
    "%s records through its command persistence audit recorder",
    async (name) => {
      await check({
        ...auditFiles,
        [`capabilities/${name}/business/src/server/persistence/commands/audit-events.ts`]:
          'export { value } from "@merit/audit/server/record";',
      });
    },
  );

  test.each([
    "capabilities/rounds/business/src/server/persistence/commands/preparation.ts",
    "capabilities/rounds/business/src/server/commands/audit-events.ts",
    "capabilities/organizations/business/tests/probe.integration.ts",
    "capabilities/audit/business/tests/probe.integration.ts",
    `${grantmakingRoot}/src/server/commands/probe.ts`,
    `${grantmakingRoot}/src/server/queries/probe.ts`,
    "app/src/server/services.server.ts",
  ])("restricts the shared audit writer at %s", async (path) => {
    await check(
      {
        ...auditFiles,
        [path]: 'import { value } from "@merit/audit/server/record"; export const event = value;',
      },
      "Import the shared audit writer only from a capability's command persistence audit-events.ts.",
    );
  });

  test.each([
    [`${grantmakingRoot}/src/server/commands/probe.ts`, "@merit/audit/server"],
    [`${grantmakingRoot}/src/server/commands/probe.ts`, "@merit/audit/server/demo"],
    [`${grantmakingRoot}/src/server/commands/probe.ts`, "@merit/audit/server/read"],
    [`${grantmakingRoot}/src/server/persistence/queries/probe.ts`, "@merit/audit/server/read"],
    [`${contactsRoot}/src/server/commands/probe.ts`, "@merit/audit/server/read"],
    ["app/src/server/services.server.ts", "@merit/audit/server/read"],
    ["app/scripts/ordinary-task.ts", "@merit/audit/server/demo"],
    ["capabilities/audit/business/src/server/queries/probe.ts", "@merit/grantmaking/server"],
    [
      "capabilities/audit/business/src/server/persistence/queries/probe.ts",
      "@merit/organizations/schema",
    ],
  ])("audit boundary rejects %s importing %s", async (path, source) => {
    await check(
      { ...auditFiles, [path]: `export { value } from "${source}";` },
      crossCapabilityMessage,
    );
  });

  test("audit boundary rejects importing from new business packages", async () => {
    await check(
      {
        ...auditFiles,
        ...newFiles,
        [`${newRoot}/package.json`]: JSON.stringify({
          name: "@merit/new-capability",
          type: "module",
          exports: {
            "./schema": "./src/server/persistence/schema.ts",
          },
        }),
        "capabilities/audit/business/src/server/persistence/queries/probe.ts":
          'export { value } from "@merit/new-capability/schema";',
      },
      crossCapabilityMessage,
    );
  });

  test.each([
    [`${grantmakingRoot}/src/server/commands/probe.ts`, "@merit/contacts/server"],
    [`${grantmakingRoot}/src/server/queries/probe.ts`, "@merit/contacts/server"],
    [`${grantmakingRoot}/src/server/queries/probe.ts`, "@merit/contacts/server/demo"],
    [`${grantmakingRoot}/src/server/queries/probe.ts`, "@merit/organizations/locks"],
    [`${grantmakingRoot}/src/server/persistence/queries/probe.ts`, "@merit/organizations/locks"],
    [`${grantmakingRoot}/src/server/persistence/projections.ts`, "@merit/organizations/locks"],
    [
      `${grantmakingRoot}/src/server/commands/probe.ts`,
      "@merit/organizations/schema",
      schemaImportMessage,
    ],
    [`${grantmakingRoot}/src/server/queries/probe.ts`, "@merit/contacts/scope"],
    [`${grantmakingRoot}/src/server/queries/probe.ts`, "@merit/access/scope"],
    [`${contactsRoot}/src/server/commands/probe.ts`, "@merit/grantmaking/server/integrations"],
    [`${contactsRoot}/src/server/queries/probe.ts`, "@merit/organizations/server/demo"],
    [`${contactsRoot}/src/server/persistence/projections.ts`, "@merit/grantmaking/server"],
    [`${organizationsRoot}/src/server/commands/probe.ts`, "@merit/contacts/scope"],
    [`${grantmakingRoot}/src/server/demo.ts`, "@merit/organizations/server/demo"],
    [`${grantmakingRoot}/src/server/demo.ts`, "@merit/organizations/schema", schemaImportMessage],
    [`${grantmakingRoot}/src/server/integrations.ts`, "@merit/contacts/server/demo"],
    ["app/src/server/services.server.ts", "@merit/grantmaking/server/integrations"],
    [`${grantmakingRoot}/src/server/persistence/queries/probe.test.ts`, "@merit/contacts/server"],
    [`${newRoot}/src/server/commands/probe.ts`, "@merit/contacts/server"],
    [`${newRoot}/src/server/queries/probe.ts`, "@merit/organizations/schema", schemaImportMessage],
    ["app/src/server.ts", "@merit/contacts/server"],
    ["app/src/server/mcp.server.ts", "@merit/contacts/server"],
    ["interfaces/mcp/src/feature.ts", "@merit/contacts/server"],
    ["app/src/server/services.server.ts", "@merit/organizations/server/demo", appDemoEntryMessage],
    ["app/src/server/demo/demo.server.ts", "@merit/grantmaking/server/integrations"],
    ["app/scripts/ordinary-task.ts", "@merit/contacts/server/demo"],
    [
      "interfaces/product/src/features/example/data/server/example.functions.ts",
      "@merit/contacts/server",
    ],
  ])(
    "cross-capability policy rejects %s importing %s in every form",
    async (path, source, message = crossCapabilityMessage) => {
      const report = await check(
        {
          ...collaborationFiles,
          [path]: [
            `export { value } from "${source}";`,
            `export type { Value } from "${source}";`,
            `export const load = () => import("${source}");`,
          ].join("\n"),
        },
        message,
      );
      expect(
        report.diagnostics.filter(({ code }) => code === "boundaries(dependencies)"),
      ).toHaveLength(3);
    },
  );

  test("cross-capability policy permits declared lookups, locks, joins, integrations and demo composition", async () => {
    await check({
      ...extractedCapabilityFiles,
      "app/src/server/demo/demo-workspace.server.ts":
        'export { value as service } from "@merit/grantmaking/server"; export { value as seed } from "@merit/grantmaking/server/demo"; export { value as lifecycle } from "@merit/organizations/server/demo";',
      "capabilities/applications/business/src/server/commands/probe.ts":
        'export { value as contact } from "@merit/contacts/scope"; export { value as lock } from "@merit/organizations/locks";',
      [`${contactsRoot}/src/server/commands/probe.ts`]:
        'export { value } from "@merit/organizations/locks";',
      [`${grantmakingRoot}/src/server/persistence/projections.ts`]:
        'export { value as contact } from "@merit/contacts/schema"; export { value as organization } from "@merit/organizations/schema"; export { value as scope } from "@merit/organizations/scope"; export { value as policy } from "@merit/access/scope";',
      [`${contactsRoot}/src/server/persistence/queries/probe.ts`]:
        'export { value as organization } from "@merit/organizations/schema"; export { value as scope } from "@merit/organizations/scope";',
      [`${organizationsRoot}/src/server/persistence/projections.ts`]:
        'export { value } from "@merit/access/scope";',
      "capabilities/applications/business/src/server/integrations.ts":
        'export type { Value } from "@merit/contacts/server/grant-work";',
      "capabilities/reviews/business/src/server/integrations.ts":
        'export type { Value } from "@merit/contacts/server/grant-work";',
      [`${grantmakingRoot}/src/server/demo.ts`]:
        'export { value } from "@merit/contacts/server/demo"; export { value as scope } from "@merit/organizations/scope";',
      "app/src/server/services.server.ts":
        'export { value as contacts } from "@merit/contacts/server"; export { value as grants } from "@merit/grantmaking/server"; export { value as organizations } from "@merit/organizations/server"; export { value as applicationContacts } from "@merit/applications/server/integrations"; export { value as reviewContacts } from "@merit/reviews/server/integrations";',
      "app/src/server/demo/demo.server.ts":
        'export { value as service } from "@merit/grantmaking/server"; export { value as seed } from "@merit/grantmaking/server/demo"; export { value as lifecycle } from "@merit/organizations/server/demo";',
      "app/src/server/demo/demo-cleanup.server.ts":
        'export { value as contacts } from "@merit/contacts/server/demo"; export { value as grants } from "@merit/grantmaking/server/demo"; export { value as workspaces } from "@merit/organizations/server/demo";',
      [`${grantmakingRoot}/tests/scenario.integration.ts`]:
        'export { value } from "@merit/organizations/server";',
    });
  });

  test("cross-capability dependency interfaces permit types but not runtime imports", async () => {
    const report = await check(
      {
        ...collaborationFiles,
        [`${grantmakingRoot}/src/server/integrations.ts`]:
          'export type { Value } from "@merit/contacts/server/grant-work"; export { value } from "@merit/contacts/server/grant-work"; export const load = () => import("@merit/contacts/server/grant-work");',
      },
      crossCapabilityMessage,
    );
    expect(report.diagnostics).toHaveLength(2);
  });

  test.each(["./src/server/commands/future.ts", "./src/server/index.ts"])(
    "cross-capability policy requires approval for new public entries targeting %s",
    async (target) => {
      await check(
        {
          ...collaborationFiles,
          [`${contactsRoot}/package.json`]: JSON.stringify({
            name: "@merit/contacts",
            type: "module",
            exports: { "./future": target },
          }),
          [`${contactsRoot}/src/server/commands/future.ts`]: "export const value = 1;",
          "app/src/server/services.server.ts": 'export { value } from "@merit/contacts/future";',
        },
        crossCapabilityMessage,
      );
    },
  );

  test("cross-capability policy checks the resolved provider role as well as the public entry name", async () => {
    await check(
      {
        ...collaborationFiles,
        [`${organizationsRoot}/package.json`]: JSON.stringify({
          name: "@merit/organizations",
          type: "module",
          exports: { "./scope": "./src/server/persistence/commands/locks.ts" },
        }),
        [`${grantmakingRoot}/src/server/persistence/queries/probe.ts`]:
          'export { value } from "@merit/organizations/scope";',
      },
      crossCapabilityMessage,
    );
  });

  test("new capabilities inherit role-based assembly, demo, persistence, and audit permissions without registration", async () => {
    await check({
      ...auditFiles,
      ...newFiles,
      "capabilities/new-capability/business/src/domain/probe.ts":
        'export type { Value } from "@merit/organizations/api";',
      "capabilities/new-capability/business/src/server/commands/probe.ts":
        'export { value as lock } from "@merit/organizations/locks";',
      "capabilities/new-capability/business/src/server/persistence/commands/audit-events.ts":
        'export { value } from "@merit/audit/server/record";',
      "capabilities/new-capability/business/src/server/queries/probe.ts":
        'export { value } from "@merit/audit/server/read";',
      "capabilities/new-capability/business/src/server/persistence/projections.ts":
        'export { value as org } from "@merit/organizations/schema"; export { value as policy } from "@merit/access/scope";',
      "app/src/server/services.server.ts":
        'export { value as service } from "@merit/new-capability/server"; export { value as integrations } from "@merit/new-capability/server/integrations";',
      "app/src/server/demo/demo-cleanup.server.ts":
        'export { value } from "@merit/new-capability/server/demo";',
    });
  });

  test.each([
    ["interfaces/mcp/src/feature.ts", "@merit/new-capability/server", crossCapabilityMessage],
    [
      "capabilities/new-capability/business/src/server/queries/probe.ts",
      "@merit/organizations/locks",
      crossCapabilityMessage,
    ],
    ["app/src/server/services.server.ts", "@merit/new-capability/server/demo", appDemoEntryMessage],
    [
      "capabilities/new-capability/business/src/domain/probe.ts",
      "@merit/grantmaking/examples",
      "Pure business code may use only approved browser-safe dependencies",
    ],
  ])(
    "new capabilities still reject unapproved access: %s -> %s",
    async (path, specifier, message) => {
      await check(
        {
          ...collaborationFiles,
          ...newFiles,
          [path]: `export { value } from "${specifier}";`,
        },
        message,
      );
    },
  );

  test.each([
    ["rounds/web/src/probe.test.ts", "@merit/grantmaking/examples"],
    ["reviews/web/src/probe.story-fixtures.tsx", "@merit/grantmaking/examples"],
    ["recommendations/web/src/probe.stories.tsx", "@merit/grantmaking/testing/fixtures"],
    ["applications/business/tests/probe.integration.ts", "@merit/grantmaking/server/demo"],
    ["decisions/business/tests/probe.integration.ts", "@merit/grantmaking/testing/fixtures"],
  ])("rejects composed grantmaking fixtures in %s", async (path, specifier) => {
    await check(
      {
        ...grantmakingFiles,
        [`capabilities/${path}`]: `export { value } from "${specifier}";`,
      },
      "Use capability-owned test fixtures",
    );
  });

  test("grantmaking composition tests can still use combined fixtures", async () => {
    await check({
      ...grantmakingFiles,
      [`${grantmakingRoot}/tests/probe.integration.ts`]:
        'export { value } from "@merit/grantmaking/testing/fixtures";',
    });
  });

  test("cross-capability imports cannot hide an undeclared relationship behind an approved barrel", async () => {
    await check(
      {
        ...collaborationFiles,
        [`${organizationsRoot}/src/server/persistence/scope.ts`]:
          'export { value } from "@merit/contacts/server/demo";',
        [`${grantmakingRoot}/src/server/persistence/queries/probe.ts`]:
          'export { value } from "@merit/organizations/scope";',
      },
      crossCapabilityMessage,
    );
  });

  test("cross-capability scope exports cannot conceal their own locking implementation", async () => {
    await check(
      {
        ...collaborationFiles,
        [`${organizationsRoot}/src/server/persistence/scope.ts`]:
          'export { value } from "./commands/locks";',
        [`${grantmakingRoot}/src/server/persistence/queries/probe.ts`]:
          'export { value } from "@merit/organizations/scope";',
      },
      "Business shared-persistence cannot",
    );
  });

  test("cross-capability policy rejects local aliases to foreign privileged entries", async () => {
    await check(
      {
        ...collaborationFiles,
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: { "#contacts-demo": [`${contactsRoot}/src/server/demo.ts`] },
          },
        }),
        [`${grantmakingRoot}/src/server/queries/probe.ts`]:
          'export { value } from "#contacts-demo";',
      },
      "public @merit exports",
    );
  });

  test.each([
    [
      "foundation/i18n/src/probe.ts",
      "react-aria-components/I18nProvider",
      "I18nProvider",
      "React Aria belongs",
    ],
    ["foundation/i18n/src/probe.ts", "react-aria-components", "I18nProvider", "React Aria belongs"],
    [
      "foundation/i18n/src/probe.ts",
      "react-aria-components/Button",
      "Button",
      "React Aria belongs",
    ],
    [
      "interfaces/product/src/probe.ts",
      "react-aria-components/I18nProvider",
      "I18nProvider",
      "React Aria belongs",
    ],
  ])("keeps locale-provider ownership at %s for %s", async (path, source, name, message) => {
    await check({ [path]: `export { ${name} } from "${source}";` }, message);
  });

  test("allows the browser translation entry to coordinate React Aria locale", async () => {
    await check({
      "foundation/i18n/src/index.tsx":
        'export { I18nProvider } from "react-aria-components/I18nProvider";',
    });
  });

  test.each([
    ["views", "useQuery", "Views present workflow state"],
    ["controllers", "useQueryClient", "Controllers receive data operations"],
    ["controllers", "useMutation", undefined],
  ])("checks infrastructure ownership in %s for %s", async (role, name, message) => {
    await check(
      {
        [`interfaces/product/src/features/example/${role}/probe.ts`]: `import { ${name} } from "@tanstack/react-query"; export { ${name} };`,
      },
      message,
    );
  });

  test.each(["useNavigate", "useRouter"])(
    "keeps %s navigation in controllers or composition",
    async (name) => {
      await check(
        { [source]: `export { ${name} } from "@tanstack/react-router";` },
        "Navigation after an action belongs in its controller",
      );
    },
  );

  test("new business packages inherit pure dependency restrictions without registration", async () => {
    await check(
      {
        ...newFiles,
        [`${newRoot}/src/api/probe.ts`]:
          'export type { Value } from "@merit/contacts/domain"; export const read = () => import("node:fs");',
      },
      "Pure business code may use only approved browser-safe dependencies",
    );
  });

  test("demo cleanup calls the application file maintenance command", async () => {
    await check({
      ...extractedCapabilityFiles,
      "app/src/server/demo/demo-cleanup.server.ts":
        'export { value } from "@merit/applications/server/maintenance";',
    });
  });

  test("web requests cannot call the application file maintenance command", async () => {
    await check(
      {
        ...extractedCapabilityFiles,
        "app/src/server/application-pdfs/http.server.ts":
          'export { value } from "@merit/applications/server/maintenance";',
      },
      crossCapabilityMessage,
    );
  });

  test("other application server files cannot import the application assembly", async () => {
    await check(
      {
        ...extractedCapabilityFiles,
        "app/src/server/application-pdfs/http.server.ts":
          'export { value } from "@merit/applications/server";',
      },
      crossCapabilityMessage,
    );
  });

  test("extracted capabilities compose downstream reads and injected lifecycle contracts", async () => {
    await check({
      ...extractedCapabilityFiles,
      "capabilities/reviews/business/src/server/persistence/projections.ts":
        'export { value as material } from "@merit/applications/scope"; export { value as criteria } from "@merit/rounds/scope";',
      "capabilities/recommendations/business/src/server/commands/probe.ts":
        'export { value } from "@merit/applications/locks";',
      "capabilities/grantmaking/business/src/server/persistence/queries/probe.ts":
        'export { value as reviews } from "@merit/reviews/scope"; export { value as recommendation } from "@merit/recommendations/scope";',
      "capabilities/reviews/business/src/server/persistence/commands/probe.ts":
        'export type { Value } from "@merit/applications/server/grant-work";',
      "capabilities/recommendations/business/src/server/persistence/commands/probe.ts":
        'export type { Value } from "@merit/applications/server/grant-work";',
      "capabilities/applications/business/src/server/grant-work.ts":
        'export type { Value } from "../domain/model";',
      "app/src/server/services.server.ts":
        'export { value as rounds } from "@merit/rounds/server"; export { value as applications } from "@merit/applications/server"; export { value as reviews } from "@merit/reviews/server"; export { value as recommendations } from "@merit/recommendations/server"; export { value as reviewWork } from "@merit/reviews/server/integrations"; export { value as recommendationWork } from "@merit/recommendations/server/integrations";',
    });
  });

  // Downstream owners supply their own lifecycle work; composition cannot relay it.
  test.each(["@merit/reviews/server/integrations", "@merit/recommendations/server/integrations"])(
    "grantmaking command persistence cannot import %s",
    async (source) => {
      await check(
        {
          ...extractedCapabilityFiles,
          "capabilities/grantmaking/business/src/server/persistence/commands/probe.ts": `export { value } from "${source}";`,
        },
        crossCapabilityMessage,
      );
    },
  );
  test.each([
    ["rounds", "@merit/applications/schema"],
    ["applications", "@merit/reviews/schema"],
    ["applications", "@merit/recommendations/scope"],
    ["reviews", "@merit/recommendations/scope"],
    ["recommendations", "@merit/reviews/scope"],
  ])("%s cannot import upstream implementation %s", async (name, source) => {
    await check(
      {
        ...extractedCapabilityFiles,
        [`capabilities/${name}/business/src/server/persistence/probe.ts`]: `export { value } from "${source}"; export type { Value } from "${source}";`,
      },
      crossCapabilityMessage,
    );
  });

  test("capability direction covers business, web, and AI packages", async () => {
    const report = await check(
      {
        ...extractedCapabilityFiles,
        "capabilities/reviews/web/package.json": JSON.stringify({
          name: "@merit/reviews-web",
          type: "module",
          exports: { ".": "./src/index.ts" },
        }),
        "capabilities/reviews/web/src/index.ts": "export const judgment = 1;",
        "capabilities/reviews/ai/package.json": JSON.stringify({
          name: "@merit/reviews-ai",
          type: "module",
          exports: { ".": "./src/tools.ts" },
        }),
        "capabilities/reviews/ai/src/tools.ts": "export const tools = 1;",
        "capabilities/grantmaking/ai/package.json": JSON.stringify({
          name: "@merit/grantmaking-ai",
          type: "module",
          exports: { ".": "./src/index.ts" },
        }),
        "capabilities/grantmaking/ai/src/index.ts": "export const tools = 1;",
        "capabilities/recommendations/business/src/domain/probe.ts":
          'export type { Value } from "@merit/reviews/domain";',
        "capabilities/recommendations/web/src/probe-business.ts":
          'export type { Value } from "@merit/reviews/domain";',
        "capabilities/recommendations/web/src/probe-web.ts":
          'export { judgment } from "@merit/reviews-web";',
        "capabilities/recommendations/ai/src/probe.ts":
          'export { tools } from "@merit/grantmaking-ai";',
        "capabilities/recommendations/ai/src/probe-web.ts":
          'export { judgment } from "@merit/reviews-web";',
        "capabilities/recommendations/business/src/probe-ai.ts":
          'export { tools } from "@merit/reviews-ai";',
        "capabilities/recommendations/web/src/probe-ai.ts":
          'export { tools } from "@merit/reviews-ai";',
        "capabilities/recommendations/web/src/allowed.ts":
          'export type { Value as Round } from "@merit/rounds/domain"; export type { Value } from "@merit/recommendations/domain";',
        "capabilities/recommendations/web/tests/scenario.integration.ts":
          'export { judgment } from "@merit/reviews-web";',
      },
      crossCapabilityMessage,
    );

    expect(report.diagnostics.map(({ filename }) => filename).toSorted()).toEqual([
      "capabilities/recommendations/ai/src/probe-web.ts",
      "capabilities/recommendations/ai/src/probe.ts",
      "capabilities/recommendations/business/src/domain/probe.ts",
      "capabilities/recommendations/business/src/probe-ai.ts",
      "capabilities/recommendations/web/src/probe-ai.ts",
      "capabilities/recommendations/web/src/probe-business.ts",
      "capabilities/recommendations/web/src/probe-web.ts",
    ]);
    for (const { filename, message, help } of report.diagnostics) {
      expect(`${message} ${help ?? ""}`, filename).toContain(crossCapabilityMessage);
    }
  });

  test.each([
    [
      "capabilities/reviews/business/src/server/persistence/projections.test.ts",
      "@merit/recommendations/scope",
      extractedCapabilityFiles,
    ],
    [
      "capabilities/audit/business/src/server/persistence/queries/probe.test.ts",
      "@merit/organizations/schema",
      auditFiles,
    ],
  ])("colocated test %s cannot import restricted capability %s", async (path, source, files) => {
    await check(
      {
        ...files,
        [path]: `export { value } from "${source}";`,
      },
      crossCapabilityMessage,
    );
  });

  test("composition tests keep cross-capability access across upstream and audit boundaries", async () => {
    await check({
      ...extractedCapabilityFiles,
      ...auditFiles,
      "capabilities/reviews/business/tests/scenario.integration.ts":
        'export { value } from "@merit/recommendations/scope";',
      "capabilities/audit/business/tests/scenario.integration.ts":
        'export { value } from "@merit/organizations/schema";',
    });
  });
  test("lifecycle contracts cannot import their persistence implementation", async () => {
    await check(
      {
        ...extractedCapabilityFiles,
        "capabilities/applications/business/src/server/grant-work.ts":
          'export type { Value } from "./persistence/schema";',
      },
      "Business grant-work cannot",
    );
  });

  test(
    "recommendation record codecs share pure round validation without importing round persistence",
    async () => {
      await check({
        ...extractedCapabilityFiles,
        "capabilities/recommendations/business/src/domain/encoding.ts":
          'export { value } from "@merit/rounds/domain";',
      });
      await check(
        {
          ...extractedCapabilityFiles,
          "capabilities/recommendations/business/src/domain/encoding.ts":
            'export { value } from "@merit/rounds/schema";',
        },
        "Business rules and contracts cannot depend on UI or infrastructure",
      );
    },
    checkTimeout(2),
  );

  test(
    "grantmaking readers and demo seeding use Applications' owned history codec",
    async () => {
      await check({
        ...extractedCapabilityFiles,
        "capabilities/grantmaking/business/src/server/queries/probe.ts":
          'export { value as history } from "@merit/applications/history";',
        "capabilities/grantmaking/business/src/server/demo.ts":
          'export { value } from "@merit/applications/history";',
      });
      await check(
        {
          ...extractedCapabilityFiles,
          "capabilities/grantmaking/business/src/server/commands/probe.ts":
            'export { value } from "@merit/applications/history";',
        },
        crossCapabilityMessage,
      );
    },
    checkTimeout(2),
  );
  test(
    "isolates posthog-js inside foundation/analytics",
    async () => {
      await check({
        "foundation/analytics/src/posthog.ts": 'export { posthog } from "posthog-js";',
      });
      await check(
        {
          "interfaces/product/src/probe.ts": 'export { posthog } from "posthog-js";',
        },
        "PostHog belongs in foundation/analytics",
      );
    },
    checkTimeout(2),
  );

  test.each([
    ["app/src/server.ts", "./worker/activity", "export { activity }"],
    ["app/src/server/probe.server.ts", "../worker/activity", "export type { Input }"],
  ])("prevents %s from importing worker code", async (path, source, reExport) => {
    await check(
      {
        "app/src/worker/activity.ts": "export const activity = 1; export type Input = string;",
        [path]: `${reExport} from "${source}";`,
      },
      "Application server code uses shared workflow contracts and settings",
    );
  });

  describe("workflow modules", () => {
    const workflow = "app/src/worker/probe.workflow.ts";
    const sandboxMessage = "Workflow code is deterministic and sandboxed";
    const sibling = {
      "app/src/worker/helper.workflow.ts": "export const helper = 1;",
      "app/src/worker/activities.ts": "export const activity = async () => 1;",
    };

    test(
      "permits the workflow API, sibling workflows, activity types, and pure code",
      async () => {
        await check({
          ...sibling,
          [workflow]: [
            'import { proxyActivities } from "@temporalio/workflow";',
            'import { helper } from "./helper.workflow.ts";',
            'import type * as activities from "./activities.ts";',
            'import type { Value } from "@merit/contacts/domain";',
            'import { value } from "@merit/contacts/domain";',
            "export const run = () => [proxyActivities<typeof activities>({}), helper, value] as const;",
            "export type Kept = Value;",
          ].join("\n"),
        });
      },
      checkTimeout(),
    );

    test.each([
      ["node:fs", 'export { readFileSync } from "node:fs";'],
      ["a Node.js built-in without a prefix", 'export { readFileSync } from "fs";'],
      ["an npm package", 'export { z } from "zod";'],
      ["the database", 'export { drizzle } from "drizzle-orm";'],
      ["process", 'export { env } from "node:process";'],
    ])(
      "rejects %s",
      async (_name, source) => {
        await check({ [workflow]: source }, sandboxMessage);
      },
      checkTimeout(),
    );

    test.each([
      ["a capability server entry", 'export { server } from "@merit/contacts/server";'],
      ["a non-workflow module's values", 'export { activity } from "./activities.ts";'],
    ])(
      "rejects %s",
      async (_name, source) => {
        await check({ ...sibling, [workflow]: source }, sandboxMessage);
      },
      checkTimeout(),
    );

    test(
      "applies the same rule inside a capability's server source",
      async () => {
        await check(
          {
            "capabilities/contacts/business/src/server/probe.workflow.ts":
              'export { readFileSync } from "node:fs";',
          },
          sandboxMessage,
        );
      },
      checkTimeout(),
    );

    test(
      "does not restrict ordinary server files",
      async () => {
        await check({ "app/src/worker/main.ts": 'export { readFileSync } from "node:fs";' });
      },
      checkTimeout(),
    );
  });

  test(
    "isolates Temporal connections, clients, and workers inside foundation/workflows",
    async () => {
      await check({
        "foundation/workflows/src/probe.ts": 'export { Client } from "@temporalio/client";',
      });
      await check(
        { "app/src/worker/probe.ts": 'export { Client } from "@temporalio/client";' },
        "belong in foundation/workflows",
      );
    },
    checkTimeout(2),
  );

  test.each(["foundation/workflows/src/probe.ts", "app/src/worker/probe.ts"])(
    "forbids the Temporal test server package in %s",
    async (path) => {
      await check(
        { [path]: 'export { TestWorkflowEnvironment } from "@temporalio/testing";' },
        "downloads an unpinned Temporal server",
      );
    },
    checkTimeout(),
  );
});
