import { describe, expect, test } from "vite-plus/test";

import { type CheckSteps, runCheck } from "./check.ts";

const NOW = Date.parse("2026-12-02T10:00:00Z");
const DISPATCHED_AT = new Date(NOW).toISOString();

/** Steps for a repository with nothing to do, recording each call; `over` replaces some. */
const createSteps = (over: Partial<CheckSteps> = {}) => {
  const calls: string[] = [];
  const steps: CheckSteps = {
    now: () => NOW,
    sweep: (apply) => {
      calls.push(`sweep ${apply}`);
      return { unmarked: [] };
    },
    stale: () => [],
    closedTags: () => [],
    takePr: (number) => {
      calls.push(`take-pr ${number}`);
      return { status: "taken" };
    },
    ready: () => ({ status: "idle" }),
    take: (numbers) => {
      calls.push(`take ${numbers.join(",")}`);
      return { dispatchedAt: DISPATCHED_AT, taken: numbers, failed: [] };
    },
    scoutHold: () => undefined,
    scoutDue: () => ({ status: "idle" }),
    scoutStart: (runIds) => {
      calls.push(`start ${runIds.join(",")}`);
      return { runs: runIds.map((id) => ({ id, claim: "3f9c2a1e-aaaa" })) };
    },
    desk: (apply) => {
      calls.push(`desk ${apply}`);
      return { duplicates: [], autoMergeSwitch: false, gatePassed: false };
    },
    autoMerge: (_desk, apply) => {
      calls.push(`auto-merge ${apply}`);
      return [];
    },
    ...over,
  };
  return { steps, calls };
};

const busy: Partial<CheckSteps> = {
  stale: () => [{ number: 130, headRefName: "claude/issue-30" }],
  ready: () => ({ status: "ready", issues: [{ number: 12, title: "Tidy docs" }] }),
  scoutDue: () => ({ status: "due", runs: [{ id: "area:tooling/agents" }] }),
};

describe("runCheck", () => {
  test("starts nothing and notes nothing when there is no work", () => {
    const { steps, calls } = createSteps();
    expect(runCheck(steps, { apply: true })).toEqual({ sessions: [], notes: [], closedTags: [] });
    expect(calls).toEqual(["sweep true", "desk true", "auto-merge true"]);
  });

  test("lists a takeover, a work session, and a scout run with their prompts, branches, and tags", () => {
    const { steps, calls } = createSteps(busy);
    const { sessions, notes } = runCheck(steps, { apply: true });
    expect(notes).toEqual([]);
    expect(calls).toEqual([
      "sweep true",
      "take-pr 130",
      "take 12",
      "start area:tooling/agents",
      "desk true",
      "auto-merge true",
    ]);
    expect(sessions).toEqual([
      {
        title: "Take over PR #130",
        prompt: `Follow .agents/tasks/work-session.md to take over PR #130 dispatched at ${DISPATCHED_AT}`,
        outcome_branch: "claude/issue-30",
        tags: ["merit-agent", "pr:130"],
        source_url: "https://github.com/dmprav/merit",
        model: "sonnet",
      },
      {
        title: "Issue #12: Tidy docs",
        prompt: `Follow .agents/tasks/work-session.md for issue #12 dispatched at ${DISPATCHED_AT}`,
        outcome_branch: "claude/issue-12",
        tags: ["merit-agent", "issue:12"],
        source_url: "https://github.com/dmprav/merit",
        model: "sonnet",
      },
      {
        title: "Scout: area:tooling/agents",
        prompt:
          "Follow .agents/tasks/scout.md run protocol for run area:tooling/agents with claim 3f9c2a1e-aaaa",
        outcome_branch: "claude/scout-area-tooling-agents-3f9c2a1e",
        tags: ["merit-agent", "scout"],
        source_url: "https://github.com/dmprav/merit",
        model: "opus",
      },
    ]);
  });

  test("puts the dispatchedAt takePr returned in each takeover prompt", () => {
    const { steps } = createSteps({
      ...busy,
      takePr: () => ({ status: "taken", dispatchedAt: "2026-12-02T10:07:30.000Z" }),
    });
    const { sessions } = runCheck(steps, { apply: true });
    expect(sessions[0]?.prompt).toBe(
      "Follow .agents/tasks/work-session.md to take over PR #130 dispatched at 2026-12-02T10:07:30.000Z",
    );
  });

  test("reports the closed tags the dispatcher archives by", () => {
    const { steps } = createSteps({ closedTags: () => ["issue:3", "pr:4"] });
    expect(runCheck(steps, { apply: true }).closedTags).toEqual(["issue:3", "pr:4"]);
  });

  test("starts no session for a pull request or issue another check reserved", () => {
    const { steps } = createSteps({
      ...busy,
      takePr: () => ({ status: "skipped" }),
      take: () => ({
        dispatchedAt: DISPATCHED_AT,
        taken: [],
        failed: [{ number: 12, error: "HTTP 500" }],
      }),
    });
    const { sessions, notes } = runCheck(steps, { apply: true });
    expect(sessions.map((s) => s.tags)).toEqual([["merit-agent", "scout"]]);
    expect(notes).toEqual(["take #12 failed: HTTP 500"]);
  });

  test("carries on past a failing step and says which failed", () => {
    const failing = (what: string) => () => {
      throw new Error(`${what} down`);
    };

    const { steps } = createSteps({
      sweep: failing("sweep"),
      stale: failing("stale"),
      ready: failing("ready"),
      scoutHold: failing("hold"),
      scoutDue: failing("scout"),
      closedTags: failing("tags"),
      desk: failing("desk"),
      autoMerge: failing("auto-merge"),
    });
    expect(runCheck(steps, { apply: true })).toEqual({
      sessions: [],
      closedTags: [],
      notes: [
        "sweep failed: sweep down",
        "stale failed: stale down",
        "ready failed: ready down",
        "scout hold failed: hold down",
        "scout due failed: scout down",
        "desk failed: desk down",
        "auto-merge failed: auto-merge down",
        "closed tags failed: tags down",
      ],
    });
  });

  test("starts no scout run while the queue is backed up, and still starts the other sessions", () => {
    const { steps, calls } = createSteps({
      ...busy,
      scoutHold: () => "scout held: 43 agent:ready (hold at 15) open",
      scoutDue: () => {
        throw new Error("due must not run while held");
      },
    });
    const report = runCheck(steps, { apply: true });
    expect(report.sessions.map(({ title }) => title)).toEqual([
      "Take over PR #130",
      "Issue #12: Tidy docs",
    ]);
    expect(report.notes).toEqual(["scout held: 43 agent:ready (hold at 15) open"]);
    expect(calls).not.toContain("start area:tooling/agents");
  });

  test("starts no scout session when start fails", () => {
    const { steps } = createSteps({
      scoutDue: busy.scoutDue as CheckSteps["scoutDue"],
      scoutStart: () => {
        throw new Error("state comment lost the race");
      },
    });
    expect(runCheck(steps, { apply: true })).toEqual({
      sessions: [],
      closedTags: [],
      notes: ["scout start failed: state comment lost the race"],
    });
  });

  test("names unmarked in-progress issues, the desk pin, and duplicate desks for the maintainer", () => {
    const { steps } = createSteps({
      sweep: () => ({ unmarked: [4, 9] }),
      desk: () => ({
        pin: "Pin the new agent desk issue #7.",
        duplicates: [8],
        autoMergeSwitch: false,
        gatePassed: false,
      }),
    });
    expect(runCheck(steps, { apply: true }).notes).toEqual([
      "Issues labeled agent:in-progress without a dispatch marker: #4, #9.",
      "Pin the new agent desk issue #7.",
      "Duplicate agent desk issues: #8.",
    ]);
  });

  test("hands the desk's switch and gate to the auto-merge step, and none when the desk failed", () => {
    const seen: unknown[] = [];

    const autoMerge: CheckSteps["autoMerge"] = (desk) => {
      seen.push(desk);
      return ["auto-merge on #7"];
    };

    const { steps } = createSteps({
      desk: () => ({ duplicates: [], autoMergeSwitch: true, gatePassed: true }),
      autoMerge,
    });
    expect(runCheck(steps, { apply: true }).notes).toEqual(["auto-merge on #7"]);

    const failed = createSteps({
      desk: () => {
        throw new Error("desk down");
      },
      autoMerge,
    });
    runCheck(failed.steps, { apply: true });
    expect(seen).toEqual([{ duplicates: [], autoMergeSwitch: true, gatePassed: true }, null]);
  });

  test("without apply reports the sessions it would start and writes nothing", () => {
    const { steps, calls } = createSteps(busy);
    const { sessions, notes } = runCheck(steps, { apply: false });
    expect(calls).toEqual(["sweep false", "desk false", "auto-merge false"]);
    expect(notes).toEqual(["Dry run: nothing was written."]);
    expect(sessions.map((s) => s.tags)).toEqual([
      ["merit-agent", "pr:130"],
      ["merit-agent", "issue:12"],
      ["merit-agent", "scout"],
    ]);
  });
});
