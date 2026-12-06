import { describe, expect, test } from "vite-plus/test";

import { isAgentAuthored } from "../../verification/agent-policy.ts";
import type { IssueListItem, IssueListQuery } from "../github.ts";
import {
  advanceRun,
  buildContext,
  buildDue,
  evidenceBranchFor,
  startNextRun,
  startRuns,
} from "./commands.ts";
import type { CheckoutState } from "./git.ts";
import type { ScoutPorts } from "./ports.ts";
import { SCOUT_RUN_POLICY, scoutHoldReason } from "./runs.ts";
import { formatStateComment, readStateHead } from "./state-comments.ts";
import { SCOUT_STATE_ISSUE_TITLE } from "./state-marker.ts";
import { MAX_STATE_WRITE_ATTEMPTS } from "./state-store.ts";
import { parseScoutState, parseScoutStateRuns, type ScoutState } from "./state.ts";

const NOW = "2026-11-28T12:00:00.000Z";

const CLAIM = "claim-aaaa-1111";
const STARTED_AT = "2026-11-28T11:00:00.000Z";

/** Cursors where each run has a session in flight holding `CLAIM`. */
const startedState = (runIds: readonly string[], extra: ScoutState = {}): ScoutState => ({
  ...extra,
  ...Object.fromEntries(
    runIds.map((id) => [id, { ...extra[id], startedAt: STARTED_AT, claim: CLAIM }]),
  ),
});

const sequentialClaims = (prefix = "claim") => {
  let count = 0;
  return () => `${prefix}-${String((count += 1)).padStart(4, "0")}`;
};

const start = (
  ports: Parameters<typeof startRuns>[0],
  runIds: readonly string[],
  newClaim = sequentialClaims(),
) => startRuns(ports, { runIds, newClaim });

const batchCursor = { lastCommitSha: "abcdef12", lastRunAt: "2026-11-22T00:00:00Z" };

const stateBody = (state: unknown) =>
  `State store.\n\n<!-- merit-scout-state: ${JSON.stringify(state)} -->`;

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

type FakeComment = { id: number; body: string; authorAssociation: string };

/**
 * The state issue as GitHub holds it, shared by every fake session so two sessions race against
 * one repository: its body, and its comments in the order they were posted.
 */
type FakeRepo = {
  /** The legacy marker in the state issue's body. */
  body: string;
  comments: FakeComment[];
  /** Runs once, just before the next post lands, so a test can land a competing write first. */
  interleave?: () => void;
  /** Runs before every post lands. */
  interleaveAlways?: () => void;
  /** Makes the next post fail with a server error, without landing. */
  failNextPost?: boolean;
  /** Makes the next post land, then fail as if its response were lost. */
  loseResponseOfPost?: boolean;
  /** Runs once after a lost response, before the session reads the comments back. */
  afterLostResponse?: () => void;
  /** Makes the next edit of a comment fail with a server error. */
  failNextUpdate?: boolean;
  /** The author association the next post lands with. */
  nextPostAuthorAssociation?: string;
  /** Hides the next post from this many listings after it lands, as a lagging read would. */
  hideNextPostFor?: number;
  hidden?: { id: number; remaining: number };
};

let commentCount = 100;

const postComment = (repo: FakeRepo, body: string, authorAssociation = "OWNER"): number => {
  commentCount += 1;
  repo.comments.push({ id: commentCount, body, authorAssociation });
  return commentCount;
};

/** Lands a state comment, by default as the successor of the head, the way a winning write does. */
const landState = (
  repo: FakeRepo,
  state: ScoutState,
  { parent, authorAssociation }: { parent?: number | null; authorAssociation?: string } = {},
): number => {
  const head = readStateHead(repo.comments);
  return postComment(
    repo,
    formatStateComment({
      seq: (head?.seq ?? 0) + 1,
      parent: parent === undefined ? (head?.id ?? null) : parent,
      state,
      summary: "Scout state: landed.",
    }),
    authorAssociation,
  );
};

const MARKER = "merit-scout-state-v2";

/** The state a posted comment records. */
const stateInBody = (body: string): ScoutState => {
  const json = /<!-- merit-scout-state-v2: (\{.*\}) -->/.exec(body)?.[1] ?? "{}";
  return parseScoutStateRuns((JSON.parse(json) as { state: unknown }).state);
};

const createRepo = ({
  body = stateBody({}),
  state,
}: { body?: string; state?: ScoutState } = {}): FakeRepo => {
  const repo: FakeRepo = { body, comments: [] };
  if (state) {
    landState(repo, state);
  }
  return repo;
};

/** The state a reader of the repository sees now. */
const stateOf = (repo: FakeRepo): ScoutState => {
  const head = readStateHead(repo.comments);
  if (head === null) {
    const legacy = parseScoutState(repo.body);
    return legacy.kind === "parsed" ? legacy.state : {};
  }
  return parseScoutStateRuns(head.state);
};

/** A write by some other session that lands after a session read but before it writes. */
const competingWrite = (repo: FakeRepo, runId = "records") => {
  landState(repo, {
    ...stateOf(repo),
    [runId]: { lastRunAt: new Date(Date.now() + commentCount).toISOString() },
  });
};

const serverError = () => new Error("gh: Server Error (HTTP 500)");

/** Fake ports that record each outside call in order. */
const createFakePorts = ({
  body,
  state,
  repo = createRepo({ body, state }),
  checkout = { headSha: "tip1234567", changedPaths: [], hiddenPaths: [] },
  issues = [],
}: {
  /** The legacy marker of the state issue. */
  body?: string;
  /** The state to start the state comments with; without it no state comment exists. */
  state?: ScoutState;
  /** The repository itself, to run two sessions against the same state. */
  repo?: FakeRepo;
  checkout?: CheckoutState;
  issues?: IssueListItem[];
} = {}) => {
  const calls: string[] = [];
  /** The states of this session's comments that still hold one; a superseded comment drops out. */
  const writes: ScoutState[] = [];
  const writeIds: number[] = [];
  const pauses: number[] = [];
  const warnings: string[] = [];

  const record = <T>(call: string, value: T): T => {
    calls.push(call);
    return value;
  };

  const ports: ScoutPorts = {
    git: {
      fetchScanRef: () => record("git.fetchScanRef", undefined),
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
          body: repo.body,
        }),
      listIssues: (query) => record(`issues.listIssues ${describeQuery(query)}`, issues),
    },
    stateComments: {
      listIssueComments: () => {
        const hidden = repo.hidden;
        const hide = hidden !== undefined && hidden.remaining > 0;
        if (hide) {
          hidden.remaining -= 1;
        }
        return record(
          "comments.list",
          repo.comments
            .filter((comment) => !hide || comment.id !== hidden.id)
            .map((comment) => ({
              ...comment,
              createdAt: "",
              isBot: false,
            })),
        );
      },
      postIssueComment: (_number, body) => {
        calls.push("comments.post");
        const interleave = repo.interleave;
        repo.interleave = undefined;
        interleave?.();
        repo.interleaveAlways?.();
        if (repo.failNextPost) {
          repo.failNextPost = false;
          throw serverError();
        }
        const id = postComment(repo, body, repo.nextPostAuthorAssociation);
        repo.nextPostAuthorAssociation = undefined;
        if (repo.hideNextPostFor !== undefined) {
          repo.hidden = { id, remaining: repo.hideNextPostFor };
          repo.hideNextPostFor = undefined;
        }
        writes.push(stateInBody(body));
        writeIds.push(id);
        if (repo.loseResponseOfPost) {
          repo.loseResponseOfPost = false;
          const afterLostResponse = repo.afterLostResponse;
          repo.afterLostResponse = undefined;
          afterLostResponse?.();
          throw serverError();
        }
        return id;
      },
      updateIssueComment: (commentId, body) => {
        calls.push("comments.update");
        const written = writeIds.indexOf(commentId);
        if (written >= 0 && !repo.failNextUpdate) {
          writes.splice(written, 1);
          writeIds.splice(written, 1);
        }
        if (repo.failNextUpdate) {
          repo.failNextUpdate = false;
          throw serverError();
        }
        const comment = repo.comments.find(({ id }) => id === commentId);
        if (comment) {
          comment.body = body;
        }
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
    pause: (attempt) => {
      pauses.push(attempt);
    },
    warn: (message) => {
      warnings.push(message);
    },
  };
  return {
    ports,
    calls,
    writes,
    pauses,
    warnings,
    repo,
    /** The cursors a reader of the repository sees now. */
    state: () => stateOf(repo),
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

  test("fetches the scan branch before resolving its tip", () => {
    const { ports, calls } = createFakePorts();
    buildDue(ports);
    expect(calls.indexOf("git.fetchScanRef")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("git.fetchScanRef")).toBeLessThan(
      calls.indexOf("git.revParse origin/main"),
    );
  });

  test("does not list records when fewer than the threshold are unread at the fetched tip", () => {
    const { ports } = createFakePorts();
    ports.git.churnSince = () => [];
    ports.git.trackedFiles = () => ["verifications/1.md", "verifications/2.md"];
    expect(buildDue(ports)).toEqual({ status: "idle", scanTipSha: "tip1234567" });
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

    const crowd = (state?: ScoutState) => {
      const fake = createFakePorts(state === undefined ? {} : { state });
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
      const report = buildDue(ports);
      expect(report.status).toBe("due");
      expect(listed(report)).toEqual(ids.slice(0, maxRunsInFlight));
      expect(report).not.toHaveProperty("deferred");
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

  test("fetches the scan branch before resolving the scan tip", () => {
    const { ports, calls } = createFakePorts();
    buildContext(ports, "change-batch");
    expect(calls.indexOf("git.fetchScanRef")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("git.fetchScanRef")).toBeLessThan(
      calls.indexOf("git.revParse origin/main"),
    );
  });

  test("fails with the fetch error instead of reading a stale ref", () => {
    const { ports, calls } = createFakePorts();
    ports.git.fetchScanRef = () => {
      throw new Error("Could not fetch origin main");
    };
    expect(() => buildContext(ports, "change-batch")).toThrow("Could not fetch origin main");
    expect(calls).not.toContain("git.revParse origin/main");
  });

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
      state: { "change-batch": batchCursor },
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
    const { ports } = createFakePorts();
    const open: IssueListItem = {
      number: 7,
      title: "Open one",
      state: "OPEN",
      body: "",
      labels: ["a"],
      comments: [],
    };
    const rejected: IssueListItem = {
      number: 9,
      title: "Rejected one",
      state: "CLOSED",
      body: "",
      labels: ["wontfix"],
      comments: [{ authorAssociation: "MEMBER", body: "Not worth the churn." }],
    };
    ports.issues.listIssues = ({ state, label }) => {
      if (state === "closed" && label === "wontfix") {
        return [rejected];
      }
      return state === "open" && label === undefined ? [open] : [];
    };
    const context = buildContext(ports, "change-batch");
    expect(context.openIssues).toEqual([{ number: 7, title: "Open one", labels: ["a"] }]);
    expect(context.wontfixIssues).toEqual([
      { number: 9, title: "Rejected one", reason: "Not worth the churn." },
    ]);
  });

  test("refuses a state issue that is not the open pinned scout state issue", () => {
    const { ports } = createFakePorts();
    ports.issues.viewIssue = (number) => ({ number, state: "CLOSED", title: "other", body: "" });
    expect(() => buildContext(ports, "records")).toThrow(/#219 must be OPEN/);
  });
});

const hoursAgo = (hours: number) =>
  new Date(Date.parse(NOW) - hours * 60 * 60 * 1000).toISOString();

const TIMED_OUT = hoursAgo(SCOUT_RUN_POLICY.check.startedRunTimeoutHours);

describe("advancing a run", () => {
  const RUN = "area:tooling/agents";
  const options = { runId: RUN, commitSha: "HEAD", claim: CLAIM };

  const advancedCursor = {
    lastCommitSha: "resolved1234567",
    lastCommitDate: "2026-11-25T10:00:00Z",
    lastRunAt: NOW,
  };

  test("replaces only the run's cursor in one commit and keeps sibling run cursors", () => {
    const fake = createFakePorts({ state: startedState([RUN], { "change-batch": batchCursor }) });
    expect(advanceRun(fake.ports, options)).toEqual({
      status: "advanced",
      run: RUN,
      cursor: advancedCursor,
    });
    expect(fake.writes).toHaveLength(1);
    expect(fake.state()).toEqual({ "change-batch": batchCursor, [RUN]: advancedCursor });
  });

  test("writes skipped findings into the state comment's summary, outside the parsed state", () => {
    const fake = createFakePorts({ state: startedState([RUN]) });
    advanceRun(fake.ports, {
      ...options,
      skipped: ["a.ts:\n rare retry toast <!-- x -->  ", "   "],
    });
    expect(fake.state()).toEqual({ [RUN]: advancedCursor });
    expect(fake.repo.comments.at(-1)?.body).toContain(
      "\n- Skipped (minor): a.ts: rare retry toast <\u200b!-- x -->\n",
    );
    expect(fake.repo.comments.at(-1)?.body.match(/Skipped \(minor\)/g)).toHaveLength(1);
    expect(buildContext(fake.ports, RUN).skippedFindings).toEqual([
      "a.ts: rare retry toast <\u200b!-- x -->",
    ]);
  });

  test("records the pull request for the records run and carries it forward", () => {
    const fake = createFakePorts({ state: startedState(["records"]) });
    advanceRun(fake.ports, { runId: "records", commitSha: "HEAD", claim: CLAIM, prNumber: 250 });
    expect(fake.state()).toMatchObject({ records: { lastPrNumber: 250 } });

    const again = createFakePorts({
      state: startedState(["records"], { records: { lastPrNumber: 250, lastRunAt: NOW } }),
    });
    advanceRun(again.ports, { runId: "records", commitSha: "HEAD", claim: CLAIM });
    expect(again.state()).toMatchObject({ records: { lastPrNumber: 250 } });
  });

  test("refuses --pr for any run but records before touching the state", () => {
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

  test("refuses an unknown run id before touching the state", () => {
    const { ports, calls } = createFakePorts();
    expect(() => advanceRun(ports, { runId: "docs", commitSha: "HEAD", claim: CLAIM })).toThrow(
      /Unknown run id "docs"/,
    );
    expect(calls).toEqual([]);
  });

  describe("claims", () => {
    const NEWER = "claim-bbbb-2222";

    test("refuses a session whose claim a newer start replaced, posting no comment", () => {
      const fake = createFakePorts({ state: { [RUN]: { startedAt: NOW, claim: NEWER } } });
      const before = structuredClone(fake.repo.comments);
      expect(() => advanceRun(fake.ports, options)).toThrow(
        /superseded.*different claim.*Nothing was written/,
      );
      expect(fake.calls).not.toContain("comments.post");
      expect(fake.repo.comments).toEqual(before);
      expect(fake.writes).toEqual([]);
    });

    test("refuses a session after a newer session already advanced the run", () => {
      const fake = createFakePorts({ state: { [RUN]: advancedCursor } });
      expect(() => advanceRun(fake.ports, options)).toThrow(/superseded.*no claim/);
      expect(fake.writes).toEqual([]);
    });

    test("refuses a run that was never started", () => {
      const fake = createFakePorts();
      const before = structuredClone(fake.repo.comments);
      expect(() => advanceRun(fake.ports, options)).toThrow(/superseded/);
      expect(fake.calls).not.toContain("comments.post");
      expect(fake.repo.comments).toEqual(before);
      expect(fake.writes).toEqual([]);
    });

    test("clears the claim and startedAt when it advances", () => {
      const fake = createFakePorts({ state: startedState([RUN]) });
      advanceRun(fake.ports, options);
      expect(fake.state()[RUN]).not.toHaveProperty("claim");
      expect(fake.state()[RUN]).not.toHaveProperty("startedAt");
    });

    test("writes nothing when a newer start lands between the advance's read and its write", () => {
      const repo = createRepo({ state: { [RUN]: { startedAt: TIMED_OUT, claim: CLAIM } } });
      const advancer = createFakePorts({ repo });
      const starter = createFakePorts({ repo });
      repo.interleave = () => start(starter.ports, [RUN], () => "claim-from-B");

      expect(() => advanceRun(advancer.ports, options)).toThrow(
        /superseded.*different claim.*Nothing was written/,
      );

      expect(advancer.writes).toEqual([]);
      expect(starter.writes).toHaveLength(1);
      expect(stateOf(repo)[RUN]).toEqual({ startedAt: NOW, claim: "claim-from-B" });
      expect(advancer.pauses).toEqual([1]);
    });

    test("does not let the first of two overlapping checks advance after the second started the run again", () => {
      const repo = createRepo({ state: { [RUN]: { startedAt: TIMED_OUT } } });
      const first = createFakePorts({ repo });
      const second = createFakePorts({ repo });
      // The first check read the run as timed out; the second restarts it before the first writes.
      repo.interleave = () => start(second.ports, [RUN], () => "claim-from-B");
      expect(start(first.ports, [RUN], () => "claim-from-A")).toMatchObject({
        runs: [],
        alreadyStarted: [RUN],
      });

      expect(() =>
        advanceRun(createFakePorts({ repo }).ports, { ...options, claim: "claim-from-A" }),
      ).toThrow(/superseded/);
      expect(
        advanceRun(createFakePorts({ repo }).ports, { ...options, claim: "claim-from-B" }),
      ).toMatchObject({ status: "advanced" });
    });
  });

  test("advances two different runs concurrently without losing either", () => {
    const repo = createRepo({
      state: startedState([RUN, "change-batch"], { "change-batch": batchCursor }),
    });
    const a = createFakePorts({ repo });
    const b = createFakePorts({ repo });
    // B read the state before A wrote; A finishes entirely before B's write is judged.
    repo.interleave = () => advanceRun(a.ports, options);

    advanceRun(b.ports, { runId: "change-batch", commitSha: "HEAD", claim: CLAIM });

    expect(stateOf(repo)).toEqual({
      [RUN]: advancedCursor,
      "change-batch": { ...batchCursor, ...advancedCursor },
    });
    expect(b.pauses).toEqual([1]);
  });

  describe("area validation", () => {
    const AUDITED = "resolved1234567";

    const filesAt = (auditedFiles: string[]) => (sha: string) =>
      sha === AUDITED ? auditedFiles : TRACKED;

    test("accepts an area that exists at the audited commit though the scan tip dropped it", () => {
      const runId = "area:capabilities/old";
      const { ports, writes } = createFakePorts({ state: startedState([runId]) });
      ports.git.trackedFiles = filesAt([...TRACKED, "capabilities/old/src/a.ts"]);
      expect(advanceRun(ports, { runId, commitSha: "HEAD", claim: CLAIM })).toMatchObject({
        status: "advanced",
      });
      expect(writes).toHaveLength(1);
    });

    test("refuses an area absent at the audited commit though the scan tip has it", () => {
      const { ports, writes } = createFakePorts({ state: startedState([RUN]) });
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

  test("commits one state holding only startedAt and a claim per run, leaving siblings alone", () => {
    const { ports, writes, state } = createFakePorts({ state: { "change-batch": batchCursor } });
    expect(start(ports, [AREA, "records"])).toEqual({
      status: "started",
      runs: [
        { id: AREA, claim: "claim-0001", evidenceBranch: "scout/claim-0001" },
        { id: "records", claim: "claim-0002", evidenceBranch: "scout/claim-0002" },
      ],
      startedAt,
    });
    expect(writes).toHaveLength(1);
    expect(state()).toEqual({
      "change-batch": batchCursor,
      [AREA]: { startedAt, claim: "claim-0001" },
      records: { startedAt, claim: "claim-0002" },
    });
  });

  test("keeps every field of an existing cursor beside the new claim", () => {
    const { ports, state } = createFakePorts({
      state: { "change-batch": { ...batchCursor, lastPrNumber: 4 } },
    });
    start(ports, ["change-batch"]);
    expect(state()).toEqual({
      "change-batch": { ...batchCursor, lastPrNumber: 4, startedAt, claim: "claim-0001" },
    });
  });

  test("starts a run again after it timed out, replacing its claim", () => {
    const { ports, state } = createFakePorts({
      state: { records: { startedAt: TIMED_OUT, claim: CLAIM } },
    });
    start(ports, ["records"]);
    expect(state()).toMatchObject({ records: { startedAt, claim: "claim-0001" } });
  });

  test("lists the run again after advance clears startedAt", () => {
    const started = createFakePorts();
    start(started.ports, [AREA]);
    expect(buildDue(createFakePorts({ repo: started.repo }).ports)).toMatchObject({
      status: "idle",
    });

    const advanced = createFakePorts({ repo: started.repo });
    advanceRun(advanced.ports, { runId: AREA, commitSha: "HEAD", claim: "claim-0001" });
    expect(advanced.state()[AREA]).toEqual({
      lastCommitSha: "resolved1234567",
      lastCommitDate: "2026-11-25T10:00:00Z",
      lastRunAt: NOW,
    });

    // Due again only on activity after the advanced commit, not on the history it audited.
    const later = createFakePorts({ repo: started.repo });
    const audited = later.ports.git.churnSince;
    later.ports.git.churnSince = (query) =>
      query.cursor?.lastCommitSha === "resolved1234567" ? [] : audited(query);
    expect(buildDue(later.ports)).toMatchObject({ status: "idle" });
    later.ports.git.churnSince = (query) =>
      query.cursor?.lastCommitSha === "resolved1234567"
        ? [{ path: "tooling/agents/scout.ts", additions: 3100, deletions: 0 }]
        : [];
    const due = buildDue(later.ports);
    expect(due.status).toBe("due");
    expect(due.status === "due" ? due.runs.map((run) => run.id) : []).toContain(AREA);
  });

  test("collapses duplicate run ids into one start", () => {
    const { ports, writes, state } = createFakePorts();
    expect(start(ports, ["records", "records"])).toMatchObject({
      runs: [{ id: "records", claim: "claim-0001", evidenceBranch: "scout/claim-0001" }],
    });
    expect(writes).toHaveLength(1);
    expect(state()).toMatchObject({ records: { startedAt, claim: "claim-0001" } });
  });

  test("does not restart a run started an hour ago and reports it", () => {
    const { ports, writes, state } = createFakePorts({
      state: { records: { startedAt: STARTED_AT, claim: CLAIM } },
    });
    expect(start(ports, ["records", "change-batch"])).toEqual({
      status: "started",
      runs: [{ id: "change-batch", claim: "claim-0002", evidenceBranch: "scout/claim-0002" }],
      alreadyStarted: ["records"],
      startedAt,
    });
    expect(writes).toHaveLength(1);
    expect(state()).toMatchObject({
      records: { startedAt: STARTED_AT, claim: CLAIM },
      "change-batch": { startedAt, claim: "claim-0002" },
    });
  });

  test("writes nothing when every requested run is already in flight", () => {
    const { ports, calls } = createFakePorts({
      state: { records: { startedAt: STARTED_AT, claim: CLAIM } },
    });
    expect(start(ports, ["records"])).toEqual({
      status: "started",
      runs: [],
      alreadyStarted: ["records"],
      startedAt,
    });
    expect(calls).not.toContain("comments.post");
  });

  test("keeps a run in flight when its start predates a stored lastRunAt", () => {
    const { ports } = createFakePorts({
      state: { records: { lastRunAt: NOW, startedAt: STARTED_AT, claim: CLAIM } },
    });
    expect(start(ports, ["records"])).toMatchObject({ runs: [], alreadyStarted: ["records"] });
  });

  test("validates every run id before reading or writing", () => {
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
    expect(buildDue(createFakePorts({ repo: fresh.repo }).ports)).toMatchObject({
      status: "idle",
    });

    const later = createFakePorts({ repo: fresh.repo });
    const hours = SCOUT_RUN_POLICY.check.startedRunTimeoutHours;
    later.ports.now = () => new Date(Date.parse(NOW) + hours * 60 * 60 * 1000);
    expect(buildDue(later.ports)).toMatchObject({ status: "due" });
  });

  describe("the in-flight limit", () => {
    const { maxRunsInFlight } = SCOUT_RUN_POLICY.check;

    const inFlightRuns = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`area:gone${index}`, { startedAt }]),
      );

    const countInFlightIn = (state: ScoutState) =>
      Object.values(state).filter((cursor) => cursor.startedAt !== undefined).length;

    test("refuses to put more runs in flight than the limit allows, before writing", () => {
      const { ports, calls, repo } = createFakePorts({ state: inFlightRuns(maxRunsInFlight) });
      const before = structuredClone(repo.comments);
      expect(() => start(ports, ["records"])).toThrow(
        /Refusing to start 1 run\(s\).*already in flight/,
      );
      expect(calls).not.toContain("comments.post");
      expect(repo.comments).toEqual(before);
    });

    test("two overlapping starts never put more runs in flight than the limit in total", () => {
      const repo = createRepo();
      const first = createFakePorts({ repo });
      const second = createFakePorts({ repo });
      const wanted = ["area:tooling/agents", "area:docs"];
      const other = ["change-batch", "records"];
      expect(wanted.length + other.length).toBeGreaterThan(maxRunsInFlight);
      // The first check read an empty state; the second lands its runs before the first writes.
      repo.interleave = () => start(second.ports, other, sequentialClaims("second"));

      expect(() => start(first.ports, wanted, sequentialClaims("first"))).toThrow(
        /Refusing to start 2 run\(s\): 2 already in flight/,
      );

      expect(countInFlightIn(stateOf(repo))).toBe(other.length);
      expect(first.writes).toEqual([]);
    });

    test("starts what still fits once the racing check's runs are counted", () => {
      const repo = createRepo({ state: inFlightRuns(maxRunsInFlight - 2) });
      const first = createFakePorts({ repo });
      const second = createFakePorts({ repo });
      repo.interleave = () => start(second.ports, ["records"], sequentialClaims("second"));

      expect(start(first.ports, ["change-batch"], sequentialClaims("first"))).toMatchObject({
        runs: [{ id: "change-batch", claim: "first-0001" }],
      });
      expect(countInFlightIn(stateOf(repo))).toBe(maxRunsInFlight);
    });
  });

  describe("racing writers", () => {
    test("writes again from fresh state when another writer committed after the read", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const first = createFakePorts({ repo });
      const second = createFakePorts({ repo });
      repo.interleave = () => start(second.ports, ["records"], sequentialClaims("second"));

      expect(start(first.ports, [AREA], sequentialClaims("first"))).toMatchObject({
        runs: [{ id: AREA, claim: "first-0001" }],
      });

      expect(stateOf(repo)).toEqual({
        "change-batch": batchCursor,
        [AREA]: { startedAt, claim: "first-0001" },
        records: { startedAt, claim: "second-0001" },
      });
      expect(first.calls.filter((call) => call === "comments.post")).toHaveLength(2);
      expect(first.pauses).toEqual([1]);
    });

    test("returns exactly the claims the written state holds when a racing start took a run", () => {
      const repo = createRepo();
      const first = createFakePorts({ repo });
      const second = createFakePorts({ repo });
      repo.interleave = () => start(second.ports, ["records"], sequentialClaims("second"));

      const result = start(first.ports, ["records", AREA], sequentialClaims("first"));

      expect(result.runs).toEqual([
        { id: AREA, claim: "first-0002", evidenceBranch: "scout/first-0002" },
      ]);
      expect(result.alreadyStarted).toEqual(["records"]);
      expect(stateOf(repo)).toMatchObject({
        records: { claim: "second-0001" },
        [AREA]: { claim: "first-0002" },
      });
    });

    test("restarting a run cannot clobber the baseline a finishing advance just wrote", () => {
      const stale = { lastCommitSha: "oldbase1234", lastRunAt: "2026-11-01T00:00:00Z" };
      const repo = createRepo({
        state: { [AREA]: { ...stale, startedAt: TIMED_OUT, claim: CLAIM } },
      });
      const restarter = createFakePorts({ repo });
      const finisher = createFakePorts({ repo });
      // The restart read the run as timed out; the original session finishes before the restart writes.
      repo.interleave = () =>
        advanceRun(finisher.ports, { runId: AREA, commitSha: "HEAD", claim: CLAIM });

      expect(start(restarter.ports, [AREA])).toMatchObject({
        runs: [{ id: AREA, claim: "claim-0001" }],
      });

      expect(stateOf(repo)[AREA]).toEqual({
        lastCommitSha: "resolved1234567",
        lastCommitDate: "2026-11-25T10:00:00Z",
        lastRunAt: NOW,
        startedAt,
        claim: "claim-0001",
      });
    });

    test("retries a bounded number of times, then fails loudly without writing", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const loser = createFakePorts({ repo });
      repo.interleaveAlways = () => competingWrite(repo);

      expect(() => start(loser.ports, [AREA])).toThrow(
        new RegExp(`changed under ${MAX_STATE_WRITE_ATTEMPTS} attempts to start`),
      );

      expect(loser.writes).toEqual([]);
      expect(loser.calls.filter((call) => call === "comments.post")).toHaveLength(
        MAX_STATE_WRITE_ATTEMPTS,
      );
      expect(loser.pauses).toEqual([1, 2, 3, 4]);
      expect(stateOf(repo)).not.toHaveProperty(AREA);
    });
  });

  describe("partial failure", () => {
    test("leaves no run claimed when the post fails, so every run is still due and startable", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const fake = createFakePorts({ repo });
      repo.failNextPost = true;

      expect(() => start(fake.ports, [AREA, "records"])).toThrow(/HTTP 500/);

      expect(stateOf(repo)).toEqual({ "change-batch": batchCursor });
      expect(
        start(createFakePorts({ repo }).ports, [AREA, "records"]).runs.map(({ id }) => id),
      ).toEqual([AREA, "records"]);
    });

    test.each([
      ["a state that was already written", { "change-batch": batchCursor }],
      ["the first state comment", undefined],
    ] as const)(
      "returns the claims when the post lands but its response is lost, over %s",
      (_name, initial) => {
        const repo = createRepo(initial ? { state: initial } : undefined);
        const fake = createFakePorts({ repo });
        repo.loseResponseOfPost = true;

        const started = start(fake.ports, [AREA]);

        expect(started.runs.map(({ id }) => id)).toEqual([AREA]);
        expect(stateOf(repo)[AREA]).toMatchObject({ claim: started.runs[0]?.claim });
        expect(fake.writes).toHaveLength(1);
      },
    );

    test("returns the claims when the post lands, its response is lost, and another writer builds on it", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const fake = createFakePorts({ repo });
      repo.loseResponseOfPost = true;
      repo.afterLostResponse = () => competingWrite(repo);

      const started = start(fake.ports, [AREA]);

      expect(started.runs.map(({ id }) => id)).toEqual([AREA]);
      expect(stateOf(repo)[AREA]).toMatchObject({ claim: started.runs[0]?.claim });
      expect(stateOf(repo).records).toBeDefined();
    });

    test("loses, and retries, when the post lands after a rival's but its response is lost", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const fake = createFakePorts({ repo });
      repo.interleave = () => competingWrite(repo);
      repo.loseResponseOfPost = true;

      const started = start(fake.ports, [AREA]);

      expect(started.runs.map(({ id }) => id)).toEqual([AREA]);
      expect(fake.pauses).toEqual([1]);
      expect(stateOf(repo)[AREA]).toMatchObject({ claim: started.runs[0]?.claim });
      expect(stateOf(repo).records).toBeDefined();
    });

    test("still fails when another writer's unrelated write is the head after a failed post", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const fake = createFakePorts({ repo });
      repo.interleave = () => competingWrite(repo);
      repo.failNextPost = true;

      let thrown: unknown;
      try {
        start(fake.ports, [AREA]);
      } catch (error) {
        thrown = error;
      }

      expect(thrown instanceof Error ? thrown.message : "").toMatch(
        /HTTP 500.*not listed.*whether the write landed is unknown.*Check the state comments/,
      );
      expect(thrown instanceof Error ? thrown.cause : undefined).toEqual(serverError());
      expect(fake.pauses).toEqual([1]);
      expect(stateOf(repo)[AREA]).toBeUndefined();
    });

    test("names the posted comment when the re-list after the read-back fails", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const fake = createFakePorts({ repo });
      const list = fake.ports.stateComments.listIssueComments;
      let listings = 0;
      let armed = false;
      fake.ports.stateComments.listIssueComments = (number) => {
        if (armed) {
          listings += 1;
          if (listings === 2) {
            throw new Error("gh: Bad Gateway (HTTP 502)");
          }
        }
        return list(number);
      };
      repo.interleave = () => {
        armed = true;
      };
      repo.hideNextPostFor = 1;

      expect(() => start(fake.ports, [AREA])).toThrow(
        new RegExp(
          `comment ${commentCount + 1} was posted.*HTTP 502.*whether the write landed is unknown`,
        ),
      );
    });

    test("reports an unknown outcome with both errors when the post fails and so does reading the comments back", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const fake = createFakePorts({ repo });
      const list = fake.ports.stateComments.listIssueComments;
      let readBackFails = false;
      fake.ports.stateComments.listIssueComments = (number) => {
        if (readBackFails) {
          throw new Error("gh: Bad Gateway (HTTP 502)");
        }
        return list(number);
      };
      repo.interleave = () => {
        readBackFails = true;
      };
      repo.failNextPost = true;

      let thrown: unknown;
      try {
        start(fake.ports, [AREA]);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(AggregateError);
      expect(thrown instanceof Error ? thrown.message : "").toMatch(
        /HTTP 500.*HTTP 502.*whether the write landed is unknown/,
      );
      expect(thrown instanceof AggregateError ? thrown.errors.length : 0).toBe(2);
    });
  });

  describe("a write that loses", () => {
    test("edits its own comment to say it was superseded, so no reader takes it", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const first = createFakePorts({ repo });
      const second = createFakePorts({ repo });
      repo.interleave = () => start(second.ports, ["records"], sequentialClaims("second"));

      start(first.ports, [AREA], sequentialClaims("first"));

      expect(first.calls.filter((call) => call === "comments.update")).toHaveLength(1);
      const superseded = repo.comments.filter((comment) => /Superseded/.test(comment.body));
      expect(superseded).toHaveLength(1);
      expect(superseded[0]?.body).not.toContain(MARKER);
      expect(isAgentAuthored(superseded[0]?.body)).toBe(true);
      expect(first.writes).toHaveLength(1);
    });

    test("still retries when marking its comment superseded fails, leaving the loser to readers' rule", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const first = createFakePorts({ repo });
      const second = createFakePorts({ repo });
      repo.interleave = () => {
        start(second.ports, ["records"], sequentialClaims("second"));
        repo.failNextUpdate = true;
      };

      start(first.ports, [AREA], sequentialClaims("first"));

      expect(first.warnings).toEqual([
        expect.stringMatching(/could not mark state comment.*HTTP 500/),
      ]);
      expect(stateOf(repo)).toMatchObject({
        [AREA]: { claim: "first-0001" },
        records: { claim: "second-0001" },
      });
    });

    test("is outvoted by the earliest write built on the same head, however late it was posted", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const fake = createFakePorts({ repo });
      repo.interleave = () => competingWrite(repo);

      start(fake.ports, [AREA]);

      const parentOf = (comment: FakeComment) =>
        Number(/"parent":(\d+)/.exec(comment.body)?.[1] ?? Number.NaN);

      // The seed, the rival built on it, the loser built on the seed too, then the retry on the rival.
      const [seed, rival, loser, retry] = repo.comments;
      expect(repo.comments).toHaveLength(4);
      expect(parentOf(rival!)).toBe(seed!.id);
      expect(loser!.body).toMatch(/Superseded/);
      expect(parentOf(retry!)).toBe(rival!.id);
    });

    test("does not count as won when the parent it used is itself an off-chain loser", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const [seed] = repo.comments;
      const earlier = landState(repo, { "change-batch": batchCursor }, { parent: seed!.id });
      const off = landState(repo, { "change-batch": batchCursor }, { parent: seed!.id });
      const fake = createFakePorts({ repo });
      // The first listing lags: it lacks the earlier sibling, so the writer reads the off-chain one as head.
      const list = fake.ports.stateComments.listIssueComments;
      let listings = 0;
      fake.ports.stateComments.listIssueComments = (number) => {
        listings += 1;
        return list(number).filter((comment) => listings > 1 || comment.id !== earlier);
      };
      expect(off).toBeGreaterThan(earlier);

      start(fake.ports, [AREA]);

      expect(fake.calls.filter((call) => call === "comments.update")).toHaveLength(1);
      expect(fake.pauses).toEqual([1]);
      const head = readStateHead(repo.comments);
      expect(head?.parent).toBe(earlier);
      expect(stateOf(repo)).toHaveProperty(AREA);
    });

    test("fails at once, naming the comment, when its own comment does not read back as a link", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const fake = createFakePorts({ repo });
      repo.nextPostAuthorAssociation = "CONTRIBUTOR";

      expect(() => start(fake.ports, [AREA])).toThrow(
        new RegExp(`State comment ${commentCount + 1} .*CONTRIBUTOR`),
      );
      expect(fake.calls.filter((call) => call === "comments.post")).toHaveLength(1);
      expect(fake.pauses).toEqual([]);
    });

    test("re-lists once after a pause when the read-back lags behind a post that answered", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const fake = createFakePorts({ repo });
      repo.hideNextPostFor = 1;

      start(fake.ports, [AREA]);

      expect(fake.pauses).toEqual([1]);
      expect(stateOf(repo)).toHaveProperty(AREA);
    });

    test("fails as unknown, naming the comment, when it is still not listed after the re-list", () => {
      const repo = createRepo({ state: { "change-batch": batchCursor } });
      const fake = createFakePorts({ repo });
      repo.hideNextPostFor = 2;

      expect(() => start(fake.ports, [AREA])).toThrow(
        new RegExp(`State comment ${commentCount + 1} was posted .* unknown`),
      );
      expect(fake.pauses).toEqual([1]);
    });
  });
});

describe("starting the next run", () => {
  const AREA = "area:tooling/agents";
  const UI_AREA = "area:foundation/ui";

  const openIssue = (number: number): IssueListItem => ({
    number,
    title: `Open ${number}`,
    state: "OPEN",
    body: "",
    labels: [],
    comments: [],
  });

  test("claims the most overdue due run for the calling session", () => {
    const { ports, state } = createFakePorts();
    expect(startNextRun(ports, { newClaim: sequentialClaims() })).toEqual({
      status: "started",
      run: { id: AREA, kind: "area", target: "tooling/agents", metric: 3100, threshold: 3000 },
      claim: "claim-0001",
      evidenceBranch: "scout/claim-0001",
    });
    expect(state()).toEqual({ [AREA]: { startedAt: NOW, claim: "claim-0001" } });
  });

  test("formats a git-safe scout evidence branch from any claim id", () => {
    expect(evidenceBranchFor("f47ac10b-58cc-4372-a567-0e02b2c3d479")).toBe(
      "scout/f47ac10b-58cc-4372-a567-0e02b2c3d479",
    );
    expect(evidenceBranchFor("..claim/with spaces..")).toBe("scout/claim-with-spaces");
    expect(evidenceBranchFor("...")).toBe("scout/run");
  });

  test("starts nothing while the open agent:ready backlog reaches its hold", () => {
    const { holdAtOpen } = SCOUT_RUN_POLICY.check;
    const { ports, calls } = createFakePorts();
    ports.issues.listIssues = ({ state, label }) =>
      state === "open" && label === "agent:ready"
        ? Array.from({ length: holdAtOpen.ready }, (_, index) => openIssue(index + 1))
        : [];
    expect(startNextRun(ports)).toEqual({
      status: "held",
      reason: scoutHoldReason({ ready: holdAtOpen.ready, proposed: 0 }),
    });
    expect(calls).not.toContain("git.fetchScanRef");
    expect(calls).not.toContain("comments.post");
  });

  test("is idle without writing when no run is due", () => {
    const { ports, calls } = createFakePorts();
    ports.git.churnSince = () => [];
    expect(startNextRun(ports)).toEqual({ status: "idle", scanTipSha: "tip1234567" });
    expect(calls).not.toContain("comments.post");
  });

  test("is idle when a rival session fills the in-flight limit before the claim", () => {
    const { maxRunsInFlight } = SCOUT_RUN_POLICY.check;
    expect(maxRunsInFlight).toBe(3);
    const { ports, repo, state } = createFakePorts({
      state: startedState(["records", "change-batch"]),
    });
    repo.interleave = () => {
      start(createFakePorts({ repo }).ports, [UI_AREA], sequentialClaims("rival"));
    };
    expect(startNextRun(ports)).toEqual({ status: "idle", scanTipSha: "tip1234567" });
    expect(state()).toMatchObject({ [UI_AREA]: { claim: "rival-0001" } });
    expect(state()[AREA]).toBeUndefined();
  });

  test("claims the next due run when another session claimed the first one meanwhile", () => {
    const { ports, repo, state } = createFakePorts();
    ports.git.churnSince = () => [
      { path: "foundation/ui/src/button.tsx", additions: 4000, deletions: 0 },
      { path: "tooling/agents/scout.ts", additions: 3100, deletions: 0 },
    ];
    repo.interleave = () => {
      start(createFakePorts({ repo }).ports, [UI_AREA], sequentialClaims("rival"));
    };
    expect(startNextRun(ports, { newClaim: sequentialClaims() })).toMatchObject({
      status: "started",
      run: { id: AREA },
    });
    expect(state()).toMatchObject({
      [UI_AREA]: { claim: "rival-0001" },
      [AREA]: { startedAt: NOW },
    });
  });
});

describe("migrating from the legacy body marker", () => {
  const legacyBody = stateBody({
    "change-batch": batchCursor,
    "area:tooling/agents": { startedAt: STARTED_AT, claim: CLAIM },
    "verification-flakes": { lastPrNumber: 223, lastRunAt: "2026-11-20T00:00:00Z" },
  });

  test("due reads the legacy body while no state comment exists, seeding records", () => {
    const { ports, calls } = createFakePorts({ body: legacyBody });
    ports.git.churnSince = () => [
      { path: "tooling/agents/scout.ts", additions: 9000, deletions: 0 },
    ];
    // The legacy in-flight claim keeps the area out of the list; nothing else is due.
    expect(buildDue(ports)).toEqual({ status: "idle", scanTipSha: "tip1234567" });
    expect(calls).toContain("issues.viewIssue");
    expect(buildContext(ports, "records")).toMatchObject({ cursor: { lastPrNumber: 223 } });
  });

  test("due stops reading the legacy body once a state comment exists", () => {
    const { ports } = createFakePorts({
      body: legacyBody,
      state: { "change-batch": { lastRunAt: NOW, lastCommitSha: "newbase1234" } },
    });
    ports.git.churnSince = () => [
      { path: "tooling/agents/scout.ts", additions: 9000, deletions: 0 },
    ];
    // Only the legacy body marks the area in flight, so it is due again if the body is ignored.
    expect(buildDue(ports)).toMatchObject({
      status: "due",
      runs: [{ id: "area:tooling/agents" }],
    });
    expect(buildContext(ports, "change-batch")).toMatchObject({
      cursor: { lastCommitSha: "newbase1234" },
    });
  });

  test("start seeds the first state comment from the legacy cursors", () => {
    const fake = createFakePorts({ body: legacyBody });
    expect(start(fake.ports, ["change-batch"])).toMatchObject({
      runs: [{ id: "change-batch", claim: "claim-0001" }],
    });
    expect(fake.repo.comments).toHaveLength(1);
    expect(fake.repo.comments[0]?.body).toContain('"seq":1,"parent":null');
    expect(fake.state()).toEqual({
      "change-batch": { ...batchCursor, startedAt: NOW, claim: "claim-0001" },
      "area:tooling/agents": { startedAt: STARTED_AT, claim: CLAIM },
      records: { lastPrNumber: 223, lastRunAt: "2026-11-20T00:00:00Z" },
    });
    expect(fake.repo.body).toBe(legacyBody);
  });

  test("start counts runs the legacy marker holds in flight against the limit", () => {
    const { maxRunsInFlight } = SCOUT_RUN_POLICY.check;
    const inFlight = Object.fromEntries(
      Array.from({ length: maxRunsInFlight }, (_, index) => [
        `area:gone${index}`,
        { startedAt: STARTED_AT },
      ]),
    );
    const { ports, repo } = createFakePorts({ body: stateBody(inFlight) });
    expect(() => start(ports, ["records"])).toThrow(/already in flight/);
    expect(repo.comments).toEqual([]);
  });

  test("later writes read the state comments, never the legacy body again", () => {
    const fake = createFakePorts({ body: legacyBody });
    start(fake.ports, ["change-batch"]);
    const next = createFakePorts({ repo: fake.repo });
    fake.repo.body = CORRUPT_STATE_BODY;
    advanceRun(next.ports, { runId: "change-batch", commitSha: "HEAD", claim: "claim-0001" });
    expect(fake.repo.comments).toHaveLength(2);
    expect(next.warnings).toEqual([]);
  });

  test("a first write that loses the seeding reads the winner's state, not the body", () => {
    const repo = createRepo({ body: legacyBody });
    const first = createFakePorts({ repo });
    const second = createFakePorts({ repo });
    repo.interleave = () => start(second.ports, ["records"], sequentialClaims("second"));

    start(first.ports, ["change-batch"], sequentialClaims("first"));

    expect(first.calls.filter((call) => call === "comments.post")).toHaveLength(2);
    expect(stateOf(repo)).toMatchObject({
      records: { lastPrNumber: 223, startedAt: NOW, claim: "second-0001" },
      "change-batch": { startedAt: NOW, claim: "first-0001" },
    });
  });

  test("refuses to start or advance while the legacy marker is corrupt and no state comment exists", () => {
    const fake = createFakePorts({ body: CORRUPT_STATE_BODY });
    expect(() => start(fake.ports, ["records"])).toThrow(/Refusing to start.*corrupt/);
    expect(() =>
      advanceRun(fake.ports, { runId: "records", commitSha: "HEAD", claim: CLAIM }),
    ).toThrow(/Refusing to advance.*corrupt/);
    expect(fake.repo.comments).toEqual([]);
  });

  test("ignores a corrupt legacy marker once a state comment exists", () => {
    const fake = createFakePorts({ body: CORRUPT_STATE_BODY, state: { records: batchCursor } });
    expect(start(fake.ports, ["records"])).toMatchObject({ runs: [{ id: "records" }] });
    expect(fake.warnings).toEqual([]);
  });
});

describe("reading the state comments", () => {
  const AREA = "area:tooling/agents";
  const inFlight = { [AREA]: { startedAt: STARTED_AT, claim: CLAIM } };

  test("reads one snapshot: the head it listed, even if another write lands meanwhile", () => {
    const { ports, repo } = createFakePorts({ state: inFlight });
    const list = ports.stateComments.listIssueComments;
    ports.stateComments.listIssueComments = (number) => {
      const comments = list(number);
      // Another writer finishes the run right after the comments were listed.
      landState(repo, { [AREA]: batchCursor });
      return comments;
    };

    // At the head that was read the area is still in flight, so due does not list it.
    const due = buildDue(ports);
    expect(due.status === "due" ? due.runs.map(({ id }) => id) : []).not.toContain(AREA);
  });

  test("ignores a trusted, signed comment that only quotes the state prefix in prose", () => {
    const fake = createFakePorts({ state: inFlight });
    postComment(
      fake.repo,
      "Why did merit-scout-state-v2: stop advancing?\n\n_Generated by [Claude Code](https://claude.ai/code)_",
    );
    expect(() => buildDue(fake.ports)).not.toThrow();
    expect(stateOf(fake.repo)).toEqual(inFlight);
  });

  test("keeps `-->` in a state value from closing the marker, and reads the value back", () => {
    const body = formatStateComment({
      seq: 1,
      parent: null,
      state: { note: "a --> b <!-- c" },
      summary: "x",
    });
    expect(body.split("-->")).toHaveLength(2);
    const repo: FakeRepo = { body: stateBody({}), comments: [] };
    postComment(repo, body);
    expect(readStateHead(repo.comments)?.state).toEqual({ note: "a --> b <!-- c" });
  });

  test("reads only the chain: a comment from an untrusted author or without the footer, and a loser are ignored", () => {
    const repo = createRepo({ state: inFlight });
    const [seed] = repo.comments;
    landState(repo, { [AREA]: batchCursor }, { authorAssociation: "NONE" });
    postComment(
      repo,
      formatStateComment({ seq: 9, parent: seed!.id, state: {}, summary: "x" }).replace(
        /\n\n_Generated.*$/s,
        "",
      ),
    );
    postComment(repo, "<!-- merit-scout-state-v2: {broken} -->", "NONE");
    // A loser: built on the seed, but posted after the winner below.
    const winner = landState(repo, { ...inFlight, records: batchCursor }, { parent: seed!.id });
    landState(repo, { [AREA]: batchCursor }, { parent: seed!.id });
    expect(readStateHead(repo.comments)?.id).toBe(winner);
    expect(stateOf(repo)).toEqual({ ...inFlight, records: batchCursor });

    const { ports } = createFakePorts({ repo });
    expect(buildContext(ports, "records")).toMatchObject({ cursor: batchCursor });
  });

  test("fails loudly on a corrupt winning comment instead of reading it as empty", () => {
    const fake = createFakePorts({ state: {} });
    landState(fake.repo, {} as ScoutState);
    postComment(
      fake.repo,
      `<!-- merit-scout-state-v2: ${JSON.stringify({ seq: 3, parent: fake.repo.comments[1]?.id, state: { docs: 1 } })} -->\n\n_Generated by [Claude Code](https://claude.ai/code)_`,
    );
    expect(() => buildDue(fake.ports)).toThrow(/State comment \d+ on issue #219 is corrupt.*docs/);
    expect(() => start(fake.ports, ["records"])).toThrow(/corrupt/);
    expect(fake.writes).toEqual([]);
  });

  test("fails every command on a trusted, signed comment with the prefix whose envelope does not parse", () => {
    const footer = "\n\n_Generated by [Claude Code](https://claude.ai/code)_";
    for (const envelope of [
      "{broken}",
      JSON.stringify({ seq: "1", parent: null, state: {} }),
      JSON.stringify({ seq: 1.5, parent: null, state: {} }),
      JSON.stringify({ seq: 1, parent: "x", state: {} }),
    ]) {
      const fake = createFakePorts({ state: inFlight });
      const bad = postComment(fake.repo, `<!-- merit-scout-state-v2: ${envelope} -->${footer}`);
      const corrupt = new RegExp(`State comment ${bad} carries`);
      expect(() => buildDue(fake.ports)).toThrow(corrupt);
      expect(() => start(fake.ports, ["records"])).toThrow(corrupt);
      expect(fake.writes).toEqual([]);
    }
  });

  test("takes the lowest-id child as the head even when the listing is out of id order", () => {
    const repo = createRepo({ state: inFlight });
    const [seed] = repo.comments;
    const early = landState(repo, { [AREA]: batchCursor }, { parent: seed!.id });
    const late = landState(repo, { ...inFlight, records: batchCursor }, { parent: seed!.id });
    repo.comments.reverse();
    expect(repo.comments.map(({ id }) => id)).toEqual([late, early, seed!.id]);

    expect(readStateHead(repo.comments)?.id).toBe(early);
    expect(stateOf(repo)).toEqual({ [AREA]: batchCursor });
    const { ports } = createFakePorts({ repo });
    expect(buildContext(ports, AREA)).toMatchObject({ cursor: batchCursor });
  });

  test("reads the state without writing", () => {
    const { ports, calls } = createFakePorts({ state: inFlight });
    buildDue(ports);
    expect(calls).not.toContain("comments.post");
    expect(calls).not.toContain("comments.update");
  });
});
