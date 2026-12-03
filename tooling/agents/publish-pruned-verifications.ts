import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runGit } from "../git.ts";
import { REPO_ROOT } from "../paths.ts";
import { type GhRunner, readPrunePlan, RETENTION_DAYS, runGh } from "./prune-verifications.ts";

const BRANCH = "chore/prune-verifications";
const BRANCH_REF = `refs/heads/${BRANCH}`;
const TITLE = "chore(verifications): prune old verification records";
const BOT_NAME = "github-actions[bot]";
const BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com";

const runRemoteGit = (repoRoot: string, args: readonly string[]) =>
  runGit(repoRoot, [
    "-c",
    "credential.https://github.com.helper=",
    "-c",
    "credential.https://github.com.helper=!gh auth git-credential",
    ...args,
  ]);

const inspectPublishedBranch = (repoRoot: string, base: string): string => {
  const [prior = ""] = runRemoteGit(repoRoot, ["ls-remote", "--refs", "origin", BRANCH_REF]).split(
    "\t",
  );
  if (prior === "") {
    return prior;
  }

  runRemoteGit(repoRoot, ["fetch", "--no-tags", "--no-write-fetch-head", "origin", prior]);
  const authors = runGit(repoRoot, ["log", "--format=%ae%n%ce", `${base}..${prior}`]).trim();
  if (authors && authors.split("\n").some((email) => email !== BOT_EMAIL)) {
    throw new Error(`The ${BRANCH} branch contains maintainer commits. Review it before pruning.`);
  }
  return prior;
};

const stagePruneTree = (repoRoot: string, base: string, paths: readonly string[]): string => {
  // A temporary index leaves the caller's checkout and staging area untouched.
  const scratch = mkdtempSync(join(tmpdir(), "merit-prune-"));
  const env = { GIT_INDEX_FILE: join(scratch, "index") };
  try {
    runGit(repoRoot, ["read-tree", base], { env });
    runGit(repoRoot, ["update-index", "--force-remove", "-z", "--stdin"], {
      env,
      input: `${paths.join("\0")}\0`,
    });
    return runGit(repoRoot, ["write-tree"], { env }).trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

const publishBranch = (repoRoot: string, base: string, paths: readonly string[]) => {
  const prior = inspectPublishedBranch(repoRoot, base);
  const tree = stagePruneTree(repoRoot, base, paths);
  if (
    prior &&
    runGit(repoRoot, ["show", "-s", "--format=%T%n%P", prior]).trim() === `${tree}\n${base}`
  ) {
    return;
  }

  const commit = runGit(repoRoot, ["commit-tree", tree, "-p", base, "-m", TITLE], {
    env: {
      GIT_AUTHOR_NAME: BOT_NAME,
      GIT_AUTHOR_EMAIL: BOT_EMAIL,
      GIT_COMMITTER_NAME: BOT_NAME,
      GIT_COMMITTER_EMAIL: BOT_EMAIL,
    },
  }).trim();
  runRemoteGit(repoRoot, [
    "push",
    `--force-with-lease=${BRANCH_REF}:${prior}`,
    "origin",
    `${commit}:${BRANCH_REF}`,
  ]);
};

const upsertPr = (gh: GhRunner, repository: string, paths: readonly string[]) => {
  const [owner] = repository.split("/");
  const pulls = `repos/${repository}/pulls`;
  const query = new URLSearchParams({ state: "open", base: "main", head: `${owner}:${BRANCH}` });
  const pr = gh(["api", `${pulls}?${query}`, "--jq", ".[0].number // empty"]).trim();
  const body = [
    "## Why",
    "",
    `Remove ${paths.length} verification record(s) already read by the \`records\` scout run and at least ${RETENTION_DAYS} days old.`,
    "",
    "## What changed",
    "",
    `- Deleted ${paths.length} verification record(s) (\`${paths[0]}\` through \`${paths.at(-1)}\`).`,
    "",
    "> If GitHub asks for approval, select **Approve workflows to run** to start the required `verify` check.",
  ].join("\n");

  if (pr === "") {
    gh([
      "api",
      pulls,
      "--method",
      "POST",
      "--raw-field",
      "base=main",
      "--raw-field",
      `head=${BRANCH}`,
      "--raw-field",
      `title=${TITLE}`,
      "--raw-field",
      `body=${body}`,
    ]);
    return;
  }
  if (!/^[1-9]\d*$/.test(pr)) {
    throw new Error("GitHub returned an invalid pruning pull request number.");
  }
  gh(["api", `${pulls}/${pr}`, "--method", "PATCH", "--raw-field", `body=${body}`]);
};

export const publishPrunedVerifications = ({
  repoRoot,
  gh,
  repository,
}: {
  repoRoot: string;
  gh: GhRunner;
  repository: string;
}): boolean => {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error("GITHUB_REPOSITORY must name the GitHub repository as owner/name.");
  }
  const base = runGit(repoRoot, ["rev-parse", "--verify", "origin/main^{commit}"]).trim();
  const { prunable } = readPrunePlan({ repoRoot, gh, ref: base });
  if (prunable.length === 0) {
    return false;
  }
  publishBranch(repoRoot, base, prunable);
  upsertPr(gh, repository, prunable);
  return true;
};

if (import.meta.main) {
  if (process.argv.length !== 2) {
    throw new Error("Usage: node tooling/agents/publish-pruned-verifications.ts");
  }
  const published = publishPrunedVerifications({
    repoRoot: REPO_ROOT,
    gh: runGh(REPO_ROOT),
    repository: process.env.GITHUB_REPOSITORY ?? "",
  });
  console.log(
    published
      ? "Published verification record pruning."
      : "No verification records eligible for pruning.",
  );
}
