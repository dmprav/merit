import { errorMessage } from "../../cli.ts";

/** The repository every started session checks out, as `create_session` needs it. */
const SESSION_SOURCE_URL = "https://github.com/dmprav/merit";

/**
 * The models started sessions run on, named rather than inherited so a dispatcher on another model
 * cannot hand its own to them. A scout judges what is worth building, so it stays on Opus; a work
 * session or takeover coordinates the builder and the Opus reviewer its skill starts, so it runs on
 * Sonnet.
 */
const SCOUT_MODEL = "opus";
const WORK_MODEL = "sonnet";

/** One `create_session` call the dispatching agent makes, exactly as it passes it. */
export type CheckSession = {
  title: string;
  prompt: string;
  outcome_branch: string;
  tags: string[];
  source_url: string;
  model: string;
};

export type CheckReport = {
  sessions: CheckSession[];
  /** One line each for the maintainer: what the check could not do, or leaves to them. */
  notes: string[];
  /** The `issue:<n>` and `pr:<n>` tags of agent issues and pull requests closed in the last 48 hours. */
  closedTags: string[];
};

/**
 * What the check reads from and writes through the queue and scout commands. `queue.ts` wires the
 * real ones; the shapes list only what the check uses of each result.
 */
export type CheckSteps = {
  now: () => number;
  sweep: (apply: boolean) => { unmarked: number[] };
  stale: () => Array<{ number: number; headRefName: string }>;
  closedTags: () => string[];
  takePr: (number: number) => { status: string; dispatchedAt?: string };
  ready: () => { status: string; issues?: Array<{ number: number; title: string }> };
  take: (numbers: number[]) => {
    dispatchedAt: string;
    taken: number[];
    failed: Array<{ number: number; error: string }>;
  };
  /** Why no scout run starts this check, or nothing when runs may start. */
  scoutHold: () => string | undefined;
  scoutDue: () => { status: string; runs?: Array<{ id: string }> };
  scoutStart: (runIds: string[]) => { runs: Array<{ id: string; claim: string }> };
  desk: (apply: boolean) => {
    pin?: string;
    duplicates: number[];
    autoMergeSwitch: boolean;
    gatePassed: boolean;
  };
  /** Turns auto-merge on or off per pull request; `desk` is null when the desk step failed, which holds it all off. */
  autoMerge: (
    desk: { autoMergeSwitch: boolean; gatePassed: boolean } | null,
    apply: boolean,
  ) => string[];
};

const session = (
  title: string,
  prompt: string,
  outcomeBranch: string,
  tags: string[],
  model: string = WORK_MODEL,
): CheckSession => ({
  title,
  prompt,
  outcome_branch: outcomeBranch,
  tags: ["merit-agent", ...tags],
  source_url: SESSION_SOURCE_URL,
  model,
});

/** The branch a scout run pushes to: its id with `:` and `/` as `-`, then the claim's first 8 characters. */
const scoutBranch = (runId: string, claim: string): string =>
  `claude/scout-${runId.replaceAll(/[:/]/g, "-")}-${claim.slice(0, 8)}`;

/** Runs one step, reporting its failure as a note so the later steps still run. */
const attempt = <T>(notes: string[], what: string, step: () => T): T | null => {
  try {
    return step();
  } catch (error) {
    notes.push(`${what} failed: ${errorMessage(error)}`);
    return null;
  }
};

const takeoverSessions = (steps: CheckSteps, apply: boolean, notes: string[]): CheckSession[] => {
  const stale = attempt(notes, "stale", steps.stale) ?? [];
  const plannedAt = new Date(steps.now()).toISOString();
  return stale.flatMap(({ number, headRefName }) => {
    // Without `apply`, nothing reserves the pull request, so the check reports it as it would start.
    const taken = apply
      ? attempt(notes, `take-pr #${number}`, () => steps.takePr(number))
      : { status: "taken", dispatchedAt: plannedAt };
    return taken?.status === "taken"
      ? [
          session(
            `Take over PR #${number}`,
            `Follow .agents/tasks/work-session.md to take over PR #${number} dispatched at ${taken.dispatchedAt ?? plannedAt}`,
            headRefName,
            [`pr:${number}`],
          ),
        ]
      : [];
  });
};

const workSessions = (steps: CheckSteps, apply: boolean, notes: string[]): CheckSession[] => {
  const ready = attempt(notes, "ready", steps.ready);
  if (ready?.status !== "ready" || !ready.issues?.length) {
    return [];
  }
  const issues = ready.issues;
  const taken = apply
    ? attempt(notes, "take", () => steps.take(issues.map(({ number }) => number)))
    : {
        dispatchedAt: new Date(steps.now()).toISOString(),
        taken: issues.map((i) => i.number),
        failed: [],
      };
  taken?.failed.forEach(({ number, error }) => notes.push(`take #${number} failed: ${error}`));
  return issues
    .filter(({ number }) => taken?.taken.includes(number))
    .map(({ number, title }) =>
      session(
        `Issue #${number}: ${title}`,
        `Follow .agents/tasks/work-session.md for issue #${number} dispatched at ${taken?.dispatchedAt}`,
        `claude/issue-${number}`,
        [`issue:${number}`],
      ),
    );
};

const scoutSessions = (steps: CheckSteps, apply: boolean, notes: string[]): CheckSession[] => {
  const hold = attempt(notes, "scout hold", steps.scoutHold);
  if (hold) {
    notes.push(hold);
    return [];
  }
  const due = attempt(notes, "scout due", steps.scoutDue);
  const runIds = due?.status === "due" ? (due.runs ?? []).map(({ id }) => id) : [];
  if (runIds.length === 0) {
    return [];
  }
  if (!apply) {
    // A claim exists only once `start` records the run.
    return runIds.map((id) =>
      session(
        `Scout: ${id}`,
        `Follow .agents/tasks/scout.md run protocol for run ${id} with claim <claim>`,
        scoutBranch(id, "<claim>"),
        ["scout"],
        SCOUT_MODEL,
      ),
    );
  }
  const started = attempt(notes, "scout start", () => steps.scoutStart(runIds));
  return (started?.runs ?? []).map(({ id, claim }) =>
    session(
      `Scout: ${id}`,
      `Follow .agents/tasks/scout.md run protocol for run ${id} with claim ${claim}`,
      scoutBranch(id, claim),
      ["scout"],
      SCOUT_MODEL,
    ),
  );
};

/**
 * Settles the loop's stale state and decides which sessions to start, in the order the
 * [check](../../../.agents/tasks/check.md) always ran: sweep, takeovers, issues, scout runs, desk, auto-merge.
 * It starts no session itself, since only an agent can; it returns exactly the ones to create.
 * Each step's failure becomes a note and the later steps still run, because the next check repeats
 * them. Without `apply`, nothing is written: no sweep, reservation, scout start, or desk change,
 * so the sessions are those it would start.
 */
export const runCheck = (steps: CheckSteps, { apply }: { apply: boolean }): CheckReport => {
  const notes: string[] = apply ? [] : ["Dry run: nothing was written."];

  const swept = attempt(notes, "sweep", () => steps.sweep(apply));
  if (swept?.unmarked.length) {
    notes.push(
      `Issues labeled agent:in-progress without a dispatch marker: ${swept.unmarked.map((n) => `#${n}`).join(", ")}.`,
    );
  }

  const sessions = [
    ...takeoverSessions(steps, apply, notes),
    ...workSessions(steps, apply, notes),
    ...scoutSessions(steps, apply, notes),
  ];

  const desk = attempt(notes, "desk", () => steps.desk(apply));
  if (desk?.pin) {
    notes.push(desk.pin);
  }
  if (desk?.duplicates.length) {
    notes.push(`Duplicate agent desk issues: ${desk.duplicates.map((n) => `#${n}`).join(", ")}.`);
  }
  notes.push(...(attempt(notes, "auto-merge", () => steps.autoMerge(desk, apply)) ?? []));
  const closedTags = attempt(notes, "closed tags", steps.closedTags) ?? [];
  return { sessions, notes, closedTags };
};
