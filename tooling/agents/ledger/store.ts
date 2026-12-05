import { randomUUID } from "node:crypto";
import {
  realpathSync,
  lstatSync,
  readlinkSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  mkdirSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { resolve, dirname, basename, join, sep } from "node:path";

import { sha256HexSync } from "@merit/crypto/node";

import { errorMessage } from "../../cli.ts";
import { REPO_ROOT } from "../../paths.ts";
import { type FileLockOptions, getErrnoCode, withFileLock } from "../file-lock.ts";
import {
  MAX_LEDGER_SLUG_LENGTH,
  LEDGER_SLUG_PATTERN,
  type LedgerEntry,
  type LedgerLogResult,
  validateTimestamp,
  ledgerEntrySchema,
  validateLedgerRunId,
  requireSanitizedCell,
  sanitizeLedgerCell,
  LEDGER_HEADER,
  formatLedgerRow,
  ledgerLogResultSchema,
  parseLedgerTsv,
  DEFAULT_TAIL_LIMIT,
  type LedgerTailResult,
  ledgerTailResultSchema,
  type LedgerSummary,
  ledgerSummarySchema,
  summarizeRuns,
  countValues,
  SUMMARY_LATEST_LIMIT,
} from "./rows.ts";

const MAX_SYMLINK_HOPS = 40;

const DEFAULT_LEDGER_LOCK_INITIAL_DELAY_MS = 15;
const DEFAULT_LEDGER_LOCK_MAX_DELAY_MS = 150;
// Ledger paths may never enter this directory, so a lock path cannot name another ledger.
const LEDGER_LOCK_DIRECTORY = ".ledger-locks";
const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export type LedgerLockOptions = Pick<
  FileLockOptions,
  "timeoutMs" | "staleMs" | "initialDelayMs" | "maxDelayMs"
>;

export type LedgerLogInput = {
  slug?: string;
  file?: string;
  runId: string;
  phase: string;
  decision: string;
  why: string;
  evidence?: string;
  result?: string;
  ts?: string;
  repoRoot?: string;
  cwd?: string;
  now?: () => Date;
  lockOptions?: LedgerLockOptions;
};

export const validateLedgerSlug = (slug: string): string => {
  if (!slug || slug.length > MAX_LEDGER_SLUG_LENGTH || !LEDGER_SLUG_PATTERN.test(slug)) {
    throw new Error(
      `Invalid ledger slug "${slug}". Use lowercase alphanumeric characters and single hyphens (1-${MAX_LEDGER_SLUG_LENGTH} chars, e.g. "feat-auth").`,
    );
  }
  return slug;
};

/** Returns the real path of `path`, or null when it does not exist; other failures throw. */
const realpathIfExists = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch (error) {
    if (getErrnoCode(error) === "ENOENT") {
      return null;
    }
    throw error;
  }
};

/** Returns the absolute target of a symlink at `path`, or null when `path` is not a readable symlink. */
const followSymlinkOnce = (path: string): string | null => {
  try {
    return lstatSync(path).isSymbolicLink() ? resolve(dirname(path), readlinkSync(path)) : null;
  } catch {
    return null;
  }
};

/**
 * Canonicalizes a path that does not exist yet. A dangling symlink at the path or an ancestor (such
 * as an alias to a not-yet-created ledger) is followed; otherwise the nearest existing ancestor is
 * canonicalized and the missing trailing segments are kept.
 */
const canonicalizeMissingPath = (absolute: string, depth: number): string => {
  const followLink = (path: string) => (depth < MAX_SYMLINK_HOPS ? followSymlinkOnce(path) : null);

  const linkTarget = followLink(absolute);
  if (linkTarget !== null) {
    return canonicalizeLedgerPath(linkTarget, depth + 1);
  }
  const trailingSegments: string[] = [];
  for (let current = absolute; dirname(current) !== current;) {
    trailingSegments.unshift(basename(current));
    current = dirname(current);
    const realAncestor = realpathIfExists(current);
    if (realAncestor !== null) {
      return join(realAncestor, ...trailingSegments);
    }
    const ancestorTarget = followLink(current);
    if (ancestorTarget !== null) {
      return canonicalizeLedgerPath(join(ancestorTarget, ...trailingSegments), depth + 1);
    }
  }
  return absolute;
};

/** Resolves symlinks in a ledger path, even one that does not exist yet, so aliases share one lock. */
const canonicalizeLedgerPath = (targetPath: string, depth = 0): string => {
  const absolute = resolve(targetPath);
  try {
    return realpathIfExists(absolute) ?? canonicalizeMissingPath(absolute, depth);
  } catch {
    // A path that cannot be inspected is used as given.
    return absolute;
  }
};

export const ledgerPathForSlug = (slug: string, repoRoot = REPO_ROOT): string =>
  join(repoRoot, ".tmp", "ledgers", `${validateLedgerSlug(slug)}.tsv`);

const rejectReservedLockPath = (filePath: string, rawFile: string): string => {
  if (filePath.split(sep).includes(LEDGER_LOCK_DIRECTORY)) {
    throw new Error(
      `Invalid ledger file path "${rawFile}": "${LEDGER_LOCK_DIRECTORY}" directories are reserved for ledger locks.`,
    );
  }
  return filePath;
};

export const resolveLedgerFilePath = ({
  slug,
  file,
  repoRoot = REPO_ROOT,
  cwd = process.cwd(),
}: {
  slug?: string;
  file?: string;
  repoRoot?: string;
  cwd?: string;
}): string => {
  const validatedSlug = slug !== undefined ? validateLedgerSlug(slug) : undefined;
  if (file !== undefined) {
    const trimmed = file.trim();
    if (!trimmed || trimmed.includes("\0")) {
      throw new Error(`Invalid ledger file path "${file}".`);
    }
    return rejectReservedLockPath(canonicalizeLedgerPath(resolve(cwd, trimmed)), file);
  }
  if (!validatedSlug) {
    throw new Error("Missing --slug <slug> (or --file <path>).");
  }
  return canonicalizeLedgerPath(join(repoRoot, ".tmp", "ledgers", `${validatedSlug}.tsv`));
};

const LEDGER_LOCK_NAME_PREFIX_LENGTH = 48;

/**
 * Lock basenames stay bounded (a readable prefix plus a hash of the canonical ledger path), so a
 * ledger whose own name is near the filesystem limit can still be locked and staged.
 */
export const ledgerLockPathForFile = (filePath: string): string => {
  const prefix = basename(filePath).slice(0, LEDGER_LOCK_NAME_PREFIX_LENGTH);
  const digest = sha256HexSync(filePath).slice(0, 16);
  return join(dirname(filePath), LEDGER_LOCK_DIRECTORY, `${prefix}-${digest}.lock`);
};

export const withLedgerLock = async <T>(
  filePath: string,
  operation: () => Promise<T> | T,
  options: LedgerLockOptions = {},
): Promise<T> =>
  withFileLock(ledgerLockPathForFile(canonicalizeLedgerPath(filePath)), operation, {
    label: "decision ledger",
    timeoutMs: options.timeoutMs,
    staleMs: options.staleMs,
    initialDelayMs: options.initialDelayMs ?? DEFAULT_LEDGER_LOCK_INITIAL_DELAY_MS,
    maxDelayMs: options.maxDelayMs ?? DEFAULT_LEDGER_LOCK_MAX_DELAY_MS,
  });

const writeFileAtomically = (filePath: string, content: string): void => {
  // Short fixed-length basename in the destination directory so the final rename stays atomic.
  const tempPath = join(dirname(filePath), `.ledger-${randomUUID()}.tmp`);
  try {
    // Owner-only like the lockfile; the unique temp path guarantees the mode applies on creation.
    writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(tempPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Temp file was never created or already moved/removed.
    }
    throw error;
  }
};

/** Decodes ledger bytes strictly so invalid UTF-8 is reported instead of rewritten as U+FFFD. */
const decodeLedgerBytes = (bytes: Uint8Array, filePath: string): string => {
  try {
    return strictUtf8Decoder.decode(bytes);
  } catch (error) {
    throw new Error(`Malformed decision ledger at "${filePath}": file is not valid UTF-8.`, {
      cause: error,
    });
  }
};

const isResumeStartRow = (entry: LedgerEntry): boolean =>
  entry.phase.toLowerCase() === "resume" && entry.decision.toLowerCase() === "start";

export const appendLedgerEntry = async (input: LedgerLogInput): Promise<LedgerLogResult> => {
  const filePath = resolveLedgerFilePath({
    slug: input.slug,
    file: input.file,
    repoRoot: input.repoRoot,
    cwd: input.cwd,
  });

  const ts =
    input.ts !== undefined
      ? validateTimestamp(input.ts)
      : (input.now?.() ?? new Date()).toISOString();
  const entry: LedgerEntry = ledgerEntrySchema.parse({
    ts,
    run_id: validateLedgerRunId(input.runId),
    phase: requireSanitizedCell("phase", input.phase),
    decision: requireSanitizedCell("decision", input.decision),
    why: requireSanitizedCell("why", input.why),
    evidence: sanitizeLedgerCell(input.evidence ?? ""),
    result: sanitizeLedgerCell(input.result ?? ""),
  });

  return withLedgerLock(
    filePath,
    () => {
      mkdirSync(dirname(filePath), { recursive: true });

      if (!existsSync(filePath)) {
        writeFileAtomically(filePath, `${LEDGER_HEADER}\n${formatLedgerRow(entry)}\n`);
        return ledgerLogResultSchema.parse({
          file: filePath,
          created: true,
          resumed: false,
          previousRunId: null,
          appended: [entry],
        });
      }

      const existingRaw = decodeLedgerBytes(readFileSync(filePath), filePath);
      const existingEntries = parseLedgerTsv(existingRaw, filePath);
      const previousRunId = existingEntries.at(-1)?.run_id ?? null;
      const runChanged = previousRunId !== null && previousRunId !== entry.run_id;

      const toAppend: LedgerEntry[] = [];
      if (runChanged && !isResumeStartRow(entry)) {
        toAppend.push(
          ledgerEntrySchema.parse({
            ts: entry.ts,
            run_id: entry.run_id,
            phase: "resume",
            decision: "start",
            why: "Resumed ledger with new run_id",
            evidence: sanitizeLedgerCell(previousRunId),
            result: "started",
          }),
        );
      }
      toAppend.push(entry);

      const leadingNewline = existingRaw.endsWith("\n") ? "" : "\n";
      const serialized = `${leadingNewline}${toAppend.map(formatLedgerRow).join("\n")}\n`;
      writeFileAtomically(filePath, `${existingRaw}${serialized}`);

      return ledgerLogResultSchema.parse({
        file: filePath,
        created: false,
        resumed: runChanged,
        previousRunId,
        appended: toAppend,
      });
    },
    input.lockOptions,
  );
};

export const readLedgerEntries = (
  filePath: string,
): { exists: boolean; entries: LedgerEntry[] } => {
  let bytes: Buffer;
  try {
    bytes = readFileSync(filePath);
  } catch (error) {
    if (getErrnoCode(error) === "ENOENT") {
      return { exists: false, entries: [] };
    }
    const detail = errorMessage(error);
    throw new Error(`Failed to read decision ledger at "${filePath}": ${detail}`, {
      cause: error,
    });
  }
  return { exists: true, entries: parseLedgerTsv(decodeLedgerBytes(bytes, filePath), filePath) };
};

export const tailLedger = ({
  slug,
  file,
  limit = DEFAULT_TAIL_LIMIT,
  repoRoot = REPO_ROOT,
  cwd = process.cwd(),
}: {
  slug?: string;
  file?: string;
  limit?: number;
  repoRoot?: string;
  cwd?: string;
}): LedgerTailResult => {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error(`Invalid --limit "${String(limit)}". Expected a positive integer.`);
  }
  const filePath = resolveLedgerFilePath({ slug, file, repoRoot, cwd });
  const { exists, entries } = readLedgerEntries(filePath);
  return ledgerTailResultSchema.parse({
    file: filePath,
    exists,
    totalEntries: entries.length,
    limit,
    entries: entries.slice(-limit),
  });
};

export const summarizeLedger = ({
  slug,
  file,
  repoRoot = REPO_ROOT,
  cwd = process.cwd(),
}: {
  slug?: string;
  file?: string;
  repoRoot?: string;
  cwd?: string;
}): LedgerSummary => {
  const filePath = resolveLedgerFilePath({ slug, file, repoRoot, cwd });
  const { exists, entries } = readLedgerEntries(filePath);
  return ledgerSummarySchema.parse({
    file: filePath,
    exists,
    totalEntries: entries.length,
    runs: summarizeRuns(entries),
    phaseCounts: countValues(entries.map((entry) => entry.phase)),
    resultCounts: countValues(entries.flatMap((entry) => (entry.result ? [entry.result] : []))),
    latestEntries: entries.slice(-SUMMARY_LATEST_LIMIT),
    decisions: entries.filter((entry) => !isResumeStartRow(entry)),
  });
};
