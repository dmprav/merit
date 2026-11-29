import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  createGitHubIssueClient,
  createGitHubRestClient,
  type GitHubIssueClient,
  type GitHubRestClient,
} from "../github.ts";
import { createFallowPort, type FallowPort } from "./fallow-reports.ts";
import { createGitPort, type GitPort } from "./git.ts";

export type IssuePort = Pick<GitHubIssueClient, "viewIssue" | "listIssues">;

/** The comments on the pinned state issue: read them all, post a state comment, and mark a loser. */
export type StateCommentsPort = Pick<
  GitHubRestClient,
  "listIssueComments" | "postIssueComment" | "updateIssueComment"
>;

/** Everything a scout run reads from or writes to outside its own process. */
export type ScoutPorts = {
  git: GitPort;
  issues: IssuePort;
  stateComments: StateCommentsPort;
  fallow: FallowPort;
  /** Reads a repository-relative file from the working tree, which a ready run has checked is at the scan tip. */
  readFile: (repoPath: string) => string;
  now: () => Date;
  /** Waits before a state write that lost a race tries again; `attempt` counts the tries so far. */
  pause: (attempt: number) => void;
  /** Reports a problem the run can continue past. */
  warn: (message: string) => void;
};

const RETRY_BASE_MS = 40;

/** Sleeps `attempt` times a base delay plus random jitter, so racing writers do not retry in step. */
const sleepWithJitter = (attempt: number): void => {
  const ms = RETRY_BASE_MS * attempt + Math.floor(Math.random() * RETRY_BASE_MS);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

export const createScoutPorts = (repoRoot: string): ScoutPorts => ({
  git: createGitPort(repoRoot),
  issues: createGitHubIssueClient({ repoRoot }),
  stateComments: createGitHubRestClient({ repoRoot }),
  fallow: createFallowPort(repoRoot),
  readFile: (repoPath) => readFileSync(resolve(repoRoot, repoPath), "utf8"),
  now: () => new Date(),
  pause: sleepWithJitter,
  warn: (message) => console.error(message),
});
