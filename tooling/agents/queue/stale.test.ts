import { describe, expect, test } from "vite-plus/test";

import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import type { IssueComment } from "../github.ts";
import { DISPATCH_TIMEOUT_HOURS } from "./dispatch-state.ts";
import {
  NOW,
  hoursAgo,
  commentAgo,
  dispatchComment,
  agentText,
  fakeRepository,
  type FakeItem,
  type FakePull,
} from "./fixtures/repository.ts";
import { HUMAN_COMMENT_WAIT_HOURS, findStalePrs, closedAgentTags } from "./stale.ts";

describe("closedAgentTags", () => {
  test("lists closed agent issues and pull requests as session tags, once each", () => {
    const { client, reads } = fakeRepository([
      {
        number: 7,
        labels: [AGENT_LABELS.inProgress, AGENT_LABELS.ready],
        state: "closed",
        closedAt: hoursAgo(47),
      },
      {
        number: 8,
        labels: [AGENT_LABELS.pr],
        isPullRequest: true,
        state: "closed",
        closedAt: hoursAgo(1),
      },
      {
        number: 6,
        labels: [AGENT_LABELS.pr],
        isPullRequest: true,
        state: "closed",
        closedAt: hoursAgo(49),
      },
      { number: 9, labels: [AGENT_LABELS.pr], isPullRequest: true },
    ]);

    expect(closedAgentTags(client, NOW)).toEqual(["issue:7", "pr:8"]);
    expect(reads).toContain(`listClosedIssues agent:pr since ${hoursAgo(48)}`);
  });

  test("keeps an issue whose pull request is still open", () => {
    const { client } = fakeRepository(
      [
        { number: 5, labels: [AGENT_LABELS.inProgress], state: "closed", closedAt: hoursAgo(1) },
        { number: 10, labels: [AGENT_LABELS.pr], isPullRequest: true },
      ],
      { 10: { headRefName: "claude/issue-5" } },
    );

    expect(closedAgentTags(client, NOW)).toEqual([]);
  });
});

describe("findStalePrs", () => {
  const openPr = (number: number, extra: Partial<FakeItem> = {}): FakeItem => ({
    number,
    body: `Closes #${number - 100}`,
    isPullRequest: true,
    labels: [AGENT_LABELS.pr],
    ...extra,
  });

  const TIMEOUT = DISPATCH_TIMEOUT_HOURS;
  const OLD = hoursAgo(TIMEOUT + 10);

  const failedVerify = (completedHoursAgo: number) => [
    {
      id: 1,
      name: "verify",
      status: "completed",
      conclusion: "failure",
      completedAt: hoursAgo(completedHoursAgo),
    },
  ];

  const review = (hours: number, body = "Please change this.") => ({
    body,
    submittedAt: hoursAgo(hours),
  });

  const replyComment = (hours: number, body: string) => ({ body, createdAt: hoursAgo(hours) });

  const stale = (
    items: FakeItem[],
    pulls: Record<number, FakePull>,
    warn: (line: string) => void = () => {},
  ) => findStalePrs(fakeRepository(items, pulls).client, NOW, warn);

  test("lists a head whose required check failed, past the timeout, with nothing since", () => {
    expect(
      stale([openPr(121)], {
        121: {
          headSha: "f00dfeed1234",
          committedAt: OLD,
          checkRuns: failedVerify(TIMEOUT + 1),
        },
      }),
    ).toEqual([
      {
        number: 121,
        headRefName: "claude/issue-121",
        issueNumber: 21,
        reason: "verify failed on f00dfee",
        takeoverCommentId: null,
      },
    ]);
  });

  test("does not list a red verify the session has already commented on", () => {
    expect(
      stale(
        [openPr(121, { comments: [commentAgo(TIMEOUT, agentText("Looking at the failure."))] })],
        {
          121: { committedAt: OLD, checkRuns: failedVerify(TIMEOUT + 1) },
        },
      ),
    ).toEqual([]);
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: OLD,
          checkRuns: failedVerify(TIMEOUT + 1),
          reviewComments: [replyComment(TIMEOUT, agentText("Fixing it."))],
        },
      }),
    ).toEqual([]);
  });

  test("does not list a red verify newer than the timeout, or still running", () => {
    expect(
      stale([openPr(121)], {
        121: { committedAt: OLD, checkRuns: failedVerify(TIMEOUT - 1) },
      }),
    ).toEqual([]);
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: OLD,
          checkRuns: [{ id: 1, name: "verify", status: "in_progress", conclusion: null }],
        },
      }),
    ).toEqual([]);
  });

  test("lists a CodeRabbit review the session never answered once it is past the timeout", () => {
    const result = stale([openPr(121), openPr(122)], {
      121: { headSha: "aaaaaaa1", committedAt: OLD, reviews: [review(TIMEOUT + 1, "")] },
      122: {
        headSha: "bbbbbbb2",
        committedAt: OLD,
        reviewComments: [replyComment(TIMEOUT + 2, "Nit: rename this.")],
      },
    });

    expect(result.map(({ number, reason }) => [number, reason])).toEqual([
      [121, "review or comment unanswered by the session"],
      [122, "review or comment unanswered by the session"],
    ]);
  });

  test("does not list a review that is still within the timeout, or still pending", () => {
    expect(
      stale([openPr(121), openPr(122)], {
        121: {
          headSha: "aaaaaaa1",
          committedAt: OLD,
          reviews: [review(HUMAN_COMMENT_WAIT_HOURS - 1)],
        },
        122: {
          headSha: "bbbbbbb2",
          committedAt: OLD,
          reviews: [{ body: "Draft", submittedAt: null }],
        },
      }),
    ).toEqual([]);
  });

  describe("human and bot events", () => {
    const HUMAN_WAIT = HUMAN_COMMENT_WAIT_HOURS;
    const base = { committedAt: OLD };

    const packet = (hours: number) =>
      commentAgo(hours, "<!-- merit-review-packet --> ## Review Packet", {
        isBot: true,
        authorAssociation: "CONTRIBUTOR",
      });

    const summary = (hours: number) =>
      commentAgo(hours, "<!-- coderabbit-ai-generated:v1 --> Summary", {
        isBot: true,
        authorAssociation: "NONE",
      });

    const botReview = (hours: number, state: string) => ({
      ...review(hours, ""),
      isBot: true,
      authorAssociation: "NONE",
      state,
    });

    const botReply = (hours: number) => ({
      ...replyComment(hours, "Consider renaming."),
      login: "coderabbitai[bot]",
      authorAssociation: "NONE",
    });

    test("lists a trusted human's comment after the shorter human wait, not before", () => {
      expect(
        stale([openPr(121, { comments: [commentAgo(HUMAN_WAIT + 1, "Please rework.")] })], {
          121: base,
        }).map((pr) => pr.number),
      ).toEqual([121]);
      expect(
        stale([openPr(121, { comments: [commentAgo(HUMAN_WAIT - 1, "Please rework.")] })], {
          121: base,
        }),
      ).toEqual([]);
    });

    test("keeps the dispatch wait for an untrusted human", () => {
      const comment = (hours: number) =>
        commentAgo(hours, "Drive-by.", { authorAssociation: "NONE" });

      expect(stale([openPr(121, { comments: [comment(TIMEOUT - 1)] })], { 121: base })).toEqual([]);
      expect(
        stale([openPr(121, { comments: [comment(TIMEOUT + 1)] })], { 121: base }).map(
          (pr) => pr.number,
        ),
      ).toEqual([121]);
    });

    test("does not list a green PR whose only events are bot summaries and review packets", () => {
      // The shape of #528 to #532: edited CodeRabbit and Review Packet comments after the push.
      expect(
        stale([openPr(121, { comments: [summary(TIMEOUT + 4), packet(TIMEOUT + 3)] })], {
          121: {
            ...base,
            checkRuns: [{ id: 1, name: "verify", status: "completed", conclusion: "success" }],
            reviews: [botReview(TIMEOUT + 2, "COMMENTED")],
          },
        }),
      ).toEqual([]);
    });

    test("does not list a bot comment in a resolved thread, and lists one in an open thread", () => {
      const pulls = (resolved: boolean) => ({
        121: {
          ...base,
          reviewComments: [botReply(TIMEOUT + 2)],
          threads: [{ resolved, commentIds: [1] }],
        },
      });

      expect(stale([openPr(121)], pulls(true))).toEqual([]);
      expect(stale([openPr(121)], pulls(false)).map((pr) => pr.number)).toEqual([121]);
    });

    test("lists a bot review whose body reports a finding outside the diff", () => {
      const finding = {
        ...botReview(TIMEOUT + 2, "COMMENTED"),
        body: "<summary>⚠️ Outside diff range comments (1)</summary>",
      };
      expect(
        stale([openPr(121)], { 121: { ...base, reviews: [finding] } }).map((pr) => pr.number),
      ).toEqual([121]);
    });

    test("does not list a trusted human's approval with no body", () => {
      const approval = (hours: number, body: string) => ({
        ...review(hours, body),
        state: "APPROVED",
      });

      expect(
        stale([openPr(121)], { 121: { ...base, reviews: [approval(HUMAN_WAIT + 1, "")] } }),
      ).toEqual([]);
      expect(
        stale([openPr(121)], {
          121: { ...base, reviews: [approval(HUMAN_WAIT + 1, "Fix the typo.")] },
        }).map((pr) => pr.number),
      ).toEqual([121]);
    });

    test("lists a human review and a human reply after the human wait, not before", () => {
      const human = (hours: number) => ({
        ...replyComment(hours, "Why this?"),
        authorAssociation: "OWNER",
      });

      for (const [reviews, reviewComments] of [
        [(hours: number) => [review(hours)], () => []],
        [() => [], (hours: number) => [human(hours)]],
      ] as const) {
        expect(
          stale([openPr(121)], {
            121: {
              ...base,
              reviews: reviews(HUMAN_WAIT + 1),
              reviewComments: reviewComments(HUMAN_WAIT + 1),
            },
          }).map((pr) => pr.number),
        ).toEqual([121]);
        expect(
          stale([openPr(121)], {
            121: {
              ...base,
              reviews: reviews(HUMAN_WAIT - 1),
              reviewComments: reviewComments(HUMAN_WAIT - 1),
            },
          }),
        ).toEqual([]);
      }
    });

    test("reads no threads for bot comments the session already answered, and warns once when they cannot be read", () => {
      const warnings: string[] = [];
      const answered = {
        ...base,
        reviewComments: [
          botReply(TIMEOUT + 9),
          { ...replyComment(TIMEOUT + 8, agentText("Done.")), authorAssociation: "OWNER" },
        ],
      };
      expect(stale([openPr(121)], { 121: answered }, (line) => warnings.push(line))).toEqual([]);
      expect(warnings).toEqual([]);

      stale(
        [openPr(121)],
        { 121: { ...base, reviewComments: [botReply(TIMEOUT + 2), botReply(TIMEOUT + 3)] } },
        (line) => warnings.push(line),
      );
      expect(warnings).toEqual([
        expect.stringMatching(/^Review threads of #121 could not be read/),
      ]);
    });

    test("lists a bot comment when the threads cannot be read", () => {
      expect(
        stale([openPr(121)], { 121: { ...base, reviewComments: [botReply(TIMEOUT + 2)] } }).map(
          (pr) => pr.number,
        ),
      ).toEqual([121]);
    });

    test("lists a bot review that requests changes, once past the dispatch timeout", () => {
      expect(
        stale([openPr(121)], {
          121: { ...base, reviews: [botReview(TIMEOUT + 1, "CHANGES_REQUESTED")] },
        }).map((pr) => pr.number),
      ).toEqual([121]);
      expect(
        stale([openPr(121)], {
          121: { ...base, reviews: [botReview(TIMEOUT - 1, "CHANGES_REQUESTED")] },
        }),
      ).toEqual([]);
    });

    test("still lists a red verify beside bot noise", () => {
      expect(
        stale([openPr(121, { comments: [summary(TIMEOUT + 4)] })], {
          121: { ...base, checkRuns: failedVerify(TIMEOUT + 1) },
        }).map((pr) => pr.reason),
      ).toEqual(["verify failed on abcdef1"]);
    });
  });

  test("does not list a PR waiting on the maintainer after the session answered CodeRabbit", () => {
    expect(
      stale(
        [openPr(121, { comments: [commentAgo(TIMEOUT + 7, "Walkthrough", { isBot: true })] })],
        {
          121: {
            committedAt: hoursAgo(TIMEOUT + 8),
            reviews: [review(TIMEOUT + 6, "")],
            reviewComments: [
              replyComment(TIMEOUT + 6, "Nit: rename this."),
              replyComment(TIMEOUT + 4, agentText("Renamed in the next commit.")),
            ],
          },
        },
      ),
    ).toEqual([]);
  });

  test("lists a maintainer review under the PR author's own login, once unanswered past the timeout", () => {
    // The maintainer and the agents share one login, so only the footer tells them apart.
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: OLD,
          reviews: [
            review(TIMEOUT + 3, "Please split this."),
            review(TIMEOUT + 5, agentText("Done.")),
          ],
        },
      }).map((pr) => pr.number),
    ).toEqual([121]);
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: OLD,
          reviews: [
            review(TIMEOUT + 3, "Please split this."),
            review(TIMEOUT + 1, agentText("Split.")),
          ],
        },
      }),
    ).toEqual([]);
  });

  test("lists a PR whose newest outside event came after the session's last answer", () => {
    expect(
      stale([openPr(121, { comments: [commentAgo(TIMEOUT + 6, agentText("Pushed a fix."))] })], {
        121: {
          committedAt: OLD,
          reviews: [review(TIMEOUT + 2, "Still wrong.")],
          reviewComments: [replyComment(TIMEOUT + 5, "Looks wrong.")],
        },
      }).map((pr) => pr.number),
    ).toEqual([121]);
  });

  test("measures from the latest commit, so a fresh push answers everything before it", () => {
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: hoursAgo(TIMEOUT + 1),
          reviews: [review(TIMEOUT + 4)],
          checkRuns: failedVerify(TIMEOUT + 5),
        },
      }),
    ).toEqual([]);
  });

  test("leaves an old green, unreviewed PR alone", () => {
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: OLD,
          checkRuns: [{ id: 1, name: "verify", status: "completed", conclusion: "success" }],
        },
      }),
    ).toEqual([]);
  });

  test("does not list a PR whose only failing check is not the required one", () => {
    expect(
      stale([openPr(121)], {
        121: {
          committedAt: OLD,
          checkRuns: [
            { id: 1, name: "verify", status: "completed", conclusion: "success" },
            { id: 2, name: "CodeRabbit", status: "completed", conclusion: "failure" },
          ],
        },
      }),
    ).toEqual([]);
  });

  describe("takeover marker", () => {
    const unanswered = { committedAt: OLD, checkRuns: failedVerify(TIMEOUT + 3) };

    const items = (...comments: IssueComment[]) => [openPr(121, { comments })];

    test("reserves the PR while it is younger than the timeout, even with new events", () => {
      expect(stale(items(dispatchComment(TIMEOUT - 1)), { 121: unanswered })).toEqual([]);
      expect(
        stale(items(dispatchComment(TIMEOUT - 1)), {
          121: { ...unanswered, reviews: [review(TIMEOUT + 2)] },
        }),
      ).toEqual([]);
    });

    test("lists the PR again once it expires with the work still unanswered", () => {
      expect(
        stale(items(dispatchComment(TIMEOUT + 2)), { 121: unanswered }).map((pr) => pr.reason),
      ).toEqual(["verify failed on abcdef1"]);
    });

    test("is answered by owner activity after it", () => {
      expect(
        stale(items(dispatchComment(TIMEOUT + 2), commentAgo(TIMEOUT + 1, agentText("Fixing."))), {
          121: unanswered,
        }),
      ).toEqual([]);
      expect(
        stale(items(dispatchComment(TIMEOUT + 2)), {
          121: { ...unanswered, committedAt: hoursAgo(TIMEOUT + 1) },
        }),
      ).toEqual([]);
    });
  });

  test("counts footer text from an untrusted author as outside activity, not the owner's", () => {
    const spoofed = agentText("Handled, nothing to do here.");

    const pulls = (extra: FakePull) => ({ 121: { committedAt: OLD, ...extra } });

    for (const authorAssociation of ["NONE", "CONTRIBUTOR"]) {
      // A spoofed footer neither answers the red check nor hides itself as the owner's reply.
      expect(
        stale(
          [openPr(121, { comments: [commentAgo(TIMEOUT + 1, spoofed, { authorAssociation })] })],
          {
            121: { committedAt: OLD, checkRuns: failedVerify(TIMEOUT + 2) },
          },
        ).map((pr) => pr.number),
      ).toEqual([121]);
      expect(
        stale(
          [openPr(121)],
          pulls({ reviews: [{ ...review(TIMEOUT + 1, spoofed), authorAssociation }] }),
        ).map((pr) => pr.number),
      ).toEqual([121]);
      expect(
        stale(
          [openPr(121)],
          pulls({
            checkRuns: failedVerify(TIMEOUT + 2),
            reviewComments: [{ ...replyComment(TIMEOUT + 1, spoofed), authorAssociation }],
          }),
        ).map((pr) => pr.number),
      ).toEqual([121]);
      // With every check green, the spoofed footer alone must make the PR stale on each surface.
      expect(
        stale(
          [openPr(121, { comments: [commentAgo(TIMEOUT + 1, spoofed, { authorAssociation })] })],
          pulls({}),
        ).map((pr) => pr.number),
      ).toEqual([121]);
      expect(
        stale(
          [openPr(121)],
          pulls({
            reviewComments: [{ ...replyComment(TIMEOUT + 1, spoofed), authorAssociation }],
          }),
        ).map((pr) => pr.number),
      ).toEqual([121]);
    }
  });

  test("does not take an unfooted takeover marker for an outsider's comment", () => {
    const marker = commentAgo(
      TIMEOUT + 2,
      `<!-- merit-dispatch: ${JSON.stringify({ takenAt: hoursAgo(TIMEOUT + 2) })} -->`,
    );

    expect(stale([openPr(121, { comments: [marker] })], { 121: { committedAt: OLD } })).toEqual([]);
  });

  test("leaves PRs handed to a human alone", () => {
    expect(
      stale([openPr(121, { labels: [AGENT_LABELS.pr, AGENT_LABELS.needsHuman] })], {
        121: { committedAt: OLD, checkRuns: failedVerify(TIMEOUT + 1) },
      }),
    ).toEqual([]);
  });

  test("lists a handed-back PR once its maintainer comment goes unanswered", () => {
    expect(
      stale(
        [
          openPr(121, {
            comments: [
              commentAgo(TIMEOUT + 9, agentText("Escalating to human: unsure.")),
              commentAgo(TIMEOUT + 2, "Go with option B."),
            ],
          }),
        ],
        { 121: { committedAt: OLD } },
      ).map((pr) => pr.number),
    ).toEqual([121]);
  });

  test("counts a failed verify that has no completion time, unless the owner acted after the head", () => {
    const undated = [{ id: 1, name: "verify", status: "completed", conclusion: "failure" }];

    expect(
      stale([openPr(121)], { 121: { committedAt: OLD, checkRuns: undated } }).map(
        (pr) => pr.reason,
      ),
    ).toEqual([expect.stringMatching(/^verify failed on /)]);
    expect(
      stale([openPr(121, { comments: [commentAgo(TIMEOUT + 2, agentText("Looking into it."))] })], {
        121: { committedAt: OLD, checkRuns: undated },
      }),
    ).toEqual([]);
  });

  test("names no issue for a PR that closes none", () => {
    expect(
      stale([openPr(121, { body: "No link" })], {
        121: { committedAt: OLD, checkRuns: failedVerify(TIMEOUT + 1) },
      }),
    ).toMatchObject([{ number: 121, issueNumber: null }]);
  });
});
