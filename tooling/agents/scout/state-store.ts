import type { ScoutPorts } from "./ports.ts";
import {
  formatStateComment,
  formatSupersededComment,
  readStateHead,
  readStateLinks,
  winningChain,
  normalizeSkippedLine,
  SKIPPED_LINE_PREFIX,
} from "./state-comments.ts";
import { SCOUT_STATE_ISSUE_NUMBER, SCOUT_STATE_ISSUE_TITLE } from "./state-marker.ts";
import { parseScoutState, parseScoutStateRuns, type RunCursor, type ScoutState } from "./state.ts";

/** How many times a write that lost a race recomputes from fresh state before it fails. */
export const MAX_STATE_WRITE_ATTEMPTS = 5;

type StatePorts = Pick<ScoutPorts, "issues" | "stateComments" | "warn">;

type WritePorts = StatePorts & Pick<ScoutPorts, "pause">;

/** The state as one read saw it, with what a write built on it must name to be accepted. */
type StateRead = {
  /** The state comment the state was read from, or null while none exists. */
  head: { id: number; seq: number } | null;
  state: ScoutState;
  /** Set while no state comment exists and the legacy marker it would seed from is unreadable. */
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

/**
 * Reads the state: the head of the state comment chain on the pinned issue, else, while no state
 * comment exists, the legacy marker in the issue's body. Once a state comment exists the marker is
 * never read.
 */
const readState = (ports: StatePorts): StateRead => {
  const issue = fetchScoutStateIssue(ports.issues);
  const head = readStateHead(ports.stateComments.listIssueComments(SCOUT_STATE_ISSUE_NUMBER));
  if (head !== null) {
    try {
      return { head: { id: head.id, seq: head.seq }, state: parseScoutStateRuns(head.state) };
    } catch (error) {
      throw new Error(
        `State comment ${head.id} on issue #${SCOUT_STATE_ISSUE_NUMBER} is corrupt (${errorMessage(error)}). ` +
          "Repair it in place so its state holds valid run cursors; delete it only as a last resort, which rolls the head back to the previous link.",
        { cause: error },
      );
    }
  }
  const legacy = parseScoutState(issue.body);
  return legacy.kind === "parsed"
    ? { head: null, state: legacy.state }
    : {
        head: null,
        state: {},
        ...(legacy.kind === "corrupt" ? { legacyCorrupt: legacy.error } : {}),
      };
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
 * Posts `body` and reads the comments back. A post that fails without an answer may still have
 * landed, so the read-back looks for the body; when it is there the write counts as posted, and
 * when the read-back fails too, the write's outcome is unknown.
 */
const postAndReadBack = (ports: WritePorts, body: string) => {
  let postedId: number | undefined;
  let postError: unknown;
  try {
    postedId = ports.stateComments.postIssueComment(SCOUT_STATE_ISSUE_NUMBER, body);
  } catch (error) {
    postError = error;
  }

  const listBack = () => {
    try {
      return ports.stateComments.listIssueComments(SCOUT_STATE_ISSUE_NUMBER);
    } catch (readError) {
      const attempted = [
        postedId === undefined ? "" : `comment ${postedId} was posted; `,
        postError === undefined ? "" : `${errorMessage(postError)}; `,
      ].join("");
      throw new AggregateError(
        postError === undefined ? [readError] : [postError, readError],
        `Posting a state comment on issue #${SCOUT_STATE_ISSUE_NUMBER} and reading the comments back failed (${attempted}${errorMessage(readError)}), so whether the write landed is unknown. ` +
          `Check the state comments on the issue before rerunning.`,
      );
    }
  };

  const find = (list: ReturnType<typeof listBack>) =>
    list.find((comment) =>
      postedId === undefined ? comment.body === body : comment.id === postedId,
    );

  let comments = listBack();
  let own = find(comments);
  if (!own) {
    // The post either answered with an id, so the comment exists and the listing may only lag, or
    // failed without an answer and may still have landed; one bounded re-list settles which.
    ports.pause(1);
    comments = listBack();
    own = find(comments);
    if (!own) {
      throw new Error(
        postedId === undefined
          ? `Posting a state comment on issue #${SCOUT_STATE_ISSUE_NUMBER} failed (${errorMessage(postError)}) and the comment is not listed, so whether the write landed is unknown. ` +
              `Check the state comments on the issue before rerunning.`
          : `State comment ${postedId} was posted on issue #${SCOUT_STATE_ISSUE_NUMBER} but is not listed, so whether the write landed is unknown. ` +
              `Check the state comments on the issue before rerunning.`,
        { cause: postError },
      );
    }
  }
  return { own, comments };
};

/** Marks a losing comment as discarded; readers ignore it anyway, so a failure is only reported. */
const supersede = (ports: StatePorts, commentId: number) => {
  try {
    ports.stateComments.updateIssueComment(commentId, formatSupersededComment());
  } catch (error) {
    ports.warn(
      `Warning: could not mark state comment ${commentId} as superseded (${errorMessage(error)}); readers ignore it.`,
    );
  }
};

/**
 * Changes the state by compare-and-swap, first writer wins. Each attempt reads the state at one
 * comment (the head of the chain), computes the change from that state alone, and posts the new
 * state as a comment naming that head as its parent. It then reads the comments again: the write won
 * if its comment is on the winning chain, and otherwise it lost, because another writer computed
 * from the same head and posted first, or from a link that itself lost. A loser marks its comment superseded and starts
 * again from fresh state, so a change is never built on stale state.
 *
 * `compute` must be a pure function of the state it is given; it may throw to refuse the change,
 * which ends the write without posting. It returns what the posted change contains.
 */
export const updateScoutState = <T>(
  ports: WritePorts,
  {
    verb,
    compute,
    skipped = [],
  }: { verb: string; compute: (state: ScoutState) => StateChange<T>; skipped?: readonly string[] },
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
    const parent = head?.id ?? null;
    const { own, comments } = postAndReadBack(
      ports,
      formatStateComment({
        seq: (head?.seq ?? 0) + 1,
        parent,
        state: { ...state, ...cursors },
        summary: [
          `Scout state: ${verb} ${Object.keys(cursors).toSorted().join(", ")}.`,
          ...skipped
            .map(normalizeSkippedLine)
            .flatMap((line) => (line ? [`${SKIPPED_LINE_PREFIX}${line}`] : [])),
        ].join("\n"),
      }),
    );
    const links = readStateLinks(comments);
    if (!links.some((link) => link.id === own.id)) {
      throw new Error(
        `State comment ${own.id} on issue #${SCOUT_STATE_ISSUE_NUMBER} was posted but does not read back as a state link ` +
          `(author association ${own.authorAssociation}; it needs a trusted author, OWNER, MEMBER, or COLLABORATOR, and the agent footer). ` +
          `Every later write would lose to it, so nothing was retried; fix the posting credentials before rerunning ${verb}.`,
      );
    }
    if (winningChain(links).some((link) => link.id === own.id)) {
      return result;
    }
    supersede(ports, own.id);
    if (attempt < MAX_STATE_WRITE_ATTEMPTS) {
      ports.pause(attempt);
    }
  }
  throw new Error(
    `State comments on issue #${SCOUT_STATE_ISSUE_NUMBER} changed under ${MAX_STATE_WRITE_ATTEMPTS} attempts to ${verb}. Nothing was written; rerun the command.`,
  );
};
