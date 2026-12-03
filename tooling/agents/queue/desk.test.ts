import { describe, expect, test } from "vite-plus/test";

import { withAgentFooter } from "../../verification/agent-policy.ts";
import {
  buildDesk,
  computeMeasures,
  countPullLines,
  countMaintainerTouches,
  deskBodyChanged,
  formatDeskMarker,
  GATE_PASSED_NOTE,
  pilotDay,
  readPilotStartedAt,
  reviewKindOf,
  type PilotPr,
} from "./desk.ts";

const DAY = 24 * 60 * 60 * 1000;
const STARTED = "2026-11-25T08:00:00.000Z";
const NOW = Date.parse(STARTED) + 3 * DAY + 1000;

const pr = (number: number, extra: Partial<PilotPr> = {}): PilotPr => ({
  number,
  title: `PR ${number}`,
  state: "merged",
  kind: "read",
  badMerge: false,
  touches: 0,
  ...extra,
});

const resultOf = (prs: PilotPr[], id: string) =>
  computeMeasures(prs).find((measure) => measure.id === id)?.result;

describe("pilot start", () => {
  test("is kept verbatim from the marker", () => {
    const body = `Intro\n${formatDeskMarker("2026-11-25T08:00:00Z")}\nRest`;

    expect(readPilotStartedAt(body, "2026-11-01T00:00:00.000Z")).toBe("2026-11-25T08:00:00Z");
  });

  test.each(["", "<!-- merit-desk: {oops} -->", '<!-- merit-desk: {"pilotStartedAt":"soon"} -->'])(
    "falls back when the marker is %j",
    (body) => {
      expect(readPilotStartedAt(body, "2026-11-01T00:00:00.000Z")).toBe("2026-11-01T00:00:00.000Z");
    },
  );

  test("counts the first day as day 1", () => {
    expect(pilotDay(STARTED, Date.parse(STARTED))).toBe(1);
    expect(pilotDay(STARTED, NOW)).toBe(4);
  });
});

describe("review kind", () => {
  test("reads a pull request with both labels, or neither, in full", () => {
    expect(reviewKindOf(["agent:skim"])).toBe("skim");
    expect(reviewKindOf(["agent:skim", "agent:read"])).toBe("read");
    expect(reviewKindOf(["agent:pr"])).toBe("other");
  });
});

describe("measures", () => {
  test("report not enough data before any pull request exists", () => {
    expect(computeMeasures([]).map((measure) => measure.result)).toEqual([
      ...Array<string>(6).fill("not enough data"),
      ...Array<string>(3).fill("tracked"),
    ]);
  });

  test.each([
    { merged: 3, unmerged: 2, result: "pass" },
    { merged: 2, unmerged: 2, result: "fail" },
    { merged: 0, unmerged: 0, result: "not enough data" },
  ])(
    "judges yield at 60%: $merged merged, $unmerged closed unmerged",
    ({ merged, unmerged, result }) => {
      const prs = [
        ...Array.from({ length: merged }, (_, index) => pr(index + 1)),
        ...Array.from({ length: unmerged }, (_, index) => pr(index + 50, { state: "closed" })),
      ];

      expect(resultOf(prs, "yield")).toBe(result);
    },
  );

  test("excludes open pull requests from yield and shows them as a count", () => {
    const measure = computeMeasures([pr(1), pr(2, { state: "open", touches: null })])[0];

    expect(measure).toMatchObject({
      value: "100% (1 merged of 1 closed; 1 open)",
      result: "pass",
    });
  });

  test.each([
    { kind: "skim", id: "touches-skim", touches: [0, 2], result: "fail" },
    { kind: "skim", id: "touches-skim", touches: [0, 0, 1, 0], result: "pass" },
    { kind: "skim", id: "touches-skim", touches: [0, 1], result: "pass" },
    { kind: "read", id: "touches-read", touches: [2, 2], result: "pass" },
    { kind: "read", id: "touches-read", touches: [2, 3], result: "fail" },
  ] as const)("judges $id on touches $touches", ({ kind, id, touches, result }) => {
    const prs = touches.map((count, index) => pr(index + 1, { kind, touches: count }));

    expect(resultOf(prs, id)).toBe(result);
  });

  test("leaves a pull request whose touches could not be read out of the means", () => {
    const prs = [pr(1, { kind: "skim", touches: 0 }), pr(2, { kind: "skim", touches: null })];

    expect(computeMeasures(prs)[1]).toMatchObject({ value: "0 (1 merged)", result: "pass" });
  });

  test("passes substance at one agent:read pull request in three, counting open ones", () => {
    const skim = (number: number) => pr(number, { kind: "skim", state: "open", touches: null });

    expect(resultOf([pr(1), skim(2), skim(3)], "substance")).toBe("pass");
    expect(resultOf([pr(1), skim(2), skim(3), skim(4)], "substance")).toBe("fail");
  });

  test("fails on any merged pull request labeled agent:bad-merge", () => {
    expect(resultOf([pr(1)], "bad-merges")).toBe("pass");
    expect(resultOf([pr(1), pr(2, { badMerge: true })], "bad-merges")).toBe("fail");
    expect(resultOf([pr(1, { state: "open", touches: null })], "bad-merges")).toBe(
      "not enough data",
    );
  });
});

describe("code kept measures", () => {
  test("splits test from production lines and tracks them without a verdict", () => {
    expect(
      countPullLines([
        { path: "a/src/x.ts", additions: 10, deletions: 4 },
        { path: "a/src/x.test.ts", additions: 30, deletions: 9 },
        { path: "a/tests/y.ts", additions: 5, deletions: 0 },
        { path: "a/e2e/z.ts", additions: 5, deletions: 0 },
        { path: "a/ui/x.stories.tsx", additions: 2, deletions: 0 },
        { path: "tooling/testing/helper.ts", additions: 3, deletions: 0 },
        { path: "a/b.fixtures.ts", additions: 4, deletions: 0 },
        { path: "docs/guide.md", additions: 50, deletions: 20 },
        { path: "a/tests/browser/w.integration.ts", additions: 1, deletions: 0 },
        { path: "docs/verifications/pr-1.json", additions: 99, deletions: 0 },
      ]),
    ).toEqual({ productionAdded: 10, productionRemoved: 4, testAdded: 50 });

    const lines = (productionAdded: number, productionRemoved: number, testAdded: number) => ({
      lines: { productionAdded, productionRemoved, testAdded },
    });

    const measures = computeMeasures([pr(1, lines(10, 4, 20)), pr(2, lines(2, 10, 4))], 3);

    expect(measures.slice(-3)).toEqual([
      expect.objectContaining({ id: "net-production", value: "-1 (2 merged)", result: "tracked" }),
      expect.objectContaining({ id: "test-ratio", value: "2 (24 ÷ 12)", result: "tracked" }),
      expect.objectContaining({ id: "skipped-findings", value: "3", result: "tracked" }),
    ]);
  });
});

describe("auto-merge gate", () => {
  const skimPrs = (extra: Partial<PilotPr> = {}) => [
    ...Array.from({ length: 10 }, (_, index) => pr(index + 1, { kind: "skim" })),
    pr(11, { kind: "skim", ...extra }),
  ];

  const deskOf = (pilotPrs: PilotPr[]) =>
    buildDesk({
      pilotStartedAt: STARTED,
      nowMs: NOW,
      needsAnswer: [],
      readySkim: [],
      readyRead: [],
      rejected: [],
      pilotPrs,
      skippedFindings: 0,
      autoMergeSwitch: false,
    });

  test("passes with eleven untouched skim PRs and shows the note", () => {
    const desk = deskOf(skimPrs());

    expect(desk.gatePassed).toBe(true);
    expect(desk.body).toContain(GATE_PASSED_NOTE);
  });

  test.each([
    { switchOn: false, passed: false, line: "Auto-merge is off. Add the `agent:auto-merge` label" },
    { switchOn: false, passed: true, line: GATE_PASSED_NOTE },
    {
      switchOn: true,
      passed: false,
      line: "Auto-merge is on (`agent:auto-merge`) but the Tier 1 gate",
    },
    { switchOn: true, passed: true, line: "Auto-merge is on: eligible `agent:skim`" },
  ])("states auto-merge as switch $switchOn, gate passed $passed", ({ switchOn, passed, line }) => {
    const desk = buildDesk({
      pilotStartedAt: STARTED,
      nowMs: NOW,
      needsAnswer: [],
      readySkim: [],
      readyRead: [],
      rejected: [],
      pilotPrs: passed ? skimPrs() : [],
      skippedFindings: 0,
      autoMergeSwitch: switchOn,
    });

    expect(
      desk.body
        .split("\n")
        .filter(
          (text) =>
            text.startsWith("Auto-merge is on") ||
            text.startsWith("Auto-merge is off") ||
            text.startsWith("Tier 1 auto-merge"),
        ),
    ).toEqual([expect.stringContaining(line)]);
  });

  test("does not pass when a merged agent PR was a bad merge", () => {
    const desk = deskOf(skimPrs({ badMerge: true }));
    const gate = desk.measures.find((measure) => measure.id === "auto-merge-gate");

    expect(desk.gatePassed).toBe(false);
    expect(desk.body).not.toContain(GATE_PASSED_NOTE);
    expect(gate).toMatchObject({ result: "fail" });
    expect(gate?.value).toContain("bad merge");
  });

  test("does not pass when a merged skim PR could not be read", () => {
    const desk = deskOf(skimPrs({ touches: null, error: "reviews are gone" }));
    const gate = desk.measures.find((measure) => measure.id === "auto-merge-gate");

    expect(desk.gatePassed).toBe(false);
    expect(desk.body).not.toContain(GATE_PASSED_NOTE);
    expect(gate).toMatchObject({ result: "fail" });
    expect(gate?.value).toContain("could not be read");
  });

  test("shortens an item's error to one capped line", () => {
    const desk = buildDesk({
      pilotStartedAt: STARTED,
      nowMs: NOW,
      needsAnswer: [{ number: 3, title: "Pick one", error: `first\n  second\n${"x".repeat(300)}` }],
      readySkim: [],
      readyRead: [],
      rejected: [],
      pilotPrs: [],
      skippedFindings: 0,
      autoMergeSwitch: false,
    });
    const line = desk.body.split("\n").find((text) => text.startsWith("- #3 "));

    expect(line).toMatch(/^- #3 \(could not read: first second x+\.\.\.\)$/);
    expect(line?.length).toBeLessThan(260);
  });
});

describe("desk body", () => {
  test("renders the sections, the measures, the pilot day, and ends with the agent footer", () => {
    const desk = buildDesk({
      pilotStartedAt: STARTED,
      nowMs: NOW,
      needsAnswer: [{ number: 3, title: "Pick one", detail: "design" }],
      readySkim: [],
      readyRead: [{ number: 9, title: "Fix it" }],
      rejected: [{ number: 4, title: "No", detail: "Too big." }],
      pilotPrs: [pr(9, { state: "open", touches: null })],
      skippedFindings: 0,
      autoMergeSwitch: false,
    });

    expect(desk.body).toBe(
      withAgentFooter(
        [
          formatDeskMarker(STARTED),
          "# Agent desk",
          "## Needs your answer\n\n- #3 Pick one (design)",
          "## Ready to merge\n\n**Skim**\n\nNothing.\n\n**Read**\n\n- #9 Fix it",
          "## Recently rejected\n\n- #4 No (Too big.)",
          [
            "## Pilot measures",
            [
              "| Measure | Value | Threshold | Result |",
              "| --- | --- | --- | --- |",
              "| Yield | no closed agent PRs yet (1 open) | ≥ 60% | not enough data |",
              "| Maintainer touches, skim | no merged agent:skim PRs yet | ≤ 0.5 | not enough data |",
              "| Maintainer touches, read | no merged agent:read PRs yet | ≤ 2 | not enough data |",
              "| Substance | 100% (1 agent:read of 1 opened) | ≥ 1 in 3 | pass |",
              "| Bad merges | no merged agent PRs yet | 0 | not enough data |",
              "| Auto-merge gate | no merged agent:skim PRs yet | ≥ 90% over ≥ 10 PRs | not enough data |",
              "| Net production lines per merged PR | no merged agent PRs yet | none | tracked |",
              "| Test lines added per production line added | no merged agent PRs yet | none | tracked |",
              "| Skipped findings (minor, not filed) | 0 | none | tracked |",
            ].join("\n"),
            "Auto-merge is off. Add the `agent:auto-merge` label to this issue to turn it on; it acts only once the Tier 1 gate passes.",
            "Pilot started 2026-11-25; day 4 of 7.",
          ].join("\n\n"),
        ].join("\n\n"),
      ),
    );
  });

  test("ignores line-ending changes when deciding whether the body changed", () => {
    expect(deskBodyChanged("a\r\nb\r\n", "a\nb")).toBe(false);
    expect(deskBodyChanged("a\nb", "a\nc")).toBe(true);
  });
});

describe("maintainer touches", () => {
  const at = (hours: number) => new Date(Date.UTC(2026, 10, 28, hours)).toISOString();

  const comment = (body: string, extra: { authorAssociation?: string; isBot?: boolean } = {}) => ({
    id: 1,
    body,
    authorAssociation: "OWNER",
    isBot: false,
    createdAt: at(12),
    ...extra,
  });

  const base = {
    comments: [],
    reviews: [],
    reviewComments: [],
    issueComments: null,
    pullCreatedAtMs: Date.parse(at(10)),
  };

  test("counts a comment on the closing issue only after the pull request was created", () => {
    expect(
      countMaintainerTouches({
        ...base,
        issueComments: [
          { ...comment("Before."), createdAt: at(9) },
          comment("After."),
          comment(withAgentFooter("An agent, after.")),
          comment("A bot, after.", { isBot: true }),
          comment("Outside, after.", { authorAssociation: "NONE" }),
        ],
      }),
    ).toBe(1);
  });

  test("counts a review with a body or a verdict, but not an empty comment-only review", () => {
    const review = (body: string, state: string) => ({
      body,
      state,
      authorAssociation: "OWNER",
      isBot: false,
      submittedAt: at(11),
    });

    expect(
      countMaintainerTouches({
        ...base,
        reviews: [
          review("", "COMMENTED"),
          review("Looks off.", "COMMENTED"),
          review("", "CHANGES_REQUESTED"),
          review("", "APPROVED"),
        ],
      }),
    ).toBe(3);
  });
});
