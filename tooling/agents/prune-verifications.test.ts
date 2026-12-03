import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, test } from "vite-plus/test";

import {
  type GhRunner,
  parsePruneCliArgs,
  readLastScoutedPr,
  RETENTION_DAYS,
  selectPrunableVerifications,
} from "./prune-verifications.ts";
import {
  readLegacyRecordsLastPrNumber,
  readRunsRecordsLastPrNumber,
} from "./scout/state-marker.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const importSpecifiers = (source: string) =>
  [
    ...source.matchAll(
      /^(?:import|export)\s(?:[^;"']*?\sfrom\s)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)|\brequire\s*\(\s*["']([^"']+)/gm,
    ),
  ].map((match) => match[1] ?? match[2] ?? match[3] ?? "");

/** Walks relative imports from `entry` and lists each specifier that needs installed dependencies. */
const findNonBuiltinImports = (entry: string) => {
  const visited = new Set<string>();
  const violations: string[] = [];
  const pending = [entry];
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    if (visited.has(path)) {
      continue;
    }
    visited.add(path);
    for (const specifier of importSpecifiers(readFileSync(path, "utf8"))) {
      if (specifier.startsWith("node:")) {
        continue;
      }
      const target = specifier.startsWith(".")
        ? fileURLToPath(new URL(specifier, pathToFileURL(path)))
        : null;
      if (target === null) {
        violations.push(`${path}: ${specifier}`);
      } else if (!existsSync(target)) {
        violations.push(`${path}: ${specifier} (unresolvable without a bundler)`);
      } else {
        pending.push(target);
      }
    }
  }
  return { visited, violations };
};

describe("prune-verifications", () => {
  test.each(["prune-verifications.ts", "publish-pruned-verifications.ts"])(
    "%s reaches only Node built-ins so the pruning workflow runs without pnpm install",
    (entry) => {
      const { visited, violations } = findNonBuiltinImports(
        fileURLToPath(new URL(`./${entry}`, import.meta.url)),
      );

      expect(visited.size).toBeGreaterThan(1);
      expect(violations).toEqual([]);
    },
  );

  test("collects static, side-effect, re-export, and dynamic imports", () => {
    expect(
      importSpecifiers(
        [
          'import { a } from "node:fs";',
          'import "zod";',
          'import "./side.ts";',
          'import type { B } from "./b.ts";',
          'export { c } from "./c.ts";',
          'const d = await import("dep");',
          'const e = require("legacy");',
        ].join("\n"),
      ),
    ).toEqual(["node:fs", "zod", "./side.ts", "./b.ts", "./c.ts", "dep", "legacy"]);
  });

  test("validates CLI arguments strictly and rejects malformed values or unknown flags", () => {
    expect(parsePruneCliArgs([])).toEqual({
      pathsOnly: false,
      retentionDays: RETENTION_DAYS,
      ref: "HEAD",
    });
    expect(
      parsePruneCliArgs(["--paths", "--retention-days", "45", "--ref", "origin/main"]),
    ).toEqual({
      pathsOnly: true,
      retentionDays: 45,
      ref: "origin/main",
    });

    expect(() => parsePruneCliArgs(["--path"])).toThrow(/Unknown option '--path'/);
    expect(() => parsePruneCliArgs(["--retention-days"])).toThrow(
      /Option '--retention-days <value>' argument missing/,
    );
    expect(() => parsePruneCliArgs(["--retention-days", "0"])).toThrow(/positive integer/);
    expect(() => parsePruneCliArgs(["--retention-days", "30abc"])).toThrow(/positive integer/);
    expect(() => parsePruneCliArgs(["--retention-days", "14.5"])).toThrow(/positive integer/);
    expect(() => parsePruneCliArgs(["--retention-days", "-5"])).toThrow(/argument is ambiguous/);
    expect(() => parsePruneCliArgs(["--ref"])).toThrow(/Option '--ref <value>' argument missing/);
    expect(() => parsePruneCliArgs(["--ref", "--paths"])).toThrow(/argument is ambiguous/);
    expect(() => parsePruneCliArgs(["--ref="])).toThrow(/non-empty git revision/);
    expect(() => parsePruneCliArgs(["--paths", "extra"])).toThrow(/Unexpected argument 'extra'/);
  });

  describe("legacy body marker", () => {
    const marker = (state: unknown) => `<!-- merit-scout-state: ${JSON.stringify(state)} -->`;

    const cursor = (lastPrNumber: unknown) => ({ lastPrNumber, lastRunAt: "2026-11-22T00:00:00Z" });

    test("reads records.lastPrNumber, falling back to the old verification-flakes cursor, and fails closed", () => {
      expect(readLegacyRecordsLastPrNumber("no marker here")).toBeNull();
      expect(readLegacyRecordsLastPrNumber("<!-- merit-scout-state: {broken -->")).toBeNull();
      expect(
        readLegacyRecordsLastPrNumber(marker({ docs: { lastRunAt: "2026-11-22T00:00:00Z" } })),
      ).toBeNull();
      for (const lastPrNumber of [0, -5, 215.5, "223"]) {
        expect(readLegacyRecordsLastPrNumber(marker({ records: cursor(lastPrNumber) }))).toBeNull();
        expect(
          readLegacyRecordsLastPrNumber(marker({ "verification-flakes": { lastPrNumber } })),
        ).toBeNull();
      }
      expect(readLegacyRecordsLastPrNumber(marker({ records: cursor(240) }))).toBe(240);
      expect(
        readLegacyRecordsLastPrNumber(marker({ "verification-flakes": { lastPrNumber: 223 } })),
      ).toBe(223);
      expect(
        readLegacyRecordsLastPrNumber(
          marker({ records: cursor(240), "verification-flakes": { lastPrNumber: 223 } }),
        ),
      ).toBe(240);
    });

    test("does not trust a records cursor the scout would reject", () => {
      // No lastRunAt or startedAt: the scout drops this cursor, so the pull request is not trusted.
      expect(readLegacyRecordsLastPrNumber(marker({ records: { lastPrNumber: 240 } }))).toBeNull();
      expect(
        readLegacyRecordsLastPrNumber(
          marker({ records: { lastPrNumber: 240 }, "verification-flakes": { lastPrNumber: 223 } }),
        ),
      ).toBe(223);
    });
  });

  describe("state comment runs", () => {
    const cursor = (lastPrNumber: unknown) => ({ lastPrNumber, lastRunAt: "2026-11-22T00:00:00Z" });

    test("reads records.lastPrNumber", () => {
      expect(readRunsRecordsLastPrNumber({ records: cursor(260) })).toBe(260);
    });

    test.each([
      ["no records cursor", { "change-batch": cursor(1) }],
      ["a records cursor without lastRunAt or startedAt", { records: { lastPrNumber: 260 } }],
      ["a records cursor with a short date", { records: { lastPrNumber: 260, lastRunAt: "x" } }],
      ["a zero pull request", { records: cursor(0) }],
      ["a fractional pull request", { records: cursor(2.5) }],
      ["a string pull request", { records: cursor("260") }],
      ["a records cursor that is not an object", { records: 260 }],
      ["another run's cursor that is not an object", { records: cursor(260), "area:docs": 7 }],
      [
        "another run's cursor without lastRunAt or startedAt",
        { records: cursor(260), "change-batch": { lastCommitSha: "abcdef12" } },
      ],
      ["a key that is not a run id", { records: cursor(260), docs: cursor(1) }],
    ])("ignores %s", (_name, runs) => {
      expect(readRunsRecordsLastPrNumber(runs)).toBeNull();
    });
  });

  describe("reading the last scouted pull request", () => {
    const legacyBody = `<!-- merit-scout-state: ${JSON.stringify({
      records: { lastPrNumber: 240, lastRunAt: "2026-11-22T00:00:00Z" },
    })} -->`;

    const issueView = JSON.stringify({
      state: "open",
      title: "chore: agent scout state",
      body: legacyBody,
    });

    const stateComment = (
      id: number,
      parent: number | null,
      state: unknown,
      overrides: { authorAssociation?: string; footer?: boolean } = {},
    ) => ({
      id,
      author_association: overrides.authorAssociation ?? "OWNER",
      body: `Scout state.\n\n<!-- merit-scout-state-v2: ${JSON.stringify({ seq: 1, parent, state })} -->${
        overrides.footer === false ? "" : "\n\n_Generated by [Claude Code](https://claude.ai/code)_"
      }`,
    });

    /** A `gh` with these comments on the state issue (two pages, as `--slurp` returns them), and its legacy body. */
    const fakeGh = (comments: unknown[]) => {
      const calls: string[] = [];

      const gh: GhRunner = (args) => {
        calls.push(args.join(" "));
        if (args[0] === "api" && args.some((arg) => arg.includes("/issues/219/comments"))) {
          return JSON.stringify([comments.slice(0, 1), comments.slice(1)]);
        }
        if (args[0] === "api" && args[1] === "repos/{owner}/{repo}/issues/219") {
          return issueView;
        }
        throw new Error(`unexpected gh ${args.join(" ")}`);
      };

      return { gh, calls };
    };

    const cursor = { lastPrNumber: 260, lastRunAt: "2026-11-28T00:00:00Z" };

    const read = (calls: string[]) =>
      calls.some((call) => call === "api repos/{owner}/{repo}/issues/219");

    test("reads the cursor from the head of the comment chain", () => {
      const { gh, calls } = fakeGh([
        stateComment(10, null, { records: { ...cursor, lastPrNumber: 250 } }),
        stateComment(11, 10, { records: cursor }),
      ]);
      expect(readLastScoutedPr(gh)).toBe(260);
      expect(read(calls)).toBe(false);
    });

    test("follows the earliest write built on each link and ignores a loser, an untrusted author, and an unsigned comment", () => {
      const { gh } = fakeGh([
        stateComment(10, null, { records: { ...cursor, lastPrNumber: 250 } }),
        stateComment(11, 10, { records: cursor }),
        stateComment(12, 10, { records: { ...cursor, lastPrNumber: 999 } }),
        stateComment(
          13,
          11,
          { records: { ...cursor, lastPrNumber: 998 } },
          { authorAssociation: "NONE" },
        ),
        stateComment(14, 11, { records: { ...cursor, lastPrNumber: 997 } }, { footer: false }),
      ]);
      expect(readLastScoutedPr(gh)).toBe(260);
    });

    test("takes the lowest-id child as the head when the comments are listed out of id order", () => {
      const { gh } = fakeGh([
        stateComment(12, 10, { records: { ...cursor, lastPrNumber: 999 } }),
        stateComment(11, 10, { records: cursor }),
        stateComment(10, null, { records: { ...cursor, lastPrNumber: 250 } }),
      ]);
      expect(readLastScoutedPr(gh)).toBe(260);
    });

    test("fails on a trusted, signed comment whose state envelope does not parse", () => {
      const { gh } = fakeGh([
        stateComment(10, null, { records: cursor }),
        {
          id: 11,
          author_association: "OWNER",
          body: "<!-- merit-scout-state-v2: {broken} -->\n\n_Generated by [Claude Code](https://claude.ai/code)_",
        },
      ]);
      expect(() => readLastScoutedPr(gh)).toThrow(/State comment 11 carries/);
    });

    test("falls back to the legacy body marker while no state comment exists", () => {
      const { gh } = fakeGh([
        stateComment(10, null, { records: cursor }, { authorAssociation: "NONE" }),
      ]);
      expect(readLastScoutedPr(gh)).toBe(240);
    });

    test("ignores an invalid records cursor in the head without falling back to the legacy body", () => {
      const { gh, calls } = fakeGh([stateComment(10, null, { records: { lastPrNumber: 260 } })]);
      expect(readLastScoutedPr(gh)).toBeNull();
      expect(read(calls)).toBe(false);
    });

    test("ignores the head when another run's cursor is invalid", () => {
      const { gh } = fakeGh([stateComment(10, null, { records: cursor, "area:docs": 7 })]);
      expect(readLastScoutedPr(gh)).toBeNull();
    });

    test("rethrows a failure instead of reading the legacy body", () => {
      const gh: GhRunner = () => {
        throw Object.assign(new Error("Command failed: gh api"), {
          stderr: "gh: Server Error (HTTP 500)\n",
        });
      };

      expect(() => readLastScoutedPr(gh)).toThrow(/Command failed/);
    });
  });

  test("selects only scouted verification files at or past the retention cutoff, sorted numerically", () => {
    const nowMs = Date.UTC(2026, 11, 1, 6, 0, 0);
    const records = [
      {
        path: "verifications/220.md",
        prNumber: 220,
        lastCommitMs: nowMs - (RETENTION_DAYS + 1) * DAY_MS,
      },
      {
        path: "verifications/205.md",
        prNumber: 205,
        lastCommitMs: nowMs - (RETENTION_DAYS + 5) * DAY_MS,
      },
      {
        path: "verifications/99.md",
        prNumber: 99,
        lastCommitMs: nowMs - RETENTION_DAYS * DAY_MS,
      },
      {
        path: "verifications/210.md",
        prNumber: 210,
        lastCommitMs: nowMs - (RETENTION_DAYS - 1) * DAY_MS,
      },
      {
        path: "verifications/225.md",
        prNumber: 225,
        lastCommitMs: nowMs - 45 * DAY_MS,
      },
      {
        path: "verifications/150.md",
        prNumber: 150,
        lastCommitMs: Number.NaN,
      },
      {
        path: "docs/README.md",
        prNumber: 100,
        lastCommitMs: nowMs - 90 * DAY_MS,
      },
      {
        path: "verifications/200.md",
        prNumber: 201,
        lastCommitMs: nowMs - 90 * DAY_MS,
      },
    ];

    expect(selectPrunableVerifications({ records, lastScoutedPr: null, nowMs })).toEqual([]);
    expect(selectPrunableVerifications({ records, lastScoutedPr: 0, nowMs })).toEqual([]);
    expect(selectPrunableVerifications({ records, lastScoutedPr: 220, nowMs: Number.NaN })).toEqual(
      [],
    );
    expect(
      selectPrunableVerifications({
        records,
        lastScoutedPr: 220,
        nowMs,
        retentionDays: Number.NaN,
      }),
    ).toEqual([]);
    expect(
      selectPrunableVerifications({ records, lastScoutedPr: 220, nowMs, retentionDays: 0 }),
    ).toEqual([]);
    expect(
      selectPrunableVerifications({ records, lastScoutedPr: 220, nowMs, retentionDays: -5 }),
    ).toEqual([]);
    expect(selectPrunableVerifications({ records, lastScoutedPr: 220, nowMs })).toEqual([
      "verifications/99.md",
      "verifications/205.md",
      "verifications/220.md",
    ]);
  });

  test("keeps a scouted record for a week, then prunes it", () => {
    const nowMs = Date.UTC(2026, 11, 1, 6, 0, 0);
    const records = [
      { path: "verifications/10.md", prNumber: 10, lastCommitMs: nowMs - 6 * DAY_MS },
      { path: "verifications/11.md", prNumber: 11, lastCommitMs: nowMs - 8 * DAY_MS },
    ];

    expect(selectPrunableVerifications({ records, lastScoutedPr: 11, nowMs })).toEqual([
      "verifications/11.md",
    ]);
  });
});
