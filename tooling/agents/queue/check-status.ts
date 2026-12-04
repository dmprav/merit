import type { RestCheckRun, RestCommitStatus } from "../github.ts";

/** The check that aggregates every required CI job on a pull request. */
export const VERIFY_CHECK_NAME = "verify";

export type PrCheckStatus = {
  name: string;
  status: string;
  conclusion: string | null;
};

export type RawStatusCheckEntry = {
  name?: string;
  context?: string;
  status?: string;
  state?: string;
  conclusion?: string | null;
};

export const normalizeStatusCheckRollup = (
  rollup: readonly RawStatusCheckEntry[] | null | undefined,
): PrCheckStatus[] =>
  (rollup ?? []).map((check) => {
    const name = check.name ?? check.context ?? "unknown";
    if (check.status) {
      return {
        name,
        status: check.status.toUpperCase(),
        conclusion: check.conclusion ? check.conclusion.toUpperCase() : null,
      };
    }
    const normalizedState = check.state?.toUpperCase();
    const isPendingContext = normalizedState === "PENDING" || normalizedState === "EXPECTED";
    return {
      name,
      status: isPendingContext ? "IN_PROGRESS" : "COMPLETED",
      conclusion: isPendingContext
        ? null
        : (check.conclusion?.toUpperCase() ?? normalizedState ?? null),
    };
  });

/** Normalizes GitHub REST check-runs (keeping the latest rerun per name) and combined commit statuses. */
export const normalizeRestChecks = ({
  checkRuns,
  statuses,
}: {
  checkRuns: readonly RestCheckRun[];
  statuses: readonly RestCommitStatus[];
}): PrCheckStatus[] => {
  const latestByName = new Map<string, RestCheckRun>();
  for (const run of checkRuns) {
    const existing = latestByName.get(run.name);
    if (!existing || run.id > existing.id) {
      latestByName.set(run.name, run);
    }
  }
  const entries: RawStatusCheckEntry[] = [
    ...[...latestByName.values()].map((run) => ({
      name: run.name,
      status: run.status,
      conclusion: run.conclusion,
    })),
    ...statuses.map((status) => ({
      context: status.context,
      state: status.state,
    })),
  ];
  return normalizeStatusCheckRollup(entries);
};

const isPassingConclusion = (conclusion: string | null) =>
  conclusion === "SUCCESS" || conclusion === "SKIPPED" || conclusion === "NEUTRAL";

/** Whether the aggregate required check finished and did not pass. */
export const hasFailedRequiredCheck = (checks: readonly PrCheckStatus[]): boolean =>
  checks.some(
    (check) =>
      check.name === VERIFY_CHECK_NAME &&
      check.status === "COMPLETED" &&
      !isPassingConclusion(check.conclusion),
  );

/**
 * Whether the aggregate required check ran on the head and every result under its name (a check
 * run and a commit status can share it) finished with success; a skipped or neutral verify is no
 * evidence the verification ran.
 */
export const hasPassedRequiredCheck = (checks: readonly PrCheckStatus[]): boolean => {
  const verify = checks.filter((check) => check.name === VERIFY_CHECK_NAME);
  return (
    verify.length > 0 &&
    verify.every((check) => check.status === "COMPLETED" && check.conclusion === "SUCCESS")
  );
};
