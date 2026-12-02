import { readFileSync } from "node:fs";

import { expect, it } from "vite-plus/test";

import { serverEventCounts } from "../src/server-events";

it("documents the counting rule for every server event", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const table = readme.split(/\r?\n\s*\r?\n/).find((block) => /^\|\s*Event\s*\|/.test(block));
  const rows = table
    ?.split(/\r?\n/)
    .slice(2)
    .map((row) =>
      row
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
  const expected = Object.entries(serverEventCounts).map(([event, rule]) => [`\`${event}\``, rule]);

  expect(rows).toEqual(expect.arrayContaining(expected));
  expect(rows).toHaveLength(expected.length);
});
