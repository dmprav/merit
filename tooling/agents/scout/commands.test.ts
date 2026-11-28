import { describe, expect, test } from "vite-plus/test";

import type { IssueComment, IssueListItem, IssueListQuery } from "../github.ts";
import { advanceRun, buildContext, buildDue, startRuns } from "./commands.ts";
import type { CheckoutState } from "./git.ts";
import type { ScoutPorts } from "./ports.ts";
import { SCOUT_RUN_POLICY } from "./runs.ts";
import { formatCursorComment, SCOUT_STATE_ISSUE_TITLE, snapshotScoutState } from "./state.ts";

const NOW = "2026-11-28T12:00:00.000Z";

const CLAIM = "claim-aaaa-1111";
const STARTED_AT = "2026-11-28T11:00:00.000Z";

/** Cursors where each run has a session in flight holding `CLAIM`. */
const startedState = (runIds: readonly string[], extra: Record<string, unknown> = {}) => ({
  ...extra,
  ...Object.fromEntries(
    runIds.map((id) => [id, { ...(extra[id] as object), startedAt: STARTED_AT, claim: CLAIM }]),
  ),
});

const startedComments = (runIds: readonly string[], extra: Record<string, unknown> = {}) =>
  cursorComments(startedState(runIds, extra));

const sequentialClaims = () => {
  let count = 0;
  return () => `claim-${String((count += 1)).padStart(4, "0")}`;
};

const start = (
  ports: Parameters<typeof startRuns>[0],
  runIds: readonly string[],
  newClaim = sequentialClaims(),
) => startRuns(ports, { runIds, newClaim });

const batchCursor = { lastCommitSha: "abcdef12", lastRunAt: "2026-11-22T00:00:00Z" };

const stateBody = (state: unknown) =>
  `State store.\n\n<!-- merit-scout-state: ${JSON.stringify(state)} -->`;

let commentClock = 0;

/** A trusted cursor comment for `runId`, created after every comment this process made before. */
const cursorComment = (
  runId: string,
  cursor: unknown,
  overrides: Partial<IssueComment> = {},
): IssueComment => {
  commentClock += 1;
  return {
    id: 1000 + commentClock,
    body: formatCursorComment(runId, cursor as Record<string, unknown>),
    authorAssociation: "MEMBER",
    createdAt: new Date(Date.parse("2026-11-01T00:00:00Z") + commentClock * 1000).toISOString(),
    isBot: false,
    ...overrides,
  };
};

const cursorComments = (state: Record<string, unknown>): IssueComment[] =>
  Object.entries(state).map(([runId, cursor]) => cursorComment(runId, cursor));

const CORRUPT_STATE_BODY = 'State store.\n\n<!-- merit-scout-state: {"change-batch":1,} -->';

const describeQuery = ({ state, label }: IssueListQuery) => `${state}${label ? ` ${label}` : ""}`;

const TRACKED = [
  "docs/guides/testing.md",
  "foundation/ui/src/button.tsx",
  "tooling/agents/scout.ts",
  "verifications/250.md",
];

const FILES_BY_SHA: Record<string, string[]> = {
  c1: ["foundation/ui/src/button.tsx", "docs/README.md"],
  c2: ["tooling/agents/scout.ts"],
  c3: ["docs/README.md"],
};

/** Fake ports that record each outside call in order. */
const createFakePorts = ({
  body = stateBody({}),
  comments = [],
  store = { body, comments: [...comments] },
  checkout = { headSha: "tip1234567", changedPaths: [], hiddenPaths: [] },
  issues = [],
  lostWrites = 0,
  failDeletes = false,
}: {
  /** How many leading comment writes a concurrent writer undoes, so the issue keeps its earlier comments. */
  lostWrites?: number;
  /** Makes every comment deletion fail, as when the token may not delete. */
  failDeletes?: boolean;
  /** The legacy body marker of the state issue. */
  body?: string;
  /** The comments on the state issue. */
  comments?: IssueComment[];
  /** The issue itself, to run two sessions against the same state. */
  store?: { body: string; comments: IssueComment[] };
  checkout?: CheckoutState;
  issues?: IssueListItem[];
} = {}) => {
  const calls: string[] = [];
  const writes: string[] = [];
  let lost = lostWrites;
  const warnings: string[] = [];

  const takeLoss = () => {
    if (lost > 0) {
      lost -= 1;
      return true;
    }
    return false;
  };

  const record = <T>(call: string, value: T): T => {
    calls.push(call);
    return value;
  };

  const ports: ScoutPorts = {
    git: {
      revParse: (ref) => record(`git.revParse ${ref}`, "tip1234567"),
      verifyCommit: (revision) => record(`git.verifyCommit ${revision}`, "resolved1234567"),
      commitDate: (sha) => record(`git.commitDate ${sha}`, "2026-11-25T10:00:00Z"),
      listCommitsSince: ({ fallbackSinceIso }) =>
        record(`git.listCommitsSince ${fallbackSinceIso}`, [
          { sha: "c1", date: "2026-11-25T09:00:00Z", subject: "feat: one" },
          { sha: "c2", date: "2026-11-25T10:00:00Z", subject: "feat: two" },
          { sha: "c3", date: "2026-11-25T11:00:00Z", subject: "docs: three" },
        ]),
      churnSince: () =>
        record("git.churnSince", [
          { path: "tooling/agents/scout.ts", additions: 2500, deletions: 600 },
          { path: "docs/README.md", additions: 10, deletions: 0 },
        ]),
      filesChangedIn: (sha) => record(`git.filesChangedIn ${sha}`, FILES_BY_SHA[sha] ?? []),
      trackedFiles: (sha) => record(`git.trackedFiles ${sha}`, TRACKED),
      isShallow: () => record("git.isShallow", false),
      checkoutState: () => record("git.checkoutState", checkout),
    },
    issues: {
      viewIssue: (number) =>
        record("issues.viewIssue", {
          number,
          state: "OPEN",
          title: SCOUT_STATE_ISSUE_TITLE,
          body: store.body,
        }),
      listIssues: (query) => record(`issues.listIssues ${describeQuery(query)}`, issues),
      listComments: () => record("issues.listComments", [...store.comments]),
      createComment: (_number, nextBody) => {
        calls.push("issues.createComment");
        writes.push(`create ${nextBody}`);
        const created = cursorComment("created", {});
        const comment = { ...created, body: nextBody };
        if (!takeLoss()) {
          store.comments.push(comment);
        }
        return comment;
      },
      updateComment: (id, nextBody) => {
        calls.push("issues.updateComment");
        writes.push(`update ${id} ${nextBody}`);
        const target = store.comments.find((comment) => comment.id === id);
        if (!target) {
          throw new Error("HTTP 404: Not Found");
        }
        if (!takeLoss()) {
          target.body = nextBody;
        }
      },
      deleteComment: (id) => {
        calls.push("issues.deleteComment");
        if (failDeletes) {
          throw new Error("HTTP 403");
        }
        store.comments = store.comments.filter((comment) => comment.id !== id);
      },
    },
    fallow: {
      health: () =>
        record("fallow.health", {
          file_scores: [
            {
              path: "tooling/agents/scout.ts",
              fan_in: 1,
              fan_out: 2,
              lines: 100,
              function_count: 3,
              total_cyclomatic: 4,
              total_cognitive: 5,
            },
            {
              path: "foundation/ui/src/button.tsx",
              fan_in: 1,
              fan_out: 2,
              lines: 100,
              function_count: 3,
              total_cyclomatic: 4,
              total_cognitive: 5,
            },
          ],
        }),
      dupes: () => record("fallow.dupes", {}),
      entryWeight: () => record("fallow.entryWeight", { entry_weight: { entries: [] } }),
    },
    readFile: (repoPath) => record(`readFile ${repoPath}`, ""),
    now: () => new Date(NOW),
    warn: (message) => {
      warnings.push(message);
    },
  };
  return {
    ports,
    calls,
    writes,
    warnings,
    store,
    /** The cursors a reader of the issue sees now. */
    state: () => snapshotScoutState(store.body, store.comments).state,
  };
};

describe("listing due runs", () => {
  test("lists the runs whose activity reached a threshold, without needing the scan tip checked out", () => {
    const { ports, calls } = createFakePorts({
      checkout: { headSha: "other7654321", changedPaths: ["scratch.ts"], hiddenPaths: [] },
    });
    expect(buildDue(ports)).toEqual({
      status: "due",
      scanTipSha: "tip1234567",
      runs: [
        {
          id: "area:tooling/agents",
          kind: "area",
          target: "tooling/agents",
          metric: 3100,
          threshold: 3000,
        },
      ],
    });
    expect(calls).not.toContain("git.checkoutState");
  });

  test("is idle when nothing reached a threshold", () => {
    const { ports } = createFakePorts();
    ports.git.churnSince = () => [];
    expect(buildDue(ports)).toEqual({ status: "idle", scanTipSha: "tip1234567" });
  });

  describe("with more due runs than may be in flight", () => {
    const { maxRunsInFlight } = SCOUT_RUN_POLICY.check;
    const areas = Array.from({ length: maxRunsInFlight + 2 }, (_, index) => `crowd${index}`);
    const startedAt = "2026-11-28T11:00:00.000Z";
    const ids = areas.map((area) => `area:${area}`);

    const lines = (index: number) => 3000 + (areas.length - index) * 100;

    const crowd = (state?: Record<string, unknown>) => {
      const fake = createFakePorts(state === undefined ? {} : { comments: cursorComments(state) });
      fake.ports.git.trackedFiles = () => areas.map((area) => `${area}/file.ts`);
      fake.ports.git.churnSince = () =>
        areas.map((area, index) => ({
          path: `${area}/file.ts`,
          additions: lines(index),
          deletions: 0,
        }));
      return fake;
    };

    const listed = (report: ReturnType<typeof buildDue>) =>
      report.status === "due" ? report.runs.map((run) => run.id) : [];

    test("lists the most urgent runs up to the limit and counts the rest as deferred", () => {
      const report = buildDue(crowd().ports);
      expect(report).toMatchObject({ status: "due", deferred: areas.length - maxRunsInFlight });
      expect(listed(report)).toEqual(ids.slice(0, maxRunsInFlight));
    });

    test("omits deferred when every due run is listed", () => {
      const { ports } = crowd();
      const churn = ports.git.churnSince;
      ports.git.churnSince = (query) => churn(query).slice(0, maxRunsInFlight);
      expect(buildDue(ports)).not.toHaveProperty("deferred");
    });

    test("lists only as many runs as the runs in flight leave room for", () => {
      const { ports } = crowd({ [ids[0] ?? ""]: { startedAt } });
      const report = buildDue(ports);
      expect(listed(report)).toEqual(ids.slice(1, maxRunsInFlight));
      expect(report).toMatchObject({ deferred: areas.length - maxRunsInFlight });
    });

    test("counts an in-flight run that is no longer due against the limit", () => {
      const inFlight = Object.fromEntries(
        Array.from({ length: maxRunsInFlight - 1 }, (_, index) => [
          `area:gone${index}`,
          { startedAt },
        ]),
      );
      const report = buildDue(crowd(inFlight).ports);
      expect(listed(report)).toEqual(ids.slice(0, 1));
      expect(report).toMatchObject({ deferred: areas.length - 1 });
    });

    test("is idle when the limit is reached, even with due runs waiting", () => {
      const inFlight = Object.fromEntries(
        Array.from({ length: maxRunsInFlight }, (_, index) => [`area:gone${index}`, { startedAt }]),
      );
      expect(buildDue(crowd(inFlight).ports)).toEqual({
        status: "idle",
        scanTipSha: "tip1234567",
      });
    });

    test("is idle, not a negative slice, when more runs are in flight than the limit", () => {
      const inFlight = Object.fromEntries(
        Array.from({ length: maxRunsInFlight + 1 }, (_, index) => [
          `area:gone${index}`,
          { startedAt },
        ]),
      );
      expect(buildDue(crowd(inFlight).ports).status).toBe("idle");
    });

    test("is idle when every due run is in flight", () => {
      const state = Object.fromEntries(ids.map((id) => [id, { startedAt }]));
      expect(buildDue(crowd(state).ports)).toEqual({
        status: "idle",
        scanTipSha: "tip1234567",
      });
    });
  });

  test("reads a corrupt state marker as no cursors and warns which issue to repair", () => {
    const { ports, warnings } = createFakePorts({ body: CORRUPT_STATE_BODY });
    expect(buildDue(ports)).toMatchObject({ status: "due" });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/#219.*corrupt/);
  });

  test("refuses a state issue that is not the open pinned scout state issue", () => {
    const { ports } = createFakePorts();
    ports.issues.viewIssue = (number) => ({ number, state: "CLOSED", title: "other", body: "" });
    expect(() => buildDue(ports)).toThrow(/#219 must be OPEN/);
  });
});

describe("building scout context", () => {
  test.each(["docs", "verification-flakes", "mechanism:nope", "area:"])(
    "refuses the unknown run id %j before any call",
    (runId) => {
      const { ports, calls } = createFakePorts();
      expect(() => buildContext(ports, runId)).toThrow(
        /Unknown run id.*"change-batch", "area:<area>", "mechanism:<mechanism id>", or "records"/,
      );
      expect(calls).toEqual([]);
    },
  );

  test("refuses an area the scan tip has no files in", () => {
    const { ports } = createFakePorts();
    expect(() => buildContext(ports, "area:capabilities/nowhere")).toThrow(
      /Unknown area run "area:capabilities\/nowhere"\. Valid areas: docs, foundation\/ui, tooling\/agents/,
    );
  });

  test.each(["change-batch", "area:docs"])(
    "refuses to scan %s from a checkout at another commit before reading history",
    (runId) => {
      const { ports, calls } = createFakePorts({
        checkout: { headSha: "other7654321", changedPaths: [], hiddenPaths: [] },
      });
      expect(() => buildContext(ports, runId)).toThrow(
        'but the checkout is at other7654321. Run "git switch --detach tip1234567" and retry.',
      );
      expect(
        calls.filter((call) => /^git\.listCommitsSince|^issues\.listIssues/.test(call)),
      ).toEqual([]);
    },
  );

  test("refuses a run from a checkout with changed or untracked paths", () => {
    const changedPaths = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts"];
    const { ports } = createFakePorts({
      checkout: { headSha: "tip1234567", changedPaths, hiddenPaths: [] },
    });
    expect(() => buildContext(ports, "change-batch")).toThrow(
      "but the checkout has 7 changed or untracked paths (a.ts, b.ts, c.ts, d.ts, e.ts, and 2 more). " +
        "Commit, stash, or remove the changed paths and retry.",
    );
  });

  test("refuses a run from a checkout that hides tracked paths from git status", () => {
    const { ports } = createFakePorts({
      checkout: { headSha: "tip1234567", changedPaths: [], hiddenPaths: ["tooling/x.ts"] },
    });
    expect(() => buildContext(ports, "records")).toThrow(
      "but the checkout hides 1 tracked paths from git status (tooling/x.ts). " +
        'Run "git sparse-checkout disable" or clear',
    );
  });

  test("names both fixes for a dirty checkout at another commit", () => {
    const { ports } = createFakePorts({
      checkout: { headSha: "other7654321", changedPaths: ["a.ts"], hiddenPaths: [] },
    });
    expect(() => buildContext(ports, "change-batch")).toThrow(
      "is at other7654321 and has 1 changed or untracked paths (a.ts). " +
        'Commit, stash, or remove the changed paths, then run "git switch --detach tip1234567" and retry.',
    );
  });

  test("reads a change batch from the lookback date and keeps every commit and file", () => {
    const { ports, calls } = createFakePorts();
    const context = buildContext(ports, "change-batch");
    expect(calls).toContain("git.listCommitsSince 2026-11-21T12:00:00.000Z");
    expect(context).toMatchObject({
      status: "ready",
      run: { id: "change-batch", kind: "change-batch" },
      cursor: null,
      changedFiles: ["docs/README.md", "foundation/ui/src/button.tsx", "tooling/agents/scout.ts"],
    });
    expect(context.commits.map((commit) => commit.sha)).toEqual(["c1", "c2", "c3"]);
    expect(context).not.toHaveProperty("telemetry");
    expect(context).not.toHaveProperty("unreadVerifications");
  });

  test("resumes a run from the cursor on the state issue", () => {
    const { ports } = createFakePorts({
      comments: cursorComments({ "change-batch": batchCursor }),
    });
    expect(buildContext(ports, "change-batch")).toMatchObject({ cursor: batchCursor });
  });

  test("reads a corrupt state marker as no cursor and warns which issue to repair", () => {
    const { ports, warnings } = createFakePorts({ body: CORRUPT_STATE_BODY });
    expect(buildContext(ports, "change-batch")).toMatchObject({ status: "ready", cursor: null });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/#219.*corrupt/);
  });

  test("limits an area run's commits, files, and mechanisms to the area's paths", () => {
    const { ports } = createFakePorts();
    const context = buildContext(ports, "area:tooling/agents");
    expect(context.run).toEqual({
      id: "area:tooling/agents",
      kind: "area",
      target: "tooling/agents",
    });
    expect(context.commits.map((commit) => commit.sha)).toEqual(["c2"]);
    expect(context.changedFiles).toEqual(["tooling/agents/scout.ts"]);
    expect(context.concerns[0]).toBe("bugs-security");
  });

  test("limits a mechanism run's commits and files to its contract and adapter paths", () => {
    const { ports } = createFakePorts();
    ports.git.filesChangedIn = (sha) =>
      sha === "c1"
        ? ["capabilities/audit/business/src/events.ts", "docs/README.md"]
        : ["docs/b.md"];
    const context = buildContext(ports, "mechanism:audit-trail");
    expect(context.commits.map((commit) => commit.sha)).toEqual(["c1"]);
    expect(context.changedFiles).toEqual(["capabilities/audit/business/src/events.ts"]);
    expect(context.matchedMechanisms.matched.map((entry) => entry.mechanism.id)).toEqual([
      "audit-trail",
    ]);
    expect(context.concerns[0]).toBe("architecture");
  });

  test("lists unread verification records only for the records run", () => {
    const records = buildContext(createFakePorts().ports, "records");
    const batch = buildContext(createFakePorts().ports, "change-batch");
    expect(records).toMatchObject({
      unreadVerifications: [{ prNumber: 250, path: "verifications/250.md" }],
      concerns: ["verification"],
    });
    expect(batch).not.toHaveProperty("unreadVerifications");
  });

  test.each([
    { runId: "change-batch", telemetry: false },
    { runId: "records", telemetry: false },
    { runId: "area:tooling/agents", telemetry: true },
    { runId: "mechanism:audit-trail", telemetry: true },
  ])("collects structural telemetry for $runId: $telemetry", ({ runId, telemetry }) => {
    const { ports, calls } = createFakePorts();
    const context = buildContext(ports, runId);
    expect(calls.includes("fallow.health")).toBe(telemetry);
    expect("telemetry" in context).toBe(telemetry);
  });

  test("filters telemetry to the area and adds capability symmetry only for mechanisms", () => {
    const area = buildContext(createFakePorts().ports, "area:tooling/agents");
    expect(area.telemetry?.topFiles.map((file) => file.path)).toEqual(["tooling/agents/scout.ts"]);
    expect(area.telemetry).not.toHaveProperty("capabilitySymmetry");
    expect(area.telemetry).not.toHaveProperty("entryWeights");
    expect(area.telemetry?.suppressions).toHaveProperty("topFiles");

    const mechanism = buildContext(createFakePorts().ports, "mechanism:audit-trail");
    expect(mechanism.telemetry).toHaveProperty("capabilitySymmetry");
  });

  test("measures entry weights for app and interfaces areas only", () => {
    const interfaces = createFakePorts();
    interfaces.ports.git.trackedFiles = () => ["interfaces/product/src/a.ts", "foundation/ui/a.ts"];
    expect(buildContext(interfaces.ports, "area:interfaces/product").telemetry).toHaveProperty(
      "entryWeights",
    );
    expect(interfaces.calls).toContain("fallow.entryWeight");

    const foundation = createFakePorts();
    foundation.ports.git.trackedFiles = () => ["interfaces/product/src/a.ts", "foundation/ui/a.ts"];
    expect(buildContext(foundation.ports, "area:foundation/ui").telemetry).not.toHaveProperty(
      "entryWeights",
    );
    expect(foundation.calls).not.toContain("fallow.entryWeight");
  });

  test("lists open and maintainer-rejected issues for every run", () => {
    const { ports, calls } = createFakePorts({
      issues: [
        { number: 7, title: "Open one", state: "OPEN", body: "", labels: ["a"], comments: [] },
      ],
    });
    const context = buildContext(ports, "change-batch");
    expect(context.openIssues).toEqual([{ number: 7, title: "Open one", labels: ["a"] }]);
    expect(calls).toContain("issues.listIssues open");
    expect(calls).toContain("issues.listIssues closed wontfix");
  });

  test("refuses a state issue that is not the open pinned scout state issue", () => {
    const { ports } = createFakePorts();
    ports.issues.viewIssue = (number) => ({ number, state: "CLOSED", title: "other", body: "" });
    expect(() => buildContext(ports, "records")).toThrow(/#219 must be OPEN/);
  });
});

describe("advancing a run", () => {
  const RUN = "area:tooling/agents";
  const options = { runId: RUN, commitSha: "HEAD", claim: CLAIM };

  const startedArea = () => startedComments([RUN]);

  const advancedCursor = {
    lastCommitSha: "resolved1234567",
    lastCommitDate: "2026-11-25T10:00:00Z",
    lastRunAt: NOW,
  };

  test("edits only the run's own comment and keeps sibling run cursors", () => {
    const comments = startedComments([RUN], { "change-batch": batchCursor });
    const fake = createFakePorts({ comments });
    const runComment = comments.find((comment) => comment.body.includes(`"run":"${RUN}"`));
    expect(advanceRun(fake.ports, options)).toEqual({
      status: "advanced",
      run: RUN,
      cursor: advancedCursor,
    });
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0]).toMatch(new RegExp(`^update ${runComment?.id} `));
    expect(fake.state()).toEqual({ "change-batch": batchCursor, [RUN]: advancedCursor });
    expect(fake.store.comments).toHaveLength(2);
  });

  test("records the pull request for the records run and carries it forward", () => {
    const fake = createFakePorts({ comments: startedComments(["records"]) });
    advanceRun(fake.ports, { runId: "records", commitSha: "HEAD", claim: CLAIM, prNumber: 250 });
    expect(fake.state()).toMatchObject({ records: { lastPrNumber: 250 } });

    const again = createFakePorts({
      comments: startedComments(["records"], { records: { lastPrNumber: 250, lastRunAt: NOW } }),
    });
    advanceRun(again.ports, { runId: "records", commitSha: "HEAD", claim: CLAIM });
    expect(again.state()).toMatchObject({ records: { lastPrNumber: 250 } });
  });

  test("writes the advance again when a concurrent writer undid the first write", () => {
    const fake = createFakePorts({ comments: startedArea(), lostWrites: 1 });
    expect(advanceRun(fake.ports, options)).toMatchObject({ status: "advanced" });
    expect(fake.writes).toHaveLength(2);
    expect(fake.state()[RUN]).toMatchObject({ lastRunAt: NOW });
  });

  test("fails when the advance does not hold after the second write", () => {
    const fake = createFakePorts({ comments: startedArea(), lostWrites: 2 });
    expect(() => advanceRun(fake.ports, options)).toThrow(/#219 did not keep the written cursors/);
    expect(fake.writes).toHaveLength(2);
  });

  test("refuses --pr for any run but records before touching the state issue", () => {
    const { ports, calls } = createFakePorts();
    expect(() => advanceRun(ports, { ...options, prNumber: 5 })).toThrow(
      '--pr applies only to the "records" run (got "area:tooling/agents").',
    );
    expect(calls).toEqual([]);
  });

  test("refuses an area with no tracked files at the scan tip before writing", () => {
    const { ports, writes } = createFakePorts();
    expect(() =>
      advanceRun(ports, { runId: "area:capabilities/removed", commitSha: "HEAD", claim: CLAIM }),
    ).toThrow(/Unknown area run "area:capabilities\/removed"\. Valid areas: .*tooling\/agents/);
    expect(writes).toEqual([]);
  });

  test("refuses an unknown run id before touching the state issue", () => {
    const { ports, calls } = createFakePorts();
    expect(() => advanceRun(ports, { runId: "docs", commitSha: "HEAD", claim: CLAIM })).toThrow(
      /Unknown run id "docs"/,
    );
    expect(calls).toEqual([]);
  });

  describe("different runs", () => {
    test("both cursors survive when two sessions advance different runs concurrently", () => {
      const store = {
        body: stateBody({}),
        comments: startedComments([RUN, "change-batch"], { "change-batch": batchCursor }),
      };
      const a = createFakePorts({ store });
      const b = createFakePorts({ store });
      // B read the issue before A wrote; A finishes entirely before B writes, as the body marker lost.
      const bUpdate = b.ports.issues.updateComment;
      let advancedA = false;
      b.ports.issues.updateComment = (id, body) => {
        if (!advancedA) {
          advancedA = true;
          advanceRun(a.ports, options);
        }
        bUpdate(id, body);
      };

      advanceRun(b.ports, { runId: "change-batch", commitSha: "HEAD", claim: CLAIM });

      expect(advancedA).toBe(true);
      expect(a.state()).toEqual({
        [RUN]: advancedCursor,
        "change-batch": {
          ...advancedCursor,
          lastRunAt: NOW,
        },
      });
      expect(b.writes).toHaveLength(1);
      expect(b.writes[0]).not.toContain(RUN);
    });
  });

  describe("claims", () => {
    const NEWER = "claim-bbbb-2222";

    test("refuses a session whose claim a newer start replaced, writing nothing", () => {
      const fake = createFakePorts({
        comments: [
          ...cursorComments({ [RUN]: { startedAt: STARTED_AT, claim: CLAIM } }),
          ...cursorComments({ [RUN]: { startedAt: NOW, claim: NEWER } }),
        ],
      });
      expect(() => advanceRun(fake.ports, options)).toThrow(
        /superseded.*different claim.*Nothing was written/,
      );
      expect(fake.writes).toEqual([]);
    });

    test("refuses a session after a newer session already advanced the run", () => {
      const fake = createFakePorts({ comments: cursorComments({ [RUN]: advancedCursor }) });
      expect(() => advanceRun(fake.ports, options)).toThrow(/superseded.*no claim/);
      expect(fake.writes).toEqual([]);
    });

    test("refuses a run that was never started", () => {
      const fake = createFakePorts();
      expect(() => advanceRun(fake.ports, options)).toThrow(/superseded/);
      expect(fake.writes).toEqual([]);
    });

    test("advances with the matching claim and clears the claim with startedAt", () => {
      const fake = createFakePorts({ comments: startedArea() });
      advanceRun(fake.ports, options);
      expect(fake.writes).toHaveLength(1);
      expect(fake.writes[0]).not.toContain("claim");
      expect(fake.writes[0]).not.toContain("startedAt");
    });

    test("does not let the first of two overlapping checks advance after the second started the run again", () => {
      const first = createFakePorts();
      start(first.ports, [RUN], () => "claim-from-A");
      // The second check read the issue before the first wrote, so it starts the run again.
      const second = createFakePorts({ store: first.store });
      const realList = second.ports.issues.listComments;
      let stale = true;
      second.ports.issues.listComments = (number) => {
        if (stale) {
          stale = false;
          return [];
        }
        return realList(number);
      };
      expect(start(second.ports, [RUN], () => "claim-from-B").runs).toEqual([
        { id: RUN, claim: "claim-from-B" },
      ]);

      const a = createFakePorts({ store: first.store });
      expect(() => advanceRun(a.ports, { ...options, claim: "claim-from-A" })).toThrow(
        /superseded/,
      );
      expect(a.writes).toEqual([]);

      const b = createFakePorts({ store: first.store });
      expect(advanceRun(b.ports, { ...options, claim: "claim-from-B" })).toMatchObject({
        status: "advanced",
      });
    });

    describe("a start landing after the advance checked its claim", () => {
      const NEWEST = "claim-from-B";

      const timedOut = () => {
        const hours = SCOUT_RUN_POLICY.check.startedRunTimeoutHours;
        return new Date(Date.parse(NOW) - hours * 60 * 60 * 1000).toISOString();
      };

      const raceAdvanceAgainstStart = (starter: { failDeletes: boolean }) => {
        const store = {
          body: stateBody({}),
          comments: cursorComments({ [RUN]: { startedAt: timedOut(), claim: CLAIM } }),
        };
        const advancer = createFakePorts({ store });
        const starting = createFakePorts({ store, failDeletes: starter.failDeletes });
        const write = advancer.ports.issues.updateComment;
        let started = false;
        advancer.ports.issues.updateComment = (id, body) => {
          if (!started) {
            started = true;
            start(starting.ports, [RUN], () => NEWEST);
          }
          write(id, body);
        };
        return { advancer, starting, started: () => started };
      };

      test("leaves the new claim as the run's state when the older comment is still there", () => {
        const { advancer, starting, started } = raceAdvanceAgainstStart({ failDeletes: true });
        expect(() => advanceRun(advancer.ports, options)).toThrow(/superseded/);
        expect(started()).toBe(true);
        // The advance wrote the old comment, which readers ignore; the new claim stands.
        expect(advancer.writes[0]).toMatch(/^update /);
        expect(starting.state()[RUN]).toEqual({ startedAt: NOW, claim: NEWEST });
        expect(advancer.writes).toHaveLength(1);
      });

      test("fails as superseded when the start already deleted the older comment", () => {
        const { advancer, starting } = raceAdvanceAgainstStart({ failDeletes: false });
        expect(() => advanceRun(advancer.ports, options)).toThrow(/superseded/);
        expect(starting.state()[RUN]).toEqual({ startedAt: NOW, claim: NEWEST });
        expect(starting.store.comments).toHaveLength(1);
      });
    });

    test("deletes a comment it created for a legacy run when another session wrote the run meanwhile", () => {
      const store = {
        body: stateBody({ [RUN]: { startedAt: STARTED_AT, claim: CLAIM } }),
        comments: [] as IssueComment[],
      };
      const advancer = createFakePorts({ store });
      const starting = createFakePorts({ store });
      const create = advancer.ports.issues.createComment;
      let started = false;
      advancer.ports.issues.createComment = (number, body) => {
        if (!started) {
          started = true;
          start(starting.ports, [RUN], () => "claim-from-B");
        }
        return create(number, body);
      };
      // The start timed out in this scenario's clock, so it may restart the run.
      starting.ports.now = () => new Date(Date.parse(NOW) + 24 * 60 * 60 * 1000);
      expect(() => advanceRun(advancer.ports, options)).toThrow(/superseded|another session/);
      expect(starting.state()[RUN]).toMatchObject({ claim: "claim-from-B" });
    });
  });

  describe("cursor comments", () => {
    test("resolves duplicate cursor comments to the latest created and warns", () => {
      const older = cursorComment(RUN, { lastRunAt: "2026-11-20T00:00:00Z" }, { id: 7 });
      const newer = cursorComment(RUN, { lastRunAt: "2026-11-25T00:00:00Z" }, { id: 3 });
      const { ports, warnings } = createFakePorts({ comments: [newer, older] });
      expect(buildContext(ports, RUN)).toMatchObject({
        cursor: { lastRunAt: "2026-11-25T00:00:00Z" },
      });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/run "area:tooling\/agents" has more than one cursor comment/);
    });

    test("breaks a creation-time tie by the higher comment id", () => {
      const createdAt = "2026-11-25T00:00:00.000Z";
      const low = cursorComment(RUN, { lastRunAt: "2026-11-20T00:00:00Z" }, { id: 4, createdAt });
      const high = cursorComment(RUN, { lastRunAt: "2026-11-25T00:00:00Z" }, { id: 9, createdAt });
      const { ports } = createFakePorts({ comments: [high, low] });
      expect(buildContext(ports, RUN)).toMatchObject({
        cursor: { lastRunAt: "2026-11-25T00:00:00Z" },
      });
    });

    test("ignores cursor comments from untrusted authors", () => {
      const forged = cursorComment(
        RUN,
        { startedAt: NOW, claim: CLAIM },
        { authorAssociation: "NONE" },
      );
      const fake = createFakePorts({ comments: [forged] });
      expect(() => advanceRun(fake.ports, options)).toThrow(/superseded/);
      expect(fake.writes).toEqual([]);
      expect(fake.warnings).toEqual([]);

      // A trusted claim would put the run in flight and hide it; the forged one does not.
      const report = buildDue(fake.ports);
      expect(report.status === "due" ? report.runs.map((run) => run.id) : []).toContain(RUN);
    });
  });

  describe("legacy body marker", () => {
    const legacyStarted = (extra: Record<string, unknown> = {}) =>
      stateBody(startedState(["change-batch"], extra));

    test("is the starting state: the first advance writes only that run's comment and leaves the body", () => {
      const body = legacyStarted({
        docs: batchCursor,
        "verification-flakes": { lastPrNumber: 223, lastRunAt: "2026-11-20T00:00:00Z" },
      });
      const fake = createFakePorts({ body });
      advanceRun(fake.ports, { runId: "change-batch", commitSha: "HEAD", claim: CLAIM });
      expect(fake.store.body).toBe(body);
      expect(fake.writes).toHaveLength(1);
      expect(fake.writes[0]).toMatch(/^create [\s\S]*"run":"change-batch"/);
      expect(fake.state()).toMatchObject({
        "change-batch": advancedCursor,
        records: { lastPrNumber: 223 },
      });
    });

    test("is read only for runs without a comment", () => {
      const fake = createFakePorts({
        body: legacyStarted({ "area:docs": batchCursor }),
        comments: cursorComments({ "change-batch": { ...batchCursor, lastRunAt: NOW } }),
      });
      expect(fake.state()).toEqual({
        "change-batch": { ...batchCursor, lastRunAt: NOW },
        "area:docs": batchCursor,
      });
    });

    test("refuses to advance a run that has no comment while the marker is corrupt", () => {
      const { ports, writes } = createFakePorts({ body: CORRUPT_STATE_BODY });
      expect(() => advanceRun(ports, options)).toThrow(/Refusing to advance.*#219.*corrupt/);
      expect(writes).toEqual([]);
    });

    test("advances a run that has a comment even while the marker is corrupt", () => {
      const fake = createFakePorts({ body: CORRUPT_STATE_BODY, comments: startedArea() });
      expect(advanceRun(fake.ports, options)).toMatchObject({ status: "advanced" });
    });
  });

  describe("area validation", () => {
    const AUDITED = "resolved1234567";

    const filesAt = (auditedFiles: string[]) => (sha: string) =>
      sha === AUDITED ? auditedFiles : TRACKED;

    test("accepts an area that exists at the audited commit though the scan tip dropped it", () => {
      const runId = "area:capabilities/old";
      const { ports, writes } = createFakePorts({ comments: startedComments([runId]) });
      ports.git.trackedFiles = filesAt([...TRACKED, "capabilities/old/src/a.ts"]);
      expect(advanceRun(ports, { runId, commitSha: "HEAD", claim: CLAIM })).toMatchObject({
        status: "advanced",
      });
      expect(writes).toHaveLength(1);
    });

    test("refuses an area absent at the audited commit though the scan tip has it", () => {
      const { ports, writes } = createFakePorts({ comments: startedArea() });
      ports.git.trackedFiles = filesAt(["docs/guides/testing.md"]);
      expect(() => advanceRun(ports, options)).toThrow(
        /Unknown area run "area:tooling\/agents"\. Valid areas: docs\./,
      );
      expect(writes).toEqual([]);
    });
  });
});

describe("starting runs", () => {
  const startedAt = NOW;
  const AREA = "area:tooling/agents";

  test("creates one comment per run that holds only startedAt and a claim, leaving siblings alone", () => {
    const comments = cursorComments({ "change-batch": batchCursor });
    const { ports, writes, state, store } = createFakePorts({ comments });
    expect(start(ports, [AREA, "records"])).toEqual({
      status: "started",
      runs: [
        { id: AREA, claim: "claim-0001" },
        { id: "records", claim: "claim-0002" },
      ],
      startedAt,
    });
    expect(writes).toHaveLength(2);
    expect(writes.every((write) => write.startsWith("create "))).toBe(true);
    expect(state()).toEqual({
      "change-batch": batchCursor,
      [AREA]: { startedAt, claim: "claim-0001" },
      records: { startedAt, claim: "claim-0002" },
    });
    expect(store.comments[0]).toBe(comments[0]);
  });

  test("copies the fields of an existing cursor into a new comment and deletes the older one", () => {
    const comments = cursorComments({ "change-batch": { ...batchCursor, lastPrNumber: 4 } });
    const { ports, writes, state, store } = createFakePorts({ comments });
    start(ports, ["change-batch"]);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/^create /);
    expect(state()).toEqual({
      "change-batch": { ...batchCursor, lastPrNumber: 4, startedAt, claim: "claim-0001" },
    });
    expect(store.comments).toHaveLength(1);
    expect(store.comments[0]).not.toBe(comments[0]);
  });

  test("never edits a comment", () => {
    const { ports, calls } = createFakePorts({
      comments: cursorComments({ "change-batch": batchCursor, records: batchCursor }),
    });
    start(ports, ["change-batch", "records"]);
    expect(calls).not.toContain("issues.updateComment");
  });

  test("starts a run again after it timed out, replacing its claim as the latest comment", () => {
    const hours = SCOUT_RUN_POLICY.check.startedRunTimeoutHours;
    const old = new Date(Date.parse(NOW) - hours * 60 * 60 * 1000).toISOString();
    const { ports, state } = createFakePorts({
      comments: cursorComments({ records: { startedAt: old, claim: CLAIM } }),
    });
    start(ports, ["records"]);
    expect(state()).toMatchObject({ records: { startedAt, claim: "claim-0001" } });
  });

  test("still starts when deleting the older comment fails, and later reads warn about the extra", () => {
    const hours = SCOUT_RUN_POLICY.check.startedRunTimeoutHours;
    const old = new Date(Date.parse(NOW) - hours * 60 * 60 * 1000).toISOString();
    const fake = createFakePorts({
      comments: cursorComments({ records: { startedAt: old, claim: CLAIM } }),
      failDeletes: true,
    });
    expect(start(fake.ports, ["records"])).toMatchObject({ runs: [{ id: "records" }] });
    expect(fake.calls).toContain("issues.deleteComment");
    expect(fake.store.comments).toHaveLength(2);
    expect(fake.state()).toMatchObject({ records: { startedAt, claim: "claim-0001" } });

    const reader = createFakePorts({ store: fake.store });
    buildDue(reader.ports);
    expect(reader.warnings).toHaveLength(1);
    expect(reader.warnings[0]).toMatch(/run "records" has more than one cursor comment/);
  });

  test("lists the run again after advance clears startedAt", () => {
    const started = createFakePorts();
    start(started.ports, [AREA]);
    expect(buildDue(createFakePorts({ store: started.store }).ports)).toMatchObject({
      status: "idle",
    });

    const advanced = createFakePorts({ store: started.store });
    advanceRun(advanced.ports, { runId: AREA, commitSha: "HEAD", claim: "claim-0001" });
    expect(advanced.state()[AREA]).toEqual({
      lastCommitSha: "resolved1234567",
      lastCommitDate: "2026-11-25T10:00:00Z",
      lastRunAt: NOW,
    });
  });

  test("collapses duplicate run ids into one start", () => {
    const { ports, writes, state } = createFakePorts();
    expect(start(ports, ["records", "records"])).toMatchObject({
      runs: [{ id: "records", claim: "claim-0001" }],
    });
    expect(writes).toHaveLength(1);
    expect(state()).toMatchObject({ records: { startedAt, claim: "claim-0001" } });
  });

  test("does not restart a run started an hour ago and reports it", () => {
    const earlier = "2026-11-28T11:00:00.000Z";
    const { ports, writes, state } = createFakePorts({
      comments: cursorComments({ records: { startedAt: earlier, claim: CLAIM } }),
    });
    expect(start(ports, ["records", "change-batch"])).toEqual({
      status: "started",
      runs: [{ id: "change-batch", claim: "claim-0002" }],
      alreadyStarted: ["records"],
      startedAt,
    });
    expect(writes).toHaveLength(1);
    expect(state()).toMatchObject({
      records: { startedAt: earlier, claim: CLAIM },
      "change-batch": { startedAt, claim: "claim-0002" },
    });
  });

  test("writes nothing when every requested run is already in flight", () => {
    const earlier = "2026-11-28T11:00:00.000Z";
    const { ports, writes } = createFakePorts({
      comments: cursorComments({ records: { startedAt: earlier, claim: CLAIM } }),
    });
    expect(start(ports, ["records"])).toEqual({
      status: "started",
      runs: [],
      alreadyStarted: ["records"],
      startedAt,
    });
    expect(writes).toEqual([]);
  });

  test("starts a run whose earlier start timed out", () => {
    const hours = SCOUT_RUN_POLICY.check.startedRunTimeoutHours;
    const old = new Date(Date.parse(NOW) - hours * 60 * 60 * 1000).toISOString();
    const { ports } = createFakePorts({
      comments: cursorComments({ records: { startedAt: old } }),
    });
    expect(start(ports, ["records"])).toMatchObject({ runs: [{ id: "records" }] });
  });

  test("keeps a run in flight when its start predates a stored lastRunAt", () => {
    const { ports, writes } = createFakePorts({
      comments: cursorComments({
        records: { lastRunAt: NOW, startedAt: STARTED_AT, claim: CLAIM },
      }),
    });
    expect(start(ports, ["records"])).toMatchObject({ runs: [], alreadyStarted: ["records"] });
    expect(writes).toEqual([]);
  });

  test("refuses to put more runs in flight than the limit allows, before writing", () => {
    const { maxRunsInFlight } = SCOUT_RUN_POLICY.check;
    const inFlight = Object.fromEntries(
      Array.from({ length: maxRunsInFlight }, (_, index) => [`area:gone${index}`, { startedAt }]),
    );
    const { ports, writes } = createFakePorts({ comments: cursorComments(inFlight) });
    expect(() => start(ports, ["records"])).toThrow(
      /Refusing to start 1 run\(s\).*already in flight/,
    );
    expect(writes).toEqual([]);
  });

  test("starts again when a concurrent writer undid the first write", () => {
    const { ports, writes, state } = createFakePorts({
      comments: cursorComments({ "change-batch": batchCursor }),
      lostWrites: 1,
    });
    expect(start(ports, ["records"])).toMatchObject({ runs: [{ id: "records" }] });
    expect(writes).toHaveLength(2);
    expect(state()).toMatchObject({
      "change-batch": batchCursor,
      records: { startedAt, claim: "claim-0001" },
    });
  });

  test("fails when the start does not hold after the second write", () => {
    const { ports, writes } = createFakePorts({ lostWrites: 2 });
    expect(() => start(ports, ["records"])).toThrow(/#219 did not keep the written cursors/);
    expect(writes).toHaveLength(2);
  });

  test("validates every run id before writing", () => {
    const unknown = createFakePorts();
    expect(() => start(unknown.ports, ["records", "docs"])).toThrow(/Unknown run id "docs"/);
    expect(unknown.calls).toEqual([]);

    const removed = createFakePorts();
    expect(() => start(removed.ports, ["records", "area:capabilities/removed"])).toThrow(
      /Unknown area run "area:capabilities\/removed"\. Valid areas: .*tooling\/agents/,
    );
    expect(removed.writes).toEqual([]);
  });

  test("a started run is not listed by due, and is again after the timeout", () => {
    const fresh = createFakePorts();
    start(fresh.ports, [AREA]);
    expect(buildDue(createFakePorts({ store: fresh.store }).ports)).toMatchObject({
      status: "idle",
    });

    const later = createFakePorts({ store: fresh.store });
    const hours = SCOUT_RUN_POLICY.check.startedRunTimeoutHours;
    later.ports.now = () => new Date(Date.parse(NOW) + hours * 60 * 60 * 1000);
    expect(buildDue(later.ports)).toMatchObject({ status: "due" });
  });

  describe("legacy body marker", () => {
    test("seeds the new comment from the legacy cursor and leaves the body unwritten", () => {
      const body = stateBody({
        "change-batch": { ...batchCursor, lastPrNumber: 4 },
        docs: batchCursor,
      });
      const fake = createFakePorts({ body });
      start(fake.ports, ["change-batch"]);
      expect(fake.store.body).toBe(body);
      expect(fake.writes).toHaveLength(1);
      expect(fake.state()["change-batch"]).toEqual({
        ...batchCursor,
        lastPrNumber: 4,
        startedAt,
        claim: "claim-0001",
      });
    });

    test("seeds records from the old verification-flakes cursor", () => {
      const fake = createFakePorts({
        body: stateBody({
          "verification-flakes": { lastPrNumber: 223, lastRunAt: "2026-11-20T00:00:00Z" },
        }),
      });
      start(fake.ports, ["records"]);
      expect(fake.state().records).toEqual({
        lastPrNumber: 223,
        lastRunAt: "2026-11-20T00:00:00Z",
        startedAt,
        claim: "claim-0001",
      });
    });

    test("refuses to start a run that has no comment while the marker is corrupt", () => {
      const { ports, writes } = createFakePorts({ body: CORRUPT_STATE_BODY });
      expect(() => start(ports, ["records"])).toThrow(/Refusing to start.*#219.*corrupt/);
      expect(writes).toEqual([]);
    });

    test("counts runs in flight from the legacy marker against the limit", () => {
      const { maxRunsInFlight } = SCOUT_RUN_POLICY.check;
      const inFlight = Object.fromEntries(
        Array.from({ length: maxRunsInFlight }, (_, index) => [`area:gone${index}`, { startedAt }]),
      );
      const { ports, writes } = createFakePorts({ body: stateBody(inFlight) });
      expect(() => start(ports, ["records"])).toThrow(/already in flight/);
      expect(writes).toEqual([]);
    });
  });
});

describe("reading state for due", () => {
  test("reads every run's cursor from one comment listing", () => {
    const { ports, calls } = createFakePorts({
      comments: cursorComments({ "change-batch": batchCursor, records: batchCursor }),
    });
    buildDue(ports);
    expect(calls.filter((call) => call === "issues.listComments")).toHaveLength(1);
  });

  test("falls back to the legacy body marker, including the seeded records cursor", () => {
    const { ports } = createFakePorts({
      body: stateBody({
        "area:tooling/agents": { startedAt: STARTED_AT, claim: CLAIM },
        "verification-flakes": { lastPrNumber: 223, lastRunAt: "2026-11-20T00:00:00Z" },
      }),
    });
    ports.git.churnSince = () => [
      { path: "tooling/agents/scout.ts", additions: 9000, deletions: 0 },
    ];
    // The legacy in-flight claim keeps the area out of the list; nothing else is due.
    expect(buildDue(ports)).toEqual({ status: "idle", scanTipSha: "tip1234567" });
    const context = buildContext(ports, "records");
    expect(context).toMatchObject({ cursor: { lastPrNumber: 223 } });
  });
});
