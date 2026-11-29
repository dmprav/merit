import { z } from "zod";

import {
  hasRunIdForm,
  LEGACY_RECORDS_KEY,
  type MarkerEntries,
  RECORDS_RUN_ID,
  readLastPrNumber,
  readMarker,
} from "./state-marker.ts";

export const runCursorSchema = z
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
  // A legacy entry that was only ever started has no lastRunAt; the epoch keeps the seed valid.
  return {
    lastPrNumber,
    lastRunAt: (legacy.success ? legacy.data.lastRunAt : undefined) ?? new Date(0).toISOString(),
  };
};

/**
 * Reads the legacy state marker from the state issue body, which seeds the state until the
 * first state comment exists. A marker that is missing reads as `absent`; one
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

const runsSchema = z.record(
  z.string().refine(hasRunIdForm, { message: "not a run id" }),
  runCursorSchema,
);

/** Reads the `state` of a state comment, failing with what is wrong so a person can repair it. */
export const parseScoutStateRuns = (raw: unknown): ScoutState => {
  const parsed = runsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  return parsed.data;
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
