import { errorMessage } from "../../cli.ts";
import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import type { GitHubRestClient } from "../github.ts";
import { autoMergeBlocker } from "./auto-merge.ts";
import { hasFailedRequiredCheck, normalizeRestChecks, VERIFY_CHECK_NAME } from "./check-status.ts";
import { latestDispatchMs, onlyPullRequests } from "./dispatch-state.ts";
import { GITAR_APP_ID, GITAR_CHECK } from "./review-findings.ts";
import { latestOwnerTextMs } from "./stale.ts";

const CHECK_APPS = new Map([
  ["verify", 15368],
  ["agent-policy", 15368],
  [GITAR_CHECK, GITAR_APP_ID],
]);

/**
 * Why `pull` may not auto-merge, or null. A pull request with auto-merge on counts a failed read as
 * a reason, so the check never leaves auto-merge on for one it could not judge.
 */
const readAutoMergeBlocker = (
  client: GitHubRestClient,
  pull: ReturnType<GitHubRestClient["getPull"]>,
): string | null => {
  if (pull.baseRefName !== "main") {
    return "it does not target main";
  }
  try {
    return autoMergeBlocker(pull, () => {
      const checks = client.listCommitChecks(pull.headSha);
      const checkRuns = checks.checkRuns.filter(
        ({ name, appId }) => !CHECK_APPS.has(name) || CHECK_APPS.get(name) === appId,
      );
      const gitar = checkRuns
        .filter(({ name }) => name === GITAR_CHECK)
        .toSorted((a, b) => b.id - a.id)[0];
      const comments = client.listIssueComments(pull.number);
      const reviews = client.listReviews(pull.number);
      const reviewComments = client.listReviewComments(pull.number);
      return {
        files: client.listPullFiles(pull.number),
        checks: normalizeRestChecks({
          checkRuns,
          statuses: checks.statuses.filter(({ context }) => !CHECK_APPS.has(context)),
        }),
        comments,
        reviews,
        reviewComments,
        gitarStartedAt: gitar?.startedAt,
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

const mergeOrPreview = (
  client: GitHubRestClient,
  { number, headSha }: ReturnType<GitHubRestClient["getPull"]>,
  { apply, checkMain }: { apply: boolean; checkMain: boolean },
): string => {
  if (checkMain) {
    const { checkRuns } = client.listCommitChecks("main");
    const verify = checkRuns.filter(
      ({ name, appId }) => name === VERIFY_CHECK_NAME && appId === CHECK_APPS.get(name),
    );
    if (hasFailedRequiredCheck(normalizeRestChecks({ checkRuns: verify, statuses: [] }))) {
      return `auto-merge held #${number}: verify failed on main`;
    }
  }
  if (apply) {
    client.squashMerge(number, headSha);
  }
  const action = apply ? "merged" : "would merge";
  return `auto-merge ${action} #${number} at ${headSha.slice(0, 7)}`;
};

/**
 * Reports the disposition of one pull request and whether the desk alone held it back.
 * The unscoped run also cancels native auto-merge on ineligible or unreadable pull requests.
 */
const settleAutoMerge = (
  client: GitHubRestClient,
  {
    number,
    apply,
    blockedBy,
    scoped,
    cancelNative,
  }: {
    number: number;
    apply: boolean;
    blockedBy: string | null;
    scoped: boolean;
    cancelNative: boolean;
  },
): { notes: string[]; heldBack: boolean } => {
  let pull: ReturnType<GitHubRestClient["getPull"]>;
  try {
    pull = client.getPull(number);
  } catch (error) {
    if (!cancelNative) {
      throw error;
    }
    return { notes: turnOffUnreadable(client, { number, apply, error }), heldBack: false };
  }
  const blocker =
    cancelNative && pull.autoMerge && blockedBy !== null
      ? null
      : readAutoMergeBlocker(client, pull);
  const reason = blocker ?? blockedBy;
  if (reason === null) {
    return {
      notes: [mergeOrPreview(client, pull, { apply, checkMain: !cancelNative })],
      heldBack: false,
    };
  }
  if (scoped) {
    return { notes: [`auto-merge held #${number}: ${reason}`], heldBack: false };
  }
  if (!cancelNative || !pull.autoMerge) {
    return { notes: [], heldBack: blocker === null };
  }
  if (apply) {
    client.disableAutoMerge(number);
  }
  return { notes: [`auto-merge off #${number}: ${reason}`], heldBack: false };
};

/**
 * Squash-merges open `agent:pr` pull requests that qualify for Tier 1 and cancels native
 * auto-merge on ineligible ones. The hosted runner and single-PR runs only squash-merge.
 * In preview, it reports proposed actions without writing.
 */
export const applyAutoMerge = (
  client: GitHubRestClient,
  {
    apply,
    blockedBy,
    prNumber,
    mergeOnly = false,
  }: {
    apply: boolean;
    blockedBy: string | null;
    prNumber?: number;
    mergeOnly?: boolean;
  },
): string[] => {
  const candidates = onlyPullRequests(client.listOpenIssues(AGENT_LABELS.pr)).filter(
    ({ number }) => prNumber === undefined || number === prNumber,
  );
  if (prNumber !== undefined && candidates.length === 0) {
    return [`auto-merge held #${prNumber}: requires an open ${AGENT_LABELS.pr} pull request`];
  }
  const notes: string[] = [];
  let heldBack = 0;
  for (const { number } of candidates) {
    try {
      const settled = settleAutoMerge(client, {
        number,
        apply,
        blockedBy,
        scoped: prNumber !== undefined,
        cancelNative: prNumber === undefined && !mergeOnly,
      });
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
