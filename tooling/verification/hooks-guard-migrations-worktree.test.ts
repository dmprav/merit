import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { REPO_ROOT } from "../paths.ts";

const git = (cwd: string, args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

it("blocks edits to a committed migration inside a nested worktree from the primary checkout", () => {
  const repo = mkdtempSync(join(tmpdir(), "merit-guard-migrations-"));
  try {
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.name", "Test"]);
    git(repo, ["config", "user.email", "test@example.test"]);
    mkdirSync(join(repo, "foundation/db/database/migrations"), { recursive: true });
    writeFileSync(join(repo, "foundation/db/database/migrations/0001_init.sql"), "-- init\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-q", "-m", "chore: init"]);
    const worktree = join(repo, ".tmp/worktrees/feature");
    git(repo, ["worktree", "add", "-q", worktree, "-b", "feat/feature"]);

    const result = spawnSync(
      process.execPath,
      [join(REPO_ROOT, ".agents/hooks/guard-migrations.mjs")],
      {
        cwd: repo,
        input: JSON.stringify({
          cwd: repo,
          tool_name: "Edit",
          tool_input: {
            file_path: join(worktree, "foundation/db/database/migrations/0001_init.sql"),
          },
        }),
        encoding: "utf8",
      },
    );
    expect(result.status, result.stderr).toBe(2);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
