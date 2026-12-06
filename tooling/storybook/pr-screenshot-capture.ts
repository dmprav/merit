import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { errorMessage, parseCliArgs } from "../cli.ts";
import { runGit } from "../git.ts";
import { REPO_ROOT } from "../paths.ts";
import {
  MAX_CANDIDATE_STORIES,
  prScreenshotCapturePaths,
  selectPrStories,
} from "../verification/pr-screenshots.ts";
import {
  readChangedFiles,
  resolvePrRange,
  touchedPaths,
} from "../verification/verification-record.ts";
import { captureStories } from "./capture-stories.ts";
import { VISUAL_TARGETS } from "./visual-targets.ts";

const buildStorybook = (cwd: string, dist: string, extraArgs: string[] = []) => {
  execFileSync(
    "pnpm",
    [
      "--dir",
      "tooling/storybook",
      "exec",
      "storybook",
      "build",
      "--output-dir",
      dist,
      ...extraArgs,
    ],
    { cwd, stdio: "inherit" },
  );
};

const buildBase = ({
  repoRoot,
  baseRef,
  checkoutRef,
  tmp,
}: {
  repoRoot: string;
  baseRef: string;
  checkoutRef: string;
  tmp: string;
}) => {
  const changed = touchedPaths(readChangedFiles(repoRoot, `${baseRef}..${checkoutRef}`));
  if (changed.some((path) => path === "pnpm-lock.yaml" || path === "pnpm-workspace.yaml")) {
    return { fallbackReason: "dependencies changed" };
  }

  // The clone shares Git objects only. Installing here gives pnpm base-specific workspace links.
  const baseRepo = join(tmp, "base");
  const baseDist = join(tmp, "base-dist");
  runGit(repoRoot, ["clone", "--quiet", "--shared", "--no-checkout", "--", repoRoot, baseRepo]);
  runGit(baseRepo, ["checkout", "--quiet", "--detach", baseRef]);
  try {
    execFileSync("pnpm", ["install", "--frozen-lockfile", "--prefer-offline", "--ignore-scripts"], {
      cwd: baseRepo,
      stdio: "inherit",
    });
    buildStorybook(baseRepo, baseDist);
    return { baseDist };
  } catch (error) {
    console.warn(errorMessage(error));
    return { fallbackReason: "base Storybook build failed" };
  }
};

/** Builds the current checkout; `head` identifies the PR changes to select stories for. */
export const capturePrScreenshots = async ({
  repoRoot,
  base,
  head,
  outDir,
}: {
  repoRoot: string;
  base: string;
  head: string;
  outDir: string;
}): Promise<boolean> => {
  const baseRef = runGit(repoRoot, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${base}^{commit}`,
  ]).trim();
  const headRef = runGit(repoRoot, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${head}^{commit}`,
  ]).trim();
  const checkoutRef = runGit(repoRoot, ["rev-parse", "HEAD"]).trim();
  mkdirSync(dirname(outDir), { recursive: true });
  mkdirSync(outDir);
  const paths = prScreenshotCapturePaths(outDir);
  const tmp = mkdtempSync(join(tmpdir(), "merit-pr-screenshot-capture-"));
  try {
    const headDist = join(tmp, "head-dist");
    buildStorybook(repoRoot, headDist, ["--stats-json"]);
    const selection = selectPrStories(repoRoot, {
      baseRef,
      headRef,
      index: join(headDist, "index.json"),
      stats: join(headDist, "preview-stats.json"),
      maxStories: MAX_CANDIDATE_STORIES,
      priorityStoryIds: VISUAL_TARGETS.map((target) => target.id),
    });
    writeFileSync(paths.selection, `${JSON.stringify(selection, null, 2)}\n`);
    if (selection.storyIds.length === 0) {
      console.log("No Storybook story imports a changed module.");
      return false;
    }

    const { baseDist, fallbackReason } = buildBase({ repoRoot, baseRef, checkoutRef, tmp });
    copyFileSync(join(headDist, "index.json"), paths.headIndex);
    if (baseDist) {
      copyFileSync(join(baseDist, "index.json"), paths.baseIndex);
    } else {
      console.log(`Capturing head only: ${fallbackReason}.`);
      writeFileSync(paths.fallbackReasonFile, `${fallbackReason}\n`);
    }
    const report = await captureStories({
      headDist,
      baseDist,
      storyIds: selection.storyIds,
      outDir: dirname(paths.capture),
    });
    const capturedHead = report.captures.filter((entry) => entry.headPath).length;
    const capturedBase = report.captures.filter((entry) => entry.basePath).length;
    console.log(
      `Captured ${capturedHead}/${selection.storyIds.length} head and ${capturedBase} base desktop screenshots.`,
    );
    return true;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  const usage =
    "Usage: pr-screenshot-capture.ts --out <new-directory> [--base <ref>] [--head <ref>]";
  const { values } = parseCliArgs(process.argv.slice(2), {
    options: { base: { type: "string" }, head: { type: "string" }, out: { type: "string" } },
    usage,
  });
  if (!values.out) {
    throw new Error(`Missing required --out.\n${usage}`);
  }
  const captured = await capturePrScreenshots({
    repoRoot: REPO_ROOT,
    ...resolvePrRange(process.env, values),
    outDir: resolve(REPO_ROOT, values.out),
  });
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `captured=${captured}\n`);
  }
}
