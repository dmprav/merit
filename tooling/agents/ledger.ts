import { parseCliArgs, parseWholeNumber, stripLeadingSeparator } from "../cli.ts";
import { REPO_ROOT } from "../paths.ts";
import {
  validateLedgerRunId,
  DEFAULT_TAIL_LIMIT,
  type LedgerEntry,
  type LedgerLogResult,
  type LedgerTailResult,
  type LedgerSummary,
} from "./ledger/rows.ts";
import {
  validateLedgerSlug,
  appendLedgerEntry,
  tailLedger,
  summarizeLedger,
} from "./ledger/store.ts";

export {
  LEDGER_SLUG_PATTERN,
  MAX_LEDGER_SLUG_LENGTH,
  DEFAULT_TAIL_LIMIT,
  SUMMARY_LATEST_LIMIT,
  LEDGER_COLUMNS,
  LEDGER_HEADER,
  ledgerEntrySchema,
  type LedgerEntry,
  ledgerLogResultSchema,
  type LedgerLogResult,
  ledgerTailResultSchema,
  type LedgerTailResult,
  ledgerRunSummarySchema,
  type LedgerRunSummary,
  ledgerSummarySchema,
  type LedgerSummary,
  validateLedgerRunId,
  sanitizeLedgerCell,
  formatLedgerRow,
  parseLedgerTsv,
} from "./ledger/rows.ts";
export {
  type LedgerLockOptions,
  type LedgerLogInput,
  validateLedgerSlug,
  ledgerPathForSlug,
  resolveLedgerFilePath,
  ledgerLockPathForFile,
  withLedgerLock,
  appendLedgerEntry,
  readLedgerEntries,
  tailLedger,
  summarizeLedger,
} from "./ledger/store.ts";

export type LedgerLogCliOptions = {
  slug?: string;
  file?: string;
  runId: string;
  phase: string;
  decision: string;
  why: string;
  evidence?: string;
  result?: string;
  ts?: string;
  json: boolean;
};

export type LedgerTailCliOptions = {
  slug?: string;
  file?: string;
  limit: number;
  json: boolean;
};

export type LedgerSummaryCliOptions = {
  slug?: string;
  file?: string;
  json: boolean;
};

const COMMAND_USAGE = {
  log: "(--slug <slug> | --file <path>) --run-id <id> --phase <phase> --decision <decision> --why <why> [--evidence <evidence>] [--result <result>] [--ts <iso>] [--json]",
  tail: "(--slug <slug> | --file <path>) [--limit <n>] [--json]",
  summary: "(--slug <slug> | --file <path>) [--json]",
} as const;

const TARGET_OPTIONS = {
  slug: { type: "string" },
  file: { type: "string" },
  json: { type: "boolean" },
} as const;

const ledgerUsage = (command: keyof typeof COMMAND_USAGE) =>
  `Usage: agent:ledger ${command} ${COMMAND_USAGE[command]}`;

const requireTarget = ({ slug, file }: { slug?: string; file?: string }) => {
  if (!slug && !file) {
    throw new Error("Missing --slug <slug> (or --file <path>).");
  }
  if (slug !== undefined) {
    validateLedgerSlug(slug);
  }
  return { slug, file };
};

const requireOption = (value: string | undefined, option: string): string => {
  if (!value) {
    throw new Error(`Missing required option --${option} <${option}>.`);
  }
  return value;
};

export const parseLogArgs = (args: readonly string[]): LedgerLogCliOptions => {
  const { values } = parseCliArgs(args, {
    options: {
      ...TARGET_OPTIONS,
      "run-id": { type: "string" },
      phase: { type: "string" },
      decision: { type: "string" },
      why: { type: "string" },
      evidence: { type: "string" },
      result: { type: "string" },
      ts: { type: "string" },
    },
    usage: ledgerUsage("log"),
  });
  const target = requireTarget(values);
  const runId = values["run-id"];
  if (runId === undefined) {
    throw new Error("Missing required option --run-id <id>.");
  }
  return {
    ...target,
    runId: validateLedgerRunId(runId),
    phase: requireOption(values.phase, "phase"),
    decision: requireOption(values.decision, "decision"),
    why: requireOption(values.why, "why"),
    evidence: values.evidence,
    result: values.result,
    ts: values.ts,
    json: values.json ?? false,
  };
};

export const parseTailArgs = (args: readonly string[]): LedgerTailCliOptions => {
  const { values } = parseCliArgs(args, {
    options: { ...TARGET_OPTIONS, limit: { type: "string" } },
    usage: ledgerUsage("tail"),
  });
  return {
    ...requireTarget(values),
    limit:
      values.limit === undefined ? DEFAULT_TAIL_LIMIT : parseWholeNumber(values.limit, "--limit"),
    json: values.json ?? false,
  };
};

export const parseSummaryArgs = (args: readonly string[]): LedgerSummaryCliOptions => {
  const { values } = parseCliArgs(args, { options: TARGET_OPTIONS, usage: ledgerUsage("summary") });
  return { ...requireTarget(values), json: values.json ?? false };
};

const formatEntryLine = (entry: LedgerEntry): string => {
  const details = [
    `[${entry.ts}] (${entry.run_id} / ${entry.phase}) ${entry.decision} — ${entry.why}`,
  ];
  if (entry.evidence) {
    details.push(`evidence=${entry.evidence}`);
  }
  if (entry.result) {
    details.push(`result=${entry.result}`);
  }
  return details.join(" | ");
};

export const formatLogOutput = (result: LedgerLogResult): string => {
  const lines = [
    `${result.created ? "Created" : "Appended to"} decision ledger "${result.file}" (${result.appended.length} row${result.appended.length === 1 ? "" : "s"}).`,
  ];
  if (result.resumed && result.previousRunId) {
    lines.push(`  resumed from run_id: ${result.previousRunId}`);
  }
  for (const row of result.appended) {
    lines.push(`  ${formatEntryLine(row)}`);
  }
  return lines.join("\n");
};

export const formatTailOutput = (result: LedgerTailResult): string => {
  if (!result.exists) {
    return `No decision ledger found at "${result.file}".`;
  }
  if (result.entries.length === 0) {
    return `Decision ledger "${result.file}" has no entries.`;
  }
  const header = `Showing last ${result.entries.length} of ${result.totalEntries} entries from "${result.file}":`;
  return [header, ...result.entries.map((entry) => `  ${formatEntryLine(entry)}`)].join("\n");
};

const formatDecisionBullet = (entry: LedgerEntry): string => {
  const parts = [`[${entry.phase}] ${entry.decision} — ${entry.why}`];
  if (entry.result) {
    parts.push(`(${entry.result})`);
  }
  if (entry.evidence) {
    parts.push(`[evidence: ${entry.evidence}]`);
  }
  return parts.join(" ");
};

export const formatSummaryOutput = (summary: LedgerSummary): string => {
  if (!summary.exists) {
    return `No decision ledger found at "${summary.file}".`;
  }
  const lines = [
    `Decision ledger summary: "${summary.file}"`,
    `  entries: ${summary.totalEntries}`,
    `  runs (${summary.runs.length}): ${
      summary.runs.length === 0
        ? "none"
        : summary.runs
            .map((run) => `${run.run_id} (${run.entryCount}, ${run.firstTs}..${run.lastTs})`)
            .join(", ")
    }`,
  ];

  const phasePairs = Object.entries(summary.phaseCounts);
  if (phasePairs.length > 0) {
    lines.push(`  phases:  ${phasePairs.map(([k, v]) => `${k}=${v}`).join(", ")}`);
  }
  const resultPairs = Object.entries(summary.resultCounts);
  if (resultPairs.length > 0) {
    lines.push(`  results: ${resultPairs.map(([k, v]) => `${k}=${v}`).join(", ")}`);
  }

  if (summary.decisions.length > 0) {
    lines.push("  decisions:");
    for (const entry of summary.decisions) {
      lines.push(`    - ${formatDecisionBullet(entry)}`);
    }
  } else {
    lines.push("  decisions: none");
  }

  return lines.join("\n");
};

const USAGE_TEXT = [
  "Usage: vp run agent:ledger -- <command> [options]",
  "",
  "Commands:",
  `  log      ${COMMAND_USAGE.log}`,
  `  tail     ${COMMAND_USAGE.tail}`,
  `  summary  ${COMMAND_USAGE.summary}`,
].join("\n");

export const executeLedgerCli = async (
  rawArgs: readonly string[],
  context: { repoRoot?: string; cwd?: string; now?: () => Date } = {},
): Promise<string> => {
  const args = stripLeadingSeparator(rawArgs);
  const [command, ...rest] = args;

  if (!command || command === "help" || command === "--help" || command === "-h") {
    return USAGE_TEXT;
  }

  if (command === "log") {
    const options = parseLogArgs(rest);
    const result = await appendLedgerEntry({
      slug: options.slug,
      file: options.file,
      runId: options.runId,
      phase: options.phase,
      decision: options.decision,
      why: options.why,
      evidence: options.evidence,
      result: options.result,
      ts: options.ts,
      repoRoot: context.repoRoot,
      cwd: context.cwd,
      now: context.now,
    });
    return options.json ? JSON.stringify(result, null, 2) : formatLogOutput(result);
  }

  if (command === "tail") {
    const options = parseTailArgs(rest);
    const result = tailLedger({
      slug: options.slug,
      file: options.file,
      limit: options.limit,
      repoRoot: context.repoRoot,
      cwd: context.cwd,
    });
    return options.json ? JSON.stringify(result, null, 2) : formatTailOutput(result);
  }

  if (command === "summary") {
    const options = parseSummaryArgs(rest);
    const result = summarizeLedger({
      slug: options.slug,
      file: options.file,
      repoRoot: context.repoRoot,
      cwd: context.cwd,
    });
    return options.json ? JSON.stringify(result, null, 2) : formatSummaryOutput(result);
  }

  throw new Error(`Unknown ledger command "${command}". Expected "log", "tail", or "summary".`);
};

const runCli = async () => {
  const output = await executeLedgerCli(process.argv.slice(2), {
    repoRoot: REPO_ROOT,
    cwd: process.cwd(),
  });
  console.log(output);
};

if (import.meta.main) {
  await runCli();
}
