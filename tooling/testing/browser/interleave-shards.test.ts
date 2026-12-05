import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test, vi } from "vite-plus/test";

const listTests = async (directory: string, ...args: string[]) => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      fileURLToPath(import.meta.resolve("@playwright/test/cli")),
      "test",
      "--config=playwright.config.ts",
      "--list",
      ...args,
    ],
    {
      cwd: fileURLToPath(new URL(directory, import.meta.url)),
      // Parallel shard discovery must leave the job's report files alone.
      env: { ...process.env, MERIT_CI_REPORT_DIR: "" },
    },
  );
  return stdout
    .split("\n")
    .filter((line) => line.startsWith("  ["))
    .map((line) => line.replace(/:\d+:\d+ › /, " › "));
};

test("interleaved shards each cover several browsers and together run every test once", async () => {
  const list = (...shard: string[]) =>
    listTests(
      "../",
      "--reporter=list,./browser/interleave-shards.ts",
      "--grep=@cross-browser",
      ...shard,
    );

  const [all, first, second] = await Promise.all([
    list(),
    list("--shard=1/2"),
    list("--shard=2/2"),
  ]);
  expect([...first, ...second].sort()).toEqual(all.sort());
  for (const shard of [first, second]) {
    expect(shard.some((line) => line.includes("[desktop]"))).toBe(true);
    expect(shard.some((line) => line.includes("[webkit-mobile]"))).toBe(true);
  }
}, 30_000);

test("Storybook gives each Chromium shard an even share of the wrap sweep at both widths", async ({
  onTestFinished,
}) => {
  const reportDir = mkdtempSync(join(tmpdir(), "merit-shard-discovery-"));
  vi.stubEnv("CI", "1");
  vi.stubEnv("MERIT_CI_REPORT_DIR", reportDir);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(reportDir, { recursive: true, force: true });
  });

  const list = (...shard: string[]) =>
    listTests("../../storybook/", "--project=desktop", "--project=mobile", ...shard);

  const [all, ...shards] = await Promise.all([
    list(),
    list("--shard=1/4"),
    list("--shard=2/4"),
    list("--shard=3/4"),
    list("--shard=4/4"),
  ]);
  expect(readdirSync(reportDir)).toEqual([]);
  expect(shards.flat().sort()).toEqual(all.sort());

  const sweep = (tests: string[]) =>
    tests.filter((line) =>
      line.includes(" › no header or panel action wraps in any feature or pattern story › "),
    );

  const sweepsByProject = (tests: string[], project: string) =>
    sweep(tests).filter((line) => line.startsWith(`  [${project}]`));

  for (const project of ["desktop", "mobile"]) {
    expect(sweepsByProject(all, project)).toHaveLength(18);
    const counts = shards.map((shard) => sweepsByProject(shard, project).length);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
  }
  for (const shard of shards) {
    expect(sweep(shard)).toHaveLength(9);
  }
}, 30_000);
