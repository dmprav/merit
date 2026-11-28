import { z } from "zod";

import { hasRunIdForm } from "./runs.ts";
import {
  LEGACY_RECORDS_KEY,
  type MarkerEntries,
  RECORDS_RUN_ID,
  readLastPrNumber,
  readMarker,
  type StateComment,
  selectCursorComments,
} from "./state-marker.ts";

export {
  formatCursorComment,
  SCOUT_STATE_ISSUE_NUMBER,
  SCOUT_STATE_ISSUE_TITLE,
  type StateComment,
} from "./state-marker.ts";

const runCursorSchema = z
  .object({
    lastCommitSha: z.string().min(7).optional(),
    lastCommitDate: z.string().min(10).optional(),
    lastPrNumber: z.number().int().positive().optional(),
    /** When the last finished run advanced the cursor; absent until a run first finishes. */
    lastRunAt: z.string().min(10).optional(),
    /** When a session was last started for the run; `advance` clears it. */
    startedAt: z.string().min(10).optional(),
    /** Identifies the session `start` last started for the run; only it may `advance`, which clears it. */
    claim: z.string().min(8).optional(),
  })
  .refine((cursor) => cursor.lastRunAt !== undefined || cursor.startedAt !== undefined, {
    message: "a cursor needs lastRunAt or startedAt",
  });

export type RunCursor = z.infer<typeof runCursorSchema>;

/** Cursors keyed by run id: `change-batch`, `area:<area>`, `mechanism:<id>`, and `records`. */
export type ScoutState = Record<string, RunCursor>;

export type ScoutStateRead =
  | { kind: "absent" }
  | { kind: "parsed"; state: ScoutState }
  | { kind: "corrupt"; error: string };

/** Starts the `records` cursor from the old `verification-flakes` lens so read records stay read. */
const seedRecordsCursor = (entries: MarkerEntries): RunCursor | undefined => {
  const lastPrNumber = readLastPrNumber(entries[LEGACY_RECORDS_KEY]);
  if (lastPrNumber === undefined) {
    return undefined;
  }
  const legacy = runCursorSchema.safeParse(entries[LEGACY_RECORDS_KEY]);
  return {
    lastPrNumber,
    lastRunAt: legacy.success ? legacy.data.lastRunAt : new Date(0).toISOString(),
  };
};

/**
 * Reads the legacy state marker from the state issue body. A marker that is missing reads as `absent`; one
 * that is present but unreadable reads as `corrupt` so callers never mistake it for empty state.
 * Cursors inside a readable marker are parsed independently, so one corrupt entry is dropped
 * without wiping its siblings, and keys that are not run ids (the old lens names) are ignored.
 */
export const parseScoutState = (issueBody: string): ScoutStateRead => {
  const read = readMarker(issueBody);
  if (read.kind !== "parsed") {
    return read;
  }
  const state: ScoutState = {};
  for (const [key, value] of Object.entries(read.entries)) {
    const cursorResult = runCursorSchema.safeParse(value);
    if (hasRunIdForm(key) && cursorResult.success) {
      state[key] = cursorResult.data;
    }
  }
  const seeded = state[RECORDS_RUN_ID] ? undefined : seedRecordsCursor(read.entries);
  if (seeded) {
    state[RECORDS_RUN_ID] = seeded;
  }
  return { kind: "parsed", state };
};

/** Every run's cursor as the state issue holds it, with what a write to a run needs to know. */
export type ScoutStateSnapshot = {
  /** Each run's cursor: its cursor comment, else the legacy body marker. */
  state: ScoutState;
  /** Each run's current cursor comment, its latest-created one, including one whose cursor is unreadable. */
  commentIds: ReadonlyMap<string, number>;
  /** Each run's older cursor comments, which readers ignore and `start` may delete. */
  olderCommentIds: ReadonlyMap<string, readonly number[]>;
  /** The runs whose cursor came from a cursor comment, not the legacy body marker. */
  commented: ReadonlySet<string>;
  /** What the legacy body marker held; it is read only for runs that have no cursor comment. */
  legacy: ScoutStateRead;
  /** Runs with more than one trusted cursor comment, where the latest-created one is used. */
  duplicateRuns: readonly string[];
};

/**
 * Reads every run's cursor from the comments on the state issue, falling back to the legacy body
 * marker for a run with no readable cursor comment. Comments from untrusted authors are ignored,
 * and when a run has several the latest-created wins, so an older claim never fails a read.
 */
export const snapshotScoutState = (
  issueBody: string,
  comments: readonly StateComment[],
): ScoutStateSnapshot => {
  const legacy = parseScoutState(issueBody);
  const state: ScoutState = legacy.kind === "parsed" ? { ...legacy.state } : {};
  const { byRun, older } = selectCursorComments(comments);
  const commentIds = new Map<string, number>();
  const olderCommentIds = new Map<string, readonly number[]>();
  const commented = new Set<string>();
  for (const [runId, found] of byRun) {
    if (!hasRunIdForm(runId)) {
      continue;
    }
    commentIds.set(runId, found.comment.id);
    olderCommentIds.set(
      runId,
      (older.get(runId) ?? []).map(({ comment }) => comment.id),
    );
    const cursor = runCursorSchema.safeParse(found.entry);
    if (cursor.success) {
      state[runId] = cursor.data;
      commented.add(runId);
    }
  }
  const duplicateRuns = [...older.keys()].filter((runId) => commentIds.has(runId)).toSorted();
  return { state, commentIds, olderCommentIds, commented, legacy, duplicateRuns };
};

const describeCorruptScoutState = (issueNumber: number, error: string): string =>
  `Scout state marker in the body of issue #${issueNumber} is corrupt (${error}). ` +
  `Repair the "<!-- merit-scout-state: {...} -->" marker with \`gh issue edit ${issueNumber}\` ` +
  "so it holds one JSON object of run cursors, or delete the marker to reset every run that has no cursor comment.";

/** Returns the recorded cursors for read-only use, warning instead of failing on problems it can read past. */
export const scoutStateForReading = (
  snapshot: ScoutStateSnapshot,
  issueNumber: number,
  warn: (message: string) => void,
): ScoutState => {
  if (snapshot.legacy.kind === "corrupt") {
    warn(
      `Warning: ${describeCorruptScoutState(issueNumber, snapshot.legacy.error)} Treating every run without a cursor comment as having no cursor.`,
    );
  }
  for (const runId of snapshot.duplicateRuns) {
    warn(
      `Warning: run "${runId}" has more than one cursor comment on issue #${issueNumber}; using the latest-created one. Delete the others.`,
    );
  }
  return snapshot.state;
};

/**
 * Refuses to write cursors for `runIds` when one has no cursor comment and the legacy marker that
 * would hold its earlier cursor is corrupt, because creating its comment would silently reset it.
 */
export const assertLegacyReadableFor = ({
  snapshot,
  issueNumber,
  runIds,
  verb,
}: {
  snapshot: ScoutStateSnapshot;
  issueNumber: number;
  runIds: readonly string[];
  verb: string;
}): void => {
  if (
    snapshot.legacy.kind === "corrupt" &&
    runIds.some((runId) => !snapshot.commented.has(runId))
  ) {
    throw new Error(
      `Refusing to ${verb}: ${describeCorruptScoutState(issueNumber, snapshot.legacy.error)} Then rerun ${verb}.`,
    );
  }
};

/** Marks a run as started at `startedAt` under `claim`, keeping every other field of its cursor. */
export const startedRunCursor = ({
  previous,
  startedAt,
  claim,
}: {
  previous: RunCursor | undefined;
  startedAt: Date;
  claim: string;
}): RunCursor => ({ ...previous, startedAt: startedAt.toISOString(), claim });

/** Records a finished run at `commitSha`; the pull request number carries over unless this run passes a new one. */
export const nextRunCursor = ({
  previous,
  commitSha,
  commitDate,
  prNumber,
  runAt,
}: {
  previous: RunCursor | undefined;
  commitSha: string;
  commitDate: string;
  prNumber: number | undefined;
  runAt: Date;
}): RunCursor => {
  const lastPrNumber = prNumber ?? previous?.lastPrNumber;
  return runCursorSchema.parse({
    lastCommitSha: commitSha,
    lastCommitDate: commitDate,
    ...(lastPrNumber !== undefined ? { lastPrNumber } : {}),
    lastRunAt: runAt.toISOString(),
  });
};
