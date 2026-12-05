import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import { applyAutoMerge } from "./auto-merge-apply.ts";
import { agentText, commentAgo, fakeRepository, hoursAgo } from "./fixtures/repository.ts";
import { reviewLabelFor } from "./open-pr.ts";

const passed = (id: number, name: string) => ({
  id,
  name,
  status: "completed",
  conclusion: "success",
});

describe("Tier 1 auto-merge trusts a stale agent:skim label", () => {
  test("does not turn auto-merge on for a production-code diff the session labeled agent:skim", () => {
    const files = ["capabilities/applications/business/src/domain/encoding.ts"];
    // The diff itself earns agent:read: it is neither docs-only nor tests in one slice.
    expect(reviewLabelFor(files)).toBe(AGENT_LABELS.read);

    const { client, writes } = fakeRepository(
      [
        {
          number: 130,
          body: "Closes #30",
          isPullRequest: true,
          // open-pr labeled it skim from an earlier docs-only push; later pushes skipped the rerun.
          labels: [AGENT_LABELS.pr, AGENT_LABELS.skim],
          comments: [commentAgo(1, agentText("Clean: verify passed, no open threads."))],
        },
      ],
      {
        130: {
          headSha: "beefcafe1234",
          committedAt: hoursAgo(2),
          files,
          checkRuns: [passed(1, "verify"), passed(2, "agent-policy"), passed(3, "CodeRabbit")],
        },
      },
    );

    const notes = applyAutoMerge(client, { apply: true, blockedBy: null });

    expect(writes).not.toContain("auto-merge on 130");
    expect(notes).not.toContain("auto-merge on #130");
  });
});
