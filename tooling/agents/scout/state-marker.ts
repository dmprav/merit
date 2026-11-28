// This module imports nothing, so `prune-verifications.ts` can read the scout state in a workflow
// that runs before dependencies are installed.
//
// Cursors live in `scout-state.json` on the `scout-state` branch, which `scout.ts` moves only by
// compare-and-swap. The marker in the body of the pinned state issue is the legacy store: it is
// read only while that branch does not exist, and is never written.

export const SCOUT_STATE_ISSUE_NUMBER = 219;
export const SCOUT_STATE_ISSUE_TITLE = "chore: agent scout state";

/** The branch that holds the scout's state, and the file on it. The branch is never merged. */
export const SCOUT_STATE_BRANCH = "scout-state";
export const SCOUT_STATE_FILE = "scout-state.json";
export const SCOUT_STATE_VERSION = 1;

/** The `records` run's cursor key, and the lens key whose `lastPrNumber` seeds it. */
export const RECORDS_RUN_ID = "records";
export const LEGACY_RECORDS_KEY = "verification-flakes";

export const CHANGE_BATCH_RUN_ID = "change-batch";
export const AREA_PREFIX = "area:";
export const MECHANISM_PREFIX = "mechanism:";

/** Whether `key` has the shape of a run id, without checking that its area or mechanism exists. */
export const hasRunIdForm = (key: string): boolean =>
  key === CHANGE_BATCH_RUN_ID ||
  key === RECORDS_RUN_ID ||
  (key.startsWith(AREA_PREFIX) && key.length > AREA_PREFIX.length) ||
  (key.startsWith(MECHANISM_PREFIX) && key.length > MECHANISM_PREFIX.length);

const STATE_MARKER_PATTERN = /<!--\s*merit-scout-state:\s*(\{[\s\S]*?\})\s*-->/;
const STATE_MARKER_PREFIX_PATTERN = /<!--\s*merit-scout-state:/;

export type MarkerEntries = Record<string, unknown>;

export type MarkerRead =
  | { kind: "absent" }
  | { kind: "parsed"; entries: MarkerEntries }
  | { kind: "corrupt"; error: string };

/** Reads the marker's JSON object as it is stored, before any cursor is validated. */
export const readMarker = (issueBody: string): MarkerRead => {
  const match = STATE_MARKER_PATTERN.exec(issueBody);
  if (!match?.[1]) {
    return STATE_MARKER_PREFIX_PATTERN.test(issueBody)
      ? { kind: "corrupt", error: "the marker is not closed by a JSON object and -->" }
      : { kind: "absent" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(match[1]);
  } catch (error) {
    return {
      kind: "corrupt",
      error: `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { kind: "corrupt", error: "the marker JSON is not an object" };
  }
  return { kind: "parsed", entries: { ...raw } };
};

/** A positive whole-number `lastPrNumber` from a stored cursor entry, or undefined. */
export const readLastPrNumber = (entry: unknown): number | undefined => {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return undefined;
  }
  const value = "lastPrNumber" in entry ? entry.lastPrNumber : undefined;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringOfLength = (value: unknown, min: number): boolean =>
  value === undefined || (typeof value === "string" && value.length >= min);

/**
 * Whether a stored entry is a readable run cursor. This is the same rule as the scout's
 * `runCursorSchema` in `state.ts`, written without a dependency; a test keeps the two in step.
 */
export const isValidRunCursor = (entry: unknown): boolean =>
  isPlainObject(entry) &&
  isStringOfLength(entry.lastCommitSha, 7) &&
  isStringOfLength(entry.lastCommitDate, 10) &&
  (entry.lastPrNumber === undefined || readLastPrNumber(entry) !== undefined) &&
  isStringOfLength(entry.lastRunAt, 10) &&
  isStringOfLength(entry.startedAt, 10) &&
  isStringOfLength(entry.claim, 8) &&
  (entry.lastRunAt !== undefined || entry.startedAt !== undefined);

/**
 * The `records` run's last read pull request in the text of `scout-state.json`, or null when the
 * scout would refuse the file: its JSON, its version, a key that is not a run id, or any cursor it
 * would reject. The scout refuses such a file as a whole, so no cursor in it is trusted.
 */
export const readStateFileRecordsLastPrNumber = (text: string): number | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isPlainObject(parsed) ||
    parsed.version !== SCOUT_STATE_VERSION ||
    !isPlainObject(parsed.runs)
  ) {
    return null;
  }
  const readable = Object.entries(parsed.runs).every(
    ([runId, cursor]) => hasRunIdForm(runId) && isValidRunCursor(cursor),
  );
  return readable ? (readLastPrNumber(parsed.runs[RECORDS_RUN_ID]) ?? null) : null;
};

/**
 * The `records` run's last read pull request in the legacy body marker, used only while the state
 * branch does not exist: its `records` cursor, else the old `verification-flakes` lens cursor from
 * before the first `records` run.
 */
export const readLegacyRecordsLastPrNumber = (issueBody: string): number | null => {
  const read = readMarker(issueBody);
  if (read.kind !== "parsed") {
    return null;
  }
  const own = read.entries[RECORDS_RUN_ID];
  return isValidRunCursor(own)
    ? (readLastPrNumber(own) ?? null)
    : (readLastPrNumber(read.entries[LEGACY_RECORDS_KEY]) ?? null);
};
