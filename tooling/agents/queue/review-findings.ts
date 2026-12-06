import type { IssueComment, RestPullReview } from "../github.ts";

export const GITAR_CHECK = "Gitar";
export const GITAR_APP_ID = 827041;

/** CodeRabbit reports findings it cannot attach to a diff line in the review body. */
export const botReviewBodyHasFindings = (review: RestPullReview): boolean =>
  review.isBot &&
  review.submittedAt !== null &&
  (/^\*\*Actionable comments posted: [1-9]\d*\*\*/im.test(review.body) ||
    /<summary>[^<\n]*Outside diff range comments \([1-9]\d*\)/i.test(review.body));

/** Gitar can report a successful run with findings. Its dashboard carries the review verdict. */
export const gitarReviewIsClean = (
  comments: readonly IssueComment[],
  startedAt: string | null | undefined,
): boolean => {
  const dashboard = comments
    .filter(
      (comment) =>
        comment.isBot &&
        comment.authorLogin === "gitar-bot[bot]" &&
        comment.body.includes("<summary><b>Code Review</b>"),
    )
    .toSorted((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))[0];
  const header = dashboard?.body.match(/^<summary><b>Code Review<\/b>[^\n]*$/m)?.[0] ?? "";
  return (
    dashboard !== undefined &&
    Date.parse(dashboard.updatedAt ?? "") >= Date.parse(startedAt ?? "") &&
    /^<summary><b>Code Review<\/b> <kbd>✅ Approved<\/kbd> <kbd>[^<]+ risk<\/kbd><\/summary>$/.test(
      header,
    )
  );
};
