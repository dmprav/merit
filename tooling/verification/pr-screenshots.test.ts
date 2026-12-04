import { describe, expect, test } from "vite-plus/test";

import { MAX_CANDIDATE_STORIES } from "./pr-screenshot/select.ts";
import { parseCleanupArgs, parsePublishArgs, parseSelectArgs } from "./pr-screenshots.ts";

describe("pr-screenshots", () => {
  test("reads each command's flags strictly, with CI's environment as the fallback", () => {
    expect(parseSelectArgs([], {})).toEqual({
      baseRef: "origin/main",
      headRef: "HEAD",
      index: "tooling/storybook/dist/index.json",
      stats: "tooling/storybook/dist/preview-stats.json",
      maxStories: MAX_CANDIDATE_STORIES,
    });
    expect(
      parseSelectArgs(["--max", "3", "--stats", "s.json"], {
        PR_BASE_SHA: "base",
        PR_HEAD_SHA: "head",
      }),
    ).toMatchObject({ baseRef: "base", headRef: "head", stats: "s.json", maxStories: 3 });
    expect(parseSelectArgs([], { PR_BASE_SHA: "", PR_HEAD_SHA: "" })).toMatchObject({
      baseRef: "origin/main",
      headRef: "HEAD",
    });
    expect(() => parseSelectArgs(["--max", "3.5"], {})).toThrow("--max must be a whole number");

    const publishArgs = [
      "--capture",
      "c.json",
      "--selection",
      "s.json",
      "--out-manifest",
      "m.json",
    ];
    expect(
      parsePublishArgs(
        [
          ...publishArgs,
          "--base-index",
          "b.json",
          "--head-index",
          "h.json",
          "--fallback-reason",
          "lockfile",
        ],
        { PR_NUMBER: "12", GITHUB_REPOSITORY: "dmprav/merit" },
      ),
    ).toEqual({
      prNumber: 12,
      repo: "dmprav/merit",
      capture: "c.json",
      selection: "s.json",
      baseIndex: "b.json",
      headIndex: "h.json",
      fallbackReason: "lockfile",
      outManifest: "m.json",
    });
    expect(() => parsePublishArgs(publishArgs, { GITHUB_REPOSITORY: "dmprav/merit" })).toThrow(
      "publish requires --pr",
    );
    expect(() =>
      parsePublishArgs(["--capture", "c.json", "--out-manifest", "m.json", "--pr", "12"], {
        GITHUB_REPOSITORY: "dmprav/merit",
      }),
    ).toThrow("--selection");
    expect(() => parsePublishArgs([...publishArgs, "--omitted", "1"], {})).toThrow();

    expect(parseCleanupArgs([], { PR_NUMBER: "9" })).toBe(9);
    expect(parseCleanupArgs(["--pr", "10"], { PR_NUMBER: "9" })).toBe(10);
    expect(() => parseCleanupArgs([], {})).toThrow("cleanup requires --pr or PR_NUMBER.");
    expect(() => parseCleanupArgs(["--pr", "NaN"], {})).toThrow("--pr must be a whole number");
  });
});
