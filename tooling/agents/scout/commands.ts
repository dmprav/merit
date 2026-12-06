import { randomUUID } from "node:crypto";

import { AGENT_LABELS } from "../../verification/agent-policy.ts";
import { buildScoutContext, type ScoutContext, type ScoutRun, type ScoutScan } from "./context.ts";
import { computeDueRuns, countInFlight, type DueRun, historyQueryFor, isInFlight } from "./due.ts";
import { assertCheckoutAt, type CommitSummary, type GitPort, SCAN_REF } from "./git.ts";
import type { ScoutPorts } from "./ports.ts";
import { collectUnreadVerifications } from "./repo-paths.ts";
import {
  isPathInTarget,
  listAreas,
  measuresEntryWeights,
  resolveRunTarget,
  SCOUT_RUN_POLICY,
  scoutHoldReason,
  type ScoutRunTarget,
} from "./runs.ts";
import { readSkippedLines, readStateLinks, winningChain } from "./state-comments.ts";
import { RECORDS_RUN_ID, SCOUT_STATE_ISSUE_NUMBER } from "./state-marker.ts";
import { readScoutState, updateScoutState } from "./state-store.ts";
import { nextRunCursor, type RunCursor, startedRunCursor } from "./state.ts";
import { collectStructuralTelemetry } from "./telemetry.ts";
import {
  buildTrackedPathsIndex,
  summarizeOpenIssue,
  summarizeWontfixIssue,
} from "./tracked-issues.ts";

/** Fetches the scan branch, then resolves its tip, so a clone's stale `origin/main` is never audited. */
const readScanTip = (git: Pick<GitPort, "fetchScanRef" | "revParse">): string => {
  git.fetchScanRef();
  return git.revParse(SCAN_REF);
};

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
  const scanTipSha = readScanTip(ports.git);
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

/** How many of the winning chain's latest state comments `context` reads skipped findings from. */
const SKIPPED_FINDING_LINKS = 20;

const recentSkippedFindings = (comments: Parameters<typeof readStateLinks>[0]): string[] =>
  readSkippedLines(comments, winningChain(readStateLinks(comments)).slice(-SKIPPED_FINDING_LINKS));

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
    skippedFindings: recentSkippedFindings(
      ports.stateComments.listIssueComments(SCOUT_STATE_ISSUE_NUMBER),
    ),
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
  const scanTipSha = readScanTip(ports.git);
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
  /** One line per evidenced finding judged minor, recorded in the state comment instead of filed. */
  skipped?: readonly string[];
};

const supersededError = (runId: string, stored: string | undefined): Error =>
  new Error(
    `Run "${runId}" was superseded: its cursor holds ${
      stored === undefined ? "no claim" : "a different claim"
    }, so a newer session owns it or it was never started. Nothing was written; stop without advancing.`,
  );

/**
 * Records a finished run's audited commit, and for `records` its pull request, in the run's cursor
 * in the state comments on the pinned issue, and only if the run still holds the claim.
 * Only the session holding the run's current claim may advance it. Each write attempt checks the
 * claim against the state it read, so a session that timed out or was overlapped writes nothing and
 * fails as superseded, and a newer start or cursor is never overwritten.
 * The area is checked against the files at the audited commit, not the current scan tip.
 */
export const advanceRun = (
  ports: Pick<ScoutPorts, "git" | "issues" | "stateComments" | "now" | "pause" | "warn">,
  { runId, commitSha, claim, prNumber, skipped }: AdvanceOptions,
): { status: "advanced"; run: string; cursor: RunCursor } => {
  const target = resolveRunTarget(runId);
  if (prNumber !== undefined && runId !== RECORDS_RUN_ID) {
    throw new Error(`--pr applies only to the "${RECORDS_RUN_ID}" run (got "${runId}").`);
  }
  const resolvedSha = ports.git.verifyCommit(commitSha);
  requireKnownArea(target, runId, ports.git.trackedFiles(resolvedSha));
  const commitDate = ports.git.commitDate(resolvedSha);
  const runAt = ports.now();
  const cursor = updateScoutState(ports, {
    verb: "advance",
    ...(skipped ? { skipped } : {}),
    compute: (state) => {
      const previous = state[runId];
      if (previous?.claim !== claim) {
        throw supersededError(runId, previous?.claim);
      }
      const next = nextRunCursor({ previous, commitSha: resolvedSha, commitDate, prNumber, runAt });
      return { cursors: { [runId]: next }, result: next };
    },
  });
  return { status: "advanced", run: runId, cursor };
};

export type StartedRun = {
  id: string;
  claim: string;
  /** Unique branch name for failing-test evidence when the runner does not pre-assign one. */
  evidenceBranch: string;
};

/**
 * Builds a unique, git-safe evidence branch name from a run's claim id so runners without a
 * pre-assigned session branch never commit to `main` or overwrite an earlier run's evidence.
 */
export const evidenceBranchFor = (claim: string): string => {
  const slug = claim.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return `scout/${slug || "run"}`;
};

/** `start` refused because the runs would exceed `check.maxRunsInFlight`; nothing was written. */
class RunLimitError extends Error {
  override name = "RunLimitError";
}

/**
 * Records that sessions were started for `runIds` in their cursors in the state comments, so
 * the next check does not list them again until they advance or time out. Each started run gets a
 * claim id that its session must pass to `advance`; a later start replaces it, which supersedes
 * the earlier session. Validates every run id before writing. Each write attempt re-checks, on the
 * state it read, which runs are already in flight (reported as `alreadyStarted` and left alone) and
 * that the start would not put more runs in flight than the policy allows, which it refuses.
 * The returned `runs` are exactly the claims the written state holds; only they need sessions.
 */
export const startRuns = (
  ports: Pick<ScoutPorts, "git" | "issues" | "stateComments" | "now" | "pause" | "warn">,
  { runIds, newClaim = () => randomUUID() }: { runIds: readonly string[]; newClaim?: () => string },
): {
  status: "started";
  runs: StartedRun[];
  alreadyStarted?: string[];
  startedAt: string;
} => {
  const unique = [...new Set(runIds)];
  const targets = unique.map((runId) => resolveRunTarget(runId));
  const trackedFiles = ports.git.trackedFiles(readScanTip(ports.git));
  targets.forEach((target, index) => requireKnownArea(target, unique[index] ?? "", trackedFiles));
  const startedAt = ports.now();
  const startedAtIso = startedAt.toISOString();
  const { maxRunsInFlight } = SCOUT_RUN_POLICY.check;
  const claims = Object.fromEntries(unique.map((runId) => [runId, newClaim()]));

  const { runs, alreadyStarted } = updateScoutState(ports, {
    verb: "start",
    compute: (state) => {
      const alreadyStarted = unique.filter((runId) => isInFlight(state[runId], startedAt));
      const runs = unique.filter((runId) => !alreadyStarted.includes(runId));
      const inFlight = countInFlight(state, startedAt);
      if (runs.length > 0 && inFlight + runs.length > maxRunsInFlight) {
        throw new RunLimitError(
          `Refusing to start ${runs.length} run(s): ${inFlight} already in flight, and at most ${maxRunsInFlight} may be.`,
        );
      }
      const cursors =
        runs.length === 0
          ? null
          : Object.fromEntries(
              runs.map((runId) => [
                runId,
                startedRunCursor({ previous: state[runId], startedAt, claim: claims[runId] ?? "" }),
              ]),
            );
      return { cursors, result: { runs, alreadyStarted } };
    },
  });
  return {
    status: "started",
    runs: runs.map((id) => {
      const claim = claims[id] ?? "";
      return { id, claim, evidenceBranch: evidenceBranchFor(claim) };
    }),
    ...(alreadyStarted.length > 0 ? { alreadyStarted } : {}),
    startedAt: startedAtIso,
  };
};

export type NextReport =
  | { status: "held"; reason: string }
  | { status: "idle"; scanTipSha: string }
  | { status: "started"; run: DueRun; claim: string; evidenceBranch: string };

/**
 * Claims the most overdue due run for the session that calls it, which then audits that run itself,
 * so a scheduled scout session starts its own work instead of waiting for a dispatcher to start it.
 * Starts nothing while the open `agent:ready` or `agent:proposed` backlog reaches its hold. When a
 * concurrent session claimed a listed run first, tries the next one, and reports `idle` when none
 * is left or concurrent claims filled the in-flight limit.
 */
export const startNextRun = (
  ports: ScoutPorts,
  { newClaim = () => randomUUID() }: { newClaim?: () => string } = {},
): NextReport => {
  const reason = scoutHoldReason({
    ready: ports.issues.listIssues({ state: "open", label: AGENT_LABELS.ready }).length,
    proposed: ports.issues.listIssues({ state: "open", label: AGENT_LABELS.proposed }).length,
  });
  if (reason) {
    return { status: "held", reason };
  }
  const due = buildDue(ports);
  if (due.status === "idle") {
    return due;
  }
  const idle = { status: "idle", scanTipSha: due.scanTipSha } as const;
  for (const run of due.runs) {
    let started: StartedRun | undefined;
    try {
      started = startRuns(ports, { runIds: [run.id], newClaim }).runs[0];
    } catch (error) {
      if (error instanceof RunLimitError) {
        return idle;
      }
      throw error;
    }
    if (started) {
      return {
        status: "started",
        run,
        claim: started.claim,
        evidenceBranch: started.evidenceBranch,
      };
    }
  }
  return idle;
};
