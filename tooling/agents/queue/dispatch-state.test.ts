import { describe, expect, test } from "vite-plus/test";

import { isAgentAuthored } from "../../verification/agent-policy.ts";
import { formatDispatchComment, latestDispatchMs } from "./dispatch-state.ts";
import { NOW, HOUR, dispatchComment } from "./fixtures/repository.ts";

describe("dispatch markers", () => {
  test("ends the dispatch comment with the agent footer", () => {
    expect(isAgentAuthored(formatDispatchComment(NOW))).toBe(true);
  });

  test("reads the latest takenAt from trusted comments and ignores the rest", () => {
    expect(latestDispatchMs([])).toBeNull();
    expect(
      latestDispatchMs([
        dispatchComment(10),
        dispatchComment(3),
        dispatchComment(1, "NONE"),
        { authorAssociation: "OWNER", body: "<!-- merit-dispatch: {not json} -->" },
        { authorAssociation: "OWNER", body: '<!-- merit-dispatch: {"takenAt":"soon"} -->' },
        { authorAssociation: "OWNER", body: "no marker" },
      ]),
    ).toBe(NOW - 3 * HOUR);
  });
});
