import { describe, expect, test } from "vite-plus/test";

import { TRUSTED_AUTHOR_ASSOCIATIONS } from "../../verification/agent-policy.ts";
import {
  assertLegacyReadableFor,
  formatCursorComment,
  nextRunCursor,
  parseScoutState,
  type StateComment,
  scoutStateForReading,
  snapshotScoutState,
  startedRunCursor,
} from "./state.ts";

const batchCursor = { lastCommitSha: "abcdef12", lastRunAt: "2026-11-22T00:00:00Z" };
const areaCursor = { lastCommitSha: "c7e4efa123", lastRunAt: "2026-11-23T00:00:00Z" };

const bodyWith = (state: unknown) =>
  `State store.\n\n<!-- merit-scout-state: ${JSON.stringify(state)} -->`;

describe("scout state marker", () => {
  test("reads a body without a marker as absent", () => {
    expect(parseScoutState("State store.")).toEqual({ kind: "absent" });
  });

  test("reads run cursors keyed by run id from the marker", () => {
    const state = {
      "change-batch": batchCursor,
      "area:tooling/agents": {
        lastCommitSha: "c7e4efa123",
        lastCommitDate: "2026-11-22T22:26:16Z",
        lastRunAt: "2026-11-22T23:00:00Z",
      },
      "mechanism:drafts-and-recovery": areaCursor,
      records: { lastPrNumber: 240, lastRunAt: "2026-11-22T00:00:00Z" },
    };
    expect(parseScoutState(bodyWith({}))).toEqual({ kind: "parsed", state: {} });
    expect(parseScoutState(bodyWith(state))).toEqual({ kind: "parsed", state });
  });

  test("drops one invalid cursor without wiping its siblings", () => {
    const partiallyCorrupt = bodyWith({
      "change-batch": batchCursor,
      "area:docs": { lastPrNumber: -5, lastRunAt: "2026-11-22T00:00:00Z" },
    });
    expect(parseScoutState(partiallyCorrupt)).toEqual({
      kind: "parsed",
      state: { "change-batch": batchCursor },
    });
  });

  test("ignores the old lens keys", () => {
    expect(parseScoutState(bodyWith({ docs: batchCursor, "change-batch": areaCursor }))).toEqual({
      kind: "parsed",
      state: { "change-batch": areaCursor },
    });
  });

  test("seeds a missing records cursor from the old verification-flakes cursor", () => {
    const legacy = {
      lastPrNumber: 223,
      lastRunAt: "2026-11-20T00:00:00Z",
      lastRotationTarget: "x",
    };
    expect(parseScoutState(bodyWith({ "verification-flakes": legacy }))).toEqual({
      kind: "parsed",
      state: { records: { lastPrNumber: 223, lastRunAt: "2026-11-20T00:00:00Z" } },
    });
    const own = { lastPrNumber: 240, lastRunAt: "2026-11-25T00:00:00Z" };
    expect(parseScoutState(bodyWith({ "verification-flakes": legacy, records: own }))).toEqual({
      kind: "parsed",
      state: { records: own },
    });
    expect(
      parseScoutState(bodyWith({ "verification-flakes": { lastRunAt: "2026-11-20T00:00:00Z" } })),
    ).toEqual({ kind: "parsed", state: {} });
  });

  test("reads a corrupt marker as empty for due selection but warns which issue to repair", () => {
    const warnings: string[] = [];
    const read = parseScoutState("<!-- merit-scout-state: {docs: 1} -->");
    expect(read.kind).toBe("corrupt");
    expect(read.kind === "corrupt" ? read.error : "").toMatch(/^invalid JSON/);
    const snapshot = snapshotScoutState("<!-- merit-scout-state: {docs: 1} -->", []);
    expect(scoutStateForReading(snapshot, 219, (message) => warnings.push(message))).toEqual({});
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/#219.*corrupt[\s\S]*gh issue edit 219/);
  });

  test("reads parsed and absent markers without warning", () => {
    const warnings: string[] = [];

    const warn = (message: string) => warnings.push(message);

    expect(
      scoutStateForReading(
        snapshotScoutState(bodyWith({ "change-batch": batchCursor }), []),
        219,
        warn,
      ),
    ).toEqual({ "change-batch": batchCursor });
    expect(scoutStateForReading(snapshotScoutState("State store.", []), 219, warn)).toEqual({});
    expect(warnings).toEqual([]);
  });
});

const comment = (
  id: number,
  runId: string,
  cursor: Record<string, unknown>,
  overrides: Partial<StateComment> = {},
): StateComment => ({
  id,
  body: formatCursorComment(runId, cursor),
  authorAssociation: "MEMBER",
  createdAt: `2026-11-2${id}T00:00:00Z`,
  ...overrides,
});

describe("snapshotScoutState", () => {
  test("reads each run from its cursor comment, with a human-readable line beside the marker", () => {
    const body = formatCursorComment("change-batch", batchCursor);
    expect(body).toMatch(/^Scout cursor for `change-batch`: audited through abcdef12/);
    expect(body).toContain(`<!-- merit-scout-cursor: {"run":"change-batch",`);
    const snapshot = snapshotScoutState("State store.", [
      comment(1, "change-batch", batchCursor),
      comment(2, "area:docs", areaCursor),
    ]);
    expect(snapshot.state).toEqual({ "change-batch": batchCursor, "area:docs": areaCursor });
    expect(snapshot.commented).toEqual(new Set(["change-batch", "area:docs"]));
    expect(snapshot.commentIds.get("area:docs")).toBe(2);
  });

  test("uses the latest-created of several comments for a run and reports the duplicate", () => {
    const snapshot = snapshotScoutState("", [
      comment(3, "change-batch", areaCursor),
      comment(1, "change-batch", batchCursor),
    ]);
    expect(snapshot.state).toEqual({ "change-batch": areaCursor });
    expect(snapshot.commentIds.get("change-batch")).toBe(3);
    expect(snapshot.olderCommentIds.get("change-batch")).toEqual([1]);
    expect(snapshot.duplicateRuns).toEqual(["change-batch"]);
  });

  test("orders by creation time rather than id, and by id when creation times tie", () => {
    const createdAt = "2026-11-25T00:00:00Z";
    expect(
      snapshotScoutState("", [
        comment(9, "records", batchCursor, { createdAt: "2026-11-01T00:00:00Z" }),
        comment(2, "records", areaCursor, { createdAt }),
      ]).state,
    ).toEqual({ records: areaCursor });
    expect(
      snapshotScoutState("", [
        comment(2, "records", batchCursor, { createdAt }),
        comment(5, "records", areaCursor, { createdAt }),
      ]).state,
    ).toEqual({ records: areaCursor });
  });

  test("ignores comments from untrusted authors, without markers, or with broken markers", () => {
    const snapshot = snapshotScoutState("", [
      comment(1, "change-batch", batchCursor, { authorAssociation: "NONE" }),
      comment(2, "area:docs", areaCursor, { authorAssociation: "CONTRIBUTOR" }),
      { id: 3, body: "just a note", authorAssociation: "OWNER", createdAt: "2026-11-23T00:00:00Z" },
      {
        id: 4,
        body: "<!-- merit-scout-cursor: {broken -->",
        authorAssociation: "OWNER",
        createdAt: "2026-11-24T00:00:00Z",
      },
    ]);
    expect(snapshot.state).toEqual({});
    expect(snapshot.commentIds.size).toBe(0);
  });

  test("trusts the same author associations as agent approvals", () => {
    expect(TRUSTED_AUTHOR_ASSOCIATIONS.size).toBe(3);
    for (const authorAssociation of ["OWNER", "MEMBER", "COLLABORATOR", "NONE", "CONTRIBUTOR"]) {
      const trusted = TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation);
      expect(
        snapshotScoutState("", [comment(1, "records", areaCursor, { authorAssociation })]).state,
      ).toEqual(trusted ? { records: areaCursor } : {});
    }
  });

  test("reads the legacy body marker for runs without a comment and lets a comment win", () => {
    const body = bodyWith({
      "change-batch": batchCursor,
      "area:docs": areaCursor,
      "verification-flakes": { lastPrNumber: 223, lastRunAt: "2026-11-20T00:00:00Z" },
    });
    const newer = { ...batchCursor, lastRunAt: "2026-11-27T00:00:00Z" };
    const snapshot = snapshotScoutState(body, [comment(1, "change-batch", newer)]);
    expect(snapshot.state).toEqual({
      "change-batch": newer,
      "area:docs": areaCursor,
      records: { lastPrNumber: 223, lastRunAt: "2026-11-20T00:00:00Z" },
    });
    expect([...snapshot.commented]).toEqual(["change-batch"]);
  });

  test("treats a comment with an unreadable cursor as no cursor, keeping its id for the next write", () => {
    const snapshot = snapshotScoutState(bodyWith({ records: areaCursor }), [
      comment(1, "records", { lastPrNumber: -3 }),
    ]);
    expect(snapshot.state).toEqual({ records: areaCursor });
    expect(snapshot.commented.size).toBe(0);
    expect(snapshot.commentIds.get("records")).toBe(1);
  });

  test("warns about a duplicate run and about a corrupt legacy marker, and still reads", () => {
    const warnings: string[] = [];
    const snapshot = snapshotScoutState("<!-- merit-scout-state: {nope} -->", [
      comment(1, "records", batchCursor),
      comment(2, "records", areaCursor),
    ]);
    expect(scoutStateForReading(snapshot, 219, (message) => warnings.push(message))).toEqual({
      records: areaCursor,
    });
    expect(warnings).toHaveLength(2);
    expect(warnings.join("\n")).toMatch(/corrupt/);
    expect(warnings.join("\n")).toMatch(/run "records" has more than one cursor comment/);
  });

  test("refuses writes for a run without a comment only while the legacy marker is corrupt", () => {
    const snapshot = snapshotScoutState("<!-- merit-scout-state: {nope} -->", [
      comment(1, "records", batchCursor),
    ]);

    const check = (runIds: string[]) =>
      assertLegacyReadableFor({ snapshot, issueNumber: 219, runIds, verb: "start" });

    expect(() => check(["records"])).not.toThrow();
    expect(() => check(["records", "change-batch"])).toThrow(/Refusing to start.*corrupt/);
  });
});

describe("next run cursor", () => {
  const run = {
    commitSha: "c7e4efa123",
    commitDate: "2026-11-23T00:00:00Z",
    runAt: new Date("2026-11-23T01:00:00Z"),
  };
  const previous = {
    lastCommitSha: "abcdef12",
    lastPrNumber: 210,
    lastRunAt: "2026-11-22T00:00:00Z",
  };

  test("carries the previous pull request forward", () => {
    expect(nextRunCursor({ ...run, previous, prNumber: undefined })).toEqual({
      lastCommitSha: "c7e4efa123",
      lastCommitDate: "2026-11-23T00:00:00Z",
      lastPrNumber: 210,
      lastRunAt: "2026-11-23T01:00:00.000Z",
    });
  });

  test("replaces the pull request the run passes", () => {
    expect(nextRunCursor({ ...run, previous, prNumber: 230 })).toMatchObject({
      lastPrNumber: 230,
    });
  });

  test("omits a pull request no run has recorded", () => {
    expect(nextRunCursor({ ...run, previous: undefined, prNumber: undefined })).toEqual({
      lastCommitSha: "c7e4efa123",
      lastCommitDate: "2026-11-23T00:00:00Z",
      lastRunAt: "2026-11-23T01:00:00.000Z",
    });
  });
});

describe("cursor schema and starting a run", () => {
  const startedAt = new Date("2026-11-28T12:00:00.000Z");

  test("rejects a cursor with neither lastRunAt nor startedAt and accepts either alone", () => {
    expect(parseScoutState(bodyWith({ records: { lastPrNumber: 4 } }))).toEqual({
      kind: "parsed",
      state: {},
    });
    expect(
      parseScoutState(bodyWith({ records: { startedAt: "2026-11-28T12:00:00.000Z" } })),
    ).toEqual({
      kind: "parsed",
      state: { records: { startedAt: "2026-11-28T12:00:00.000Z" } },
    });
  });

  test("a started cursor keeps every earlier field and replaces the claim", () => {
    expect(
      startedRunCursor({
        previous: {
          ...batchCursor,
          lastPrNumber: 4,
          startedAt: "2026-11-20T00:00:00Z",
          claim: "claim-0000",
        },
        startedAt,
        claim: "claim-0001",
      }),
    ).toEqual({
      ...batchCursor,
      lastPrNumber: 4,
      startedAt: startedAt.toISOString(),
      claim: "claim-0001",
    });
    expect(startedRunCursor({ previous: undefined, startedAt, claim: "claim-0001" })).toEqual({
      startedAt: startedAt.toISOString(),
      claim: "claim-0001",
    });
  });

  test("advancing clears startedAt and the claim", () => {
    const cursor = nextRunCursor({
      previous: { ...batchCursor, startedAt: "2026-11-28T12:00:00Z", claim: "claim-0001" },
      commitSha: "c7e4efa123",
      commitDate: "2026-11-28T00:00:00Z",
      prNumber: undefined,
      runAt: startedAt,
    });
    expect(cursor).not.toHaveProperty("startedAt");
    expect(cursor).not.toHaveProperty("claim");
  });
});
