import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { REPO_ROOT } from "../paths.ts";

const git = (cwd: string, args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

it("blocks destructive git commands behind shell keywords, wrappers, and abbreviated options", () => {
  const repo = mkdtempSync(join(tmpdir(), "merit-guard-git-"));
  try {
    git(repo, ["init", "-q", "-b", "main"]);
    for (const command of [
      "if true; then git reset --hard; fi",
      "for f in a; do git reset --hard; done",
      "! git reset --hard",
      "time git reset --hard",
      "env FOO=1 git reset --hard",
      "command git reset --hard",
      "/usr/bin/git reset --hard",
      "git reset --har",
    ]) {
      const result = spawnSync(process.execPath, [join(REPO_ROOT, ".agents/hooks/guard-git.mjs")], {
        cwd: repo,
        input: JSON.stringify({ cwd: repo, tool_input: { command } }),
        encoding: "utf8",
        env: { ...process.env, MERIT_ALLOW_DESTRUCTIVE_GIT: "" },
      });
      expect(result.status, command).toBe(2);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
