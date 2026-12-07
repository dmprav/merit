import {
  AGENT_LABELS,
  extractLinkedIssueNumbers,
  findAppliedMigrationEdits,
} from "../../verification/agent-policy.ts";
import { recordPath, type ChangedFile } from "../../verification/verification-record.ts";
import type { GitHubRestClient } from "../github.ts";
import { classifyProposalTier } from "../proposal.ts";
import { readIssue } from "./dispatch-state.ts";

/**
 * The label that tells the maintainer how to review a pull request: `agent:skim` when its diff is
 * a Tier 1 change, and `agent:read` otherwise, always for a diff that touches a protected path.
 */
export const reviewLabelFor = (paths: readonly string[]) =>
  classifyProposalTier({ paths, ambiguous: false }).tier === 1
    ? AGENT_LABELS.skim
    : AGENT_LABELS.read;

export type OpenPrOutcome = {
  status: "reused" | "created";
  number: number;
  url: string;
  headRefName: string;
  reviewLabel: typeof AGENT_LABELS.skim | typeof AGENT_LABELS.read;
};

/**
 * The review labels of the open pull request `open-pr` would reuse, after checking that it closes
 * the same issue as the new body: a branch's pull request for another issue is never relabeled.
 */
const readReusablePrLabels = (
  client: Pick<GitHubRestClient, "getPull">,
  prNumber: number,
  issueNumber: number,
): readonly string[] => {
  const existing = client.getPull(prNumber);
  const closes = extractLinkedIssueNumbers(existing.body);
  if (closes.length !== 1 || closes[0] !== issueNumber) {
    throw new Error(
      `Refusing to reuse pull request #${prNumber}: its body does not close exactly #${issueNumber}, which the new body does.`,
    );
  }
  return existing.labels;
};

/**
 * Refuses to open a pull request for an issue this session no longer owns: the issue must be open,
 * still `agent:in-progress`, and its current dispatch must be the one the session noted. A session
 * whose dispatch expired and was released or taken again must stop instead.
 */
const assertOwnsDispatch = (
  client: Pick<GitHubRestClient, "getIssue" | "listIssueComments">,
  issueNumber: number,
  dispatchedAt: string | undefined,
): void => {
  if (!dispatchedAt) {
    throw new Error(
      `No open pull request from this head closes #${issueNumber}, and creating one needs --dispatched-at, the dispatchedAt this session was given; a shepherd rerun omits it, so stop and leave a closed pull request closed.`,
    );
  }
  const issue = readIssue(client, issueNumber);
  const owned =
    issue.state === "OPEN" &&
    issue.labels.includes(AGENT_LABELS.inProgress) &&
    issue.dispatchedAt !== null &&
    Date.parse(issue.dispatchedAt) === Date.parse(dispatchedAt);
  if (!owned) {
    throw new Error(
      `Issue #${issueNumber} is no longer this session's (state ${issue.state}, dispatchedAt ${issue.dispatchedAt ?? "none"}, labels ${issue.labels.join(", ") || "none"}); stop without opening a pull request.`,
    );
  }
};

/**
 * Reuses the open pull request from `head` into `base`, or creates one, then labels it `agent:pr`
 * and for the review effort its diff needs. Refuses a body that closes no issue, a diff that edits
 * an applied migration, reusing a pull request that closes a different issue, and creating one for
 * an issue whose current dispatch is not `dispatchedAt`; each refusal comes before any write. A
 * pull request left unlabeled is reported through `warn` before the labeling error is rethrown,
 * because the dispatcher would otherwise never see it.
 */
export const openAgentPr = (
  client: Pick<
    GitHubRestClient,
    | "findOpenPull"
    | "createPull"
    | "addLabels"
    | "removeLabel"
    | "getPull"
    | "getIssue"
    | "listIssueComments"
  >,
  {
    dispatchedAt,
    ...pull
  }: { title: string; head: string; base: string; body: string; dispatchedAt?: string },
  changedFiles: readonly ChangedFile[],
  warn: (line: string) => void,
): OpenPrOutcome => {
  const [issueNumber, ...otherIssues] = extractLinkedIssueNumbers(pull.body);
  if (issueNumber === undefined || otherIssues.length > 0) {
    throw new Error(
      "The pull request body must link exactly one issue, its own, with `Closes #<issue-number>`.",
    );
  }
  const migrationEdits = findAppliedMigrationEdits(changedFiles);
  if (migrationEdits.length > 0) {
    throw new Error(`Refusing to open a pull request.\n${migrationEdits.join("\n")}`);
  }
  const existingPr = client.findOpenPull(pull);
  // The pull request's own required verification record does not change how it is reviewed.
  const ownRecord = existingPr ? recordPath(existingPr.number) : null;
  const reviewLabel = reviewLabelFor(
    changedFiles.map((file) => file.path).filter((path) => path !== ownRecord),
  );
  const existingLabels = existingPr
    ? readReusablePrLabels(client, existingPr.number, issueNumber)
    : [];
  if (!existingPr) {
    assertOwnsDispatch(client, issueNumber, dispatchedAt);
  }
  const pr = existingPr ?? client.createPull(pull);
  try {
    client.addLabels(pr.number, [AGENT_LABELS.pr, reviewLabel]);
  } catch (error) {
    warn(
      JSON.stringify({
        status: "created_unlabeled",
        number: pr.number,
        url: pr.url,
        headRefName: pr.headRefName,
      }),
    );
    throw error;
  }
  // A session whose dispatch was released and retaken still owns the issue its pull request closes.
  client.addLabels(issueNumber, [AGENT_LABELS.inProgress]);
  const otherLabel = reviewLabel === AGENT_LABELS.skim ? AGENT_LABELS.read : AGENT_LABELS.skim;
  if (existingLabels.includes(otherLabel)) {
    client.removeLabel(pr.number, otherLabel);
  }
  return {
    status: existingPr ? "reused" : "created",
    number: pr.number,
    url: pr.url,
    headRefName: pr.headRefName,
    reviewLabel,
  };
};
