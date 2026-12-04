import { errorMessage } from "../../cli.ts";
import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import type { GitHubRestClient } from "../github.ts";
import { autoMergeBlocker } from "./auto-merge.ts";
import { normalizeRestChecks } from "./check-status.ts";
import { latestDispatchMs, onlyPullRequests } from "./dispatch-state.ts";
import { latestOwnerTextMs } from "./stale.ts";

/**
 * Why `pull` may not auto-merge, or null. A pull request with auto-merge on counts a failed read as
 * a reason, so the check never leaves auto-merge on for one it could not judge.
 */
const readAutoMergeBlocker = (
  client: GitHubRestClient,
  pull: ReturnType<GitHubRestClient["getPull"]>,
): string | null => {
  try {
    return autoMergeBlocker(pull, () => {
      const checks = client.listCommitChecks(pull.headSha);
      const comments = client.listIssueComments(pull.number);
      const reviews = client.listReviews(pull.number);
      const reviewComments = client.listReviewComments(pull.number);
      return {
        files: client.listPullFiles(pull.number),
        checks: normalizeRestChecks(checks),
        comments,
        reviews,
        reviewComments,
        headMs: Date.parse(client.getCommitDate(pull.headSha)),
        ownerTextMs: latestOwnerTextMs({ comments, reviews, replies: reviewComments }),
        takeoverMs: latestDispatchMs(comments),
      };
    });
  } catch (error) {
    if (!pull.autoMerge) {
      throw error;
    }
    return `its eligibility could not be read (${errorMessage(error)})`;
  }
};

/**
 * The notes for a pull request that could not be read: its auto-merge state is unknown, so with
 * `apply` turn it off rather than trust it was off, noting a failure of that too.
 */
const turnOffUnreadable = (
  client: GitHubRestClient,
  { number, apply, error }: { number: number; apply: boolean; error: unknown },
): string[] => {
  const notes = [`auto-merge #${number} failed: ${errorMessage(error)}`];
  if (apply) {
    try {
      client.disableAutoMerge(number);
    } catch (disableError) {
      notes.push(`auto-merge #${number} could not be turned off: ${errorMessage(disableError)}`);
    }
  }
  return notes;
};

/**
 * Settles auto-merge for one pull request, writing only with `apply`: the note for a change it
 * made, and whether `blockedBy` alone kept a qualifying pull request from it. While `blockedBy` is
 * set, auto-merge goes off before anything else is read, so no failed read can leave it on. A pull
 * request that cannot be read at all gets auto-merge turned off too, blind, with a note for each failure.
 */
const settleAutoMerge = (
  client: GitHubRestClient,
  { number, apply, blockedBy }: { number: number; apply: boolean; blockedBy: string | null },
): { notes: string[]; heldBack: boolean } => {
  let pull: ReturnType<GitHubRestClient["getPull"]>;
  try {
    pull = client.getPull(number);
  } catch (error) {
    return { notes: turnOffUnreadable(client, { number, apply, error }), heldBack: false };
  }
  const blocker = pull.autoMerge && blockedBy !== null ? null : readAutoMergeBlocker(client, pull);
  const reason = blocker ?? blockedBy;
  if (reason === null && !pull.autoMerge) {
    if (apply) {
      client.enableAutoMerge(number);
    }
    return { notes: [`auto-merge on #${number}`], heldBack: false };
  }
  if (reason !== null && pull.autoMerge) {
    if (apply) {
      client.disableAutoMerge(number);
    }
    return { notes: [`auto-merge off #${number}: ${reason}`], heldBack: false };
  }
  return { notes: [], heldBack: reason !== null && blocker === null };
};

/**
 * Turns GitHub squash auto-merge on for each open `agent:pr` pull request that qualifies for Tier 1,
 * and off for each that has it on but does not qualify, or while `blockedBy` (why the switch or the
 * gate holds everything back) is set. Returns one note per change, one when `blockedBy` holds back
 * pull requests that would otherwise qualify, and one per pull request that could not be read or
 * changed. Without `apply`, reports the same and writes nothing.
 */
export const applyAutoMerge = (
  client: GitHubRestClient,
  { apply, blockedBy }: { apply: boolean; blockedBy: string | null },
): string[] => {
  const notes: string[] = [];
  let heldBack = 0;
  for (const { number } of onlyPullRequests(client.listOpenIssues(AGENT_LABELS.pr))) {
    try {
      const settled = settleAutoMerge(client, { number, apply, blockedBy });
      heldBack += settled.heldBack ? 1 : 0;
      notes.push(...settled.notes);
    } catch (error) {
      notes.push(`auto-merge #${number} failed: ${errorMessage(error)}`);
    }
  }
  if (heldBack > 0) {
    notes.push(`auto-merge not applied to ${heldBack} qualifying pull request(s): ${blockedBy}.`);
  }
  return notes;
};
