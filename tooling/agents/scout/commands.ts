import { randomUUID } from "node:crypto";

import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import { buildScoutContext, type ScoutContext, type ScoutRun, type ScoutScan } from "./context.ts";
import { computeDueRuns, countInFlight, type DueRun, historyQueryFor, isInFlight } from "./due.ts";
import { assertCheckoutAt, type CommitSummary, type GitPort, SCAN_REF } from "./git.ts";
import type { IssuePort, ScoutPorts } from "./ports.ts";
import { collectUnreadVerifications } from "./repo-paths.ts";
import {
  isPathInTarget,
  listAreas,
  measuresEntryWeights,
  resolveRunTarget,
  SCOUT_RUN_POLICY,
  type ScoutRunTarget,
} from "./runs.ts";
import { RECORDS_RUN_ID } from "./state-marker.ts";
import {
  assertLegacyReadableFor,
  formatCursorComment,
  nextRunCursor,
  type RunCursor,
  SCOUT_STATE_ISSUE_NUMBER,
  SCOUT_STATE_ISSUE_TITLE,
  type ScoutStateSnapshot,
  scoutStateForReading,
  snapshotScoutState,
  startedRunCursor,
} from "./state.ts";
import { collectStructuralTelemetry } from "./telemetry.ts";
import {
  buildTrackedPathsIndex,
  summarizeOpenIssue,
  summarizeWontfixIssue,
} from "./tracked-issues.ts";

const fetchScoutStateIssue = (issues: Pick<IssuePort, "viewIssue">) => {
  const issue = issues.viewIssue(SCOUT_STATE_ISSUE_NUMBER);
  if (issue.state !== "OPEN" || issue.title !== SCOUT_STATE_ISSUE_TITLE) {
    throw new Error(
      `Pinned scout state issue #${SCOUT_STATE_ISSUE_NUMBER} must be OPEN and titled "${SCOUT_STATE_ISSUE_TITLE}" (got ${issue.state}: "${issue.title}").`,
    );
  }
  return issue;
};

/** Reads the state issue and its comments once: every run's cursor comes from that one listing. */
const readScoutStateSnapshot = (issues: IssuePort): ScoutStateSnapshot => {
  const issue = fetchScoutStateIssue(issues);
  return snapshotScoutState(issue.body, issues.listComments(issue.number));
};

const readScoutState = (ports: Pick<ScoutPorts, "issues" | "warn">) =>
  scoutStateForReading(readScoutStateSnapshot(ports.issues), SCOUT_STATE_ISSUE_NUMBER, ports.warn);

export type DueReport =
  | { status: "due"; scanTipSha: string; runs: DueRun[]; deferred?: number }
  | { status: "idle"; scanTipSha: string };

/**
 * Lists the audits whose merged activity since their cursors reached a threshold, most overdue
 * first, as many as the in-flight limit leaves room for. Runs that do not fit are counted as
 * `deferred`; runs whose started session is still in flight are neither listed nor counted.
 */
export const buildDue = (ports: ScoutPorts): DueReport => {
  const state = readScoutState(ports);
  const now = ports.now();
  const scanTipSha = ports.git.revParse(SCAN_REF);
  const due = computeDueRuns({ git: ports.git, state, scanTipSha, now });
  const room = Math.max(0, SCOUT_RUN_POLICY.check.maxRunsInFlight - countInFlight(state, now));
  const runs = due.slice(0, room);
  if (runs.length === 0) {
    return { status: "idle", scanTipSha };
  }
  const deferred = due.length - runs.length;
  return {
    status: "due",
    scanTipSha,
    runs,
    ...(deferred > 0 ? { deferred } : {}),
  };
};

type StateWrite<T> = {
  /** The cursor to write for each run the write touches, or null when there is nothing to write. */
  cursors: Record<string, RunCursor> | null;
  result: T;
};

/**
 * Writes each touched run's cursor to that run's own comments on the state issue, then reads the
 * state back and checks `holds`. Runs never share a written object, so a session working on one
 * run cannot overwrite another's cursor.
 *
 * A run's current state is its latest-created cursor comment, and claims are append-only:
 * - `create` appends a new comment per run and never edits one, so a start cannot be overwritten by
 *   a stale session that read the run earlier. Once the new comments are read back, the runs'
 *   older comments are deleted on a best-effort basis; readers already ignore them.
 * - `edit` rewrites only the run's current comment. If a newer start lands after `compute` checked
 *   the claim, the write goes to what is now an older comment that readers ignore, and the
 *   read-back then fails the claim check as superseded. A run with no comment (legacy state) gets
 *   one created, which is deleted again if another session created one for the run meanwhile.
 *
 * Without compare-and-swap, a miss is computed again from the fresh state and written once more,
 * and a second miss fails.
 */
const writeCursorsVerified = <T>({
  issues,
  verb,
  mode,
  runIds,
  compute,
  holds,
}: {
  issues: IssuePort;
  verb: string;
  mode: "create" | "edit";
  /** The runs the write may touch; none is written while one's legacy cursor is unreadable. */
  runIds: readonly string[];
  compute: (snapshot: ScoutStateSnapshot) => StateWrite<T>;
  holds: (snapshot: ScoutStateSnapshot, result: T) => boolean;
}): T => {
  let snapshot = readScoutStateSnapshot(issues);
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    assertLegacyReadableFor({
      snapshot,
      issueNumber: SCOUT_STATE_ISSUE_NUMBER,
      runIds,
      verb,
    });
    const { cursors, result } = compute(snapshot);
    if (cursors === null) {
      return result;
    }
    for (const [runId, cursor] of Object.entries(cursors)) {
      writeRunCursor({
        issues,
        snapshot,
        mode,
        runId,
        cursor,
        recheck: () => recheckState(issues, compute),
      });
    }
    snapshot = readScoutStateSnapshot(issues);
    if (holds(snapshot, result)) {
      if (mode === "create") {
        deleteOlderCursorComments(issues, snapshot, Object.keys(cursors));
      }
      return result;
    }
  }
  throw new Error(
    `Scout state issue #${SCOUT_STATE_ISSUE_NUMBER} did not keep the written cursors after a retry; another writer may be overwriting them. Rerun the command.`,
  );
};

/** Re-runs the checks on fresh state so a lost race reports as superseded, not as a raw failure. */
const recheckState = <T>(
  issues: IssuePort,
  compute: (snapshot: ScoutStateSnapshot) => StateWrite<T>,
): void => {
  compute(readScoutStateSnapshot(issues));
};

/** Writes one run's cursor: edits its current comment in `edit` mode, otherwise appends a new one. */
const writeRunCursor = ({
  issues,
  snapshot,
  mode,
  runId,
  cursor,
  recheck,
}: {
  issues: IssuePort;
  snapshot: ScoutStateSnapshot;
  mode: "create" | "edit";
  runId: string;
  cursor: RunCursor;
  recheck: () => void;
}): void => {
  const body = formatCursorComment(runId, cursor);
  const commentId = snapshot.commentIds.get(runId);
  if (mode === "edit" && commentId !== undefined) {
    try {
      issues.updateComment(commentId, body);
    } catch (error) {
      recheck();
      throw error;
    }
    return;
  }
  const created = issues.createComment(SCOUT_STATE_ISSUE_NUMBER, body);
  if (mode === "edit") {
    undoIfRaced({ issues, runId, createdId: created.id, recheck });
  }
};

/** Deletes a comment created for a legacy run when another session created one for it meanwhile. */
const undoIfRaced = ({
  issues,
  runId,
  createdId,
  recheck,
}: {
  issues: IssuePort;
  runId: string;
  createdId: number;
  recheck: () => void;
}): void => {
  const raced = readScoutStateSnapshot(issues).olderCommentIds.get(runId) ?? [];
  if (raced.length === 0) {
    return;
  }
  issues.deleteComment(createdId);
  recheck();
  throw new Error(
    `Run "${runId}" was written by another session while this one wrote it. Nothing of this session's was kept; rerun the command.`,
  );
};

/** Removes the cursor comments a start superseded; a failure is harmless because readers ignore them. */
const deleteOlderCursorComments = (
  issues: IssuePort,
  snapshot: ScoutStateSnapshot,
  runIds: readonly string[],
): void => {
  for (const runId of runIds) {
    for (const commentId of snapshot.olderCommentIds.get(runId) ?? []) {
      try {
        issues.deleteComment(commentId);
      } catch {
        // Best effort: the comment is already ignored, and the next start tries again.
      }
    }
  }
};

const filtersPaths = ({ kind }: ScoutRunTarget): boolean => kind === "area" || kind === "mechanism";

const collectChangedFiles = (
  git: GitPort,
  commits: readonly CommitSummary[],
  target: ScoutRunTarget,
): { commits: CommitSummary[]; changedFiles: string[] } => {
  const kept: CommitSummary[] = [];
  const files = new Set<string>();
  for (const commit of commits) {
    const inTarget = git.filesChangedIn(commit.sha).filter((file) => isPathInTarget(target, file));
    if (inTarget.length > 0 || !filtersPaths(target)) {
      kept.push(commit);
      inTarget.forEach((file) => files.add(file));
    }
  }
  return { commits: kept, changedFiles: [...files].sort() };
};

/** Whether telemetry is collected for the target, and which of its optional parts. */
const telemetryPlan = (target: ScoutRunTarget) =>
  target.kind === "area" || target.kind === "mechanism"
    ? {
        capabilitySymmetry: target.kind === "mechanism",
        entryWeights: measuresEntryWeights(target),
      }
    : null;

/** Reads what the run inspects: history since its cursor, its telemetry, and the issues it must not repeat. */
const scanForRun = (
  ports: ScoutPorts,
  { target, cursor, scanTipSha }: ScoutRun,
  trackedFiles: readonly string[],
): ScoutScan => {
  const openIssues = ports.issues.listIssues({ state: "open" });
  const wontfixIssues = ports.issues.listIssues({
    state: "closed",
    label: AGENT_LABELS.wontfix,
    withComments: true,
  });
  const commitsSince = ports.git.listCommitsSince(historyQueryFor(cursor, scanTipSha, ports.now()));
  const { commits, changedFiles } = collectChangedFiles(ports.git, commitsSince, target);
  const plan = telemetryPlan(target);

  return {
    commits,
    changedFiles,
    telemetry: plan
      ? collectStructuralTelemetry(ports, {
          inScope: (filePath) => isPathInTarget(target, filePath),
          ...plan,
          trackedFiles,
          trackedPathsByIssue: buildTrackedPathsIndex([...openIssues, ...wontfixIssues]),
        })
      : null,
    unreadVerifications:
      target.kind === "records"
        ? collectUnreadVerifications(trackedFiles, cursor?.lastPrNumber)
        : null,
    openIssues: openIssues.map(summarizeOpenIssue),
    wontfixIssues: wontfixIssues.map(summarizeWontfixIssue),
  };
};

/** Refuses an area run whose area holds no tracked files at the scan tip. */
const requireKnownArea = (
  target: ScoutRunTarget,
  runId: string,
  trackedFiles: readonly string[],
): void => {
  if (target.kind === "area" && !listAreas(trackedFiles).includes(target.area)) {
    throw new Error(
      `Unknown area run "${runId}". Valid areas: ${listAreas(trackedFiles).sort().join(", ")}.`,
    );
  }
};

/**
 * Builds the context a scout session reads before auditing one run. Refuses an unknown run id before
 * reading anything, and a run whose checkout is not a clean copy of the scan tip.
 */
export const buildContext = (ports: ScoutPorts, runId: string): ScoutContext => {
  const target = resolveRunTarget(runId);
  const state = readScoutState(ports);
  const scanTipSha = ports.git.revParse(SCAN_REF);
  const trackedFiles = ports.git.trackedFiles(scanTipSha);
  requireKnownArea(target, runId, trackedFiles);
  assertCheckoutAt(ports.git, scanTipSha);
  const run: ScoutRun = { id: runId, target, cursor: state[runId], scanTipSha };
  return buildScoutContext(run, scanForRun(ports, run, trackedFiles));
};

export type AdvanceOptions = {
  runId: string;
  commitSha: string;
  /** The claim id `start` printed for the session's run. */
  claim: string;
  prNumber?: number;
};

const sameCursor = (stored: RunCursor | undefined, expected: RunCursor): boolean =>
  stored?.lastCommitSha === expected.lastCommitSha &&
  stored?.lastCommitDate === expected.lastCommitDate &&
  stored?.lastPrNumber === expected.lastPrNumber &&
  stored?.lastRunAt === expected.lastRunAt &&
  stored?.startedAt === expected.startedAt &&
  stored?.claim === expected.claim;

const supersededError = (runId: string, stored: string | undefined): Error =>
  new Error(
    `Run "${runId}" was superseded: its cursor holds ${
      stored === undefined ? "no claim" : "a different claim"
    }, so a newer session owns it or it was never started. Nothing was written; stop without advancing.`,
  );

/**
 * Records a finished run's audited commit, and for `records` its pull request, in the run's cursor
 * comment on the state issue, and only if that comment is still the run's current one.
 * Only the session holding the run's current claim may advance it; any other writes nothing and
 * fails, so a session that timed out or was overlapped cannot overwrite a newer start or cursor.
 * The area is checked against the files at the audited commit, not the current scan tip.
 */
export const advanceRun = (
  ports: Pick<ScoutPorts, "git" | "issues" | "now">,
  { runId, commitSha, claim, prNumber }: AdvanceOptions,
): { status: "advanced"; run: string; cursor: RunCursor } => {
  const target = resolveRunTarget(runId);
  if (prNumber !== undefined && runId !== RECORDS_RUN_ID) {
    throw new Error(`--pr applies only to the "${RECORDS_RUN_ID}" run (got "${runId}").`);
  }
  const resolvedSha = ports.git.verifyCommit(commitSha);
  requireKnownArea(target, runId, ports.git.trackedFiles(resolvedSha));
  const cursor = writeCursorsVerified({
    issues: ports.issues,
    verb: "advance",
    mode: "edit",
    runIds: [runId],
    compute: ({ state }) => {
      const previous = state[runId];
      if (previous?.claim !== claim) {
        throw supersededError(runId, previous?.claim);
      }
      const next = nextRunCursor({
        previous,
        commitSha: resolvedSha,
        commitDate: ports.git.commitDate(resolvedSha),
        prNumber,
        runAt: ports.now(),
      });
      return { cursors: { [runId]: next }, result: next };
    },
    holds: ({ state }, next) => sameCursor(state[runId], next),
  });
  return { status: "advanced", run: runId, cursor };
};

export type StartedRun = { id: string; claim: string };

/**
 * Records that sessions were started for `runIds` in a new cursor comment per run on the state issue, so the next check
 * does not list them again until they advance or time out. Each started run gets a claim id that its
 * session must pass to `advance`; a later start replaces it, which supersedes the earlier session.
 * Validates every run id before writing. Runs already in flight are reported as `alreadyStarted`
 * and left alone, and a start that would put more runs in flight than the policy allows is refused.
 * Only the returned `runs` need sessions.
 */
export const startRuns = (
  ports: Pick<ScoutPorts, "git" | "issues" | "now">,
  { runIds, newClaim = () => randomUUID() }: { runIds: readonly string[]; newClaim?: () => string },
): {
  status: "started";
  runs: StartedRun[];
  alreadyStarted?: string[];
  startedAt: string;
} => {
  const unique = [...new Set(runIds)];
  const targets = unique.map((runId) => resolveRunTarget(runId));
  const trackedFiles = ports.git.trackedFiles(ports.git.revParse(SCAN_REF));
  targets.forEach((target, index) => requireKnownArea(target, unique[index] ?? "", trackedFiles));
  const startedAt = ports.now();
  const startedAtIso = startedAt.toISOString();
  const { maxRunsInFlight } = SCOUT_RUN_POLICY.check;
  const claims = Object.fromEntries(unique.map((runId) => [runId, newClaim()]));

  const { runs, alreadyStarted } = writeCursorsVerified({
    issues: ports.issues,
    verb: "start",
    mode: "create",
    runIds: unique,
    compute: ({ state }) => {
      const alreadyStarted = unique.filter((runId) => isInFlight(state[runId], startedAt));
      const runs = unique.filter((runId) => !alreadyStarted.includes(runId));
      const inFlight = countInFlight(state, startedAt);
      if (runs.length > 0 && inFlight + runs.length > maxRunsInFlight) {
        throw new Error(
          `Refusing to start ${runs.length} run(s): ${inFlight} already in flight, and at most ${maxRunsInFlight} may be.`,
        );
      }
      if (runs.length === 0) {
        return { cursors: null, result: { runs, alreadyStarted } };
      }
      const cursors = Object.fromEntries(
        runs.map((runId) => [
          runId,
          startedRunCursor({
            previous: state[runId],
            startedAt,
            claim: claims[runId] ?? "",
          }),
        ]),
      );
      return { cursors, result: { runs, alreadyStarted } };
    },
    holds: ({ state }, result) =>
      result.runs.every(
        (runId) =>
          state[runId]?.startedAt === startedAtIso && state[runId]?.claim === claims[runId],
      ),
  });
  return {
    status: "started",
    runs: runs.map((id) => ({ id, claim: claims[id] ?? "" })),
    ...(alreadyStarted.length > 0 ? { alreadyStarted } : {}),
    startedAt: startedAtIso,
  };
};
