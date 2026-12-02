import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test } from "vite-plus/test";

test("interleaved shards each cover several browsers and together run every test once", async () => {
  const listTests = async (...shard: string[]) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(import.meta.resolve("@playwright/test/cli")),
        "test",
        "--config=playwright.config.ts",
        "--list",
        "--reporter=list,./browser/interleave-shards.ts",
        "--grep=@cross-browser",
        ...shard,
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)) },
    );
    return stdout.split("\n").filter((line) => line.startsWith("  ["));
  };

  const [all, first, second] = await Promise.all([
    listTests(),
    listTests("--shard=1/2"),
    listTests("--shard=2/2"),
  ]);
  expect([...first, ...second].sort()).toEqual(all.sort());
  for (const shard of [first, second]) {
    expect(shard.some((line) => line.includes("[desktop]"))).toBe(true);
    expect(shard.some((line) => line.includes("[webkit-mobile]"))).toBe(true);
  }
}, 30_000);
