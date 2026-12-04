import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import type { IssueComment } from "../github.ts";
import { DISPATCH_TIMEOUT_HOURS, formatDispatchComment } from "./dispatch-state.ts";
import {
  NOW,
  HOUR,
  hoursAgo,
  commentAgo,
  dispatchComment,
  agentText,
  fakeRepository,
  guarded,
  ready,
  type FakeItem,
} from "./fixtures/repository.ts";
import { rejectionReasonFor, sweepDispatches } from "./sweep.ts";

describe("sweepDispatches", () => {
  const inProgress = (number: number, comments: IssueComment[], body = ""): FakeItem => ({
    number,
    body,
    labels: [AGENT_LABELS.ready, AGENT_LABELS.inProgress],
    comments,
  });

  const closedPr = (number: number, body: string, comments: IssueComment[] = []): FakeItem => ({
    number,
    body,
    state: "closed",
    isPullRequest: true,
    labels: [AGENT_LABELS.pr],
    comments,
  });

  test("states the timeout as six hours", () => {
    expect(DISPATCH_TIMEOUT_HOURS).toBe(6);
  });

  test("releases an in-progress issue with no open PR once its dispatch is older than the timeout", () => {
    const { client, writes } = fakeRepository([
      inProgress(11, [dispatchComment(DISPATCH_TIMEOUT_HOURS + 1)]),
      inProgress(12, [dispatchComment(DISPATCH_TIMEOUT_HOURS - 1)]),
      inProgress(13, [dispatchComment(DISPATCH_TIMEOUT_HOURS)]),
    ]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [{ number: 11, takenAt: hoursAgo(DISPATCH_TIMEOUT_HOURS + 1) }],
      rejected: [],
      unmarked: [],
    });
    expect(writes).toEqual(["unlabel 11 agent:in-progress"]);
  });

  test("does not release a dispatch a check took again after the sweep listed the issue", () => {
    const repository = fakeRepository([
      inProgress(11, [dispatchComment(DISPATCH_TIMEOUT_HOURS + 1)]),
    ]);
    const client = {
      ...repository.client,
      getIssue: (number: number) => {
        // Another sweep released it and a check took it again between the listing and the release.
        repository.client.postIssueComment(number, formatDispatchComment(NOW, "retake"));
        return repository.client.getIssue(number);
      },
    };

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).released).toEqual([]);
    expect(repository.writes.filter((write) => write.startsWith("unlabel"))).toEqual([]);
  });

  test("measures the timeout from the latest dispatch, not the first", () => {
    const { client, writes } = fakeRepository([
      inProgress(11, [dispatchComment(30), dispatchComment(2)]),
    ]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).released).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("keeps an issue any open PR links, labeled agent:pr or not", () => {
    const { client, writes } = fakeRepository([
      inProgress(11, [dispatchComment(20)]),
      inProgress(12, [dispatchComment(20)]),
      { number: 50, body: "Closes #11", isPullRequest: true, labels: [AGENT_LABELS.pr] },
      { number: 51, body: "Closes #12", isPullRequest: true },
    ]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).released).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("reports an in-progress issue with no trusted dispatch marker, and leaves it alone", () => {
    const { client, writes } = fakeRepository([
      inProgress(12, []),
      inProgress(13, [dispatchComment(20, "NONE")]),
    ]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [],
      rejected: [],
      unmarked: [12, 13],
    });
    expect(writes).toEqual([]);
  });

  test("rejects an issue whose PR was closed without merging since the issue was taken", () => {
    const { client, writes, reads } = fakeRepository(
      [
        inProgress(11, [dispatchComment(5)]),
        closedPr(50, "Closes #11", [
          commentAgo(2, "Not worth the churn.\n<!-- marker -->"),
          commentAgo(2, "Looks fine to me", { authorAssociation: "NONE" }),
        ]),
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [],
      rejected: [{ number: 11, pullRequest: 50, reason: "Not worth the churn." }],
      unmarked: [],
    });
    expect(reads).toEqual([
      `listClosedIssues agent:in-progress since ${hoursAgo(7 * 24)}`,
      `listClosedIssues agent:pr since ${hoursAgo(5)}`,
    ]);
    expect(writes).toEqual([
      "label 11 wontfix",
      `comment 11 ${agentText("Not worth the churn.\n\nPull request #50 was closed without merging.")}`,
      "close 11 not_planned",
      "unlabel 11 agent:in-progress",
    ]);
  });

  test("waits out the grace period after the close, then rejects with the reason posted in it", () => {
    const closedAtMs = NOW - 2 * 60_000;
    const lateReason = {
      ...commentAgo(0, "Superseded by #77."),
      createdAt: new Date(closedAtMs + 3 * 60_000).toISOString(),
    };
    const { client, writes } = fakeRepository(
      // Dispatched long ago, so the issue would otherwise be released as timed out.
      [
        inProgress(11, [dispatchComment(DISPATCH_TIMEOUT_HOURS + 1)]),
        closedPr(50, "Closes #11", [lateReason]),
      ],
      { 50: { closedAt: new Date(closedAtMs).toISOString() } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toMatchObject({
      released: [],
      rejected: [],
    });
    expect(writes).toEqual([]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW + 10 * 60_000 }).rejected).toEqual([
      { number: 11, pullRequest: 50, reason: "Superseded by #77." },
    ]);
    expect(writes).toContain("close 11 not_planned");
  });

  test("gives a generic reason when no maintainer commented on the closed PR", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(5)]),
        closedPr(50, "Closes #11", [commentAgo(2, "drive-by", { authorAssociation: "NONE" })]),
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW }).rejected).toEqual([
      { number: 11, pullRequest: 50, reason: "Closed without merging" },
    ]);
    expect(writes).toContain(
      `comment 11 ${agentText("Closed without merging (pull request #50).")}`,
    );
  });

  test("does not take an agent's own comment, under the maintainer's login, for the reason", () => {
    const { client } = fakeRepository(
      [
        inProgress(11, [dispatchComment(9)]),
        closedPr(50, "Closes #11", [
          commentAgo(4, "Prefer the shorter name."),
          commentAgo(2, agentText("Escalating to human: unsure about the name.")),
        ]),
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: false, nowMs: NOW }).rejected).toEqual([
      { number: 11, pullRequest: 50, reason: "Prefer the shorter name." },
    ]);
  });

  test("takes the reason from the latest of several PRs closed for the issue", () => {
    const { client } = fakeRepository(
      [
        inProgress(11, [dispatchComment(9)]),
        closedPr(50, "Closes #11", [commentAgo(4, "First attempt was wrong.")]),
        closedPr(51, "Closes #11", [commentAgo(2, "Second attempt too.")]),
        closedPr(52, "Closes #11", [commentAgo(6, "Early attempt.")]),
      ],
      {
        50: { closedAt: hoursAgo(3) },
        51: { closedAt: hoursAgo(1) },
        52: { closedAt: hoursAgo(5) },
      },
    );

    expect(sweepDispatches(client, { apply: false, nowMs: NOW }).rejected).toEqual([
      expect.objectContaining({ pullRequest: 51, reason: "Second attempt too." }),
    ]);
  });

  test("leaves a PR that merged, or closed before the issue was last taken, alone", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(5)]),
        inProgress(12, [dispatchComment(5)]),
        closedPr(50, "Closes #11"),
        closedPr(51, "Closes #12"),
      ],
      { 50: { mergedAt: hoursAgo(1), closedAt: hoursAgo(1) }, 51: { closedAt: hoursAgo(8) } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [],
      rejected: [],
      unmarked: [],
    });
    expect(writes).toEqual([]);
  });

  test("leaves an issue alone while another open PR links it, even after one PR closed", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(20)]),
        closedPr(50, "Closes #11"),
        { number: 60, body: "Closes #11", isPullRequest: true, labels: [AGENT_LABELS.pr] },
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toMatchObject({
      released: [],
      rejected: [],
    });
    expect(writes).toEqual([]);
  });

  test("does nothing again for an issue that closed since it was listed", () => {
    const { client, writes } = fakeRepository(
      [inProgress(11, [dispatchComment(5)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );
    const raced = guarded({
      ...client,
      getIssue: (number) => ({ ...client.getIssue(number), state: "closed" }),
    });

    expect(sweepDispatches(raced, { apply: true, nowMs: NOW }).rejected).toEqual([]);
    expect(writes).toEqual([]);
  });

  test.each([
    { change: "reopened", now: { state: "open" as const } },
    { change: "merged", now: { mergedAt: hoursAgo(0) } },
  ])("writes nothing when the PR was $change after the sweep listed it", ({ now }) => {
    const { client, writes } = fakeRepository(
      [inProgress(11, [dispatchComment(5)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );
    let reads = 0;
    const raced = guarded({
      ...client,
      getPull: (number) => {
        reads += 1;
        const pr = client.getPull(number);
        // The first read lists the PR as closed; the next, just before writing, sees the change.
        return reads === 1 ? pr : { ...pr, ...now };
      },
    });

    expect(sweepDispatches(raced, { apply: true, nowMs: NOW }).rejected).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("releases a rejected issue on the next sweep when the last one stopped after closing it", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(5)]),
        closedPr(50, "Closes #11"),
        // Closed without a rejection: a merged issue keeps its label, as before.
        { number: 12, state: "closed", labels: [AGENT_LABELS.inProgress] },
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );
    let unlabelFails = true;
    const flaky = guarded({
      ...client,
      removeLabel: (number, label) => {
        if (unlabelFails) {
          throw new Error("unlabel failed");
        }
        client.removeLabel(number, label);
      },
    });

    expect(() => sweepDispatches(flaky, { apply: true, nowMs: NOW })).toThrow("unlabel failed");
    expect(writes).toEqual([
      "label 11 wontfix",
      `comment 11 ${agentText("Closed without merging (pull request #50).")}`,
      "close 11 not_planned",
    ]);

    unlabelFails = false;
    expect(sweepDispatches(flaky, { apply: true, nowMs: NOW })).toMatchObject({ rejected: [] });
    expect(writes.slice(3)).toEqual(["unlabel 11 agent:in-progress"]);
  });

  test("does not post the rejection comment twice after an interrupted sweep", () => {
    const comment = agentText("Closed without merging (pull request #50).");
    const { client, writes } = fakeRepository(
      [inProgress(11, [dispatchComment(5), commentAgo(1, comment)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );

    sweepDispatches(client, { apply: true, nowMs: NOW });
    expect(writes).toEqual([
      "label 11 wontfix",
      "close 11 not_planned",
      "unlabel 11 agent:in-progress",
    ]);
  });

  test("leaves alone an issue the maintainer reopened after this sweep rejected it", () => {
    const comment = agentText("Closed without merging (pull request #50).");
    const { client, writes } = fakeRepository(
      [inProgress(11, [dispatchComment(5), commentAgo(1, comment)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );
    const reopened = guarded({
      ...client,
      getIssue: (number) => ({ ...client.getIssue(number), stateReason: "reopened" }),
    });

    expect(sweepDispatches(reopened, { apply: true, nowMs: NOW }).rejected).toEqual([]);
    expect(writes).toEqual(["unlabel 11 agent:in-progress"]);
  });

  test("releases a reopened rejection whose sweep failed to remove agent:in-progress", () => {
    const { client, writes, reopen } = fakeRepository(
      [inProgress(11, [dispatchComment(5)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );
    let unlabelFails = true;
    const flaky = guarded({
      ...client,
      removeLabel: (number, label) => {
        if (unlabelFails) {
          throw new Error("unlabel failed");
        }
        client.removeLabel(number, label);
      },
    });
    expect(() => sweepDispatches(flaky, { apply: true, nowMs: NOW })).toThrow("unlabel failed");

    reopen(11);
    unlabelFails = false;
    expect(sweepDispatches(flaky, { apply: true, nowMs: NOW }).rejected).toEqual([]);
    expect(writes.slice(3)).toEqual(["unlabel 11 agent:in-progress"]);
    const issue = client.getIssue(11);
    expect(issue.state).toBe("open");
    expect(issue.labels).not.toContain(AGENT_LABELS.inProgress);
  });

  test("a dry run skips a reopened rejection as an applied sweep would", () => {
    const comment = agentText("Closed without merging (pull request #50).");
    const { client, writes } = fakeRepository(
      [inProgress(11, [dispatchComment(5), commentAgo(1, comment)]), closedPr(50, "Closes #11")],
      { 50: { closedAt: hoursAgo(1) } },
    );
    const reopened = guarded({
      ...client,
      getIssue: (number) => ({ ...client.getIssue(number), stateReason: "reopened" }),
    });

    expect(sweepDispatches(reopened, { apply: false, nowMs: NOW }).rejected).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("reports what it would change without writing anything unless applied", () => {
    const { client, writes } = fakeRepository(
      [
        inProgress(11, [dispatchComment(20)]),
        inProgress(12, [dispatchComment(5)]),
        closedPr(50, "Closes #12"),
      ],
      { 50: { closedAt: hoursAgo(1) } },
    );

    expect(sweepDispatches(client, { apply: false, nowMs: NOW })).toEqual({
      applied: false,
      released: [{ number: 11, takenAt: hoursAgo(20) }],
      rejected: [{ number: 12, pullRequest: 50, reason: "Closed without merging" }],
      unmarked: [],
    });
    expect(writes).toEqual([]);
  });

  test("reads nothing more when no issue is in progress", () => {
    const { client } = fakeRepository([ready(11)]);

    expect(sweepDispatches(client, { apply: true, nowMs: NOW })).toEqual({
      applied: true,
      released: [],
      rejected: [],
      unmarked: [],
    });
  });
});

describe("rejectionReasonFor", () => {
  const closedAtMs = NOW - HOUR;

  test("ignores bots, agent text, untrusted authors, and comments long after the close", () => {
    expect(
      rejectionReasonFor(
        [
          commentAgo(3, "Not this way."),
          commentAgo(2, "Bot summary", { isBot: true }),
          commentAgo(2, agentText("Escalating to human: blocked.")),
          commentAgo(2, "Drive-by", { authorAssociation: "NONE" }),
          commentAgo(0, "Thanks for the work, closing the loop later."),
        ],
        closedAtMs,
      ),
    ).toBe("Not this way.");
  });

  test("accepts a closing comment posted moments after the close", () => {
    expect(
      rejectionReasonFor(
        [
          {
            ...commentAgo(1, "Wrong direction."),
            createdAt: new Date(closedAtMs + 60_000).toISOString(),
          },
        ],
        closedAtMs,
      ),
    ).toBe("Wrong direction.");
  });
});
