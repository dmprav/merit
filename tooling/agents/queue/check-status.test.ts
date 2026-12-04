import { describe, expect, test } from "vite-plus/test";

import {
  hasPassedRequiredCheck,
  normalizeRestChecks,
  normalizeStatusCheckRollup,
} from "./check-status.ts";

describe("check normalization", () => {
  test("normalizes rolled-up checks and pending contexts", () => {
    expect(normalizeStatusCheckRollup(null)).toEqual([]);
    expect(
      normalizeStatusCheckRollup([
        { context: "verify", state: "EXPECTED" },
        { context: "CodeQL", state: "SUCCESS" },
      ]),
    ).toEqual([
      { name: "verify", status: "IN_PROGRESS", conclusion: null },
      { name: "CodeQL", status: "COMPLETED", conclusion: "SUCCESS" },
    ]);
  });

  test("deduplicates REST check runs by latest id per name and merges commit statuses", () => {
    expect(
      normalizeRestChecks({
        checkRuns: [
          { id: 100, name: "browser-storybook (4/5)", status: "completed", conclusion: "failure" },
          { id: 200, name: "browser-storybook (4/5)", status: "completed", conclusion: "success" },
          { id: 205, name: "verify", status: "completed", conclusion: "success" },
        ],
        statuses: [{ context: "CodeRabbit", state: "pending" }],
      }),
    ).toEqual([
      { name: "browser-storybook (4/5)", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: "verify", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: "CodeRabbit", status: "IN_PROGRESS", conclusion: null },
    ]);
  });

  test("passes verify only when every result under its name succeeded", () => {
    const passed = (statuses: Array<{ context: string; state: string }>) =>
      hasPassedRequiredCheck(
        normalizeRestChecks({
          checkRuns: [{ id: 1, name: "verify", status: "completed", conclusion: "success" }],
          statuses,
        }),
      );

    expect(passed([])).toBe(true);
    expect(passed([{ context: "verify", state: "success" }])).toBe(true);
    expect(passed([{ context: "verify", state: "failure" }])).toBe(false);
    expect(passed([{ context: "verify", state: "pending" }])).toBe(false);
    expect(hasPassedRequiredCheck([])).toBe(false);
    expect(
      hasPassedRequiredCheck([{ name: "verify", status: "COMPLETED", conclusion: "SKIPPED" }]),
    ).toBe(false);
  });
});
