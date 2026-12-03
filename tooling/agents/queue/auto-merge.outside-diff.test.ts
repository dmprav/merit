import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS, withAgentFooter } from "../../verification/agent-policy.ts";
import { autoMergeBlocker, type AutoMergeActivity } from "./auto-merge.ts";

// CodeRabbit puts findings it cannot anchor to a diff line in the review body, not inline.
const OUTSIDE_DIFF_REVIEW_BODY = [
  "**Actionable comments posted: 0**",
  "",
  "<details>",
  "<summary>⚠️ Outside diff range comments (1)</summary><blockquote>",
  "",
  "<details>",
  "<summary>docs/guide.md (1)</summary><blockquote>",
  "",
  "`12-14`: **The documented command no longer exists.**",
  "",
  "`vp run old-check` was removed; readers following this step will fail.",
  "</blockquote></details>",
  "</blockquote></details>",
].join("\n");

const activity: AutoMergeActivity = {
  files: ["docs/guide.md"],
  checks: ["verify", "agent-policy", "CodeRabbit"].map((name) => ({
    name,
    status: "COMPLETED",
    conclusion: "SUCCESS",
  })),
  comments: [
    {
      id: 1,
      body: withAgentFooter("Clean."),
      authorAssociation: "OWNER",
      createdAt: "2026-12-01T00:00:03Z",
      isBot: false,
    },
  ],
  reviews: [
    {
      body: OUTSIDE_DIFF_REVIEW_BODY,
      state: "COMMENTED",
      authorAssociation: "NONE",
      isBot: true,
      submittedAt: "2026-12-01T00:00:04Z",
    },
  ],
  reviewComments: [],
  headMs: 1000,
  ownerTextMs: 3000,
  takeoverMs: null,
};

describe("autoMergeBlocker with a CodeRabbit finding outside the diff", () => {
  test("holds back a pull request whose bot review body carries an actionable finding", () => {
    const pull = { labels: [AGENT_LABELS.pr, AGENT_LABELS.skim], draft: false };
    expect(autoMergeBlocker(pull, () => activity)).not.toBeNull();
  });
});
