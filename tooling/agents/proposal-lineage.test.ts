import { describe, expect, test } from "vite-plus/test";

import { parseProposalMarker } from "../verification/agent-policy.ts";
import {
  classifyProposalTier,
  proposalInputSchema,
  renderProposalMarkdown,
  resolveProposalParent,
} from "./proposal.ts";

const proposal = (overrides: Record<string, unknown> = {}) =>
  proposalInputSchema.parse({
    run: "area:tooling/agents",
    title: "Keep a filed proposal's lineage readable",
    why: "A follow-up must count its depth from the issue it continues.",
    evidence: {
      type: "command",
      command: "vp test run tooling/agents",
      output: "ok",
      citations: ["tooling/agents/proposal.ts:482"],
    },
    change: ["Read the parent link and marker the way the queue does"],
    decision: "None.",
    whyNot: "None.",
    paths: ["tooling/agents/proposal.ts"],
    brief: {
      behavior: ["Depth follows the linked issue."],
      outOfScope: ["Labels."],
      precedents: ["tooling/agents/queue.ts"],
      plan: ["Reuse the linked-issue pattern."],
      verification: ["vp test run tooling/agents"],
    },
    ...overrides,
  });

const markerBody = (depth: number) =>
  `Body.\n\n<!-- merit-proposal: ${JSON.stringify({ paths: ["docs/a.md"], depth })} -->`;

const issuesWith = (bodies: Record<number, string>) => ({
  viewIssue: (number: number) => {
    const body = bodies[number];
    if (body === undefined) {
      throw new Error(`gh: Not Found (#${number})`);
    }
    return { number, state: "OPEN", title: `Issue ${number}`, body };
  },
});

describe("proposal lineage", () => {
  test.each(["Fixes #41", "Resolves #41", "Closes: #41"])(
    "follows a parent pull request that links its issue with %j, as the queue gate accepts",
    (link) => {
      const client = issuesWith({ 40: `Adds the fix.\n\n${link}`, 41: markerBody(2) });
      expect(
        resolveProposalParent(
          client,
          proposal({ run: undefined, parent: { type: "pr", number: 40 } }),
        ),
      ).toEqual({ depth: 3, issue: 41 });
    },
  );

  test("keeps the marker readable when a free-text field quotes the marker opener", () => {
    const input = proposal({
      why: "The parser trips on `<!-- merit-proposal: {` quoted in prose.",
    });
    const markdown = renderProposalMarkdown(
      input,
      classifyProposalTier({ paths: input.paths, ambiguous: input.ambiguous, kind: input.kind }),
      2,
    );
    expect(parseProposalMarker(markdown)).toMatchObject({
      depth: 2,
      paths: ["tooling/agents/proposal.ts"],
    });
  });
});
