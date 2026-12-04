import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vite-plus/test";

import {
  SCREENSHOT_BRANCH,
  buildScreenshotRawUrl,
  cleanupPrScreenshotsFromOrphanBranch,
  publishScreenshotsToOrphanBranch,
} from "./branch.ts";

describe("screenshot publishing branch", () => {
  test("builds commit-pinned raw.githubusercontent.com URLs", () => {
    expect(
      buildScreenshotRawUrl({
        repo: "dmprav/merit",
        commitSha: "abc123",
        prNumber: 264,
        filename: "components-button--overview-after.png",
      }),
    ).toBe(
      "https://raw.githubusercontent.com/dmprav/merit/abc123/pr-264/components-button--overview-after.png",
    );
  });

  test("publishes squashed 1-commit orphan branch preserving sibling PRs and cleans up on close", () => {
    const temp = mkdtempSync(join(tmpdir(), "merit-shots-test-"));
    try {
      const bareRemote = join(temp, "remote.git");
      execFileSync("git", ["init", "--bare", "--quiet", bareRemote]);

      const shotA = join(temp, "a.png");
      const shotB = join(temp, "b.png");
      writeFileSync(shotA, "png-a");
      writeFileSync(shotB, "png-b");

      const first = publishScreenshotsToOrphanBranch({
        remoteUrl: bareRemote,
        prNumber: 10,
        files: [{ filename: "story-a.png", sourcePath: shotA }],
      });
      expect(first.commitSha).toMatch(/^[0-9a-f]{40}$/u);

      const second = publishScreenshotsToOrphanBranch({
        remoteUrl: bareRemote,
        prNumber: 20,
        files: [{ filename: "story-b.png", sourcePath: shotB }],
      });
      expect(second.commitSha).toMatch(/^[0-9a-f]{40}$/u);

      const commitCount = execFileSync(
        "git",
        ["rev-list", "--count", `refs/heads/${SCREENSHOT_BRANCH}`],
        { cwd: bareRemote, encoding: "utf8" },
      ).trim();
      expect(commitCount).toBe("1");

      const tree = execFileSync(
        "git",
        ["ls-tree", "-r", "--name-only", `refs/heads/${SCREENSHOT_BRANCH}`],
        { cwd: bareRemote, encoding: "utf8" },
      )
        .trim()
        .split(/\r?\n/)
        .sort();
      expect(tree).toEqual(["pr-10/story-a.png", "pr-20/story-b.png"]);

      expect(cleanupPrScreenshotsFromOrphanBranch({ remoteUrl: bareRemote, prNumber: 10 })).toEqual(
        { action: "updated" },
      );
      const remaining = execFileSync(
        "git",
        ["ls-tree", "-r", "--name-only", `refs/heads/${SCREENSHOT_BRANCH}`],
        { cwd: bareRemote, encoding: "utf8" },
      ).trim();
      expect(remaining).toBe("pr-20/story-b.png");

      expect(
        cleanupPrScreenshotsFromOrphanBranch({ remoteUrl: bareRemote, prNumber: 999 }),
      ).toEqual({ action: "noop" });

      expect(cleanupPrScreenshotsFromOrphanBranch({ remoteUrl: bareRemote, prNumber: 20 })).toEqual(
        { action: "deleted" },
      );
      const refs = execFileSync("git", ["for-each-ref"], {
        cwd: bareRemote,
        encoding: "utf8",
      }).trim();
      expect(refs).toBe("");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test("fails loudly on unreachable remotes instead of misclassifying as a missing branch", () => {
    const temp = mkdtempSync(join(tmpdir(), "merit-shots-err-"));
    try {
      const shot = join(temp, "a.png");
      writeFileSync(shot, "png-a");
      const missingRemote = join(temp, "does-not-exist.git");

      expect(() =>
        publishScreenshotsToOrphanBranch({
          remoteUrl: missingRemote,
          prNumber: 10,
          files: [{ filename: "a.png", sourcePath: shot }],
        }),
      ).toThrow(/Failed to push screenshots/);

      expect(() =>
        cleanupPrScreenshotsFromOrphanBranch({
          remoteUrl: missingRemote,
          prNumber: 10,
        }),
      ).toThrow(/Failed to clean screenshots/);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
