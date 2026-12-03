import { resolve } from "node:path";

import { z } from "zod";

import { openCheckpoint } from "./checkpoint.ts";
import { fingerprint } from "./fingerprint.ts";
import {
  remainingTrials,
  sameTrialPlan,
  type trialIdentity,
  type validateCohort,
} from "./report.ts";

const terminalStatus = z.union([z.literal(401), z.literal(402), z.literal(403), z.literal(429)]);

export const terminalProviderStatus = (status: number | null | undefined) => {
  const parsed = terminalStatus.safeParse(status);
  return parsed.data;
};

export const resumePath = (
  repository: string,
  file: string,
  positionals: string[],
  options: object,
) => {
  if (!file || positionals.length || Object.keys(options).length !== 1) {
    throw new Error(
      "Use only --resume REPORT.json to continue with the report's original options.",
    );
  }
  return resolve(repository, file);
};

type Trial = z.infer<typeof trialIdentity>;

type TerminalStatus = z.infer<typeof terminalStatus>;

type Recovery = {
  suite: string;
  sourceHash: string;
  planHash: string;
  stopped?: { result: Trial; httpStatus: TerminalStatus };
};

type Report = Parameters<typeof validateCohort>[0] & {
  head: string;
  casesHash: string;
  subjectHash: string;
  subject: { mode: "scripted" | "live" };
  recovery?: Recovery;
};

export const recoveryIdentity = <Suite extends string>(
  suite: Suite,
  sourceHash: string,
  { selected, trials }: Pick<Report, "selected" | "trials">,
) => ({ suite, sourceHash, planHash: fingerprint({ selected, trials }) });

export const recoverySchema = <Suite extends string, Result extends z.ZodType>(
  suite: Suite,
  result: Result,
) =>
  z.object({
    suite: z.literal(suite),
    sourceHash: z.hash("sha256"),
    planHash: z.hash("sha256"),
    stopped: z.object({ result, httpStatus: terminalStatus }).optional(),
  });

export const validateRecovery = <Result extends Trial>(
  report: Report,
  stopped: { result: Result; httpStatus: TerminalStatus } | undefined,
  label: string,
  stoppedStatus: (result: Result) => number | undefined,
) => {
  if (!stopped) {
    return;
  }
  const next = remainingTrials(report)[0];
  if (
    report.complete ||
    report.subject.mode !== "live" ||
    next?.id !== stopped.result.id ||
    next.trial !== stopped.result.trial ||
    stoppedStatus(stopped.result) !== stopped.httpStatus
  ) {
    throw new Error(`Invalid stopped trial in eval report: ${label}`);
  }
};

type Identity = Pick<Report, "head" | "casesHash" | "subjectHash" | "selected" | "trials"> & {
  recovery: Pick<Recovery, "sourceHash" | "planHash">;
};

export const resumeCheckpoint = <Saved extends Report>(
  path: string,
  parse: (data: unknown, label: string) => Saved,
  identity: (report: Saved) => Identity,
) =>
  openCheckpoint(path, {
    resume: (data) => {
      const report = parse(data, path);
      if (report.complete || !report.recovery) {
        throw new Error(`Resume requires an incomplete report with recovery metadata: ${path}`);
      }
      const expected = identity(report);
      if (
        report.head !== expected.head ||
        report.casesHash !== expected.casesHash ||
        report.subjectHash !== expected.subjectHash ||
        report.recovery.sourceHash !== expected.recovery.sourceHash ||
        report.recovery.planHash !== expected.recovery.planHash ||
        !sameTrialPlan(report, expected)
      ) {
        throw new Error(
          `Resume requires the original worktree, cases, trial count and runner: ${path}`,
        );
      }
      return report;
    },
  });

type Checkpoint<Saved> = Awaited<ReturnType<typeof openCheckpoint<Saved>>>;

type Execute<Saved extends Report> = (trial: Trial) => Promise<Saved["results"][number]>;

/** Leave a terminal provider failure outside the saved trial cohort so resume retries it. */
export const finishCheckpoint = async <Saved extends Report>(
  checkpoint: Checkpoint<Saved>,
  path: string,
  prepare: (report: Saved) => Execute<Saved> | Promise<Execute<Saved>>,
  stoppedStatus: (result: Saved["results"][number]) => TerminalStatus | undefined,
) => {
  const { report, save, close } = checkpoint;
  try {
    const recovery = report.recovery;
    if (!recovery) {
      throw new Error(`Missing eval recovery metadata: ${path}`);
    }
    const pending = remainingTrials(report);
    if (pending.length) {
      const execute = await prepare(report);
      for (const trial of pending) {
        const result = await execute(trial);
        const httpStatus = report.subject.mode === "live" ? stoppedStatus(result) : undefined;
        if (httpStatus !== undefined) {
          recovery.stopped = { result, httpStatus };
          await save(report);
          const quoted = `'${path.replaceAll("'", "'\\''")}'`;
          console.error(`Stopped at ${trial.id}/${trial.trial} after provider HTTP ${httpStatus}.`);
          console.error(`Resume with vp run eval ${recovery.suite} --resume ${quoted}`);
          return false;
        }
        report.results.push(result);
        delete recovery.stopped;
        await save(report);
      }
    }
    report.complete = true;
    await save(report);
    return true;
  } finally {
    await close();
  }
};
