import { AGENT_LABELS, findProtectedPaths } from "../../verification/agent-policy.ts";
import type { RestPullReview, RestPullReviewComment, IssueComment } from "../github.ts";
import { isMaintainerText } from "./desk.ts";

/** The checks Tier 1 auto-merge needs on the head commit; `CodeRabbit` is its independent reviewer. */
const AUTO_MERGE_REQUIRED_CHECKS = ["verify", "agent-policy", "CodeRabbit"] as const;

/** What the eligibility rules read of one pull request beyond its labels and draft state. */
export type AutoMergeActivity = {
  /** Paths the pull request changes; null when GitHub's listing was cut short. */
  files: readonly string[] | null;
  checks: ReadonlyArray<{ name: string; status: string; conclusion: string | null }>;
  comments: readonly IssueComment[];
  reviews: readonly RestPullReview[];
  reviewComments: readonly RestPullReviewComment[];
};

/**
 * Why an `agent:pr` pull request may not auto-merge, or null when it may (Tier 1). `activity` is
 * read only once the labels and draft state allow it. A trusted human's text of any kind, any
 * inline finding from a bot (resolved or outdated, since neither an agent resolving its thread nor
 * a moved line shows it was fixed), or a review requesting changes leaves the merge to the
 * maintainer.
 */
export const autoMergeBlocker = (
  pull: { labels: readonly string[]; draft: boolean },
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
  const { files, checks, comments, reviews, reviewComments } = readActivity();
  if (files === null) {
    return "its changed files could not be listed";
  }
  const protectedPaths = findProtectedPaths(files);
  if (protectedPaths.length > 0) {
    return `it changes protected paths (${protectedPaths.join(", ")})`;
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
  if (reviewComments.some((comment) => comment.isBot)) {
    return "a bot left an inline review finding";
  }
  if (reviews.some((review) => review.state.toUpperCase() === "CHANGES_REQUESTED")) {
    return "a review requests changes";
  }
  const touchedByMaintainer =
    comments.some(isMaintainerText) ||
    reviews.some((review) => review.submittedAt !== null && isMaintainerText(review)) ||
    reviewComments.some((comment) =>
      isMaintainerText({
        body: comment.body,
        authorAssociation: comment.author_association,
        isBot: comment.isBot,
      }),
    );
  return touchedByMaintainer ? "the maintainer commented or reviewed" : null;
};
