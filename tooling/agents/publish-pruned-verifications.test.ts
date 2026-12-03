import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { runGit } from "../git.ts";
import { type GhRunner } from "./prune-verifications.ts";
import { publishPrunedVerifications } from "./publish-pruned-verifications.ts";

const BRANCH_REF = "refs/heads/chore/prune-verifications";
const REPOSITORY = "example/merit";
const PULLS = `repos/${REPOSITORY}/pulls`;
const DATE = "2024-01-01T12:00:00Z";

let scratch: string;
let repoRoot: string;
let remoteRoot: string;

const git = (args: readonly string[]) => runGit(repoRoot, args).trim();

const readPublishedCommit = () => runGit(remoteRoot, ["rev-parse", BRANCH_REF]).trim();

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "merit-prune-publish-test-"));
  repoRoot = join(scratch, "merit");
  remoteRoot = join(scratch, "origin.git");
  runGit(scratch, ["init", "--quiet", "--bare", remoteRoot]);
  runGit(scratch, ["init", "--quiet", "--initial-branch=main", repoRoot]);
  git(["config", "user.name", "Maintainer"]);
  git(["config", "user.email", "maintainer@example.com"]);
  git(["config", "core.hooksPath", ".git/hooks"]);
  git(["config", "commit.gpgSign", "false"]);
  mkdirSync(join(repoRoot, "verifications"));
  for (const number of [7, 9]) {
    writeFileSync(join(repoRoot, "verifications", `${number}.md`), `Verified #${number}\n`);
  }
  writeFileSync(join(repoRoot, "verifications", "README.md"), "# Verification records\n");
  git(["add", "--", "verifications"]);
  runGit(repoRoot, ["commit", "--quiet", "-m", "Add verification records"], {
    env: { GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE },
  });
  git(["remote", "add", "origin", remoteRoot]);
  git(["push", "origin", "main"]);
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const github = (initialCursor: number) => {
  let lastScoutedPr = initialCursor;
  const calls: string[][] = [];
  let openPr = "";
  let failCreate = false;

  const gh: GhRunner = (args) => {
    calls.push([...args]);
    const [command, endpoint, , method] = args;
    expect(command).toBe("api");
    if (args.at(-1)?.endsWith("/issues/219/comments?per_page=100")) {
      return "[[]]";
    }
    if (endpoint?.endsWith("/issues/219")) {
      const cursor = { lastPrNumber: lastScoutedPr, lastRunAt: DATE };
      return JSON.stringify({
        state: "open",
        title: "chore: agent scout state",
        body: `<!-- merit-scout-state: ${JSON.stringify({ records: cursor })} -->`,
      });
    }
    if (endpoint?.startsWith(`${PULLS}?`)) {
      expect(new URLSearchParams(endpoint.split("?")[1]).get("head")).toBe(
        "example:chore/prune-verifications",
      );
      return openPr;
    }
    if (endpoint === PULLS && method === "POST") {
      if (failCreate) {
        failCreate = false;
        throw new Error("could not create PR");
      }
      openPr = "55";
      return "";
    }
    if (endpoint === `${PULLS}/55` && method === "PATCH") {
      return "";
    }
    throw new Error(`Unexpected GitHub request: ${args.join(" ")}`);
  };

  return {
    publish: () => publishPrunedVerifications({ repoRoot, gh, repository: REPOSITORY }),
    writes: () => calls.filter((args) => args.includes("--method")),
    failNextCreate: () => {
      failCreate = true;
    },
    advanceCursor: (number: number) => {
      lastScoutedPr = number;
    },
  };
};

test("makes no branch or pull request when no records are eligible", () => {
  const fake = github(1);

  expect(fake.publish()).toBe(false);

  expect(git(["ls-remote", "--refs", "origin", BRANCH_REF])).toBe("");
  expect(fake.writes()).toEqual([]);
});

test("prunes selected records without touching the checkout and reuses the pull request", () => {
  const fake = github(7);
  const base = git(["rev-parse", "HEAD"]);
  writeFileSync(join(repoRoot, "verifications", "7.md"), "work in progress\n");
  git(["add", "--", "verifications/7.md"]);
  const staged = git(["diff", "--cached"]);

  expect(fake.publish()).toBe(true);
  const prior = readPublishedCommit();
  expect(runGit(remoteRoot, ["diff", "--name-status", base, prior]).trim()).toBe(
    "D\tverifications/7.md",
  );
  expect(git(["rev-parse", "HEAD"])).toBe(base);
  expect(git(["diff", "--cached"])).toBe(staged);
  expect(fake.writes()).toEqual([
    expect.arrayContaining([PULLS, "POST", expect.stringContaining("`verifications/7.md`")]),
  ]);

  expect(fake.publish()).toBe(true);
  expect(readPublishedCommit()).toBe(prior);
  expect(fake.writes().at(-1)).toEqual(expect.arrayContaining([`${PULLS}/55`, "PATCH"]));

  fake.advanceCursor(9);
  expect(fake.publish()).toBe(true);
  expect(runGit(remoteRoot, ["diff", "--name-status", base, readPublishedCommit()]).trim()).toBe(
    "D\tverifications/7.md\nD\tverifications/9.md",
  );
  expect(fake.writes().at(-1)).toEqual(
    expect.arrayContaining([
      `${PULLS}/55`,
      "PATCH",
      expect.stringContaining("`verifications/9.md`"),
    ]),
  );
});

test("resumes pull request creation after the branch has already been published", () => {
  const fake = github(7);
  fake.failNextCreate();

  expect(fake.publish).toThrow("could not create PR");
  const prior = readPublishedCommit();

  expect(fake.publish()).toBe(true);
  expect(readPublishedCommit()).toBe(prior);
  expect(fake.writes().map((args) => args[3])).toEqual(["POST", "POST"]);
});

test("keeps a maintainer commit on the pruning branch", () => {
  const fake = github(7);
  const maintainerCommit = git([
    "commit-tree",
    "HEAD^{tree}",
    "-p",
    "HEAD",
    "-m",
    "Maintainer update",
  ]);
  git(["push", "origin", `${maintainerCommit}:${BRANCH_REF}`]);

  expect(fake.publish).toThrow("contains maintainer commits");
  expect(readPublishedCommit()).toBe(maintainerCommit);
  expect(fake.writes()).toEqual([]);
});

test("rejects a push when another writer creates the branch after the lease is observed", () => {
  const fake = github(7);
  const base = git(["rev-parse", "HEAD"]);
  const hook = join(repoRoot, ".git", "hooks", "pre-push");
  writeFileSync(hook, `#!/bin/sh\ngit -C "$2" update-ref ${BRANCH_REF} ${base}\n`, { mode: 0o755 });

  expect(fake.publish).toThrow(/failed to push/);
  expect(readPublishedCommit()).toBe(base);
  expect(fake.writes()).toEqual([]);
});

test("rejects unrecognized arguments before publishing", () => {
  const cli = fileURLToPath(new URL("./publish-pruned-verifications.ts", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "--dry-run"], { encoding: "utf8" });

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Usage: node tooling/agents/publish-pruned-verifications.ts");
});
