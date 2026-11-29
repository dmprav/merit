import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const RECORD_DIRECTORY = "verifications";

/** Sections every record contains, in this order; the verification guide defines each one. */
export const RECORD_SECTIONS = [
  "Checks run",
  "Could not verify",
  "Did not verify",
  "Dismissed review findings",
] as const;

/** Dependency bots open pull requests without an agent or contributor to verify them. */
export const EXEMPT_AUTHORS = new Set(["renovate[bot]", "dependabot[bot]"]);

const GUIDE = "docs/guides/verification.md#record-verification";

export type ChangedFile = { status: "added" | "modified" | "deleted"; path: string };

/** Outcome of a pull request check: an exemption reason, or the problems found. */
export type CheckResult = { exempt: string } | { exempt: null; errors: string[] };

export const recordPath = (prNumber: number) => `${RECORD_DIRECTORY}/${prNumber}.md`;

const isRecordPath = (path: string) => path.startsWith(`${RECORD_DIRECTORY}/`);

/** Renames and copies name a source and a destination path; every other status names one path. */
const pathCountFor = (status: string) => (status.startsWith("R") || status.startsWith("C") ? 2 : 1);

/** A rename removes its source and adds its destination; a copy only adds its destination. */
const changedFilesFor = (status: string, [first = "", second = ""]: string[]): ChangedFile[] => {
  if (status.startsWith("R") && first && second) {
    return [
      { status: "deleted", path: first },
      { status: "added", path: second },
    ];
  }
  if (pathCountFor(status) === 2) {
    return second ? [{ status: "added", path: second }] : [];
  }
  if (!first) {
    return [];
  }
  if (status.startsWith("D")) {
    return [{ status: "deleted", path: first }];
  }
  return [{ status: status.startsWith("A") ? "added" : "modified", path: first }];
};

/**
 * Parses NUL-delimited `git diff -z --name-status` output, whose paths are never
 * quoted; a rename removes the old path and adds the new one.
 */
export const parseNameStatusZ = (raw: string): ChangedFile[] => {
  const tokens = raw.split("\0");
  const files: ChangedFile[] = [];
  for (let index = 0; index < tokens.length;) {
    const status = tokens[index] ?? "";
    index += 1;
    if (status) {
      const pathCount = pathCountFor(status);
      files.push(...changedFilesFor(status, tokens.slice(index, index + pathCount)));
      index += pathCount;
    }
  }
  return files;
};

// Large renames or generated files can exceed Node's default 1 MiB output buffer.
const CHANGED_FILES_MAX_BUFFER = 32 * 1024 * 1024;

/** Lists the files changed in a diff range; `-z` stops git quoting unusual paths. */
export const readChangedFiles = (repoRoot: string, diffRange: string): ChangedFile[] =>
  parseNameStatusZ(
    execFileSync("git", ["diff", "-z", "--name-status", "-M", diffRange], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: CHANGED_FILES_MAX_BUFFER,
    }),
  );

/** Every path a diff touched: a rename reports both its old and its new path. */
export const touchedPaths = (files: readonly ChangedFile[]): string[] => [
  ...new Set(files.map((file) => file.path)),
];

/** Resolves a pull request's base and head; an unset or empty value falls back to the default. */
export const resolvePrRange = (
  env: NodeJS.ProcessEnv,
  flags: { base?: string; head?: string } = {},
) => ({
  base: flags.base || env.PR_BASE_SHA || "origin/main",
  head: flags.head || env.PR_HEAD_SHA || "HEAD",
});

/** Returns the pattern for the line that closes a code fence opened by `line`, or null. */
export const codeFenceCloser = (line: string): RegExp | null => {
  const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
  return opening ? new RegExp(`^ {0,3}${opening[0]}{${opening.length},}\\s*$`) : null;
};

type Section = { heading: string; lines: string[]; hasContent: boolean };

/** Removes HTML comment text from a line, tracking comments that span lines. */
const visibleText = (line: string, inComment: boolean) => {
  let visible = "";
  let rest = line;
  let commented = inComment;
  while (rest) {
    const marker = commented ? "-->" : "<!--";
    const index = rest.indexOf(marker);
    if (!commented) {
      visible += index < 0 ? rest : rest.slice(0, index);
    }
    rest = index < 0 ? "" : rest.slice(index + marker.length);
    commented = index < 0 ? commented : !commented;
  }
  return { visible, inComment: commented };
};

type RecordLine =
  | { kind: "heading"; heading: string }
  | { kind: "content"; text: string; hasText: boolean };

/**
 * Classifies each line as a level-two heading or section content, treating fenced
 * code as content rather than headings and ignoring HTML comments.
 */
const readRecordLines = (content: string): RecordLine[] => {
  const lines: RecordLine[] = [];
  let fence: RegExp | null = null;
  let inComment = false;
  for (const line of content.split(/\r?\n/)) {
    if (fence) {
      fence = fence.test(line) ? null : fence;
      lines.push({ kind: "content", text: line, hasText: true });
      continue;
    }
    const text = visibleText(line, inComment);
    inComment = text.inComment;
    fence = codeFenceCloser(text.visible);
    const heading = fence ? undefined : /^## +(.+?)\s*$/.exec(text.visible)?.[1];
    lines.push(
      heading
        ? { kind: "heading", heading }
        : { kind: "content", text: text.visible, hasText: text.visible.trim().length > 0 },
    );
  }
  return lines;
};

/**
 * Collects level-two sections with their visible body lines, keeping blank lines
 * only between content so a body can be trimmed and compared.
 */
const recordSections = (content: string): Section[] => {
  const sections: Section[] = [];
  for (const line of readRecordLines(content)) {
    const current = sections.at(-1);
    if (line.kind === "heading") {
      sections.push({ heading: line.heading, lines: [], hasContent: false });
    } else if (current && line.hasText) {
      current.lines.push(line.text);
      current.hasContent = true;
    } else if (current && current.lines.length > 0) {
      current.lines.push("");
    }
  }
  return sections;
};

/** Extracts trimmed visible body text keyed by level-two heading. */
export const extractRecordSections = (content: string): Map<string, string> => {
  const result = new Map<string, string>();
  for (const section of recordSections(content)) {
    result.set(section.heading, section.lines.join("\n").trim());
  }
  return result;
};

/** True when a verification record section is empty or explicitly states "None.". */
export const isNoneSection = (body: string | undefined): boolean => {
  if (!body) {
    return true;
  }
  const normalized = body.trim().replace(/^[-*]\s+/, "");
  return /^none\.?$/iu.test(normalized);
};

/** Returns a problem for each missing, reordered, unexpected, or empty section. */
export const checkRecordContent = (path: string, content: string): string[] => {
  const sections = recordSections(content);
  const headings = sections.map((section) => section.heading);

  if (headings.join("\n") !== RECORD_SECTIONS.join("\n")) {
    return [
      `${path} must contain exactly these sections, in order: ${RECORD_SECTIONS.map((s) => `"## ${s}"`).join(", ")}. Found: ${headings.length > 0 ? headings.map((h) => `"## ${h}"`).join(", ") : "none"}.`,
    ];
  }

  return sections.flatMap(({ heading, hasContent }) =>
    hasContent ? [] : [`${path}: "## ${heading}" is empty; write "None." if nothing applies.`],
  );
};

export const checkVerificationRecord = ({
  prNumber,
  author,
  changedFiles,
  readRecord,
}: {
  prNumber: number;
  author: string;
  changedFiles: ChangedFile[];
  readRecord: (path: string) => string | undefined;
}): CheckResult => {
  if (EXEMPT_AUTHORS.has(author)) {
    return { exempt: `${author} pull requests do not need a verification record.` };
  }

  if (changedFiles.length === 0) {
    return { exempt: "The pull request changes no files." };
  }

  const records = changedFiles.filter((file) => isRecordPath(file.path));
  if (records.length === changedFiles.length && records.every((f) => f.status === "deleted")) {
    return { exempt: "The pull request only removes verification records." };
  }

  const ownPath = recordPath(prNumber);
  const errors = records
    .filter((file) => file.path !== ownPath && file.status !== "deleted")
    .map(
      (file) =>
        `${file.path}: a pull request may add or change only its own record, ${ownPath}. Move this record there.`,
    );

  const ownRecord = records.find((file) => file.path === ownPath && file.status !== "deleted");
  const content = ownRecord ? readRecord(ownPath) : undefined;
  if (content === undefined) {
    errors.push(`Add ${ownPath} describing how this change was verified. See ${GUIDE}.`);
  } else {
    errors.push(...checkRecordContent(ownPath, content));
  }

  return { exempt: null, errors };
};

/** Sections that list gaps; a check CI runs is not one, since CI reports its own results. */
const GAP_SECTIONS = ["Could not verify", "Did not verify"] as const;

const CI_DEFERRAL =
  /\b(?:left|leave|leaving|leaves|deferred|defer)\b[^\n]{0,40}?\b(?:to|for)\s+(?:the\s+)?(?:PR\s+|pull request\s+)?CI\b/iu;

const VERIFIED_IN_CI = /(?:^|[.:;,] |\b(?:was|were) )verified in PR CI\b/iu;
const CI_RUNS_CLAUSE =
  /(?:^|[.:;,] |\b(?:and|because|since) )(?:(?:PR )?CI|the pull request workflow) runs (.+?)(?=[.!?](?:\s|$)|$)/giu;
const CHECK_REFERENCE =
  /^(?:`|(?:it|them|the|this|these|those)\b|(?:[\w-]+ )*(?:tests?|checks?|suites?)\b)/iu;
const COVERAGE_LIMIT =
  /\b(?:only|just|no|not|never|neither|none|nothing|zero|0|except|excluding|without|unless|but)\b/iu;

const mentionsCiCoverage = (entry: string): boolean => {
  if (CI_DEFERRAL.test(entry) || VERIFIED_IN_CI.test(entry)) {
    return true;
  }
  for (const [, coverage] of entry.matchAll(CI_RUNS_CLAUSE)) {
    if (coverage && CHECK_REFERENCE.test(coverage) && !COVERAGE_LIMIT.test(coverage)) {
      return true;
    }
  }
  return false;
};

const MAX_QUOTE_LENGTH = 80;

/**
 * Returns a warning for each gap entry that leaves a check to CI. Such entries crowd out the
 * checks nobody runs, which are what reviewers read the sections for.
 */
export const findCiDeferrals = (path: string, content: string): string[] => {
  const sections = extractRecordSections(content);
  return GAP_SECTIONS.flatMap((heading) =>
    (sections.get(heading) ?? "")
      .split(/\n(?=\s*[-*]\s)/u)
      .map((entry) =>
        entry
          .replace(/^\s*[-*]\s+/u, "")
          .replace(/\s+/gu, " ")
          .trim(),
      )
      .filter(mentionsCiCoverage)
      .map((entry) => {
        const quote =
          entry.length > MAX_QUOTE_LENGTH ? `${entry.slice(0, MAX_QUOTE_LENGTH - 1)}…` : entry;
        return `${path}: "## ${heading}" lists a check left to CI ("${quote}"). List only checks that neither you nor CI ran; CI reports its own results. See ${GUIDE}.`;
      }),
  );
};

const requireEnv = (name: string) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required.`);
  }
  return value;
};

/** Reads a pull request number, rejecting values that would name a record like `NaN.md`. */
export const parsePrNumber = (value: string): number => {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error(`PR_NUMBER must be a positive integer; received "${value}".`);
  }
  return Number(value);
};

const runCli = () => {
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const prNumber = parsePrNumber(requireEnv("PR_NUMBER"));
  const diffRange = `${requireEnv("PR_BASE_SHA")}...${requireEnv("PR_HEAD_SHA")}`;

  const readRecord = (path: string) => {
    const file = join(repoRoot, path);
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  };

  const result = checkVerificationRecord({
    prNumber,
    author: requireEnv("PR_AUTHOR"),
    changedFiles: readChangedFiles(repoRoot, diffRange),
    readRecord,
  });

  const summary =
    result.exempt === null
      ? result.errors.length === 0
        ? `Verification record ${recordPath(prNumber)} is complete.`
        : `Verification record problems:\n\n${result.errors.map((e) => `- ${e}`).join("\n")}`
      : `Verification record not required: ${result.exempt}`;
  process.stdout.write(`${summary}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Verification record\n\n${summary}\n`);
  }

  const content = result.exempt === null ? readRecord(recordPath(prNumber)) : undefined;
  for (const warning of content ? findCiDeferrals(recordPath(prNumber), content) : []) {
    process.stdout.write(`::warning::${warning}\n`);
  }

  if (result.exempt === null && result.errors.length > 0) {
    for (const error of result.errors) {
      process.stdout.write(`::error::${error}\n`);
    }
    process.exitCode = 1;
  }
};

if (import.meta.main) {
  runCli();
}
