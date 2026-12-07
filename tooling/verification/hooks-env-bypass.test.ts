import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { REPO_ROOT } from "../paths.ts";

const runGitGuard = (command: string) =>
  spawnSync(process.execPath, [join(REPO_ROOT, ".agents/hooks/guard-git.mjs")], {
    cwd: REPO_ROOT,
    input: JSON.stringify({ tool_input: { command } }),
    encoding: "utf8",
    env: { ...process.env, MERIT_ALLOW_DESTRUCTIVE_GIT: "" },
  });

// .vite-hooks/_/h exits 0 before running pre-commit or commit-msg when any of these is "0",
// so each skips the staged lint, architecture, complexity, and secret checks like --no-verify.
it.each([
  "HUSKY=0 git commit -m update",
  "VP_GIT_HOOKS=0 git commit -m update",
  "VITE_GIT_HOOKS=0 git commit -m update",
  "env HUSKY=0 git commit -m update",
  "export HUSKY=0 && git commit -m update",
])("blocks the hook-skipping environment in %s", (command) => {
  const result = runGitGuard(command);
  expect(result.status, result.stderr).toBe(2);
  expect(result.stderr).toContain("MERIT_ALLOW_DESTRUCTIVE_GIT=1");
});
