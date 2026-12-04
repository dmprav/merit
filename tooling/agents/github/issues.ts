import { z } from "zod";

import type { AgentLabel } from "../../verification/agent-policy.ts";
import {
  type RestIssue,
  restIssueSchema,
  toRestIssue,
  type IssueComment,
  restIssueCommentSchema,
  toIssueComment,
  type RestIssueCommentEntry,
  restCommentEntrySchema,
  restLabelSchema,
  restCreatedCommentSchema,
} from "./rest-model.ts";
import { type RestContext, REST_PAGE_SIZE } from "./transport.ts";

export type IssueState = "open" | "closed";

/** Whether a failed `gh api` call was answered HTTP 404, as its error output reports. */
const isNotFound = (error: unknown): boolean => {
  const stderr = error instanceof Error && "stderr" in error ? error.stderr : undefined;
  // The error's message repeats the command line, which may itself contain "404" in a path.
  const output = typeof stderr === "string" && stderr ? stderr : String(error);
  return /\(HTTP 404\)|HTTP 404\b/.test(output);
};

/**
 * Lists issues and pull requests in `state`, optionally only those carrying `label` and only those
 * updated at or after `since` (an ISO timestamp).
 */
export const listRestIssues = (
  { endpoint, paginate }: RestContext,
  { state, label, since }: { state: IssueState; label?: AgentLabel; since?: string },
): RestIssue[] => {
  const query = new URLSearchParams({ state, per_page: String(REST_PAGE_SIZE) });
  if (label) {
    query.set("labels", label);
  }
  if (since) {
    query.set("since", since);
  }
  return paginate(endpoint(`issues?${query.toString()}`), z.array(restIssueSchema)).flatMap(
    (page) => page.map(toRestIssue),
  );
};

export const getRestIssue = ({ endpoint, api }: RestContext, number: number): RestIssue =>
  toRestIssue(restIssueSchema.parse(api([endpoint(`issues/${number}`)])));

export const listRestIssueComments = (
  { endpoint, paginate }: RestContext,
  number: number,
): IssueComment[] =>
  paginate(
    endpoint(`issues/${number}/comments?per_page=${REST_PAGE_SIZE}`),
    z.array(restIssueCommentSchema),
  )
    .flat()
    .map(toIssueComment);

const listRestIssueCommentEntries = (
  { endpoint, paginate }: RestContext,
  number: number,
): RestIssueCommentEntry[] =>
  paginate(
    endpoint(`issues/${number}/comments?per_page=${REST_PAGE_SIZE}`),
    z.array(restCommentEntrySchema),
  )
    .flat()
    .map((comment) => ({
      id: comment.id,
      body: comment.body ?? "",
      authorLogin: comment.user?.login ?? null,
    }));

const restCreatedIssueSchema = z.object({
  number: z.number(),
  html_url: z.string(),
  labels: z.array(restLabelSchema).default([]),
});

/** Returns any requested labels missing from GitHub's created-issue response (case-insensitive). */
const findMissingAppliedLabels = (
  requestedLabels: readonly string[],
  appliedLabels: readonly { name: string }[],
): string[] => {
  const applied = new Set(appliedLabels.map((label) => label.name.toLowerCase()));
  return requestedLabels.filter((label) => !applied.has(label.toLowerCase()));
};

/** Files an issue and returns its number and URL, failing when GitHub drops a requested label. */
export const createRestIssue = (
  { endpoint, send }: RestContext,
  { title, body, labels }: { title: string; body: string; labels: readonly string[] },
): { number: number; url: string } => {
  const created = restCreatedIssueSchema.parse(
    send("POST", endpoint("issues"), [
      `title=${title}`,
      `body=${body}`,
      ...labels.map((label) => `labels[]=${label}`),
    ]),
  );
  const missingLabels = findMissingAppliedLabels(labels, created.labels);
  if (missingLabels.length > 0) {
    throw new Error(
      `Issue created at ${created.html_url}, but GitHub did not apply requested label(s): ${missingLabels.join(", ")}. Check token permissions and apply the missing labels manually.`,
    );
  }
  return { number: created.number, url: created.html_url };
};

export const restIssueOperations = (context: RestContext) => ({
  getIssue: (number: number): RestIssue => getRestIssue(context, number),

  /** Lists open issues and pull requests carrying `label`; pull requests have `isPullRequest`. */
  listOpenIssues: (label: AgentLabel): RestIssue[] =>
    listRestIssues(context, { state: "open", label }),

  /** Lists closed issues and pull requests carrying `label` that were updated at or after `since`. */
  listClosedIssues: (label: AgentLabel, since: string): RestIssue[] =>
    listRestIssues(context, { state: "closed", label, since }),

  listIssueComments: (number: number): IssueComment[] => listRestIssueComments(context, number),

  /** Lists every comment on an issue or pull request, oldest first, with its id and author. */
  listIssueCommentEntries: (number: number): RestIssueCommentEntry[] =>
    listRestIssueCommentEntries(context, number),

  /** Posts a comment and returns its id, or undefined when GitHub's response carries none. */
  postIssueComment: (number: number, body: string): number | undefined =>
    restCreatedCommentSchema.safeParse(
      context.send("POST", context.endpoint(`issues/${number}/comments`), [`body=${body}`]),
    ).data?.id,

  updateIssueComment: (commentId: number, body: string) => {
    context.send("PATCH", context.endpoint(`issues/comments/${commentId}`), [`body=${body}`]);
  },

  addLabels: (number: number, labels: readonly AgentLabel[]) => {
    context.send(
      "POST",
      context.endpoint(`issues/${number}/labels`),
      labels.map((label) => `labels[]=${label}`),
    );
  },

  /** Removes a label; one the issue no longer carries is already removed, so a 404 is not an error. */
  removeLabel: (number: number, label: AgentLabel) => {
    try {
      context.send(
        "DELETE",
        context.endpoint(`issues/${number}/labels/${encodeURIComponent(label)}`),
      );
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  },

  /** Files an issue and returns its number and URL, failing when GitHub drops a requested label. */
  createIssue: (issue: {
    title: string;
    body: string;
    labels: readonly AgentLabel[];
  }): { number: number; url: string } => createRestIssue(context, issue),

  /** Replaces an issue's body. */
  updateIssueBody: (number: number, body: string) => {
    context.send("PATCH", context.endpoint(`issues/${number}`), [`body=${body}`]);
  },

  /** Closes an issue as not planned, the reason GitHub shows for a rejected request. */
  closeIssueAsNotPlanned: (number: number) => {
    context.send("PATCH", context.endpoint(`issues/${number}`), [
      "state=closed",
      "state_reason=not_planned",
    ]);
  },
});
