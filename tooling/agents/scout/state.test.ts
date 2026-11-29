import { describe, expect, test } from "vite-plus/test";

import { isValidRunCursor, readRunsRecordsLastPrNumber } from "./state-marker.ts";
import {
  nextRunCursor,
  parseScoutState,
  parseScoutStateRuns,
  runCursorSchema,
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

  test("seeds a records cursor that survives a write from a legacy cursor that was only started", () => {
    const legacy = { lastPrNumber: 223, startedAt: "2026-11-20T00:00:00Z" };
    const read = parseScoutState(bodyWith({ "verification-flakes": legacy }));
    const seeded = { records: { lastPrNumber: 223, lastRunAt: "1970-01-01T00:00:00.000Z" } };
    expect(read).toEqual({ kind: "parsed", state: seeded });
    expect(parseScoutStateRuns(read.kind === "parsed" ? read.state : {})).toEqual(seeded);
  });

  test("reads a corrupt marker as corrupt, naming the JSON error", () => {
    const read = parseScoutState("<!-- merit-scout-state: {docs: 1} -->");
    expect(read.kind).toBe("corrupt");
    expect(read.kind === "corrupt" ? read.error : "").toMatch(/^invalid JSON/);
  });
});

describe("scout state comment runs", () => {
  test("reads the runs of a state comment as they are", () => {
    const runs = {
      "change-batch": batchCursor,
      "area:tooling/agents": { startedAt: "2026-11-28T11:00:00Z", claim: "claim-aaaa-1111" },
      records: { lastPrNumber: 240, lastRunAt: "2026-11-22T00:00:00Z" },
    };
    expect(parseScoutStateRuns(runs)).toEqual(runs);
  });

  test.each([
    ["a list", []],
    ["a string", "runs"],
    ["a key that is no run id", { docs: batchCursor }],
    ["an invalid cursor", { records: { lastPrNumber: -5, lastRunAt: "2026-11-22" } }],
  ])("refuses runs that are %s instead of reading around them", (_name, runs) => {
    expect(() => parseScoutStateRuns(runs)).toThrow();
  });
});

describe("prune's import-free cursor check", () => {
  const dates = { lastRunAt: "2026-11-22T00:00:00Z", startedAt: "2026-11-28T11:00:00Z" };

  const cases: unknown[] = [
    { lastRunAt: dates.lastRunAt },
    { startedAt: dates.startedAt },
    { lastPrNumber: 240, lastRunAt: dates.lastRunAt },
    {},
    { lastPrNumber: 240 },
    { lastPrNumber: 0, lastRunAt: dates.lastRunAt },
    { lastPrNumber: -5, lastRunAt: dates.lastRunAt },
    { lastPrNumber: 2.5, lastRunAt: dates.lastRunAt },
    { lastPrNumber: "240", lastRunAt: dates.lastRunAt },
    { lastRunAt: "short" },
    { lastRunAt: 20261122 },
    { lastRunAt: dates.lastRunAt, lastCommitSha: "abc" },
    { lastRunAt: dates.lastRunAt, lastCommitSha: "abcdef1", lastCommitDate: "2026-11-22" },
    { lastRunAt: dates.lastRunAt, lastCommitDate: "short" },
    { startedAt: dates.startedAt, claim: "short" },
    { startedAt: dates.startedAt, claim: "claim-aaaa-1111" },
    { lastRunAt: dates.lastRunAt, extra: true },
    null,
    [],
    "records",
  ];

  test.each(cases.map((entry) => [JSON.stringify(entry), entry]))(
    "judges %s as the scout's cursor schema does",
    (_name, entry) => {
      expect(isValidRunCursor(entry)).toBe(runCursorSchema.safeParse(entry).success);
    },
  );
});

describe("prune's import-free state check", () => {
  const records = { lastPrNumber: 240, lastRunAt: "2026-11-22T00:00:00Z" };

  const states: Record<string, unknown>[] = [
    { records },
    { records, "change-batch": batchCursor, "mechanism:audit-trail": areaCursor },
    { records, "area:docs": 7 },
    { records, "area:docs": { lastCommitSha: "abcdef12" } },
    { records, docs: batchCursor },
    { records, "area:": batchCursor },
    { records, "verification-flakes": batchCursor },
  ];

  test.each(states.map((state) => [JSON.stringify(state), state]))(
    "refuses %s exactly when the scout does",
    (_name, state) => {
      const scoutReads = (() => {
        try {
          parseScoutStateRuns(state);
          return true;
        } catch {
          return false;
        }
      })();
      expect(readRunsRecordsLastPrNumber(state) !== null).toBe(scoutReads);
    },
  );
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
