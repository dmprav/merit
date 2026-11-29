import type { ScoutPorts } from "./ports.ts";
import {
  SCOUT_STATE_BRANCH,
  SCOUT_STATE_FILE,
  SCOUT_STATE_ISSUE_NUMBER,
  SCOUT_STATE_ISSUE_TITLE,
} from "./state-marker.ts";
import {
  formatScoutStateFile,
  parseScoutState,
  parseScoutStateFile,
  type RunCursor,
  type ScoutState,
} from "./state.ts";

/** How many times a write that lost a race recomputes from fresh state before it fails. */
export const MAX_STATE_WRITE_ATTEMPTS = 5;

type StatePorts = Pick<ScoutPorts, "issues" | "stateBranch" | "warn">;

/** The state as one read saw it, with what a write built on it must name to be accepted. */
type StateRead = {
  /** The commit the state was read at, or null while the branch does not exist. */
  head: string | null;
  state: ScoutState;
  /** Set while the branch does not exist and the legacy marker it would seed from is unreadable. */
  legacyCorrupt?: string;
};

const fetchScoutStateIssue = (issues: StatePorts["issues"]) => {
  const issue = issues.viewIssue(SCOUT_STATE_ISSUE_NUMBER);
  if (issue.state !== "OPEN" || issue.title !== SCOUT_STATE_ISSUE_TITLE) {
    throw new Error(
      `Pinned scout state issue #${SCOUT_STATE_ISSUE_NUMBER} must be OPEN and titled "${SCOUT_STATE_ISSUE_TITLE}" (got ${issue.state}: "${issue.title}").`,
    );
  }
  return issue;
};

const describeCorruptLegacyMarker = (error: string): string =>
  `Scout state marker in the body of issue #${SCOUT_STATE_ISSUE_NUMBER} is corrupt (${error}). ` +
  `Repair the "<!-- merit-scout-state: {...} -->" marker with \`gh issue edit ${SCOUT_STATE_ISSUE_NUMBER}\` ` +
  `so it holds one JSON object of run cursors, or delete the marker to start every run without a cursor.`;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const readBranchState = (ports: StatePorts, head: string): ScoutState => {
  const text = ports.stateBranch.readFileAtCommit({ path: SCOUT_STATE_FILE, commitSha: head });
  if (text === null) {
    throw new Error(
      `Branch "${SCOUT_STATE_BRANCH}" at ${head} has no ${SCOUT_STATE_FILE}. Restore the file from an earlier commit of the branch.`,
    );
  }
  try {
    return parseScoutStateFile(text);
  } catch (error) {
    throw new Error(
      `${SCOUT_STATE_FILE} on branch "${SCOUT_STATE_BRANCH}" at ${head} is corrupt (${errorMessage(error)}). ` +
        "Restore it from an earlier commit of the branch.",
      { cause: error },
    );
  }
};

/**
 * Reads the state: the file on the `scout-state` branch, else, while the branch does not exist,
 * the legacy marker in the state issue's body. Once the branch exists the marker is never read.
 */
const readState = (ports: StatePorts): StateRead => {
  const head = ports.stateBranch.getBranchHead(SCOUT_STATE_BRANCH);
  if (head !== null) {
    return { head, state: readBranchState(ports, head) };
  }
  const legacy = parseScoutState(fetchScoutStateIssue(ports.issues).body);
  return legacy.kind === "parsed"
    ? { head, state: legacy.state }
    : { head, state: {}, ...(legacy.kind === "corrupt" ? { legacyCorrupt: legacy.error } : {}) };
};

/** Returns the recorded cursors for read-only use, warning instead of failing on a corrupt legacy marker. */
export const readScoutState = (ports: StatePorts): ScoutState => {
  const read = readState(ports);
  if (read.legacyCorrupt !== undefined) {
    ports.warn(
      `Warning: ${describeCorruptLegacyMarker(read.legacyCorrupt)} Treating every run as having no cursor.`,
    );
  }
  return read.state;
};

/** What an intent decides from fresh state: the cursors to write, or null when nothing changes. */
export type StateChange<T> = {
  cursors: Record<string, RunCursor> | null;
  result: T;
};

/**
 * Whether the branch holds `commit`: it points there, or at a later commit built on it. A later
 * commit is another writer's change computed from the state `commit` wrote, so it keeps that write.
 */
const branchHolds = (ports: StatePorts, commit: string): boolean => {
  const head = ports.stateBranch.getBranchHead(SCOUT_STATE_BRANCH);
  return (
    head !== null &&
    (head === commit || ports.stateBranch.isAncestor({ ancestor: commit, descendant: head }))
  );
};

/** Reads the branch back after a failed write; when that fails too, the write's outcome is unknown. */
const writeLanded = (ports: StatePorts, commit: string, writeError: unknown): boolean => {
  try {
    return branchHolds(ports, commit);
  } catch (readError) {
    throw new AggregateError(
      [writeError, readError],
      `Moving branch "${SCOUT_STATE_BRANCH}" to ${commit} failed (${errorMessage(writeError)}), and reading the branch back failed too (${errorMessage(readError)}), so whether the write landed is unknown. ` +
        `Check whether the branch holds ${commit} before rerunning.`,
    );
  }
};

/**
 * Points the state branch at `commit`, creating it when `head` is null. Returns false when another
 * writer moved the branch first. When the request fails without an answer, the branch is read back:
 * if it holds `commit`, the write landed and its response was lost, so it counts.
 */
const moveBranch = (ports: StatePorts, head: string | null, commit: string): boolean => {
  try {
    const outcome =
      head === null
        ? ports.stateBranch.createBranch(SCOUT_STATE_BRANCH, commit)
        : ports.stateBranch.fastForwardBranch(SCOUT_STATE_BRANCH, commit);
    return outcome === "created" || outcome === "updated";
  } catch (error) {
    if (writeLanded(ports, commit, error)) {
      return true;
    }
    throw error;
  }
};

/**
 * Changes the state by compare-and-swap. Each attempt reads the state at one commit, computes the
 * change from that state alone, commits the new file with that commit as its parent, and moves the
 * branch with a fast-forward-only update. GitHub refuses the update when anyone committed after the
 * read, and the write then starts again from fresh state, so a change is never built on stale state.
 *
 * `compute` must be a pure function of the state it is given; it may throw to refuse the change,
 * which ends the write without committing. It returns what the committed change contains.
 */
export const updateScoutState = <T>(
  ports: StatePorts & Pick<ScoutPorts, "pause">,
  { verb, compute }: { verb: string; compute: (state: ScoutState) => StateChange<T> },
): T => {
  for (let attempt = 1; attempt <= MAX_STATE_WRITE_ATTEMPTS; attempt += 1) {
    const { head, state, legacyCorrupt } = readState(ports);
    if (head === null && legacyCorrupt !== undefined) {
      throw new Error(
        `Refusing to ${verb}: ${describeCorruptLegacyMarker(legacyCorrupt)} Then rerun ${verb}.`,
      );
    }
    const { cursors, result } = compute(state);
    if (cursors === null) {
      return result;
    }
    const commit = ports.stateBranch.createCommitWithFile({
      path: SCOUT_STATE_FILE,
      content: formatScoutStateFile({ ...state, ...cursors }),
      message: `chore(scout): ${verb} ${Object.keys(cursors).toSorted().join(", ")}`,
      parent: head,
    });
    if (moveBranch(ports, head, commit)) {
      return result;
    }
    if (attempt < MAX_STATE_WRITE_ATTEMPTS) {
      ports.pause(attempt);
    }
  }
  throw new Error(
    `Branch "${SCOUT_STATE_BRANCH}" changed under ${MAX_STATE_WRITE_ATTEMPTS} attempts to ${verb}. Nothing was written; rerun the command.`,
  );
};
