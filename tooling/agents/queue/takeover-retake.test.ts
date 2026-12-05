import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import { takePr } from "./dispatch.ts";
import {
  commentAgo,
  dispatchComment,
  agentText,
  fakeRepository,
  hoursAgo,
  NOW,
} from "./fixtures/repository.ts";
import { findStalePrs } from "./stale.ts";

describe("a takeover that answered still blocks the next takeover", () => {
  test("stale lists the pull request for a 3h-old maintainer comment, so take-pr should take it", () => {
    const { client } = fakeRepository(
      [
        {
          number: 121,
          body: "Closes #21",
          isPullRequest: true,
          labels: [AGENT_LABELS.pr],
          comments: [
            // take-pr's marker 4h ago; the takeover session answered at 3.5h ago and ended.
            dispatchComment(4),
            commentAgo(3.5, agentText("Fixed and clean.")),
            // The maintainer follows up; HUMAN_COMMENT_WAIT_HOURS (2h) has passed.
            commentAgo(3, "One more thing: please rename this."),
          ],
        },
      ],
      { 121: { committedAt: hoursAgo(16) } },
    );

    expect(findStalePrs(client, NOW).map(({ number }) => number)).toEqual([121]);
    expect(takePr(client, 121, NOW, "t")).toMatchObject({ status: "taken" });
  });
});
