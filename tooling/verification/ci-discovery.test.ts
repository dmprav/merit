import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { loadConfigFromFile } from "vite-plus";
import { assert, expect, test } from "vite-plus/test";
import { z } from "zod";

import { runGit } from "../git.ts";
import { REPO_ROOT } from "../paths.ts";

const listFiles = (cwd: string, filters: string[]) => {
  const output = execFileSync(
    join(REPO_ROOT, "node_modules/.bin/vp"),
    ["test", "list", ...filters, "--filesOnly", "--json"],
    { cwd, encoding: "utf8" },
  );
  const files = z.array(z.object({ file: z.string() })).parse(JSON.parse(output));
  return files.map(({ file }) => file);
};

const collectTaskFiles = async (cwd: string, taskName: string) => {
  const config = await loadConfigFromFile(
    { command: "serve", mode: "test" },
    join(cwd, "vite.config.ts"),
  );
  const tasks = config?.config.run?.tasks;
  assert(tasks);

  const commands = [];
  // Set iteration visits tasks added by their callers and processes each one once.
  const reachable = new Set([taskName]);
  for (const name of reachable) {
    const task = tasks[name];
    assert(task);
    const definition = typeof task === "object" && !Array.isArray(task) ? task : { command: task };
    for (const dep of definition.dependsOn ?? []) {
      assert(typeof dep === "string");
      reachable.add(dep);
    }
    for (const command of [definition.command ?? []].flat()) {
      const child = /^vp run ([\w:-]+)$/.exec(command)?.[1];
      if (child) {
        reachable.add(child);
      }
      commands.push(command);
    }
  }
  return commands
    .filter((command) => /^vp test(?: |$)/.test(command))
    .flatMap((command) => listFiles(cwd, command.split(" ").slice(2)));
};

test("every tooling unit test is collected by a CI suite", async () => {
  // Package CI invokes each package's test task, while the root ready stages own the other suites.
  const collected = new Set([
    ...(await collectTaskFiles(REPO_ROOT, "ready")),
    ...(await collectTaskFiles(join(REPO_ROOT, "tooling/checkly"), "test")),
    ...(await collectTaskFiles(join(REPO_ROOT, "tooling/evals"), "test")),
    ...(await collectTaskFiles(join(REPO_ROOT, "tooling/testing"), "test")),
  ]);
  const tracked = runGit(REPO_ROOT, [
    "ls-files",
    "-co",
    "--exclude-standard",
    "-z",
    "--",
    "tooling",
  ])
    .split("\0")
    .filter((file) => /\.test\.tsx?$/.test(file) && existsSync(join(REPO_ROOT, file)));
  expect(tracked.filter((file) => !collected.has(join(REPO_ROOT, file)))).toEqual([]);
}, 60_000);

test("new tests are discovered by their owning suites", ({ onTestFinished }) => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), "merit-test-discovery-")));
  onTestFinished(() => rmSync(fixture, { recursive: true, force: true }));

  const write = (path: string, source = "") => {
    const file = join(fixture, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
    return file;
  };

  const integration = write("foundation/db/tests/example.integration.ts");
  const unit = write("foundation/forms/src/example.test.ts");
  const nested = write("tooling/testing/database/example.test.ts");
  const nodeTsx = write("tooling/testing/browser/example.test.tsx");
  const ui = write("tooling/testing/ui/nested/example.test.tsx");
  const browser = join(fixture, "app/tests/browser");
  const spec = 'import { test } from "@playwright/test"; test("probe", () => {});';
  write("app/tests/browser/example.spec.ts", spec);
  write("app/tests/browser/feature/application.spec.ts", spec);
  write("app/tests/browser/application.demo.spec.ts", spec);
  symlinkSync(join(REPO_ROOT, "app/node_modules"), join(fixture, "app/node_modules"), "dir");

  const collect = (pkg: string, config: string, ...filters: string[]) =>
    listFiles(REPO_ROOT, [
      "--root",
      join(fixture, pkg),
      "--config",
      join(REPO_ROOT, pkg, config),
      ...filters,
    ]);

  expect(collect("app", "vitest.integration.config.ts")).toEqual([integration]);
  expect(collect("foundation/forms", "vite.config.ts")).toEqual([unit]);
  expect(collect("tooling/testing", "vite.config.ts", "--project=node").sort()).toEqual(
    [nodeTsx, nested].sort(),
  );
  expect(collect("tooling/testing", "vite.config.ts", "--project=ui")).toEqual([ui]);

  // Playwright resolves testDir relative to its entry config. Load the real suites from the fixture.
  for (const [config, included, excluded] of [
    [
      "workspace.playwright.config.ts",
      ["example.spec.ts", "feature/application.spec.ts"],
      ["application.demo.spec.ts"],
    ],
    [
      "playwright.config.ts",
      ["application.demo.spec.ts"],
      ["example.spec.ts", "feature/application.spec.ts"],
    ],
  ] as const) {
    const entry = write(
      "app/tests/browser/probe.config.mts",
      `export { default } from ${JSON.stringify(join(REPO_ROOT, "app/tests/browser", config))};`,
    );
    const listing = execFileSync(
      join(REPO_ROOT, "app/node_modules/.bin/playwright"),
      ["test", "--config", entry, "--list", "--project=desktop"],
      { cwd: browser, encoding: "utf8" },
    );
    for (const file of included) {
      expect(listing).toContain(file);
    }
    for (const file of excluded) {
      expect(listing).not.toContain(file);
    }
  }
}, 30_000);
