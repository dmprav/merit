import {
  AGENT_LABELS,
  findProtectedPaths,
  isAgentAuthored,
  TRUSTED_AUTHOR_ASSOCIATIONS,
} from "../../verification/agent-policy.ts";
import { recordPath } from "../../verification/verification-record.ts";
import type { RestPullReview, RestPullReviewComment, IssueComment } from "../github.ts";
import { reviewLabelFor } from "./open-pr.ts";
import { botReviewBodyHasFindings, GITAR_CHECK, gitarReviewIsClean } from "./review-findings.ts";

/** The checks Tier 1 auto-merge needs on the head commit. */
const AUTO_MERGE_REQUIRED_CHECKS = ["verify", "agent-policy", GITAR_CHECK] as const;

/** Conclusions of a check outside the required three that do not hold a merge back. */
const HARMLESS_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

/** What the eligibility rules read of one pull request beyond its labels and draft state. */
export type AutoMergeActivity = {
  /** Paths the pull request changes; null when GitHub's listing was cut short. */
  files: readonly string[] | null;
  checks: ReadonlyArray<{ name: string; status: string; conclusion: string | null }>;
  comments: readonly IssueComment[];
  reviews: readonly RestPullReview[];
  reviewComments: readonly RestPullReviewComment[];
  gitarStartedAt: string | null | undefined;
  /** The head commit's date, in milliseconds. */
  headMs: number;
  /** When the owner's session last wrote a comment, review, or reply (not a takeover marker), or null. */
  ownerTextMs: number | null;
  /** When the latest takeover dispatch marker was written, or null. */
  takeoverMs: number | null;
};

type Authored = { body: string | null | undefined; authorAssociation: string; isBot: boolean };

/** Text a person wrote, as opposed to a bot or an agent session that signed it with the footer. */
const isPersonText = ({ body, authorAssociation, isBot }: Authored): boolean =>
  !isBot && !(TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation) && isAgentAuthored(body));

/** Why someone's text on the pull request leaves it to the maintainer, or null. */
const textBlocker = ({
  comments,
  reviews,
  reviewComments,
}: Pick<AutoMergeActivity, "comments" | "reviews" | "reviewComments">): string | null => {
  const people: Authored[] = [
    ...comments,
    ...reviews.filter((review) => review.submittedAt !== null),
    ...reviewComments.map((comment) => ({
      body: comment.body,
      authorAssociation: comment.author_association,
      isBot: comment.isBot,
    })),
  ].filter(isPersonText);
  if (people.length > 0) {
    return people.some(({ authorAssociation }) =>
      TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation),
    )
      ? "the maintainer commented or reviewed"
      : "a person commented or reviewed";
  }
  return null;
};

/**
 * Why the owner's session may still push, or null once it reported on the head commit. A check
 * finishing after the report needs no wait: one that passed gives the session nothing to answer,
 * and one that failed blocks on its own.
 */
const sessionBlocker = ({
  headMs,
  ownerTextMs,
  takeoverMs,
}: Pick<AutoMergeActivity, "headMs" | "ownerTextMs" | "takeoverMs">): string | null => {
  // Comparisons are written so an unreadable date (NaN) never lets a pull request through.
  if (takeoverMs !== null && (ownerTextMs === null || !(takeoverMs < ownerTextMs))) {
    return "a takeover holds it";
  }
  if (ownerTextMs === null || !(ownerTextMs > headMs)) {
    return "its session has not reported on the head commit";
  }
  return null;
};

/**
 * Why an `agent:pr` pull request may not auto-merge, or null when it may (Tier 1). `activity` is
 * read only once the labels and draft state allow it. Every check on the head must have finished
 * without failing. A bot finding, a review requesting changes, or a person's comment or review
 * leaves the merge to the maintainer. Gitar must also publish a clean review after it starts
 * checking this head. The session reports after the head commit with no takeover since.
 */
export const autoMergeBlocker = (
  pull: { number: number; labels: readonly string[]; draft: boolean },
  readActivity: () => AutoMergeActivity,
): string | null => {
  if (!pull.labels.includes(AGENT_LABELS.skim)) {
    return `not labeled ${AGENT_LABELS.skim}`;
  }
  if (pull.labels.includes(AGENT_LABELS.read)) {
    return `labeled ${AGENT_LABELS.read}`;
  }
  if (pull.labels.includes(AGENT_LABELS.needsHuman)) {
    return `labeled ${AGENT_LABELS.needsHuman}`;
  }
  if (pull.draft) {
    return "a draft";
  }
  const { files, checks, comments, reviews, reviewComments, gitarStartedAt, ...times } =
    readActivity();
  if (files === null) {
    return "its changed files could not be listed";
  }
  const protectedPaths = findProtectedPaths(files);
  if (protectedPaths.length > 0) {
    return `it changes protected paths (${protectedPaths.join(", ")})`;
  }
  const ownRecord = recordPath(pull.number);
  if (reviewLabelFor(files.filter((path) => path !== ownRecord)) !== AGENT_LABELS.skim) {
    return `its changed files require ${AGENT_LABELS.read}`;
  }
  const notPassed = AUTO_MERGE_REQUIRED_CHECKS.filter((name) => {
    const named = checks.filter((check) => check.name === name);
    return (
      named.length === 0 ||
      !named.every((check) => check.status === "COMPLETED" && check.conclusion === "SUCCESS")
    );
  });
  if (notPassed.length > 0) {
    return `${notPassed.join(", ")} did not pass on the head commit`;
  }
  const unfinished = [
    ...new Set(
      checks
        .filter(
          (check) =>
            check.status !== "COMPLETED" || !HARMLESS_CONCLUSIONS.has(check.conclusion ?? ""),
        )
        .map((check) => check.name),
    ),
  ];
  if (unfinished.length > 0) {
    return `${unfinished.join(", ")} did not finish or failed on the head commit`;
  }
  if (reviewComments.some((comment) => comment.isBot)) {
    return "a bot left an inline review finding";
  }
  if (reviews.some(botReviewBodyHasFindings)) {
    return "a bot left a finding in its review body";
  }
  if (reviews.some((review) => review.state.toUpperCase() === "CHANGES_REQUESTED")) {
    return "a review requests changes";
  }
  if (!gitarReviewIsClean(comments, gitarStartedAt)) {
    return "Gitar did not publish a clean review for the head commit";
  }
  return textBlocker({ comments, reviews, reviewComments }) ?? sessionBlocker(times);
};
