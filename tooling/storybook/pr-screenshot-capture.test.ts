import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, expect, test, vi } from "vite-plus/test";

import { runGit } from "../git.ts";
import { parsePublishArgs } from "../verification/pr-screenshots.ts";
import { captureStories } from "./capture-stories.ts";
import { capturePrScreenshots } from "./pr-screenshot-capture.ts";

vi.mock("./capture-stories.ts", () => ({ captureStories: vi.fn() }));

const tempDirs: string[] = [];

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const fixture = ({ brokenBase = false, changeDependencies = false } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "merit-pr-capture-test-"));
  tempDirs.push(root);
  const repoRoot = join(root, "repo");
  const bin = join(root, "bin");
  const outDir = join(root, "out");
  const installLog = join(root, "install.log");
  mkdirSync(repoRoot);
  mkdirSync(bin);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
  vi.stubEnv("PR_CAPTURE_INSTALL_LOG", installLog);
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/bash
set -eu
if [ "$1" = install ]; then
  git rev-parse HEAD > "$PR_CAPTURE_INSTALL_LOG"
  touch installed
  exit
fi
[ "$1 $2 $3 $4 $5 $6" = "--dir tooling/storybook exec storybook build --output-dir" ]
if [ -e broken ]; then
  exit 1
fi
if [ "$(cat button.stories.tsx)" = base ]; then
  [ -f installed ]
fi
mkdir -p "$7"
cp index.json "$7/index.json"
echo '{"modules":[]}' > "$7/preview-stats.json"
cp button.stories.tsx "$7/story-source.txt"
`,
    { mode: 0o755 },
  );
  runGit(repoRoot, ["init", "--initial-branch=main"]);

  const commit = (message: string) => {
    runGit(repoRoot, ["add", "."]);
    runGit(repoRoot, [
      "-c",
      "user.name=Capture Test",
      "-c",
      "user.email=capture@example.test",
      "commit",
      "-m",
      message,
    ]);
    return runGit(repoRoot, ["rev-parse", "HEAD"]).trim();
  };

  writeFileSync(join(repoRoot, "button.stories.tsx"), "base");
  writeFileSync(join(repoRoot, "pnpm-lock.yaml"), "base");
  writeFileSync(
    join(repoRoot, "index.json"),
    JSON.stringify({
      entries: {
        "button--default": {
          id: "button--default",
          title: "Button",
          name: "Default",
          type: "story",
          importPath: "../../button.stories.tsx",
        },
        "dialog--default": {
          id: "dialog--default",
          title: "Dialog",
          name: "Default",
          type: "story",
          importPath: "../../dialog.stories.tsx",
        },
      },
    }),
  );
  if (brokenBase) {
    writeFileSync(join(repoRoot, "broken"), "");
  }
  const base = commit("base");
  rmSync(join(repoRoot, "broken"), { force: true });
  writeFileSync(join(repoRoot, "button.stories.tsx"), "pr");
  const head = commit("pull request");
  writeFileSync(join(repoRoot, "button.stories.tsx"), "checked-out merge");
  writeFileSync(join(repoRoot, "dialog.stories.tsx"), "checked-out merge");
  if (changeDependencies) {
    writeFileSync(join(repoRoot, "pnpm-lock.yaml"), "checked-out merge");
  }
  commit("merge checkout");
  writeFileSync(join(repoRoot, "local.txt"), "keep local state");

  const mockCapture = vi.mocked(captureStories).mockImplementation(async ({ outDir, baseDist }) => {
    const report = { baseAvailable: Boolean(baseDist), captures: [] };
    mkdirSync(outDir);
    writeFileSync(join(outDir, "capture.json"), JSON.stringify(report));
    return report;
  });
  return { repoRoot, outDir, base, head, installLog, mockCapture };
};

test("uses the PR head for selection and the isolated base and current checkout for builds", async () => {
  const { repoRoot, outDir, base, head, installLog, mockCapture } = fixture();
  const status = runGit(repoRoot, ["status", "--porcelain", "--branch"]);
  mockCapture.mockImplementationOnce(async ({ headDist, baseDist, storyIds, outDir }) => {
    expect(storyIds).toEqual(["button--default"]);
    expect(readFileSync(join(headDist, "story-source.txt"), "utf8")).toBe("checked-out merge");
    expect(readFileSync(join(baseDist ?? "", "story-source.txt"), "utf8")).toBe("base");
    const report = { baseAvailable: true, captures: [] };
    mkdirSync(outDir);
    writeFileSync(join(outDir, "capture.json"), JSON.stringify(report));
    return report;
  });

  await expect(capturePrScreenshots({ repoRoot, outDir, base, head })).resolves.toBe(true);
  expect(readFileSync(installLog, "utf8").trim()).toBe(base);
  expect(runGit(repoRoot, ["status", "--porcelain", "--branch"])).toBe(status);
  expect(existsSync(join(outDir, "base-index.json"))).toBe(true);
  expect(existsSync(join(outDir, "head-index.json"))).toBe(true);
  const [captureCall] = mockCapture.mock.calls;
  expect(captureCall).toBeDefined();
  expect(existsSync(captureCall?.[0].headDist ?? "")).toBe(false);
  const published = parsePublishArgs(["--capture-dir", outDir], {
    PR_NUMBER: "1",
    GITHUB_REPOSITORY: "dmprav/merit",
  });
  expect(existsSync(published.capture)).toBe(true);
  expect(existsSync(published.selection)).toBe(true);
});

test.each([
  { changeDependencies: true, fallback: "dependencies changed", installed: false },
  { brokenBase: true, fallback: "base Storybook build failed", installed: true },
])("captures only head when $fallback", async ({ fallback, installed, ...options }) => {
  const { repoRoot, outDir, base, head, installLog, mockCapture } = fixture(options);
  const status = runGit(repoRoot, ["status", "--porcelain", "--branch"]);

  await expect(capturePrScreenshots({ repoRoot, outDir, base, head })).resolves.toBe(true);
  expect(mockCapture).toHaveBeenCalledWith(
    expect.objectContaining({ baseDist: undefined, storyIds: ["button--default"] }),
  );
  expect(readFileSync(join(outDir, "fallback-reason.txt"), "utf8").trim()).toBe(fallback);
  expect(existsSync(join(outDir, "base-index.json"))).toBe(false);
  expect(existsSync(installLog)).toBe(installed);
  expect(runGit(repoRoot, ["status", "--porcelain", "--branch"])).toBe(status);
});

test("ends after selection when no stories match", async () => {
  const { repoRoot, outDir, base, installLog, mockCapture } = fixture();
  await expect(capturePrScreenshots({ repoRoot, outDir, base, head: base })).resolves.toBe(false);
  expect(mockCapture).not.toHaveBeenCalled();
  expect(existsSync(installLog)).toBe(false);
  expect(existsSync(join(outDir, "selection.json"))).toBe(true);
  expect(existsSync(join(outDir, "capture", "capture.json"))).toBe(false);
});
