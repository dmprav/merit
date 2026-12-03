import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

// git.ts, state-comments.ts and state-marker.ts reach only Node built-ins, so this file runs before dependencies are installed.
import { runGit } from "../git.ts";
import { REPO_ROOT } from "../paths.ts";
import { readStateHead, type StateCommentRecord } from "./scout/state-comments.ts";
import {
  readLegacyRecordsLastPrNumber,
  readRunsRecordsLastPrNumber,
  SCOUT_STATE_ISSUE_NUMBER,
  SCOUT_STATE_ISSUE_TITLE,
} from "./scout/state-marker.ts";

export const RETENTION_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const VERIFICATION_FILE_PATTERN = /^verifications\/(\d+)\.md$/;

export type VerificationRecordEntry = {
  path: string;
  prNumber: number;
  lastCommitMs: number;
};

export type PruneCliOptions = {
  pathsOnly: boolean;
  retentionDays: number;
  ref: string;
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const PRUNE_USAGE =
  "Usage: prune-verifications.ts [--paths] [--retention-days <days>] [--ref <revision>]";

// This file runs before dependencies are installed, so it uses `util.parseArgs` directly.
const readPruneFlags = (args: readonly string[]) => {
  try {
    return parseArgs({
      args: args[0] === "--" ? args.slice(1) : [...args],
      options: {
        paths: { type: "boolean" },
        "retention-days": { type: "string" },
        ref: { type: "string" },
      },
      strict: true,
    }).values;
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${PRUNE_USAGE}`, {
      cause: error,
    });
  }
};

/** Strictly validates CLI flags so typos or invalid retention values fail fast instead of failing open. */
export const parsePruneCliArgs = (args: readonly string[]): PruneCliOptions => {
  const values = readPruneFlags(args);
  const rawDays = values["retention-days"];
  const retentionDays = rawDays === undefined ? RETENTION_DAYS : Number(rawDays);
  if (
    rawDays !== undefined &&
    (!/^[1-9]\d*$/.test(rawDays) || !Number.isSafeInteger(retentionDays))
  ) {
    throw new Error(`--retention-days must be a positive integer (got "${rawDays}").`);
  }
  if (values.ref === "") {
    throw new Error("--ref must be a non-empty git revision.");
  }
  return { pathsOnly: values.paths ?? false, retentionDays, ref: values.ref ?? "HEAD" };
};

export const selectPrunableVerifications = ({
  records,
  lastScoutedPr,
  nowMs,
  retentionDays = RETENTION_DAYS,
}: {
  records: readonly VerificationRecordEntry[];
  lastScoutedPr: number | null;
  nowMs: number;
  retentionDays?: number;
}): string[] => {
  if (
    lastScoutedPr === null ||
    !Number.isSafeInteger(lastScoutedPr) ||
    lastScoutedPr <= 0 ||
    !Number.isFinite(nowMs) ||
    !Number.isFinite(retentionDays) ||
    retentionDays <= 0
  ) {
    return [];
  }
  const minAgeMs = retentionDays * MS_PER_DAY;
  const prunable: VerificationRecordEntry[] = [];
  for (const record of records) {
    const match = VERIFICATION_FILE_PATTERN.exec(record.path);
    if (!match?.[1]) {
      continue;
    }
    const parsedPr = Number.parseInt(match[1], 10);
    if (parsedPr !== record.prNumber || parsedPr > lastScoutedPr) {
      continue;
    }
    if (!Number.isFinite(record.lastCommitMs) || !(nowMs - record.lastCommitMs >= minAgeMs)) {
      continue;
    }
    prunable.push(record);
  }
  return prunable.toSorted((a, b) => a.prNumber - b.prNumber).map((entry) => entry.path);
};

/** A long paginated comment listing exceeds Node's 1 MiB default output buffer (same bound as `createGhExec`). */
const GH_MAX_BUFFER_BYTES = 32 * 1024 * 1024;

/** Runs `gh` in the repository and returns its standard output; tests replace it. */
export type GhRunner = (args: readonly string[]) => string;

export const runGh =
  (repoRoot: string): GhRunner =>
  (args) =>
    execFileSync("gh", args, {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: GH_MAX_BUFFER_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
    });

/** Every comment on the state issue, with the fields the state store reads. */
const fetchStateComments = (gh: GhRunner): StateCommentRecord[] => {
  const pages: unknown = JSON.parse(
    gh([
      "api",
      "--paginate",
      "--slurp",
      `repos/{owner}/{repo}/issues/${SCOUT_STATE_ISSUE_NUMBER}/comments?per_page=100`,
    ]),
  );
  if (!Array.isArray(pages)) {
    throw new Error(`Comments of issue #${SCOUT_STATE_ISSUE_NUMBER} did not come back as pages.`);
  }
  return pages.flat().flatMap((comment: unknown) =>
    isPlainRecord(comment) && typeof comment.id === "number"
      ? [
          {
            id: comment.id,
            body: typeof comment.body === "string" ? comment.body : "",
            authorAssociation:
              typeof comment.author_association === "string" ? comment.author_association : "",
          },
        ]
      : [],
  );
};

const fetchLegacyScoutStateBody = (gh: GhRunner): string => {
  const parsed: unknown = JSON.parse(
    gh(["api", `repos/{owner}/{repo}/issues/${SCOUT_STATE_ISSUE_NUMBER}`]),
  );
  if (
    !isPlainRecord(parsed) ||
    parsed.state !== "open" ||
    parsed.title !== SCOUT_STATE_ISSUE_TITLE ||
    typeof parsed.body !== "string"
  ) {
    throw new Error(
      `Pinned scout state issue #${SCOUT_STATE_ISSUE_NUMBER} must be open with title "${SCOUT_STATE_ISSUE_TITLE}".`,
    );
  }
  return parsed.body;
};

/**
 * The last verification record pull request the `records` run read: its cursor in the head of the
 * state comments on the state issue, or, only while no state comment exists, in the legacy marker
 * in the issue's body. A cursor the scout would reject is not trusted.
 */
export const readLastScoutedPr = (gh: GhRunner): number | null => {
  const head = readStateHead(fetchStateComments(gh));
  return head === null
    ? readLegacyRecordsLastPrNumber(fetchLegacyScoutStateBody(gh))
    : readRunsRecordsLastPrNumber(head.state);
};

const listTrackedVerificationRecords = (
  repoRoot: string,
  ref: string,
): VerificationRecordEntry[] => {
  const tracked = runGit(repoRoot, ["ls-tree", "-r", "--name-only", ref, "--", "verifications"])
    .split(/\r?\n/)
    .filter(Boolean);

  const records: VerificationRecordEntry[] = [];
  for (const filePath of tracked) {
    const match = VERIFICATION_FILE_PATTERN.exec(filePath);
    if (!match?.[1]) {
      continue;
    }
    const prNumber = Number.parseInt(match[1], 10);
    const epochSecondsRaw = runGit(repoRoot, [
      "log",
      "-1",
      "--format=%ct",
      ref,
      "--",
      filePath,
    ]).trim();
    const epochSeconds = Number.parseInt(epochSecondsRaw, 10);
    if (!Number.isSafeInteger(epochSeconds) || epochSeconds <= 0) {
      continue;
    }
    records.push({
      path: filePath,
      prNumber,
      lastCommitMs: epochSeconds * 1000,
    });
  }
  return records;
};

export const readPrunePlan = ({
  repoRoot,
  gh,
  ref,
  retentionDays = RETENTION_DAYS,
}: {
  repoRoot: string;
  gh: GhRunner;
  ref: string;
  retentionDays?: number;
}) => {
  const lastScoutedPr = readLastScoutedPr(gh);
  const records = listTrackedVerificationRecords(repoRoot, ref);
  const prunable = selectPrunableVerifications({
    records,
    lastScoutedPr,
    nowMs: Date.now(),
    retentionDays,
  });

  return { ref, lastScoutedPr, retentionDays, prunable };
};

const runCli = () => {
  const { pathsOnly, retentionDays, ref } = parsePruneCliArgs(process.argv.slice(2));
  const plan = readPrunePlan({
    repoRoot: REPO_ROOT,
    gh: runGh(REPO_ROOT),
    ref,
    retentionDays,
  });

  if (pathsOnly) {
    for (const filePath of plan.prunable) {
      console.log(filePath);
    }
    return;
  }

  console.log(JSON.stringify(plan, null, 2));
};

if (import.meta.main) {
  runCli();
}
