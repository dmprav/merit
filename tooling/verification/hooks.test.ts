import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vite-plus/test";

import claudeSettings from "../../.claude/settings.json" with { type: "json" };
import { REPO_ROOT } from "../paths.ts";

// Each case starts a real hook process and may start several Git processes.
vi.setConfig({ testTimeout: 45_000 });

const hooksDir = join(REPO_ROOT, ".agents/hooks");

const git = (cwd: string, args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const initTempRepo = () => {
  const dir = mkdtempSync(join(tmpdir(), "merit-hooks-test-"));
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "user.email", "test@example.test"]);
  mkdirSync(join(dir, "foundation/db/database/migrations/meta"), { recursive: true });
  writeFileSync(join(dir, "foundation/db/database/migrations/0001_init.sql"), "-- init\n");
  writeFileSync(join(dir, "foundation/db/database/migrations/meta/_journal.json"), "{}\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "chore: init"]);
  return dir;
};

const runHook = (
  script: string,
  payload: unknown,
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) => {
  const effectiveCwd = options.cwd ?? REPO_ROOT;
  return spawnSync(process.execPath, [join(hooksDir, script)], {
    cwd: effectiveCwd,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: {
      ...process.env,
      CLAUDE_PROJECT_DIR: effectiveCwd,
      MERIT_ALLOW_DESTRUCTIVE_GIT: "",
      ...options.env,
    },
  });
};

it("registers the migration and Git guards for Claude Bash commands", () => {
  const bash = claudeSettings.hooks.PreToolUse.find(({ matcher }) => matcher === "Bash");
  const hooks = bash?.hooks.map(({ command }) => command);
  expect(hooks).toContain('node "$CLAUDE_PROJECT_DIR/.agents/hooks/guard-migrations.mjs"');
  expect(hooks).toContain('node "$CLAUDE_PROJECT_DIR/.agents/hooks/guard-git.mjs"');
});

it("blocks edits to committed SQL migrations while allowing new and feature-branch migrations", () => {
  const repo = initTempRepo();
  const mainRepo = initTempRepo();
  try {
    const blocked = runHook(
      "guard-migrations.mjs",
      {
        tool_name: "Edit",
        tool_input: { file_path: join(repo, "foundation/db/database/migrations/0001_init.sql") },
      },
      { cwd: repo, env: { CLAUDE_PROJECT_DIR: mainRepo } },
    );
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain("0001_init.sql");

    const blockedByEventCwd = runHook(
      "guard-migrations.mjs",
      {
        cwd: repo,
        tool_name: "Edit",
        tool_input: { file_path: join(repo, "foundation/db/database/migrations/0001_init.sql") },
      },
      { cwd: mainRepo, env: { CLAUDE_PROJECT_DIR: mainRepo } },
    );
    expect(blockedByEventCwd.status).toBe(2);

    git(repo, ["worktree", "add", "-q", join(repo, ".tmp/worktrees/x"), "-b", "feat/x"]);
    const blockedInNestedWorktree = runHook(
      "guard-migrations.mjs",
      {
        cwd: repo,
        tool_name: "Edit",
        tool_input: {
          file_path: join(repo, ".tmp/worktrees/x/foundation/db/database/migrations/0001_init.sql"),
        },
      },
      { cwd: repo },
    );
    expect(blockedInNestedWorktree.status, blockedInNestedWorktree.stderr).toBe(2);

    const allowedNew = runHook(
      "guard-migrations.mjs",
      {
        tool_name: "Write",
        tool_input: { file_path: "foundation/db/database/migrations/0002_new.sql" },
      },
      { cwd: repo },
    );
    expect(allowedNew.status, allowedNew.stderr).toBe(0);

    git(repo, ["checkout", "-b", "feat/new-migration"]);
    writeFileSync(join(repo, "foundation/db/database/migrations/0002_new.sql"), "-- branch\n");
    git(repo, ["add", "foundation"]);
    git(repo, ["commit", "-m", "feat: new migration"]);

    const allowedBranchEdit = runHook(
      "guard-migrations.mjs",
      {
        tool_name: "Edit",
        tool_input: { file_path: "foundation/db/database/migrations/0002_new.sql" },
      },
      { cwd: repo },
    );
    expect(allowedBranchEdit.status, allowedBranchEdit.stderr).toBe(0);

    const allowedOther = runHook(
      "guard-migrations.mjs",
      { tool_name: "Edit", tool_input: { file_path: "README.md" } },
      { cwd: repo },
    );
    expect(allowedOther.status, allowedOther.stderr).toBe(0);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(mainRepo, { recursive: true, force: true });
  }
});

it("blocks destructive git commands unless explicitly overridden", () => {
  const repo = initTempRepo();
  const branchRepo = initTempRepo();
  git(branchRepo, ["checkout", "-b", "feat/safe"]);
  // `env -S` reads `\\_` as a literal backslash before `_`, so `m\\_r` must not resolve to `m r`.
  const links = mkdtempSync(join(tmpdir(), "merit-hooks-test-"));
  symlinkSync(repo, join(links, "m\\_r"));
  symlinkSync(branchRepo, join(links, "m r"));
  try {
    for (const command of [
      "git reset --hard",
      "(git reset --hard)",
      "{ git reset --hard; }",
      'git reset "--hard"',
      "git -C . reset --hard",
      "echo ok && git reset --hard HEAD~1",
      "git clean -fd",
      "git clean -fdx",
      "git clean -f -d",
      "git push --force origin main",
      "git push -vf origin main",
      "git push -f origin HEAD:main",
      "git push origin +HEAD:main",
      "git push -o skip origin +HEAD:main",
      "git push --force origin HEAD",
      "git push origin +HEAD",
      "git push --force",
      'echo "$(git reset --hard)"',
      "git reset --\\\nhard",
      "git checkout feat/safe -- README.md && git push --force origin",
      "git switch definitely-missing || git push --force origin",
      "if true; then git reset --hard; fi",
      "for f in a; do git reset --hard; done",
      "! git reset --hard",
      "time git reset --hard",
      "time -p git reset --hard",
      "exec -a name git reset --hard",
      "exec -ca name git reset --hard",
      "env -S 'git reset \"--hard\"'",
      "env -S '-u UNUSED git reset --hard'",
      "env -S 'git\\_reset\\_--hard'",
      `env -C "${branchRepo}" -C . git push --force origin HEAD`,
      "env FOO=1 git reset --hard",
      "command git reset --hard",
      "/usr/bin/git reset --hard",
      "git reset --h",
      "git clean --for -d",
      "git push --mirr origin",
    ]) {
      const blocked = runHook("guard-git.mjs", { tool_input: { command } }, { cwd: repo });
      expect(blocked.status, command).toBe(2);
      expect(blocked.stderr).toContain("MERIT_ALLOW_DESTRUCTIVE_GIT=1");
    }

    for (const command of [
      `git -C "${repo}" push --force`,
      "git push --force --all origin",
      "git push --mirror origin",
      "git push origin +:",
      "git push origin +refs/heads/*:refs/heads/*",
      "git switch main && git push --force origin",
      "git switch -- main && git push --force origin",
      "git -C foundation switch main && git push --force origin",
      `env -C "${repo}" git push --force origin HEAD`,
      `env -S '-C ${links}/m\\\\_r git push --force origin HEAD'`,
    ]) {
      const blocked = runHook("guard-git.mjs", { tool_input: { command } }, { cwd: branchRepo });
      expect(blocked.status, command).toBe(2);
    }

    for (const command of ["git push --force origin HEAD", "git push origin +HEAD"]) {
      const allowedOnFeature = runHook(
        "guard-git.mjs",
        { tool_input: { command } },
        { cwd: branchRepo },
      );
      expect(allowedOnFeature.status, `${command}: ${allowedOnFeature.stderr}`).toBe(0);
    }

    const overridden = runHook(
      "guard-git.mjs",
      { tool_input: { command: "git reset --hard" } },
      { cwd: repo, env: { MERIT_ALLOW_DESTRUCTIVE_GIT: "1" } },
    );
    expect(overridden.status, overridden.stderr).toBe(0);

    for (const command of [
      "git status",
      "git reset --soft HEAD~1",
      "echo then git reset --hard",
      "env -S 'git status'",
      "git push origin main",
      "git push --force-with-lease origin feat/safe",
      "git push origin +HEAD:feat/safe",
      'git commit -m "avoid git reset --hard"',
    ]) {
      const allowed = runHook("guard-git.mjs", { tool_input: { command } }, { cwd: repo });
      expect(allowed.status, `${command}: ${allowed.stderr}`).toBe(0);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(branchRepo, { recursive: true, force: true });
    rmSync(links, { recursive: true, force: true });
  }
});

it("blocks Git hook bypasses while allowing dry runs and flag-like arguments", () => {
  const repo = initTempRepo();
  try {
    for (const command of [
      "git commit --no-verify -m update",
      "git commit -n -m update",
      "git commit -nm update",
      "git commit -an",
      'git commit -anm"update"',
      "git -C . commit --no-veri",
      "true && git push --no-verify origin main",
      "git status; git push --no-verif origin main",
      "HUSKY=0 git commit -m update",
      "VP_GIT_HOOKS=0 git commit -m update",
      "VITE_GIT_HOOKS=0 git commit -m update",
      "env HUSKY=0 git commit -m update",
      "export HUSKY=0 && git commit -m update",
      "export HUSKY=0; command -p git commit -m update",
      'env VP_GIT_HOOKS="0" git push origin main',
      "(export VITE_GIT_HOOKS=0; git push origin main)",
    ]) {
      const blocked = runHook("guard-git.mjs", { tool_input: { command } }, { cwd: repo });
      expect(blocked.status, command).toBe(2);
      expect(blocked.stderr).toContain("MERIT_ALLOW_DESTRUCTIVE_GIT=1");
      const overridden = runHook(
        "guard-git.mjs",
        { tool_input: { command } },
        { cwd: repo, env: { MERIT_ALLOW_DESTRUCTIVE_GIT: "1" } },
      );
      expect(overridden.status, command).toBe(0);
    }

    for (const command of [
      "git log -n 5",
      "git diff --name-only",
      "git clean -n",
      "git push -n origin main",
      "git commit -mn",
      'git commit -m "--no-verify"',
      "git commit --message -n",
      "git commit -- -n",
      "git push --push-option --no-verify origin main",
      "HUSKY=2 git commit -m update",
      "FOO=0 git commit -m update",
      "HUSKY=0 git status; git commit -m update",
      "export HUSKY=0; command -v git commit",
      "export HUSKY=0; command -V git push",
      "export HUSKY=0; command -pv git commit",
      "export HUSKY=0; HUSKY=2 git commit -m update",
      "export HUSKY=0; HUSKY=2; git commit -m update",
      "export HUSKY=0; unset HUSKY; git commit -m update",
      "export HUSKY=0; env --unset=HUSKY git commit -m update",
      "export HUSKY=0; env -i git commit -m update",
      "(export HUSKY=0); git commit -m update",
      "export HUSKY=0 | cat; git commit -m update",
      "{ export HUSKY=0; } | cat; git commit -m update",
      "{ export HUSKY=0 | cat; git commit -m update; }",
    ]) {
      const allowed = runHook("guard-git.mjs", { tool_input: { command } }, { cwd: repo });
      expect(allowed.status, `${command}: ${allowed.stderr}`).toBe(0);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

it("blocks Git hooks-path overrides and writes while allowing config reads", () => {
  const repo = initTempRepo();
  const hooksPathFromEnv =
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -m update";
  try {
    for (const command of [
      'git -c "core.hooksPath=/tmp/example-hooks" commit -m update',
      "git -C . --config-env=CORE.HOOKSPATH=MERIT_TEST_HOOKS push origin main",
      "git -C '' --config-env=core.hooksPath=MERIT_TEST_HOOKS push origin main",
      "true && git --config-env core.hooksPath=MERIT_TEST_HOOKS commit -m update",
      hooksPathFromEnv,
      "export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=Test GIT_CONFIG_KEY_1=CORE.HOOKSPATH GIT_CONFIG_VALUE_1=/dev/null; git push origin main",
      "git status; git config --local core.hookspath /tmp/example-hooks",
      "git config set core.hooksPath /tmp/example-hooks",
      'git config --replace-all core.hooksPath ""',
      "git config --rep core.hooksPath /tmp/example-hooks",
      "git config --local --add core.hooksPath /tmp/example-hooks",
      "git config --unset-all core.hooksPath",
      "git config unset --all -- core.hooksPath",
    ]) {
      const blocked = runHook("guard-git.mjs", { tool_input: { command } }, { cwd: repo });
      expect(blocked.status, command).toBe(2);
      expect(blocked.stderr).toContain("core.hooksPath");
    }

    for (const command of [
      "git config core.hooksPath",
      "git config --get core.hooksPath",
      "git config --file ./config core.hooksPath",
      "git config --get-regexp core.hooksPath 'hooks$'",
      "git config get --default .git/hooks core.hooksPath",
      "git config --list --show-origin",
      "git config set user.name core.hooksPath",
      "git -c user.name=Test commit -m core.hooksPath",
      "git -c core.hooksPath=.vite-hooks/_ status",
      "env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=Test git commit -m update",
    ]) {
      const allowed = runHook("guard-git.mjs", { tool_input: { command } }, { cwd: repo });
      expect(allowed.status, `${command}: ${allowed.stderr}`).toBe(0);
    }

    for (const command of ["git config set core.hooksPath .vite-hooks/_", hooksPathFromEnv]) {
      const overridden = runHook(
        "guard-git.mjs",
        { tool_input: { command } },
        { cwd: repo, env: { MERIT_ALLOW_DESTRUCTIVE_GIT: "1" } },
      );
      expect(overridden.status, overridden.stderr).toBe(0);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

it("blocks Bash writes to applied migrations while allowing reads and new migrations", () => {
  const repo = initTempRepo();
  const migrations = "foundation/db/database/migrations";
  const applied = `${migrations}/0001_init.sql`;
  const newMigration = `${migrations}/0002_new.sql`;
  const worktree = ".tmp/worktrees/feature checkout";
  try {
    git(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(repo, ["worktree", "add", "-q", "-b", "feat/bash", join(repo, worktree)]);
    writeFileSync(join(repo, newMigration), "-- local only\n");
    git(repo, ["add", newMigration]);
    git(repo, ["commit", "-m", "test: add a local migration"]);

    const runBash = (command: string) =>
      runHook(
        "guard-migrations.mjs",
        { cwd: repo, tool_name: "Bash", tool_input: { command } },
        { cwd: REPO_ROOT },
      );

    for (const command of [
      `rm -- '${applied}'`,
      `mv "${applied}" /tmp/old.sql`,
      `sed -i '' 's/init/changed/' "${applied}"`,
      `sed -ni 's/init/changed/p' ${applied}`,
      `cp /tmp/new.sql "${applied}"`,
      `cp /tmp/0001_init.sql "${migrations}/"`,
      `cp --target-directory="${migrations}" /tmp/0001_init.sql`,
      `printf '%s' update | tee -a "${applied}"`,
      `printf update>"${applied}"`,
      `true && printf update >> '${applied}'`,
      `printf error 2>"${applied}"`,
      `true; truncate -s 0 "${applied}"`,
      `git rm -- "${applied}"`,
      "git rm -- '*.sql'",
      `git -C foundation rm -- ':/${applied}'`,
      `git restore -- "${applied}"`,
      `git -C "${worktree}" rm -- ${applied}`,
      `rm "${worktree}/${applied}"`,
      `cd "${worktree}/${migrations}" && rm 0001_init.sql`,
      `cd nonexistent; rm ${applied}`,
      `(cd /tmp); rm '${applied}'`,
      `cd /tmp | cat; rm '${applied}'`,
      `false && cd /tmp; rm '${applied}'`,
      `{ cd /tmp; } | cat; rm '${applied}'`,
      `cat <<'EOF'\nsample\nEOF\nrm '${applied}'`,
      `cat <<EOF\n$(rm '${applied}')\nEOF`,
      `rm ${migrations}/*.sql`,
      `rm -r ${migrations}`,
    ]) {
      const blocked = runBash(command);
      expect(blocked.status, `${command}: ${blocked.stderr}`).toBe(2);
      expect(blocked.stderr).toContain(
        '0001_init.sql" is an already-committed SQL migration (origin/main)',
      );
    }

    for (const command of [
      `cat "${applied}"`,
      `rg init '${applied}'`,
      `head -n 5 ${applied}`,
      `git log -- ${applied}`,
      `git show HEAD:${applied}`,
      `git diff -- ${applied}`,
      `git rm -fn -- ${applied}`,
      `git mv --dry-run ${applied} /tmp/copy.sql`,
      `ls ${applied}`,
      `sed 's/init/changed/' ${applied}`,
      `cp ${applied} /tmp/copy.sql`,
      `printf '%s' '> ${applied}'`,
      `cat ${applied} # checked; rm ${applied}`,
      `cat <<'EOF'\nrm ${applied}\nEOF`,
      `cat <<'EOF'\n$(rm ${applied})\nEOF`,
      `cat ${applied} > ${newMigration}`,
      `rm ${newMigration}`,
      `git rm -- ${newMigration}`,
      `touch "${worktree}/${newMigration}"`,
    ]) {
      const allowed = runBash(command);
      expect(allowed.status, `${command}: ${allowed.stderr}`).toBe(0);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

it("warns on SessionStart when core.hooksPath is missing or hook files are not installed", () => {
  const repo = initTempRepo();
  try {
    const missing = runHook("session-health.mjs", {}, { cwd: repo });
    expect(missing.status).toBe(0);
    expect(missing.stdout).toContain("vp config --no-agent");

    git(repo, ["config", "core.hooksPath", ".vite-hooks/_"]);
    const incomplete = runHook("session-health.mjs", {}, { cwd: repo });
    expect(incomplete.status).toBe(0);
    expect(incomplete.stdout).toContain("vp config --no-agent");

    mkdirSync(join(repo, ".vite-hooks/_"), { recursive: true });
    writeFileSync(join(repo, ".vite-hooks/_/pre-commit"), "#!/bin/sh\n");
    writeFileSync(join(repo, ".vite-hooks/_/commit-msg"), "#!/bin/sh\n");

    const active = runHook("session-health.mjs", {}, { cwd: repo });
    expect(active.status).toBe(0);
    expect(active.stdout).toBe("");
    expect(active.stderr).toBe("");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
