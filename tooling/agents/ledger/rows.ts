import { z } from "zod";

export const LEDGER_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_LEDGER_SLUG_LENGTH = 64;
export const DEFAULT_TAIL_LIMIT = 10;
export const SUMMARY_LATEST_LIMIT = 5;

export const LEDGER_COLUMNS = [
  "ts",
  "run_id",
  "phase",
  "decision",
  "why",
  "evidence",
  "result",
] as const;

export const LEDGER_HEADER = LEDGER_COLUMNS.join("\t");

const FORMULA_PREFIX_PATTERN = /^[=+\-@"]/;
const NON_WHITESPACE_TOKEN_PATTERN = /^\S+$/;

const isoTimestampSchema = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);

const isControlCharCode = (code: number): boolean =>
  code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029;

const hasControlChars = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    if (isControlCharCode(value.charCodeAt(index))) {
      return true;
    }
  }
  return false;
};

const isValidIsoTimestamp = (value: string): boolean => isoTimestampSchema.safeParse(value).success;

/** Every ledger cell is one line of text; later checks run only once this one passes. */
const ledgerTextSchema = z.string().refine((value) => !hasControlChars(value), {
  message: "must not contain control characters",
  abort: true,
});

const requiredLedgerCellSchema = ledgerTextSchema.refine(
  (value) => value.trim().length > 0,
  "must be non-empty",
);

const optionalLedgerCellSchema = ledgerTextSchema.refine(
  (value) => value.length === 0 || value.trim().length > 0,
  "must not be whitespace-only",
);

const ledgerTimestampSchema = ledgerTextSchema.refine(
  isValidIsoTimestamp,
  'must be a valid ISO-8601 timestamp (e.g. "2026-11-24T22:00:00.000Z")',
);

const ledgerRunIdSchema = ledgerTextSchema
  .refine((value) => value.length > 0, { message: "must be non-empty", abort: true })
  .refine((value) => NON_WHITESPACE_TOKEN_PATTERN.test(value), {
    message: "must be a single token without whitespace",
    abort: true,
  })
  .refine(
    (value) => !FORMULA_PREFIX_PATTERN.test(value),
    'must not start with a spreadsheet formula character (=, +, -, @, ")',
  );

export const ledgerEntrySchema = z.object({
  ts: ledgerTimestampSchema,
  run_id: ledgerRunIdSchema,
  phase: requiredLedgerCellSchema,
  decision: requiredLedgerCellSchema,
  why: requiredLedgerCellSchema,
  evidence: optionalLedgerCellSchema,
  result: optionalLedgerCellSchema,
});

export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;

export const ledgerLogResultSchema = z.object({
  file: z.string().min(1),
  created: z.boolean(),
  resumed: z.boolean(),
  previousRunId: z.string().min(1).nullable(),
  appended: z.array(ledgerEntrySchema).min(1),
});

export type LedgerLogResult = z.infer<typeof ledgerLogResultSchema>;

export const ledgerTailResultSchema = z.object({
  file: z.string().min(1),
  exists: z.boolean(),
  totalEntries: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  entries: z.array(ledgerEntrySchema),
});

export type LedgerTailResult = z.infer<typeof ledgerTailResultSchema>;

export const ledgerRunSummarySchema = z.object({
  run_id: z.string().min(1),
  entryCount: z.number().int().positive(),
  firstTs: z.string().min(1),
  lastTs: z.string().min(1),
});

export type LedgerRunSummary = z.infer<typeof ledgerRunSummarySchema>;

const positiveCountSchema = z.number().int().positive();

const countRecordSchema = z
  .custom<Record<string, number>>(
    (value) => typeof value === "object" && value !== null && !Array.isArray(value),
    "Expected a count record object",
  )
  .superRefine((record, ctx) => {
    for (const [key, count] of Object.entries(record)) {
      const parsed = positiveCountSchema.safeParse(count);
      if (!parsed.success) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: parsed.error.issues[0]?.message ?? "Expected a positive integer count",
        });
      }
    }
  })
  .transform((record) => Object.fromEntries(Object.entries(record)));

export const ledgerSummarySchema = z.object({
  file: z.string().min(1),
  exists: z.boolean(),
  totalEntries: z.number().int().nonnegative(),
  runs: z.array(ledgerRunSummarySchema),
  phaseCounts: countRecordSchema,
  resultCounts: countRecordSchema,
  latestEntries: z.array(ledgerEntrySchema),
  /** Every entry except automatic resume/start markers, in ledger order. */
  decisions: z.array(ledgerEntrySchema),
});

export type LedgerSummary = z.infer<typeof ledgerSummarySchema>;

export const validateLedgerRunId = (runId: string): string => {
  const parsed = ledgerRunIdSchema.safeParse(runId);
  if (!parsed.success) {
    const detail = parsed.error.issues[0]?.message ?? "invalid run_id";
    throw new Error(
      `Invalid --run-id "${runId}": ${detail}. Use a single non-empty token without whitespace (e.g. "run-1", "run_2", "session:1").`,
    );
  }
  return parsed.data;
};

const replaceControlCharsWithSpace = (value: string): string => {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    result += isControlCharCode(value.charCodeAt(index)) ? " " : value[index];
  }
  return result;
};

/**
 * Sanitizes a TSV cell into a single line free of tabs/newlines/control chars and
 * neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `"`).
 */
export const sanitizeLedgerCell = (value: string): string => {
  const collapsed = replaceControlCharsWithSpace(value).replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) {
    return "";
  }
  return FORMULA_PREFIX_PATTERN.test(collapsed) ? `'${collapsed}` : collapsed;
};

export const requireSanitizedCell = (fieldName: string, rawValue: string): string => {
  const sanitized = sanitizeLedgerCell(rawValue);
  if (sanitized.length === 0) {
    throw new Error(`Ledger field "${fieldName}" must be non-empty after sanitization.`);
  }
  return sanitized;
};

export const validateTimestamp = (rawTs: string): string => {
  const trimmed = rawTs.trim();
  if (!isValidIsoTimestamp(trimmed)) {
    throw new Error(
      `Invalid --ts value "${rawTs}". Expected an ISO-8601 timestamp (e.g. "2026-11-24T22:00:00.000Z").`,
    );
  }
  return trimmed;
};

export const formatLedgerRow = (entry: LedgerEntry): string =>
  LEDGER_COLUMNS.map((column) => entry[column]).join("\t");

const describeRowIssues = (issues: z.ZodError["issues"]): string => {
  const [onlyIssue] = issues;
  if (issues.length === 1 && onlyIssue) {
    const column = onlyIssue.path.map(String).join(".");
    return `${column ? ` (${column})` : ""}: ${onlyIssue.message}`;
  }
  const detail = issues
    .map((issue) => {
      const column = issue.path.map(String).join(".");
      return column ? `${column}: ${issue.message}` : issue.message;
    })
    .join("; ");
  return `: ${detail}`;
};

const parseLedgerRow = (line: string, lineNumber: number, filePath: string): LedgerEntry => {
  const cols = line.split("\t");
  if (cols.length !== LEDGER_COLUMNS.length) {
    throw new Error(
      `Malformed decision ledger at "${filePath}" line ${lineNumber}: expected ${LEDGER_COLUMNS.length} tab-separated columns, found ${cols.length}.`,
    );
  }
  const parsed = ledgerEntrySchema.safeParse(
    Object.fromEntries(LEDGER_COLUMNS.map((column, index) => [column, cols[index]])),
  );
  if (!parsed.success) {
    throw new Error(
      `Malformed decision ledger at "${filePath}" line ${lineNumber}${describeRowIssues(parsed.error.issues)}.`,
    );
  }
  return parsed.data;
};

export const parseLedgerTsv = (content: string, filePath: string): LedgerEntry[] => {
  const normalized = content.replace(/\r?\n$/, "");
  if (normalized.length === 0) {
    throw new Error(`Malformed decision ledger at "${filePath}": file is empty (missing header).`);
  }

  const [header, ...rows] = normalized.split(/\r?\n/);
  if (header !== LEDGER_HEADER) {
    throw new Error(
      `Malformed decision ledger at "${filePath}": invalid header (expected "${LEDGER_HEADER}").`,
    );
  }
  // Data rows start on the second line of the file.
  return rows.map((line, index) => parseLedgerRow(line, index + 2, filePath));
};

/** Counts each distinct value, keyed in sorted order. */
export const countValues = (values: readonly string[]): Record<string, number> => {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return Object.fromEntries(
    [...counts.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
};

export const summarizeRuns = (entries: readonly LedgerEntry[]): LedgerRunSummary[] => {
  const runsById = new Map<string, LedgerRunSummary>();
  for (const entry of entries) {
    const run = runsById.get(entry.run_id);
    if (run) {
      run.entryCount += 1;
      run.lastTs = entry.ts;
    } else {
      runsById.set(entry.run_id, {
        run_id: entry.run_id,
        entryCount: 1,
        firstTs: entry.ts,
        lastTs: entry.ts,
      });
    }
  }
  return [...runsById.values()];
};
