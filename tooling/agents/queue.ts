import { readFileSync } from "node:fs";

import { REPO_ROOT } from "../paths.ts";
import { AGENT_LABELS } from "../verification/agent-policy.ts";
import { type ChangedFile, readChangedFiles } from "../verification/verification-record.ts";
import {
  type GitHubRestClient,
  createGhExec,
  createGitHubRestClient,
  resolveRepoIdentity,
} from "./github.ts";
import { type QueueCommandName, type QueueCommandOf, parseQueueArgs } from "./queue/arguments.ts";
import { applyAutoMerge } from "./queue/auto-merge-apply.ts";
import { type CheckReport, runCheck } from "./queue/check.ts";
import { readIssue } from "./queue/dispatch-state.ts";
import { takePr, buildReadyReport, takeIssues } from "./queue/dispatch.ts";
import { openAgentPr } from "./queue/open-pr.ts";
import { findStalePrs, closedAgentTags } from "./queue/stale.ts";
import { sweepDispatches } from "./queue/sweep.ts";
import { updateDesk, escalate } from "./queue/update-desk.ts";

export {
  MAX_OPEN_AGENT_PRS,
  DISPATCH_TIMEOUT_HOURS,
  formatDispatchComment,
  latestDispatchMs,
  currentDispatch,
  areasOfIssue,
} from "./queue/dispatch-state.ts";
export {
  HUMAN_COMMENT_WAIT_HOURS,
  closedAgentTags,
  type StalePr,
  findStalePrs,
} from "./queue/stale.ts";
export { type SweepReport, rejectionReasonFor, sweepDispatches } from "./queue/sweep.ts";
export {
  type PrCheckStatus,
  type RawStatusCheckEntry,
  normalizeStatusCheckRollup,
  normalizeRestChecks,
  hasFailedRequiredCheck,
  hasPassedRequiredCheck,
} from "./queue/check-status.ts";
export {
  isDispatchable,
  type DispatchableIssue,
  type ReadyReport,
  selectDispatchableIssues,
  type TakeReport,
  takeIssues,
  type TakePrReport,
  takePr,
} from "./queue/dispatch.ts";
export { reviewLabelFor, type OpenPrOutcome, openAgentPr } from "./queue/open-pr.ts";
export { latestEscalationReason, type DeskReport, updateDesk } from "./queue/update-desk.ts";
export { applyAutoMerge } from "./queue/auto-merge-apply.ts";
export { type QueueCommandName, type QueueCommand, parseQueueArgs } from "./queue/arguments.ts";

/** The GitHub operations and side effects a queue command may use. */
export type QueueDeps = {
  client: GitHubRestClient;
  now: () => number;
  readFile: (path: string) => string;
  /** Lists what the local branch `head`, the one `open-pr` publishes, changes from `origin/<base>`. */
  changedFiles: (base: string, head: string) => ChangedFile[];
  /** Writes a diagnostic line to standard error. */
  warn: (line: string) => void;
};

/** Why auto-merge is held back for every pull request, or null when the switch is on and the gate passed. */
const autoMergeBlockedBy = (desk: { autoMergeSwitch: boolean; gatePassed: boolean } | null) =>
  desk?.autoMergeSwitch !== true
    ? `the desk issue does not carry ${AGENT_LABELS.autoMerge}`
    : desk.gatePassed
      ? null
      : "the Tier 1 gate has not passed";

/**
 * Everything the scheduled check does except starting sessions, in the order its protocol always
 * ran. Scout runs are not part of it: each scheduled scout session claims its own with `scout.ts next`.
 */
const runDispatchCheck = (
  { apply }: { apply: boolean },
  { client, now, warn }: QueueDeps,
): CheckReport =>
  runCheck(
    {
      now,
      sweep: (applied) => sweepDispatches(client, { apply: applied, nowMs: now() }),
      stale: () => findStalePrs(client, now(), warn),
      takePr: (number, takeoverCommentId) =>
        takePr(client, number, now(), { expectedCommentId: takeoverCommentId }),
      closedTags: () => closedAgentTags(client, now()),
      ready: () => buildReadyReport(client),
      take: (numbers) => takeIssues(client, numbers, now()),
      desk: (applied) => updateDesk(client, { apply: applied, nowMs: now() }),
      autoMerge: (state, applied) =>
        applyAutoMerge(client, { apply: applied, blockedBy: autoMergeBlockedBy(state) }),
    },
    { apply },
  );

type QueueCommandHandler<C extends QueueCommandName> = {
  /** Prints the result as indented JSON for agents to read, rather than one line for logs. */
  pretty?: true;
  run: (command: QueueCommandOf<C>, deps: QueueDeps) => unknown;
};

const QUEUE_COMMANDS: { [C in QueueCommandName]: QueueCommandHandler<C> } = {
  issue: { pretty: true, run: ({ issueNumber }, { client }) => readIssue(client, issueNumber) },
  ready: { pretty: true, run: (_command, { client }) => buildReadyReport(client) },
  take: {
    run: ({ issueNumbers }, { client, now }) => takeIssues(client, issueNumbers, now()),
  },
  "take-pr": { run: ({ prNumber }, { client, now }) => takePr(client, prNumber, now()) },
  sweep: {
    pretty: true,
    run: ({ apply }, { client, now }) => sweepDispatches(client, { apply, nowMs: now() }),
  },
  stale: {
    pretty: true,
    run: (_command, { client, now, warn }) => ({
      prs: findStalePrs(client, now(), warn).map(
        ({ takeoverCommentId: _takeoverCommentId, ...pr }) => pr,
      ),
    }),
  },
  desk: {
    pretty: true,
    run: ({ apply }, { client, now }) => updateDesk(client, { apply, nowMs: now() }),
  },
  check: { pretty: true, run: (command, deps) => runDispatchCheck(command, deps) },
  "auto-merge": {
    pretty: true,
    run: ({ apply, prNumber, mergeOnly }, { client, now }) => {
      const desk = updateDesk(client, { apply: false, nowMs: now() });
      return {
        notes: applyAutoMerge(client, {
          apply,
          blockedBy: autoMergeBlockedBy(desk),
          mergeOnly,
          ...(prNumber === undefined ? {} : { prNumber }),
        }),
      };
    },
  },
  "open-pr": {
    run: (
      { title, head, base, bodyFile, body, dispatchedAt },
      { client, readFile, changedFiles, warn },
    ) =>
      openAgentPr(
        client,
        {
          title,
          head,
          base,
          body: bodyFile ? readFile(bodyFile) : body,
          ...(dispatchedAt === undefined ? {} : { dispatchedAt }),
        },
        changedFiles(base, head),
        warn,
      ),
  },
  escalate: {
    run: ({ targetNumber, reason }, { client }) => {
      escalate(client, targetNumber, reason);
      return { status: "escalated", number: targetNumber };
    },
  },
};

/** Runs a parsed queue command and returns the JSON line or document it prints. */
export const runQueueCommand = <C extends QueueCommandName>(
  command: QueueCommandOf<C>,
  deps: QueueDeps,
): string => {
  const handler: QueueCommandHandler<C> = QUEUE_COMMANDS[command.command];
  const result = handler.run(command, deps);
  return handler.pretty ? JSON.stringify(result, null, 2) : JSON.stringify(result);
};

const runCli = () => {
  const command = parseQueueArgs(process.argv.slice(2));
  const client = createGitHubRestClient({ repoRoot: REPO_ROOT });
  if (command.command === "auto-merge") {
    // The local entry point can cancel an existing native merge through GitHub directly.
    // The cloud dispatcher retains its REST proxy because it cannot call GraphQL.
    client.disableAutoMerge = (number) => {
      const { owner, name } = resolveRepoIdentity(REPO_ROOT);
      createGhExec({ repoRoot: REPO_ROOT })([
        "pr",
        "merge",
        String(number),
        "--disable-auto",
        "--repo",
        `github.com/${owner}/${name}`,
      ]);
    };
  }
  const output = runQueueCommand(command, {
    client,
    now: Date.now,
    readFile: (path) => readFileSync(path, "utf8"),
    changedFiles: (base, head) => readChangedFiles(REPO_ROOT, `origin/${base}...${head}`),
    warn: console.error,
  });
  console.log(output);
};

if (import.meta.main) {
  runCli();
}
