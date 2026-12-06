import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS, withAgentFooter } from "../../verification/agent-policy.ts";
import type { IssueComment, RestPullReview, RestPullReviewComment } from "../github.ts";
import { autoMergeBlocker, type AutoMergeActivity } from "./auto-merge.ts";

const passed = (name: string) => ({ name, status: "COMPLETED", conclusion: "SUCCESS" });

const issueComment = (over: Partial<IssueComment> = {}): IssueComment => ({
  id: 1,
  body: "text",
  authorAssociation: "OWNER",
  createdAt: "2026-12-01T00:00:00Z",
  isBot: false,
  ...over,
});

const review = (over: Partial<RestPullReview> = {}): RestPullReview => ({
  body: "",
  state: "COMMENTED",
  authorAssociation: "NONE",
  isBot: true,
  submittedAt: "2026-12-01T00:00:00Z",
  ...over,
});

const reviewComment = (over: Partial<RestPullReviewComment> = {}): RestPullReviewComment => ({
  id: 1,
  path: "a.ts",
  author_association: "NONE",
  user: { login: "coderabbitai[bot]" },
  isBot: true,
  body: "finding",
  created_at: "2026-12-01T00:00:00Z",
  ...over,
});

const gitarDashboard = issueComment({
  isBot: true,
  authorLogin: "gitar-bot[bot]",
  updatedAt: "2026-12-01T00:02:00Z",
  body: "<summary><b>Code Review</b> <kbd>✅ Approved</kbd> <kbd>🟢 Low risk</kbd></summary>",
});

const clean: AutoMergeActivity = {
  files: ["docs/guide.md"],
  checks: [passed("verify"), passed("agent-policy"), passed("Gitar")],
  comments: [
    issueComment({ body: withAgentFooter("Clean."), authorAssociation: "OWNER" }),
    gitarDashboard,
  ],
  reviews: [review({ body: "**Actionable comments posted: 0**" })],
  reviewComments: [],
  gitarStartedAt: "2026-12-01T00:01:00Z",
  headMs: 1000,
  ownerTextMs: 3000,
  takeoverMs: null,
};

type AutoMergePull = Parameters<typeof autoMergeBlocker>[0];

const skim: AutoMergePull = {
  number: 130,
  labels: [AGENT_LABELS.pr, AGENT_LABELS.skim],
  draft: false,
};

const blockerOf = (pull: AutoMergePull, activity: Partial<AutoMergeActivity> = {}) =>
  autoMergeBlocker(pull, () => ({ ...clean, ...activity }));

describe("autoMergeBlocker", () => {
  test.each([
    ["docs only", "docs/guide.md"],
    ["tests in one slice", "capabilities/applications/business/tests/allocation.test.ts"],
  ])("lets a clean pull request with %s and its verification record through", (_, path) => {
    expect(blockerOf(skim, { files: [path, `verifications/${skim.number}.md`] })).toBeNull();
  });

  test.each([
    {
      rule: "needs agent:skim",
      pull: { ...skim, labels: [AGENT_LABELS.pr] },
      blocker: "not labeled agent:skim",
    },
    {
      rule: "refuses agent:read",
      pull: { ...skim, labels: [...skim.labels, AGENT_LABELS.read] },
      blocker: "labeled agent:read",
    },
    {
      rule: "refuses agent:needs-human",
      pull: { ...skim, labels: [...skim.labels, AGENT_LABELS.needsHuman] },
      blocker: "labeled agent:needs-human",
    },
    { rule: "refuses a draft", pull: { ...skim, draft: true }, blocker: "a draft" },
    {
      rule: "refuses an unknown file list",
      activity: { files: null },
      blocker: "could not be listed",
    },
    {
      rule: "refuses a protected path, including a rename's old path",
      activity: { files: ["docs/a.md", "tooling/verification/agent-policy.ts"] },
      blocker: "protected paths (tooling/verification/agent-policy.ts)",
    },
    {
      rule: "refuses a stale agent:skim label when the diff changes production code",
      activity: { files: ["capabilities/applications/business/src/domain/encoding.ts"] },
      blocker: "its changed files require agent:read",
    },
    {
      rule: "refuses another pull request's verification record",
      activity: { files: ["docs/guide.md", `verifications/${skim.number + 1}.md`] },
      blocker: "its changed files require agent:read",
    },
    {
      rule: "needs Gitar",
      activity: { checks: [passed("verify"), passed("agent-policy")] },
      blocker: "Gitar did not pass",
    },
    {
      rule: "needs agent-policy to succeed",
      activity: {
        checks: [
          passed("verify"),
          { name: "agent-policy", status: "COMPLETED", conclusion: "FAILURE" },
          passed("Gitar"),
        ],
      },
      blocker: "agent-policy did not pass",
    },
    {
      rule: "needs verify to be completed, not skipped or running",
      activity: {
        checks: [
          { name: "verify", status: "COMPLETED", conclusion: "SKIPPED" },
          passed("agent-policy"),
          passed("Gitar"),
        ],
      },
      blocker: "verify did not pass",
    },
    {
      rule: "refuses a verify result that did not pass beside one that did",
      activity: {
        checks: [
          passed("verify"),
          { name: "verify", status: "COMPLETED", conclusion: "FAILURE" },
          passed("agent-policy"),
          passed("Gitar"),
        ],
      },
      blocker: "verify did not pass",
    },
    {
      rule: "refuses a check outside the required three that is still running",
      activity: {
        checks: [...clean.checks, { name: "lint", status: "IN_PROGRESS", conclusion: null }],
      },
      blocker: "lint did not finish or failed",
    },
    {
      rule: "refuses a check outside the required three that failed",
      activity: {
        checks: [...clean.checks, { name: "e2e", status: "COMPLETED", conclusion: "FAILURE" }],
      },
      blocker: "e2e did not finish or failed",
    },
    {
      rule: "refuses a bot finding, even an outdated or resolved one",
      activity: { reviewComments: [reviewComment()] },
      blocker: "a bot left an inline review finding",
    },
    {
      rule: "refuses a CodeRabbit finding that could not be attached to a diff line",
      activity: {
        reviews: [
          review({
            body: [
              "**Actionable comments posted: 0**",
              "<summary>⚠️ Outside diff range comments (1)</summary><blockquote>",
              "`12-14`: **The documented command no longer exists.**",
              "</blockquote>",
            ].join("\n"),
          }),
        ],
      },
      blocker: "a bot left a finding in its review body",
    },
    {
      rule: "refuses an actionable finding reported in a bot review body",
      activity: { reviews: [review({ body: "**Actionable comments posted: 2**" })] },
      blocker: "a bot left a finding in its review body",
    },
    {
      rule: "refuses Gitar success without a review dashboard",
      activity: { comments: [] },
      blocker: "Gitar did not publish a clean review",
    },
    {
      rule: "refuses a Gitar dashboard older than the check on the current head",
      activity: { gitarStartedAt: "2026-12-01T00:03:00Z" },
      blocker: "Gitar did not publish a clean review",
    },
    {
      rule: "refuses a dashboard with findings even when Gitar approved",
      activity: {
        comments: [
          {
            ...gitarDashboard,
            updatedAt: "2026-12-01T00:02:30Z",
            body: gitarDashboard.body.replace(
              "</summary>",
              " <kbd>1 closed / 1 findings</kbd></summary>",
            ),
          },
          gitarDashboard,
        ],
      },
      blocker: "Gitar did not publish a clean review",
    },
    {
      rule: "refuses a dashboard written by a different bot",
      activity: { comments: [{ ...gitarDashboard, authorLogin: "another[bot]" }] },
      blocker: "Gitar did not publish a clean review",
    },
    {
      rule: "uses the dashboard verdict ahead of any approved header quoted later",
      activity: {
        comments: [
          {
            ...gitarDashboard,
            body:
              gitarDashboard.body.replace("✅ Approved", "⚠️ Changes requested") +
              "\n```\n" +
              gitarDashboard.body +
              "\n```",
          },
        ],
      },
      blocker: "Gitar did not publish a clean review",
    },
    {
      rule: "refuses changes requested",
      activity: { reviews: [review({ state: "CHANGES_REQUESTED" })] },
      blocker: "requests changes",
    },
    {
      rule: "refuses a maintainer comment",
      activity: { comments: [issueComment({ body: "Please wait." }), gitarDashboard] },
      blocker: "maintainer",
    },
    {
      rule: "refuses a maintainer review, even without a body",
      activity: { reviews: [review({ authorAssociation: "OWNER", isBot: false })] },
      blocker: "maintainer",
    },
    {
      rule: "refuses a maintainer review comment",
      activity: {
        reviewComments: [
          reviewComment({
            author_association: "OWNER",
            isBot: false,
            body: "Why?",
          }),
        ],
      },
      blocker: "maintainer",
    },
    {
      rule: "refuses a comment from a person who is not trusted",
      activity: {
        comments: [issueComment({ authorAssociation: "NONE", body: "Hi." }), gitarDashboard],
      },
      blocker: "a person commented or reviewed",
    },
    {
      rule: "refuses a footer typed by a person who is not trusted",
      activity: {
        comments: [
          issueComment({ authorAssociation: "NONE", body: withAgentFooter("Fixed.") }),
          gitarDashboard,
        ],
      },
      blocker: "a person commented or reviewed",
    },
    {
      rule: "refuses a review comment from a person who is not trusted",
      activity: {
        reviewComments: [reviewComment({ author_association: "NONE", isBot: false, body: "Why?" })],
      },
      blocker: "a person commented or reviewed",
    },
    {
      rule: "needs the session to have reported at all",
      activity: { ownerTextMs: null },
      blocker: "its session has not reported on the head commit",
    },
    {
      rule: "needs the session's report to follow the head commit",
      activity: { ownerTextMs: 500 },
      blocker: "its session has not reported on the head commit",
    },
    {
      rule: "refuses an unreadable report date",
      activity: { ownerTextMs: Number.NaN },
      blocker: "its session has not reported",
    },
    {
      rule: "refuses while a takeover follows the session's report",
      activity: { takeoverMs: 4000 },
      blocker: "a takeover holds it",
    },
    {
      rule: "refuses a takeover when the session never reported",
      activity: { takeoverMs: 500, ownerTextMs: null },
      blocker: "a takeover holds it",
    },
  ] satisfies Array<{
    rule: string;
    pull?: AutoMergePull;
    activity?: Partial<AutoMergeActivity>;
    blocker: string;
  }>)("$rule", ({ pull = skim, activity, blocker }) => {
    expect(blockerOf(pull, activity)).toContain(blocker);
  });

  test("lets the agent's own footer comments and bot conversation comments through", () => {
    expect(
      blockerOf(skim, {
        comments: [
          issueComment({ body: withAgentFooter("Fixed.") }),
          issueComment({ isBot: true }),
          gitarDashboard,
        ],
      }),
    ).toBeNull();
  });

  test("lets a pull request through once the session reported after a takeover", () => {
    expect(blockerOf(skim, { takeoverMs: 2500 })).toBeNull();
  });

  test("lets neutral and skipped checks beside the required ones through", () => {
    expect(
      blockerOf(skim, {
        checks: [
          ...clean.checks,
          { name: "docs", status: "COMPLETED", conclusion: "NEUTRAL" },
          { name: "e2e", status: "COMPLETED", conclusion: "SKIPPED" },
        ],
      }),
    ).toBeNull();
  });

  test("reads nothing more once a label rules the pull request out", () => {
    expect(
      autoMergeBlocker({ ...skim, draft: true }, () => {
        throw new Error("read too early");
      }),
    ).toBe("a draft");
  });
});
