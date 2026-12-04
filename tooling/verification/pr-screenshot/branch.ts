import {
  writeFileSync,
  chmodSync,
  existsSync,
  readdirSync,
  cpSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { errorMessage } from "../../cli.ts";
import { runGit as runSharedGit } from "../../git.ts";

export const SCREENSHOT_BRANCH = "ci/pr-screenshots";

const MAX_PUSH_RETRIES = 3;

export const buildScreenshotRawUrl = ({
  repo,
  commitSha,
  prNumber,
  filename,
}: {
  repo: string;
  commitSha: string;
  prNumber: number;
  filename: string;
}): string =>
  `https://raw.githubusercontent.com/${repo}/${commitSha}/pr-${prNumber}/${encodeURIComponent(filename)}`;

// Screenshot branches can hold many images, so git output may exceed Node's 1 MiB default.
export const runGit = (
  cwd: string,
  args: readonly string[],
  options: Parameters<typeof runSharedGit>[2] = {},
) => runSharedGit(cwd, args, { maxBuffer: 32 * 1024 * 1024, ...options });

const tryGit = (
  cwd: string,
  args: readonly string[],
  extraEnv?: Readonly<Record<string, string>>,
): boolean => {
  try {
    runGit(cwd, args, { env: extraEnv });
    return true;
  } catch {
    return false;
  }
};

const createGitAuthEnv = (
  workDir: string,
  token: string | undefined,
): Record<string, string> | undefined => {
  if (!token) {
    return undefined;
  }
  const askpassPath = join(workDir, "git-askpass.sh");
  writeFileSync(
    askpassPath,
    '#!/bin/sh\ncase "$1" in\n  *Username*) printf "%s\\n" "x-access-token" ;;\n  *) printf "%s\\n" "$MERIT_GIT_TOKEN" ;;\nesac\n',
    "utf8",
  );
  chmodSync(askpassPath, 0o700);
  return {
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: askpassPath,
    MERIT_GIT_TOKEN: token,
  };
};

const configureBotGit = (cwd: string) => {
  runGit(cwd, ["config", "user.name", "github-actions[bot]"]);
  runGit(cwd, ["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
};

const copyOtherPrDirs = (sourceDir: string, targetDir: string, excludeDirName: string) => {
  if (!existsSync(sourceDir)) {
    return;
  }
  for (const entry of readdirSync(sourceDir)) {
    if (entry === ".git" || entry === excludeDirName || !entry.startsWith("pr-")) {
      continue;
    }
    cpSync(join(sourceDir, entry), join(targetDir, entry), { recursive: true });
  }
};

/**
 * Inspects whether `branch` exists on `remoteUrl` using `git ls-remote`.
 * Throws on transport/auth errors instead of misclassifying them as a missing branch.
 */
const inspectRemoteBranchSha = (
  cwd: string,
  remoteUrl: string,
  branch: string,
  extraEnv?: Readonly<Record<string, string>>,
): string | null => {
  const output = runGit(cwd, ["ls-remote", "--heads", remoteUrl, `refs/heads/${branch}`], {
    env: extraEnv,
  });
  const firstLine = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) {
    return null;
  }
  const sha = firstLine.split(/\s+/u)[0] ?? "";
  if (!/^[0-9a-f]{40}$/iu.test(sha)) {
    throw new Error(`Unexpected ls-remote output for ${branch}: ${firstLine}`);
  }
  return sha;
};

/**
 * Runs `attempt` in a fresh temporary directory, up to MAX_PUSH_RETRIES times, until it returns.
 * An attempt throws when its leased push is rejected, so the next one re-reads the branch.
 */
const retryLeasedPush = <T>(
  tempPrefix: string,
  attempt: (workDir: string, attemptNumber: number) => T,
  failure: string,
): T => {
  let lastError: unknown;
  for (let attemptNumber = 1; attemptNumber <= MAX_PUSH_RETRIES; attemptNumber += 1) {
    const workDir = mkdtempSync(join(tmpdir(), tempPrefix));
    try {
      return attempt(workDir, attemptNumber);
    } catch (error) {
      lastError = error;
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }
  throw new Error(`${failure}: ${errorMessage(lastError)}`);
};

type RemoteBranch = {
  existingDir: string;
  remoteSha: string | null;
  authEnv: Record<string, string> | undefined;
};

/** Checks out the branch's current tip, when it exists, and returns its SHA for the push lease. */
const checkoutRemoteBranch = (
  workDir: string,
  remoteUrl: string,
  branch: string,
  token: string | undefined,
): RemoteBranch => {
  const existingDir = join(workDir, "existing");
  const authEnv = createGitAuthEnv(workDir, token);
  runGit(workDir, ["init", "--quiet", existingDir]);
  runGit(existingDir, ["remote", "add", "origin", remoteUrl]);

  const remoteSha = inspectRemoteBranchSha(existingDir, remoteUrl, branch, authEnv);
  if (remoteSha) {
    runGit(existingDir, ["fetch", "--depth=1", "origin", remoteSha], { env: authEnv });
    runGit(existingDir, ["checkout", "--quiet", "FETCH_HEAD"]);
  }
  return { existingDir, remoteSha, authEnv };
};

/** Starts a new orphan `branch` that carries over every other pull request's screenshots. */
const startOrphanBranch = (
  workDir: string,
  remoteUrl: string,
  branch: string,
  remote: RemoteBranch,
  prDirName: string,
): string => {
  const nextDir = join(workDir, "next");
  runGit(workDir, ["init", "--quiet", nextDir]);
  configureBotGit(nextDir);
  runGit(nextDir, ["remote", "add", "origin", remoteUrl]);
  runGit(nextDir, ["checkout", "--quiet", "--orphan", branch]);
  if (remote.remoteSha) {
    copyOtherPrDirs(remote.existingDir, nextDir, prDirName);
  }
  return nextDir;
};

const commitAll = (cwd: string, message: string) => {
  runGit(cwd, ["add", "."]);
  runGit(cwd, ["commit", "--quiet", "-m", message]);
};

/** Pushes `source` (empty to delete) to `branch` only if the branch still points at `remote.remoteSha`. */
const pushWithLease = (
  nextDir: string,
  branch: string,
  remote: RemoteBranch,
  source: "HEAD" | "",
): boolean =>
  tryGit(
    nextDir,
    [
      "push",
      `--force-with-lease=refs/heads/${branch}:${remote.remoteSha ?? ""}`,
      "origin",
      `${source}:refs/heads/${branch}`,
    ],
    remote.authEnv,
  );

/**
 * Publishes `pr-<prNumber>/*.png` to a single squashed orphan commit on `branch`
 * so PNG history never accumulates across pushes while preserving other open PRs' directories.
 * Uses `--force-with-lease` against the observed remote SHA so concurrent PR jobs retry cleanly.
 */
export const publishScreenshotsToOrphanBranch = ({
  remoteUrl,
  prNumber,
  files,
  branch = SCREENSHOT_BRANCH,
  token,
}: {
  remoteUrl: string;
  prNumber: number;
  files: ReadonlyArray<{ filename: string; sourcePath: string }>;
  branch?: string;
  token?: string;
}): { commitSha: string } => {
  const prDirName = `pr-${prNumber}`;
  return retryLeasedPush(
    "merit-pr-shots-",
    (workDir, attempt) => {
      const remote = checkoutRemoteBranch(workDir, remoteUrl, branch, token);
      const nextDir = startOrphanBranch(workDir, remoteUrl, branch, remote, prDirName);

      const targetPrDir = join(nextDir, prDirName);
      rmSync(targetPrDir, { recursive: true, force: true });
      for (const file of files) {
        cpSync(file.sourcePath, join(targetPrDir, file.filename), { force: true });
      }

      commitAll(nextDir, `chore(ci): update PR #${prNumber} screenshots`);
      const commitSha = runGit(nextDir, ["rev-parse", "HEAD"]).trim();
      if (pushWithLease(nextDir, branch, remote, "HEAD")) {
        return { commitSha };
      }
      throw new Error(`Leased push rejected for ${branch} (attempt ${attempt}).`);
    },
    `Failed to push screenshots to ${branch} after ${MAX_PUSH_RETRIES} attempts`,
  );
};

/**
 * Removes `pr-<prNumber>/` from the squashed orphan screenshot branch when a PR closes,
 * deleting the branch entirely if no open PR screenshot directories remain.
 * Uses `--force-with-lease` against the observed remote SHA so concurrent publishes are never clobbered.
 */
export const cleanupPrScreenshotsFromOrphanBranch = ({
  remoteUrl,
  prNumber,
  branch = SCREENSHOT_BRANCH,
  token,
}: {
  remoteUrl: string;
  prNumber: number;
  branch?: string;
  token?: string;
}): { action: "noop" | "updated" | "deleted" } => {
  const prDirName = `pr-${prNumber}`;
  return retryLeasedPush(
    "merit-pr-shots-clean-",
    (workDir, attempt): { action: "noop" | "updated" | "deleted" } => {
      const remote = checkoutRemoteBranch(workDir, remoteUrl, branch, token);
      if (!remote.remoteSha || !existsSync(join(remote.existingDir, prDirName))) {
        return { action: "noop" };
      }

      const nextDir = startOrphanBranch(workDir, remoteUrl, branch, remote, prDirName);
      const remaining = readdirSync(nextDir).filter((name) => name.startsWith("pr-"));
      if (remaining.length > 0) {
        commitAll(nextDir, `chore(ci): remove PR #${prNumber} screenshots`);
      }
      const action = remaining.length === 0 ? "deleted" : "updated";
      if (pushWithLease(nextDir, branch, remote, action === "deleted" ? "" : "HEAD")) {
        return { action };
      }
      throw new Error(`Leased cleanup push rejected for ${branch} (attempt ${attempt}).`);
    },
    `Failed to clean screenshots for PR #${prNumber} on ${branch}`,
  );
};

export const resolveRemoteUrl = (repoRoot: string): string => {
  const repo = process.env.GITHUB_REPOSITORY;
  if (repo) {
    return `https://github.com/${repo}.git`;
  }
  return runGit(repoRoot, ["remote", "get-url", "origin"]).trim();
};
