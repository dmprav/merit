import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { vi } from "vite-plus/test";

// A git hook running these tests exports GIT_* variables that would point at the outer repository.
export const isolatedGitEnv = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
});

/**
 * Commits `files` in a scratch repository, on top of a first commit holding `base`, and returns
 * the repository and its diff range. A path in `remove` is deleted by the second commit, so a
 * file moved from there is a rename.
 */
export const scratchDiff = (
  files: Record<string, string>,
  { base = {}, remove = [] }: { base?: Record<string, string>; remove?: string[] } = {},
) => {
  const dir = mkdtempSync(join(tmpdir(), "merit-scratch-repo-"));
  const env = isolatedGitEnv();
  const config = [
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
    ["core.quotePath", "true"],
    ["user.name", "Test"],
    ["user.email", "test@example.test"],
  ].flatMap(([key, value]) => ["-c", `${key}=${value}`]);

  const git = (...args: string[]) =>
    execFileSync("git", [...config, ...args], { cwd: dir, encoding: "utf8", env });

  const write = (entries: Record<string, string>) => {
    for (const [path, content] of Object.entries(entries)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
  };

  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "init");
  write(base);
  git("add", ".");
  git("commit", "-q", "--allow-empty", "-m", "base");
  for (const path of remove) {
    rmSync(join(dir, path));
  }
  write(files);
  git("add", "-A");
  git("commit", "-q", "-m", "change");
  return { dir, range: "HEAD~1...HEAD" };
};

/**
 * Makes git read as it would on any machine: without the GIT_* variables a hook exports for the
 * outer repository, and with paths quoted, as is git's default. Pair it with
 * `vi.unstubAllEnvs()` in `afterEach`.
 */
export const isolateGitEnv = () => {
  for (const name of Object.keys(process.env).filter((key) => key.startsWith("GIT_"))) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_COUNT", "1");
  vi.stubEnv("GIT_CONFIG_KEY_0", "core.quotePath");
  vi.stubEnv("GIT_CONFIG_VALUE_0", "true");
};
