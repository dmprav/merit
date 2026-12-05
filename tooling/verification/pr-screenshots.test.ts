import { join } from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { parseCleanupArgs, parsePublishArgs } from "./pr-screenshots.ts";

describe("pr-screenshots", () => {
  test("reads each command's flags strictly, with CI's environment as the fallback", () => {
    const publishArgs = ["--capture-dir", "capture-dir"];
    expect(
      parsePublishArgs(publishArgs, { PR_NUMBER: "12", GITHUB_REPOSITORY: "dmprav/merit" }),
    ).toMatchObject({
      prNumber: 12,
      repo: "dmprav/merit",
      outManifest: join("capture-dir", "manifest.json"),
    });
    expect(() => parsePublishArgs(publishArgs, { GITHUB_REPOSITORY: "dmprav/merit" })).toThrow(
      "publish requires --pr",
    );
    expect(() =>
      parsePublishArgs([], { PR_NUMBER: "12", GITHUB_REPOSITORY: "dmprav/merit" }),
    ).toThrow("--capture-dir");
    expect(() => parsePublishArgs([...publishArgs, "--omitted", "1"], {})).toThrow();

    expect(parseCleanupArgs([], { PR_NUMBER: "9" })).toBe(9);
    expect(parseCleanupArgs(["--pr", "10"], { PR_NUMBER: "9" })).toBe(10);
    expect(() => parseCleanupArgs([], {})).toThrow("cleanup requires --pr or PR_NUMBER.");
    expect(() => parseCleanupArgs(["--pr", "NaN"], {})).toThrow("--pr must be a whole number");
  });
});
