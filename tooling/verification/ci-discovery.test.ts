import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";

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
  return files.map(({ file }) => relative(REPO_ROOT, file));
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
  expect(tracked.filter((file) => !collected.has(file))).toEqual([]);
}, 60_000);
