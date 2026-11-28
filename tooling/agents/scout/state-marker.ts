// This module imports nothing, so `prune-verifications.ts` can read the state issue in a workflow
// that runs before dependencies are installed.
//
// Cursors live one per run in comments on the state issue, so sessions advancing different runs
// never write the same object. The marker in the issue body is the legacy store: it is read for a
// run that has no cursor comment and is never written.

export const SCOUT_STATE_ISSUE_NUMBER = 219;
export const SCOUT_STATE_ISSUE_TITLE = "chore: agent scout state";

/** The `records` run's cursor key, and the lens key whose `lastPrNumber` seeds it. */
export const RECORDS_RUN_ID = "records";
export const LEGACY_RECORDS_KEY = "verification-flakes";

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

const CURSOR_MARKER_PATTERN = /<!--\s*merit-scout-cursor:\s*(\{[\s\S]*?\})\s*-->/;

/** Only these comment authors may write cursors; the same trust as approvals on agent issues. */
const TRUSTED_CURSOR_AUTHOR_ASSOCIATIONS: ReadonlySet<string> = new Set([
  "OWNER",
  "MEMBER",
  "COLLABORATOR",
]);

/** A comment on the state issue, as `prune-verifications.ts` and the issue client both deliver it. */
export type StateComment = {
  id: number;
  body: string;
  authorAssociation: string;
  createdAt: string;
};

export type CursorComment = {
  runId: string;
  /** The cursor fields as stored, before validation; the marker's `run` key is removed. */
  entry: MarkerEntries;
  comment: StateComment;
};

/** Reads the cursor marker of a comment, or null when an untrusted author wrote it or it is not one. */
const parseCursorComment = (comment: StateComment): CursorComment | null => {
  if (!TRUSTED_CURSOR_AUTHOR_ASSOCIATIONS.has(comment.authorAssociation)) {
    return null;
  }
  const match = CURSOR_MARKER_PATTERN.exec(comment.body);
  if (!match?.[1]) {
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(match[1]);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const { run, ...entry } = { ...raw } as MarkerEntries;
  return typeof run === "string" && run !== "" ? { runId: run, entry, comment } : null;
};

const createdAtMs = (comment: StateComment): number => {
  const parsed = Date.parse(comment.createdAt);
  return Number.isNaN(parsed) ? 0 : parsed;
};

const isNewer = (candidate: StateComment, current: StateComment): boolean =>
  (createdAtMs(candidate) - createdAtMs(current) || candidate.id - current.id) > 0;

/**
 * Picks each run's current cursor comment: its latest-created trusted one, the higher id on a tie.
 * Claims are append-only (`start` creates a comment and never edits one), so an older comment is
 * stale however recently it was edited. The stale ones are listed in `older` for cleanup and warnings.
 */
export const selectCursorComments = (
  comments: readonly StateComment[],
): { byRun: Map<string, CursorComment>; older: Map<string, CursorComment[]> } => {
  const byRun = new Map<string, CursorComment>();
  const older = new Map<string, CursorComment[]>();
  for (const comment of comments) {
    const parsed = parseCursorComment(comment);
    if (!parsed) {
      continue;
    }
    const current = byRun.get(parsed.runId);
    const loser = current && !isNewer(comment, current.comment) ? parsed : current;
    if (!current || loser !== parsed) {
      byRun.set(parsed.runId, parsed);
    }
    if (loser) {
      older.set(parsed.runId, [...(older.get(parsed.runId) ?? []), loser]);
    }
  }
  return { byRun, older };
};

const describeCursor = (entry: MarkerEntries): string => {
  const startedAt = typeof entry.startedAt === "string" ? entry.startedAt : undefined;
  const lastRunAt = typeof entry.lastRunAt === "string" ? entry.lastRunAt : undefined;
  const sha =
    typeof entry.lastCommitSha === "string" ? entry.lastCommitSha.slice(0, 10) : undefined;
  const parts = [
    ...(sha ? [`audited through ${sha}`] : []),
    ...(lastRunAt ? [`last run ${lastRunAt}`] : []),
    ...(startedAt ? [`session started ${startedAt}`] : []),
  ];
  return parts.join(", ");
};

/** The body of a run's cursor comment: a human-readable line, then the marker the scout reads. */
export const formatCursorComment = (runId: string, entry: MarkerEntries): string =>
  `Scout cursor for \`${runId}\`: ${describeCursor(entry) || "no runs yet"}. Maintained by \`scout.ts\`; edit it only to repair.\n\n` +
  `<!-- merit-scout-cursor: ${JSON.stringify({ run: runId, ...entry })} -->`;

/**
 * The last verification record pull request the `records` run read: its cursor comment, else its
 * legacy body cursor, else the old `verification-flakes` lens cursor from before the first
 * `records` run.
 */
export const readRecordsLastPrNumber = (
  issueBody: string,
  comments: readonly StateComment[] = [],
): number | null => {
  const commented = selectCursorComments(comments).byRun.get(RECORDS_RUN_ID);
  const fromComment = commented ? readLastPrNumber(commented.entry) : undefined;
  if (fromComment !== undefined) {
    return fromComment;
  }
  const read = readMarker(issueBody);
  if (read.kind !== "parsed") {
    return null;
  }
  return (
    readLastPrNumber(read.entries[RECORDS_RUN_ID]) ??
    readLastPrNumber(read.entries[LEGACY_RECORDS_KEY]) ??
    null
  );
};
