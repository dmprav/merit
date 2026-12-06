import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { PNG } from "pngjs";
import { assert, expect, onTestFinished, test } from "vite-plus/test";

import { REPO_ROOT } from "../../paths.ts";
import { isolatedGitEnv } from "../scratch-repo.ts";
import { prScreenshotManifestSchema, type StoryCaptureReport } from "./contracts.ts";
import { prScreenshotCapturePaths } from "./paths.ts";

const repo = "merit-test/screenshot-fixture";
const prNumber = 42;
const storyFile = "button.stories.tsx";
const affected = { storyFiles: 1, directStoryFiles: 1 };
const variantIds = Array.from({ length: 7 }, (_, index) => `button--variant-${index + 1}`);

const capture = (storyId: string, headPath: string | null, basePath: string | null = null) => ({
  storyId,
  headPath,
  basePath,
  existsInBase: basePath !== null,
});

const setupPublish = () => {
  const dir = mkdtempSync(join(tmpdir(), "merit-shots-publish-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  const paths = prScreenshotCapturePaths(dir);
  mkdirSync(dirname(paths.capture));
  const remote = join(dir, "remote.git");
  const env = { ...isolatedGitEnv(), GIT_ALLOW_PROTOCOL: "file" };

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env }).trim();

  git("init", "--bare", "--quiet", remote);

  const writePng = (name: string, shade: number) => {
    const path = join(dir, `${name}.png`);
    const png = new PNG({ width: 1, height: 1 });
    png.data.set([shade, shade, shade, 255]);
    writeFileSync(path, PNG.sync.write(png));
    return path;
  };

  const publish = (report: StoryCaptureReport) => {
    const storyIds = report.captures.map(({ storyId }) => storyId);
    writeFileSync(
      paths.selection,
      JSON.stringify({
        storyIds,
        selected: storyIds.map((id) => ({
          id,
          title: "Button",
          name: id,
          storyFile,
          direct: true,
        })),
        affected,
        changedStoryFiles: [storyFile],
      }),
    );
    writeFileSync(paths.capture, JSON.stringify(report));

    execFileSync(
      process.execPath,
      [
        join(REPO_ROOT, "tooling/verification/pr-screenshots.ts"),
        "publish",
        "--pr",
        String(prNumber),
        "--repo",
        repo,
        "--capture-dir",
        dir,
      ],
      {
        env: {
          ...env,
          GITHUB_REPOSITORY: repo,
          GH_TOKEN: undefined,
          GITHUB_TOKEN: undefined,
          // Route the CI remote to this fixture and forbid network Git transports.
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: `url.${remote}.insteadOf`,
          GIT_CONFIG_VALUE_0: `https://github.com/${repo}.git`,
        },
      },
    );
    return prScreenshotManifestSchema.parse(JSON.parse(readFileSync(paths.outManifest, "utf8")));
  };

  const published = () => {
    const commit = git("-C", remote, "rev-parse", "refs/heads/ci/pr-screenshots");
    const files = git("-C", remote, "ls-tree", "-r", "--name-only", `${commit}:pr-${prNumber}`);
    return {
      files: files.split("\n"),
      url: (filename: string) =>
        `https://raw.githubusercontent.com/${repo}/${commit}/pr-${prNumber}/${filename}`,
    };
  };

  return { paths, writePng, publish, published };
};

test("publishes a capped diff manifest with a separate URL for each image and full counts", () => {
  const { paths, writePng, publish, published } = setupPublish();
  const base = writePng("base", 255);
  const head = writePng("head", 0);
  const changedId = "button--changed";
  const index = JSON.stringify({
    entries: { [changedId]: { id: changedId, importPath: storyFile } },
  });
  writeFileSync(paths.baseIndex, index);
  writeFileSync(paths.headIndex, index);

  const manifest = publish({
    baseAvailable: true,
    captures: [
      capture(changedId, head, base),
      capture("button--unchanged", base, base),
      capture("button--missing", null, base),
      ...variantIds.slice(0, 6).map((id) => capture(id, head)),
    ],
  });

  assert(manifest.mode === "diff", `Expected a diff manifest, received ${manifest.mode}`);
  expect(manifest).toMatchObject({
    checkedCount: 8,
    unchangedCount: 1,
    uncomparableCount: 1,
    totalChanges: 7,
  });
  expect(manifest.changes).toHaveLength(6);
  const { files, url } = published();
  expect(manifest.changes[0]).toMatchObject({
    storyId: changedId,
    kind: "changed",
    beforeUrl: url("button--changed-before.png"),
    afterUrl: url("button--changed-after.png"),
    diffUrl: url("button--changed-diff.png"),
  });
  expect(files).toEqual([
    "button--changed-after.png",
    "button--changed-before.png",
    "button--changed-diff.png",
    ...variantIds.slice(0, 5).map((id) => `${id}-after.png`),
  ]);
});

test("publishes a capped head-only manifest with the recorded fallback reason", () => {
  const { paths, writePng, publish, published } = setupPublish();
  const head = writePng("head", 0);
  writeFileSync(paths.fallbackReasonFile, "  Base Storybook build failed.\n");

  const manifest = publish({
    baseAvailable: false,
    captures: [...variantIds.map((id) => capture(id, head)), capture("button--missing", null)],
  });

  assert(manifest.mode === "head-only", `Expected a head-only manifest, received ${manifest.mode}`);
  expect(manifest).toMatchObject({
    fallbackReason: "Base Storybook build failed.",
    checkedCount: 7,
  });
  expect(manifest.screenshots).toHaveLength(6);
  const { files, url } = published();
  expect(files).toEqual(variantIds.slice(0, 6).map((id) => `${id}-desktop.png`));
  expect(manifest.screenshots.map((screenshot) => screenshot.url)).toEqual(files.map(url));
});
