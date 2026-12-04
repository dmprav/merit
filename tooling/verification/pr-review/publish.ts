import { appendFileSync } from "node:fs";

import type { GitHubRestClient } from "../../agents/github.ts";

export const REVIEW_PACKET_MARKER = "<!-- merit-review-packet -->";

const DEFAULT_PUBLISHER_LOGIN = "github-actions[bot]";

/** The comment operations the sticky packet needs; `GitHubRestClient` provides them. */
export type ReviewPacketCommentClient = Pick<
  GitHubRestClient,
  "listIssueCommentEntries" | "postIssueComment" | "updateIssueComment"
>;

/**
 * Creates or updates the single sticky Review Packet comment on a pull request. With
 * `createIfMissing: false` it only updates an existing comment, so a packet with nothing to
 * say never adds one but still replaces findings an earlier revision reported.
 */
export const upsertReviewPacketComment = ({
  client,
  prNumber,
  body,
  createIfMissing = true,
  authorLogin = DEFAULT_PUBLISHER_LOGIN,
}: {
  client: ReviewPacketCommentClient;
  prNumber: number;
  body: string;
  createIfMissing?: boolean;
  authorLogin?: string;
}): { action: "created" | "updated" | "skipped"; id?: number } => {
  const existing = client
    .listIssueCommentEntries(prNumber)
    .find(
      (comment) =>
        comment.authorLogin === authorLogin && comment.body.includes(REVIEW_PACKET_MARKER),
    );

  if (existing) {
    client.updateIssueComment(existing.id, body);
    return { action: "updated", id: existing.id };
  }

  if (!createIfMissing) {
    return { action: "skipped" };
  }

  return { action: "created", id: client.postIssueComment(prNumber, body) };
};

export const appendGitHubFile = (name: "GITHUB_OUTPUT" | "GITHUB_STEP_SUMMARY", text: string) => {
  const file = process.env[name];
  if (file) {
    appendFileSync(file, text);
  }
};

/** GitHub rejects comment bodies over 65,536 characters. */
const MAX_COMMENT_LENGTH = 65_536;

/** GitHub Actions does not show a step summary larger than 1 MiB. */
export const MAX_STEP_SUMMARY_BYTES = 1024 * 1024;

/**
 * Trims a packet too long for a comment at a line boundary, closing the code fence and
 * disclosures it leaves open, and measures that closing markup so the result fits. The note
 * points to the job summary only when the summary holds the whole packet.
 */
export const fitCommentBody = (
  markdown: string,
  limit = MAX_COMMENT_LENGTH,
  { summaryHasAll = true }: { summaryHasAll?: boolean } = {},
): string => {
  if (markdown.length <= limit) {
    return markdown;
  }
  const note = summaryHasAll
    ? `_The packet is ${markdown.length} characters, more than a comment holds; the Review Packet job summary has all of it._`
    : `_The packet is ${markdown.length} characters, more than a comment holds, so the rest is cut._`;
  let budget = limit;
  // Each pass cuts earlier by the closing markup the last cut needed, until the result fits.
  while (budget > 0) {
    const lineEnd = markdown.lastIndexOf("\n", budget);
    const kept = markdown.slice(0, lineEnd > 0 ? lineEnd : budget);
    const { fence, details } = openBlocks(kept);
    const closing = [
      ...(fence ? [fence] : []),
      ...Array.from({ length: details }, () => "</details>"),
    ];
    const body = [kept, ...closing, "", note, ""].join("\n");
    if (body.length <= limit) {
      return body;
    }
    budget = Math.min(budget - 1, limit - (body.length - kept.length));
  }
  return `${note}\n`;
};

/**
 * What is still open at the end of `markdown`: the line that closes an open code fence, or "",
 * and how many disclosures lack their `</details>`. Follows CommonMark for fences, and counts
 * disclosure tags only outside fenced code, where SQL text could otherwise contain them.
 */
const openBlocks = (markdown: string): { fence: string; details: number } => {
  let active: { indent: string; run: string } | undefined;
  let details = 0;
  for (const line of markdown.split("\n")) {
    const match = /^(\s*)(`{3,}|~{3,})(.*)$/u.exec(line);
    if (match) {
      const [, indent = "", run = "", rest = ""] = match;
      if (!active) {
        active = { indent, run };
      } else if (run[0] === active.run[0] && run.length >= active.run.length && !rest.trim()) {
        active = undefined;
      }
      continue;
    }
    if (!active) {
      // Tags inside a code span are SQL text, not markup.
      const markup = line.replaceAll(/(`+).*?\1/gu, "");
      details +=
        (markup.match(/<details>/gu)?.length ?? 0) - (markup.match(/<\/details>/gu)?.length ?? 0);
    }
  }
  return { fence: active ? `${active.indent}${active.run}` : "", details: Math.max(0, details) };
};
