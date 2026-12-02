import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  createGitHubRestClient,
  resolveRepoIdentity,
  type GitHubRestClient,
} from "../agents/github.ts";
import { normalizeRepoPath, parseCliArgs, parseWholeNumber } from "../cli.ts";
import { runGit } from "../git.ts";
import { REPO_ROOT } from "../paths.ts";
import { findProtectedPaths } from "./agent-policy.ts";
import { classifyChangedPaths, type MatchedMechanism } from "./architecture/mechanisms.ts";
import { coverageNodeHint, coverageRangeHint } from "./coverage.ts";
import {
  prScreenshotManifestSchema,
  type PrDiffManifest,
  type PrHeadOnlyManifest,
  type PrScreenshotManifest,
  type PrVisualChange,
} from "./pr-screenshots.ts";
import { renderSchemaDelta } from "./schema-delta.ts";
import {
  EXEMPT_AUTHORS,
  extractRecordSections,
  isNoneSection,
  readChangedFiles,
  resolvePrRange,
  recordPath,
  type ChangedFile,
} from "./verification-record.ts";

export const REVIEW_PACKET_MARKER = "<!-- merit-review-packet -->";

const MAX_LIST_ITEMS = 12;

export type NumstatEntry = {
  path: string;
  additions: number;
  deletions: number;
};

export type DiffSizeBucket = {
  files: number;
  additions: number;
  deletions: number;
};

export type DiffSizeSummary = {
  prod: DiffSizeBucket;
  tests: DiffSizeBucket;
  docsOther: DiffSizeBucket;
};

export type AddedDiffLine = {
  path: string;
  line: number;
  text: string;
};

export type ReviewPacketInput = {
  changedFiles: readonly ChangedFile[];
  numstat: readonly NumstatEntry[];
  addedLines: readonly AddedDiffLine[];
  baseMigrationSql: string;
  headMigrationSql: string;
  baseRuntimeGrantsSql?: string;
  headRuntimeGrantsSql?: string;
  recordContent?: string;
  recordFilePath?: string;
  screenshotManifest?: PrScreenshotManifest;
};

const isTestPath = (path: string) =>
  /\.(?:test|spec|integration|eval|stories)\.[cm]?[jt]sx?$/u.test(path) ||
  /(?:^|\/)(?:tests|testing|__mocks__|__fixtures__|fixtures)\//u.test(path);

const isDocsOrGeneratedPath = (path: string) =>
  path.endsWith(".md") ||
  path.endsWith(".mdx") ||
  path.startsWith("verifications/") ||
  path === "pnpm-lock.yaml" ||
  path.includes("/snapshots/") ||
  path.startsWith("foundation/db/database/migrations/meta/") ||
  path.endsWith(".gen.ts");

const isDbPath = (path: string) =>
  path.startsWith("foundation/db/database/") ||
  path.startsWith("foundation/db/src/") ||
  /(?:^|\/)(?:[^/]*-)?schema\.ts$/u.test(path);

const isUiProdPath = (path: string) =>
  !isTestPath(path) &&
  !isDocsOrGeneratedPath(path) &&
  (path.startsWith("foundation/ui/src/") ||
    /^capabilities\/[^/]+\/web\/src\//u.test(path) ||
    /^interfaces\/(?:product|admin)\/src\//u.test(path));

const isStoryPath = (path: string) => path.endsWith(".stories.tsx");

/**
 * Whether the Storybook preview may bundle a changed path, so the screenshot job should run.
 * `pr-screenshots.ts select` then decides from the build's import graph which stories it reaches.
 */
export const mayAffectStorybook = (path: string) =>
  isStoryPath(path) ||
  path.startsWith("tooling/storybook/.storybook/") ||
  // Story providers and fixtures under testing/ are bundled, so only test files are excluded.
  (!/\.(?:test|spec|integration|eval)\.[cm]?[jt]sx?$/u.test(path) &&
    !isDocsOrGeneratedPath(path) &&
    /^(?:foundation\/[^/]+|capabilities\/[^/]+\/[^/]+|interfaces\/[^/]+)\/src\//u.test(path));

const isCiOrCoverageConfigPath = (path: string) =>
  path.startsWith(".github/workflows/") ||
  path === ".fallowrc.jsonc" ||
  path === "tooling/verification/coverage.ts" ||
  path === "tooling/verification/business-test-config.ts" ||
  path === "tooling/verification/checks.test.ts" ||
  path === "tooling/testing/web-config.ts" ||
  /(?:^|\/)vite\.config\.ts$/u.test(path) ||
  /(?:^|\/)vitest[^/]*\.ts$/u.test(path);

const numstatCount = (raw = "0") => (raw === "-" ? 0 : Number.parseInt(raw, 10) || 0);

/** Parses `git diff --numstat -z` output, including rename entries. */
export const parseNumstatZ = (raw: string): NumstatEntry[] => {
  const tokens = raw.split("\0");
  const entries: NumstatEntry[] = [];
  let index = 0;

  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    index += 1;
    if (!token) {
      continue;
    }
    // Only the two counts are tab-separated; a path read with -z may itself contain tabs.
    const [addRaw, delRaw, ...pathParts] = token.split("\t");
    const inlinePath = pathParts.join("\t");
    // Rename/copy entries place old and new paths in the following two NUL-delimited tokens.
    const path = inlinePath || tokens[index + 1] || tokens[index] || "";
    index += inlinePath ? 0 : 2;
    if (path) {
      entries.push({
        path: normalizeRepoPath(path),
        additions: numstatCount(addRaw),
        deletions: numstatCount(delRaw),
      });
    }
  }

  return entries;
};

const SIMPLE_ESCAPES: Record<string, number> = {
  a: 7,
  b: 8,
  f: 12,
  n: 10,
  r: 13,
  t: 9,
  v: 11,
  '"': 34,
  "\\": 92,
};

/** Decodes the path of a `+++ ` header: strips git's trailing tab and C-quoting (octal bytes are UTF-8). */
const decodeDiffHeaderPath = (raw: string): string => {
  if (!raw.startsWith('"')) {
    return raw.replace(/\t$/u, "");
  }
  const body = raw.replace(/\t$/u, "").slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index] ?? "";
    const octal = /^[0-7]{3}/u.exec(body.slice(index + 1, index + 4));
    const simple = SIMPLE_ESCAPES[body[index + 1] ?? ""];
    if (char !== "\\") {
      bytes.push(...encoder.encode(char));
    } else if (octal) {
      bytes.push(Number.parseInt(octal[0], 8));
      index += 3;
    } else if (simple !== undefined) {
      bytes.push(simple);
      index += 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
};

/**
 * Reads the file a diff header switches to: the new path on `+++ b/`, or "" on `diff --git` and
 * `+++ /dev/null` so lines under an unreadable header are never attributed to the previous file.
 * Returns undefined for any other line.
 */
const readFileHeaderPath = (rawLine: string): string | undefined => {
  if (rawLine.startsWith("+++ b/") || rawLine.startsWith('+++ "b/')) {
    return normalizeRepoPath(decodeDiffHeaderPath(rawLine.slice("+++ ".length)).slice("b/".length));
  }
  if (rawLine.startsWith("diff --git ") || rawLine.startsWith("+++ /dev/null")) {
    return "";
  }
  return undefined;
};

/** Parses unified diff output (`git diff -U0`) into added lines with file and line numbers. */
export const parseAddedDiffLines = (unifiedDiff: string): AddedDiffLine[] => {
  const results: AddedDiffLine[] = [];
  let currentPath = "";
  let currentLine = 0;

  for (const rawLine of unifiedDiff.split(/\r?\n/)) {
    const headerPath = readFileHeaderPath(rawLine);
    if (headerPath !== undefined) {
      currentPath = headerPath;
      continue;
    }
    const hunkMatch = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(rawLine);
    if (hunkMatch?.[1]) {
      currentLine = Number.parseInt(hunkMatch[1], 10);
      continue;
    }
    if (!currentPath) {
      continue;
    }
    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      results.push({ path: currentPath, line: currentLine, text: rawLine.slice(1) });
      currentLine += 1;
    } else if (!rawLine.startsWith("-") && !rawLine.startsWith("\\")) {
      currentLine += 1;
    }
  }

  return results;
};

export const summarizeDiffSize = (entries: readonly NumstatEntry[]): DiffSizeSummary => {
  const summary: DiffSizeSummary = {
    prod: { files: 0, additions: 0, deletions: 0 },
    tests: { files: 0, additions: 0, deletions: 0 },
    docsOther: { files: 0, additions: 0, deletions: 0 },
  };

  for (const entry of entries) {
    const bucket = isDocsOrGeneratedPath(entry.path)
      ? summary.docsOther
      : isTestPath(entry.path)
        ? summary.tests
        : summary.prod;
    bucket.files += 1;
    bucket.additions += entry.additions;
    bucket.deletions += entry.deletions;
  }

  return summary;
};

const SUPPRESSION_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "oxlint-disable", regex: /\boxlint-disable\b/u },
  { label: "eslint-disable", regex: /\beslint-disable\b/u },
  { label: "@ts-ignore", regex: /@ts-ignore\b/u },
  { label: "@ts-expect-error", regex: /@ts-expect-error\b/u },
  { label: "as any", regex: /\bas\s+any\b/u },
  { label: "fallow-ignore", regex: /\bfallow-ignore\b/u },
  { label: "thresholdOverrides", regex: /"thresholdOverrides"/u },
];

// A diff line can contain a quoted example of a directive, including in a lint regression fixture.
const QUOTED_STRING = /(["'`])(?:\\.|(?!\1)[^\\])*\1/gu;

// Any chain link may be skip/only/todo/fixme; `\b` keeps skipIf and runIf unflagged. A backtick
// opens a multi-line `.each` table, since one-line template literals are stripped as quoted text.
const TEST_WEAKENING_PATTERN =
  /\b(?:it|test|describe)(?:\.\w+)*\.(?:skip|only|todo|fixme)\b(?:\.\w+)*\s*[(`[]/u;

const extractDependencyChanges = (addedLines: readonly AddedDiffLine[]): string[] => {
  const found = new Set<string>();
  for (const entry of addedLines) {
    if (entry.path === "pnpm-workspace.yaml") {
      const catalogMatch = /^\s+("?@?[a-z0-9._/-]+"?):\s*([0-9][^#\s]*)$/iu.exec(entry.text);
      if (catalogMatch?.[1] && catalogMatch[2]) {
        const name = catalogMatch[1].replaceAll('"', "");
        found.add(`${name}@${catalogMatch[2]}`);
      }
      continue;
    }
    if (entry.path.endsWith("package.json")) {
      const depMatch = /^\s+"(@?[a-z0-9._/-]+)":\s*"([^"]+)"/iu.exec(entry.text);
      if (
        depMatch?.[1] &&
        depMatch[2] &&
        !depMatch[1].startsWith("@merit/") &&
        depMatch[2] !== "catalog:" &&
        !["name", "version", "type", "license", "main", "module"].includes(depMatch[1]) &&
        !depMatch[1].startsWith(".") &&
        !depMatch[2].startsWith("vp ") &&
        !depMatch[2].startsWith("node ")
      ) {
        found.add(`${depMatch[1]} (${depMatch[2]})`);
      }
    }
  }
  return [...found].sort();
};

const extractAddedEnvKeys = (addedLines: readonly AddedDiffLine[]): string[] => {
  const keys = new Set<string>();
  for (const entry of addedLines) {
    if (!entry.path.endsWith(".env.example")) {
      continue;
    }
    const match = /^([A-Z][A-Z0-9_]+)=/u.exec(entry.text);
    if (match?.[1]) {
      keys.add(match[1]);
    }
  }
  return [...keys].sort();
};

const formatCappedList = (items: readonly string[], limit = MAX_LIST_ITEMS): string => {
  const shown = items.slice(0, limit).map((item) => `\`${item}\``);
  if (items.length > limit) {
    shown.push(`_+${items.length - limit} more_`);
  }
  return shown.join(", ");
};

const MAX_NAMED_PATHS = 3;

/** The deepest folder that contains every given folder, or "" when they share none. */
const commonFolder = (folders: readonly string[]): string => {
  const [first = "", ...rest] = folders;
  let prefix = first;
  for (const folder of rest) {
    while (!folder.startsWith(prefix)) {
      prefix = prefix.slice(0, prefix.lastIndexOf("/", prefix.length - 2) + 1);
    }
  }
  return prefix;
};

/** Names a few paths outright, or counts many by folder so a long list stays one line. */
export const summarizePaths = (paths: readonly string[]): string => {
  const unique = [...new Set(paths)].sort();
  if (unique.length <= MAX_NAMED_PATHS) {
    return unique.map((path) => `\`${path}\``).join(", ");
  }
  const byFolder = new Map<string, number>();
  for (const path of unique) {
    const folder = path.slice(0, path.lastIndexOf("/") + 1) || "./";
    byFolder.set(folder, (byFolder.get(folder) ?? 0) + 1);
  }
  const folders = [...byFolder].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  if (folders.length === 1) {
    return `${unique.length} files in \`${folders[0]?.[0]}\``;
  }
  // Sibling folders, such as one per component, read better as the folder holding them all.
  const common = commonFolder(folders.map(([folder]) => folder));
  if (folders.length > MAX_NAMED_PATHS && common) {
    return `${unique.length} files under \`${common}\``;
  }
  const shown = folders
    .slice(0, MAX_NAMED_PATHS)
    .map(([folder, count]) => `\`${folder}\` (${count})`);
  const hidden = folders.length - MAX_NAMED_PATHS;
  if (hidden > 0) {
    shown.push(`_+${hidden} more ${hidden === 1 ? "folder" : "folders"}_`);
  }
  return `${unique.length} files in ${shown.join(", ")}`;
};

const formatSizeBucket = (label: string, bucket: DiffSizeBucket) =>
  `**${label}:** \`+${bucket.additions}/-${bucket.deletions}\` (${bucket.files} ${bucket.files === 1 ? "file" : "files"})`;

const MIGRATIONS_DIRECTORY = "foundation/db/database/migrations/";

/** Lists changed SQL migrations, or nothing when no `.sql` migration changed. */
const migrationLines = (dbFiles: readonly ChangedFile[]): string[] => {
  const summary = dbFiles
    .filter((file) => file.path.startsWith(MIGRATIONS_DIRECTORY) && file.path.endsWith(".sql"))
    .map((file) => `${file.status} \`${file.path.replace(MIGRATIONS_DIRECTORY, "")}\``);
  return summary.length > 0 ? [`- **Migrations:** ${summary.join(", ")}`] : [];
};

const renderDbSection = (input: ReviewPacketInput): string[] => {
  const dbFiles = input.changedFiles.filter((file) => isDbPath(file.path));
  if (dbFiles.length === 0) {
    return [];
  }

  const schemaTsFiles = dbFiles.filter((file) => file.path.endsWith(".ts"));

  const lines = ["### DB & Schema Delta", ...migrationLines(dbFiles)];
  if (schemaTsFiles.length > 0) {
    lines.push(
      `- **Schema modules:** ${formatCappedList([...new Set(schemaTsFiles.map((f) => f.path))].sort())}`,
    );
  }
  // Runtime grants join the migrations, so a grant moving between them is no change.
  lines.push(
    ...renderSchemaDelta({
      // The line break before `;` keeps a trailing `-- comment` from swallowing the separator.
      baseSql: `${input.baseMigrationSql}\n;\n${input.baseRuntimeGrantsSql ?? ""}`,
      headSql: `${input.headMigrationSql}\n;\n${input.headRuntimeGrantsSql ?? ""}`,
    }),
  );
  return lines;
};

const renderContractsSection = (
  changedFiles: readonly ChangedFile[],
  addedLines: readonly AddedDiffLine[],
  matchedMechanisms: readonly MatchedMechanism[],
): string[] => {
  const paths = [...new Set(changedFiles.map((file) => file.path))];
  const authPaths = paths.filter(
    (p) =>
      !isTestPath(p) && (p.startsWith("capabilities/access/") || p.startsWith("foundation/auth/")),
  );
  const mcpPaths = paths.filter(
    (p) =>
      !isTestPath(p) && (p.startsWith("interfaces/mcp/") || /^capabilities\/[^/]+\/ai\//u.test(p)),
  );
  const emailPaths = paths.filter((p) => !isTestPath(p) && p.startsWith("interfaces/emails/"));
  const routePaths = paths.filter((p) => !isTestPath(p) && p.startsWith("app/src/routes/"));
  const deps = extractDependencyChanges(addedLines);
  const envKeys = extractAddedEnvKeys(addedLines);
  const composeTouched = paths.includes("compose.yaml");

  const bullets: string[] = [];
  if (authPaths.length > 0) {
    bullets.push(`- **Auth / access:** ${summarizePaths(authPaths)}`);
  }
  if (mcpPaths.length > 0) {
    bullets.push(`- **MCP / AI surface:** ${summarizePaths(mcpPaths)}`);
  }
  if (emailPaths.length > 0) {
    bullets.push(`- **Emails:** ${summarizePaths(emailPaths)}`);
  }
  if (routePaths.length > 0) {
    bullets.push(`- **Routes:** ${summarizePaths(routePaths)}`);
  }
  if (deps.length > 0) {
    bullets.push(`- **Dependencies added/updated:** ${formatCappedList(deps)}`);
  }
  if (composeTouched || envKeys.length > 0) {
    const parts: string[] = [];
    if (composeTouched) {
      parts.push("`compose.yaml` modified");
    }
    if (envKeys.length > 0) {
      parts.push(`env keys: ${formatCappedList(envKeys)}`);
    }
    bullets.push(`- **Runtime / infra:** ${parts.join("; ")}`);
  }
  // Composing a mechanism is routine; changing its contract is what a reviewer must weigh.
  const extended = matchedMechanisms
    .filter((entry) => entry.impact === "extends")
    .sort((a, b) => a.mechanism.id.localeCompare(b.mechanism.id));
  for (const { mechanism } of extended) {
    bullets.push(`- **Changes shared mechanism \`${mechanism.id}\`:** ${mechanism.summary}`);
  }

  return bullets.length > 0 ? ["### Contracts, Auth & Mechanisms", ...bullets] : [];
};

const formatRecordSectionLines = (heading: string, body: string): string[] => {
  const rawLines = body
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  if (rawLines.length === 1 && !/^\s*[-*]\s+/u.test(rawLines[0] ?? "")) {
    return [`- **${heading}:** ${rawLines[0]?.trim() ?? ""}`];
  }
  return [`- **${heading}:**`, ...rawLines.map((line) => `  ${line}`)];
};

const isCodePath = (path: string) => /\.[cm]?[jt]sx?$/u.test(path);

/** Finds added suppressions in code and skipped or focused tests in test files. */
const scanAddedLines = (addedLines: readonly AddedDiffLine[]) => {
  const suppressions: string[] = [];
  const testWeakenings: string[] = [];
  for (const entry of addedLines) {
    const location = `${entry.path}:${entry.line}`;
    const code = entry.text.replaceAll(QUOTED_STRING, '""');
    if (
      isCodePath(entry.path) &&
      (coverageRangeHint.test(entry.text) ||
        code.split(/\/[*/]+/u).some((comment) => coverageNodeHint.test(comment)))
    ) {
      suppressions.push(`coverage ignore at ${location}`);
    }
    if (entry.path === "tooling/verification/pr-review-packet.ts") {
      continue;
    }
    if (isTestPath(entry.path)) {
      if (TEST_WEAKENING_PATTERN.test(code)) {
        testWeakenings.push(location);
      }
    } else if (isCodePath(entry.path) || entry.path === ".fallowrc.jsonc") {
      suppressions.push(
        ...SUPPRESSION_PATTERNS.filter(({ regex }) => regex.test(entry.text)).map(
          ({ label }) => `${label} at ${location}`,
        ),
      );
    }
  }
  return { suppressions, testWeakenings };
};

/** Renders a bullet per non-empty list, in the given order. */
const listBullets = (
  rows: ReadonlyArray<readonly [string, readonly string[], (items: readonly string[]) => string]>,
): string[] =>
  rows
    .filter(([, items]) => items.length > 0)
    .map(([label, items, format]) => `- **${label}:** ${format(items)}`);

const renderVerificationIntegritySection = (
  changedFiles: readonly ChangedFile[],
  addedLines: readonly AddedDiffLine[],
  recordSections: Map<string, string>,
): string[] => {
  const paths = [...new Set(changedFiles.map((file) => file.path))];
  const deletedTests = changedFiles
    .filter((file) => file.status === "deleted" && isTestPath(file.path))
    .map((file) => file.path)
    .sort();
  const { suppressions, testWeakenings } = scanAddedLines(addedLines);

  const bullets = listBullets([
    ["Protected paths touched", findProtectedPaths(paths), summarizePaths],
    ["CI / coverage / health config", paths.filter(isCiOrCoverageConfigPath), summarizePaths],
    ["Added suppressions / overrides", suppressions, formatCappedList],
    ["Deleted test files", deletedTests, formatCappedList],
    ["Added skipped/focused tests", testWeakenings, formatCappedList],
  ]);

  for (const heading of ["Could not verify", "Did not verify", "Dismissed review findings"]) {
    const body = recordSections.get(heading);
    if (body && !isNoneSection(body)) {
      bullets.push(...formatRecordSectionLines(heading, body));
    }
  }

  return bullets.length > 0 ? ["### Verification Integrity", ...bullets] : [];
};

const escapeMarkdownAlt = (text: string) =>
  text.replaceAll("[", "(").replaceAll("]", ")").replaceAll("|", "/");

const plural = (count: number, singular: string, pluralForm = `${singular}s`) =>
  count === 1 ? singular : pluralForm;

/** Formats a pixel-diff ratio (0..1) cleanly for a story heading. */
export const formatChangedPercent = (ratio: number): string => {
  const percent = ratio * 100;
  if (percent > 0 && percent < 0.01) {
    return "<0.01%";
  }
  if (percent < 1) {
    return `${percent.toFixed(2)}%`;
  }
  if (percent < 10) {
    return `${percent.toFixed(1)}%`;
  }
  return `${Math.round(percent)}%`;
};

const describeUncomparedDetails = (unchangedCount: number, uncomparableCount: number): string => {
  const parts: string[] = [];
  if (unchangedCount > 0) {
    parts.push(`${unchangedCount} unchanged omitted`);
  }
  if (uncomparableCount > 0) {
    parts.push(`${uncomparableCount} could not be compared`);
  }
  return parts.length > 0 ? ` (${parts.join("; ")})` : "";
};

/** Summarizes how many candidate stories changed visually and reports any incomplete comparisons. */
export const describeVisualChangesSummary = (manifest: PrDiffManifest): string => {
  const stories = plural(manifest.checkedCount, "story", "stories");
  const uncomparable = manifest.uncomparableCount;
  if (manifest.changes.length === 0) {
    if (manifest.checkedCount === 0) {
      if (uncomparable > 0) {
        return `_Could not compare ${uncomparable} candidate ${plural(uncomparable, "story", "stories")} against base._`;
      }
      const files = plural(manifest.affected.storyFiles, "story file");
      return `_No visual changes captured across ${manifest.affected.storyFiles} affected ${files}._`;
    }
    if (uncomparable > 0) {
      return `_Checked ${manifest.checkedCount} candidate ${stories} against base with no visual differences; ${uncomparable} ${plural(uncomparable, "story", "stories")} could not be compared._`;
    }
    return `_Checked ${manifest.checkedCount} candidate ${stories} against base — no visual differences._`;
  }
  const details = describeUncomparedDetails(manifest.unchangedCount, uncomparable);
  if (manifest.changes.length < manifest.totalChanges) {
    return `_Showing ${manifest.changes.length} of ${manifest.totalChanges} visual changes across ${manifest.checkedCount} checked ${stories}${details}, direct files and largest changes first._`;
  }
  const changeWord = plural(manifest.changes.length, "visual change");
  return `_Showing ${manifest.changes.length} ${changeWord} across ${manifest.checkedCount} checked ${stories}${details}._`;
};

/** Labels the collapsed disclosure with exact modified and new story counts. */
export const describeVisualChangesDisclosure = (manifest: PrDiffManifest): string => {
  const modified = manifest.changes.filter((change) => change.kind === "changed").length;
  const added = manifest.changes.filter((change) => change.kind === "new").length;
  const breakdown = modified > 0 && added > 0 ? ` (${modified} modified, ${added} new)` : "";
  if (manifest.changes.length < manifest.totalChanges) {
    return `Show ${manifest.changes.length} of ${manifest.totalChanges} visual changes${breakdown}`;
  }
  if (modified === 0 && added > 0) {
    return `Show ${added} new ${plural(added, "story", "stories")}`;
  }
  if (added === 0) {
    return `Show ${modified} ${plural(modified, "visual change")}`;
  }
  return `Show ${manifest.changes.length} visual changes${breakdown}`;
};

const renderVisualChangeEntry = (change: PrVisualChange): string[] => {
  const label = change.title ? `${change.title} — ${change.name}` : change.storyId;
  const alt = escapeMarkdownAlt(label);
  if (change.kind === "new") {
    return [
      "",
      `**${label}** (\`${change.storyId}\` · new)`,
      "",
      `![After: ${alt}](${change.afterUrl})`,
    ];
  }
  const resized = change.dimensionChanged ? " · resized" : "";
  const meta = `\`${change.storyId}\` · ${formatChangedPercent(change.changedRatio)} changed${resized}`;
  return [
    "",
    `**${label}** (${meta})`,
    "",
    "| Before | After | Diff |",
    "| --- | --- | --- |",
    `| ![Before: ${alt}](${change.beforeUrl}) | ![After: ${alt}](${change.afterUrl}) | ![Diff: ${alt}](${change.diffUrl}) |`,
  ];
};

const renderDiffManifestSection = (manifest: PrDiffManifest): string[] => {
  const lines = ["", "#### Visual Changes", "", describeVisualChangesSummary(manifest)];
  if (manifest.changes.length > 0) {
    lines.push("", "<details>", `<summary>${describeVisualChangesDisclosure(manifest)}</summary>`);
    for (const change of manifest.changes) {
      lines.push(...renderVisualChangeEntry(change));
    }
    lines.push("", "</details>");
  }
  if (manifest.removed.length > 0) {
    lines.push(
      "",
      `- **Removed stories:** ${formatCappedList(manifest.removed.map((story) => story.storyId))}`,
    );
  }
  return lines;
};

const renderHeadOnlyManifestSection = (manifest: PrHeadOnlyManifest): string[] => {
  const reason = manifest.fallbackReason ? ` (${manifest.fallbackReason})` : "";
  const lines = ["", "#### Desktop Screenshots", ""];
  if (manifest.screenshots.length === 0) {
    lines.push(
      `_Base Storybook could not be built for comparison${reason}; no desktop screenshots were captured._`,
    );
    return lines;
  }
  const noun = plural(manifest.screenshots.length, "screenshot");
  lines.push(
    `_Base Storybook could not be built for comparison${reason}; showing ${manifest.screenshots.length} desktop ${noun} from head only._`,
    "",
    "<details>",
    `<summary>Show ${manifest.screenshots.length} desktop ${noun}</summary>`,
  );
  for (const shot of manifest.screenshots) {
    const label = shot.title ? `${shot.title} — ${shot.name}` : shot.storyId;
    lines.push(
      "",
      `**${label}** (\`${shot.storyId}\`)`,
      `![${escapeMarkdownAlt(label)}](${shot.url})`,
    );
  }
  lines.push("", "</details>");
  return lines;
};

const hasVisualManifestContent = (manifest: PrScreenshotManifest | undefined): boolean => {
  if (!manifest) {
    return false;
  }
  if (manifest.mode === "diff") {
    return (
      manifest.checkedCount > 0 ||
      manifest.uncomparableCount > 0 ||
      manifest.changes.length > 0 ||
      manifest.removed.length > 0 ||
      manifest.affected.storyFiles > 0
    );
  }
  return manifest.screenshots.length > 0 || manifest.affected.storyFiles > 0;
};

const renderUiSection = (
  changedFiles: readonly ChangedFile[],
  manifest?: PrScreenshotManifest,
): string[] => {
  const uiFiles = changedFiles.map((file) => file.path).filter(isUiProdPath);
  const showManifest = hasVisualManifestContent(manifest);
  if (uiFiles.length === 0 && !showManifest) {
    return [];
  }

  const lines: string[] = ["### UI Touched"];
  if (uiFiles.length > 0) {
    lines.push(`- **UI modules:** ${summarizePaths(uiFiles)}`);
  }
  if (showManifest && manifest) {
    lines.push(
      ...(manifest.mode === "diff"
        ? renderDiffManifestSection(manifest)
        : renderHeadOnlyManifestSection(manifest)),
    );
  }
  return lines;
};

/** Builds the packet's sections, most in need of the reviewer's judgment first. */
const reviewPacketBlocks = (input: ReviewPacketInput): string[][] => {
  const paths = [...new Set(input.changedFiles.map((file) => file.path))];
  const recordSections = input.recordContent
    ? extractRecordSections(input.recordContent)
    : new Map<string, string>();
  return [
    renderVerificationIntegritySection(input.changedFiles, input.addedLines, recordSections),
    renderDbSection(input),
    renderContractsSection(
      input.changedFiles,
      input.addedLines,
      classifyChangedPaths({ paths }).matched,
    ),
    renderUiSection(input.changedFiles, input.screenshotManifest),
  ].filter((block) => block.length > 0);
};

// Screenshots may still be on their way, so the note claims nothing about UI.
export const EMPTY_REVIEW_PACKET_NOTE = "Nothing to add to the description and diff.";

/**
 * Builds the sticky PR Review Packet: only what the description and diff do not show.
 * `hasFindings` is false when the packet says nothing beyond its size line.
 */
export const buildReviewPacket = (
  input: ReviewPacketInput,
): { markdown: string; hasFindings: boolean } => {
  const size = summarizeDiffSize(input.numstat);
  const blocks = reviewPacketBlocks(input);
  const header = [
    REVIEW_PACKET_MARKER,
    "## Review Packet",
    "",
    `${formatSizeBucket("Prod", size.prod)} · ${formatSizeBucket("Tests", size.tests)} · ${formatSizeBucket("Docs/other", size.docsOther)}`,
  ];

  if (blocks.length === 0) {
    header.push("", EMPTY_REVIEW_PACKET_NOTE);
    return { markdown: `${header.join("\n")}\n`, hasFindings: false };
  }

  return {
    markdown: `${header.join("\n")}\n\n${blocks.map((block) => block.join("\n")).join("\n\n")}\n`,
    hasFindings: true,
  };
};

export const renderReviewPacket = (input: ReviewPacketInput): string =>
  buildReviewPacket(input).markdown;

const DEFAULT_PUBLISHER_LOGIN = "github-actions[bot]";

/** The comment operations the sticky packet needs; `GitHubRestClient` provides them. */
export type ReviewPacketCommentClient = Pick<
  GitHubRestClient,
  "listIssueCommentEntries" | "postIssueComment" | "updateIssueComment"
>;

/**
 * Creates or updates the single sticky Review Packet comment on a pull request. With
 * `createIfMissing: false` it only updates an existing comment, so a packet with nothing to
 * say never adds one but still replaces findings an earlier revision reported.
 */
export const upsertReviewPacketComment = ({
  client,
  prNumber,
  body,
  createIfMissing = true,
  authorLogin = DEFAULT_PUBLISHER_LOGIN,
}: {
  client: ReviewPacketCommentClient;
  prNumber: number;
  body: string;
  createIfMissing?: boolean;
  authorLogin?: string;
}): { action: "created" | "updated" | "skipped"; id?: number } => {
  const existing = client
    .listIssueCommentEntries(prNumber)
    .find(
      (comment) =>
        comment.authorLogin === authorLogin && comment.body.includes(REVIEW_PACKET_MARKER),
    );

  if (existing) {
    client.updateIssueComment(existing.id, body);
    return { action: "updated", id: existing.id };
  }

  if (!createIfMissing) {
    return { action: "skipped" };
  }

  return { action: "created", id: client.postIssueComment(prNumber, body) };
};

const gitRead = (repoRoot: string, args: readonly string[]): string =>
  runGit(repoRoot, args, { maxBuffer: 32 * 1024 * 1024 });

const readGitFileOrEmpty = (repoRoot: string, ref: string, path: string): string => {
  try {
    return gitRead(repoRoot, ["show", `${ref}:${path}`]);
  } catch {
    return "";
  }
};

const readCombinedMigrationSql = (repoRoot: string, ref: string): string => {
  let listing = "";
  try {
    listing = gitRead(repoRoot, [
      "ls-tree",
      "-r",
      "--name-only",
      ref,
      "foundation/db/database/migrations",
    ]);
  } catch {
    return "";
  }
  const sqlFiles = listing
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.endsWith(".sql"))
    .sort();
  return sqlFiles.map((file) => readGitFileOrEmpty(repoRoot, ref, file)).join("\n");
};

const readVerificationRecord = (
  repoRoot: string,
  headRef: string,
  prNumber: number | undefined,
): { content?: string; path?: string } => {
  if (!prNumber) {
    return {};
  }
  const path = recordPath(prNumber);
  if (headRef === "HEAD") {
    const abs = join(repoRoot, path);
    if (existsSync(abs)) {
      return { content: readFileSync(abs, "utf8"), path };
    }
  }
  const content = readGitFileOrEmpty(repoRoot, headRef, path);
  return content ? { content, path } : {};
};

const REVIEW_PACKET_USAGE =
  "Usage: pr-review-packet.ts [--base <ref>] [--head <ref>] [--pr <number>] [--author <login>] [--screenshots-manifest <path>] [--post]";

export type ReviewPacketCliOptions = {
  author: string;
  baseRef: string;
  headRef: string;
  prNumber: number | undefined;
  screenshotsManifest: string | undefined;
  post: boolean;
};

/**
 * Reads the packet's flags strictly, falling back to the pull request environment CI sets;
 * a malformed `--pr` or `PR_NUMBER` is an error rather than a missing record.
 */
export const parseReviewPacketArgs = (
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ReviewPacketCliOptions => {
  const { values } = parseCliArgs(args, {
    options: {
      author: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      pr: { type: "string" },
      "screenshots-manifest": { type: "string" },
      post: { type: "boolean" },
    },
    usage: REVIEW_PACKET_USAGE,
  });
  const prRaw = values.pr ?? env.PR_NUMBER;
  const { base, head } = resolvePrRange(env, values);
  return {
    author: values.author ?? env.PR_AUTHOR ?? "",
    baseRef: base,
    headRef: head,
    prNumber: prRaw ? parseWholeNumber(prRaw, values.pr ? "--pr" : "PR_NUMBER") : undefined,
    screenshotsManifest: values["screenshots-manifest"],
    post: values.post ?? false,
  };
};

/** Dependency bots get no packet; CI still needs `has_ui_changes` to skip the screenshot job. */
const skipsExemptAuthor = (author: string): boolean => {
  if (!author || !EXEMPT_AUTHORS.has(author)) {
    return false;
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, "has_ui_changes=false\n");
  }
  process.stdout.write(`Skipping Review Packet for exempt author ${author}.\n`);
  return true;
};

const RUNTIME_GRANTS_PATH = "foundation/db/database/runtime-grants.sql";

/** Reads the pull request's diff against the merge base of its base and head. */
const readPullRequestDiff = (baseRef: string, headRef: string) => {
  const mergeBase = gitRead(REPO_ROOT, ["merge-base", baseRef, headRef]).trim();
  const range = `${mergeBase}...${headRef}`;
  return {
    mergeBase,
    changedFiles: readChangedFiles(REPO_ROOT, range),
    numstat: parseNumstatZ(gitRead(REPO_ROOT, ["diff", "--numstat", "-z", range])),
    addedLines: parseAddedDiffLines(gitRead(REPO_ROOT, ["diff", "-U0", range])),
  };
};

/** Reads base and head SQL only when database files changed, since the packet compares them then. */
const readDatabaseSql = (hasDbChanges: boolean, mergeBase: string, headRef: string) =>
  hasDbChanges
    ? {
        baseMigrationSql: readCombinedMigrationSql(REPO_ROOT, mergeBase),
        headMigrationSql: readCombinedMigrationSql(REPO_ROOT, headRef),
        baseRuntimeGrantsSql: readGitFileOrEmpty(REPO_ROOT, mergeBase, RUNTIME_GRANTS_PATH),
        headRuntimeGrantsSql: readGitFileOrEmpty(REPO_ROOT, headRef, RUNTIME_GRANTS_PATH),
      }
    : {
        baseMigrationSql: "",
        headMigrationSql: "",
        baseRuntimeGrantsSql: "",
        headRuntimeGrantsSql: "",
      };

/** Reads published visual diffs or head-only screenshots from the manifest `pr-screenshots.ts publish` wrote. */
const readScreenshotManifest = (
  manifestFlag: string | undefined,
): PrScreenshotManifest | undefined => {
  const manifestPath = manifestFlag ? resolve(REPO_ROOT, manifestFlag) : undefined;
  if (!manifestPath || !existsSync(manifestPath)) {
    return undefined;
  }
  return prScreenshotManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
};

const appendGitHubFile = (name: "GITHUB_OUTPUT" | "GITHUB_STEP_SUMMARY", text: string) => {
  const file = process.env[name];
  if (file) {
    appendFileSync(file, text);
  }
};

/** GitHub rejects comment bodies over 65,536 characters. */
const MAX_COMMENT_LENGTH = 65_536;

/** GitHub Actions does not show a step summary larger than 1 MiB. */
export const MAX_STEP_SUMMARY_BYTES = 1024 * 1024;

/**
 * Trims a packet too long for a comment at a line boundary, closing the code fence and
 * disclosures it leaves open, and measures that closing markup so the result fits. The note
 * points to the job summary only when the summary holds the whole packet.
 */
export const fitCommentBody = (
  markdown: string,
  limit = MAX_COMMENT_LENGTH,
  { summaryHasAll = true }: { summaryHasAll?: boolean } = {},
): string => {
  if (markdown.length <= limit) {
    return markdown;
  }
  const note = summaryHasAll
    ? `_The packet is ${markdown.length} characters, more than a comment holds; the Review Packet job summary has all of it._`
    : `_The packet is ${markdown.length} characters, more than a comment holds, so the rest is cut._`;
  let budget = limit;
  // Each pass cuts earlier by the closing markup the last cut needed, until the result fits.
  while (budget > 0) {
    const lineEnd = markdown.lastIndexOf("\n", budget);
    const kept = markdown.slice(0, lineEnd > 0 ? lineEnd : budget);
    const { fence, details } = openBlocks(kept);
    const closing = [
      ...(fence ? [fence] : []),
      ...Array.from({ length: details }, () => "</details>"),
    ];
    const body = [kept, ...closing, "", note, ""].join("\n");
    if (body.length <= limit) {
      return body;
    }
    budget = Math.min(budget - 1, limit - (body.length - kept.length));
  }
  return `${note}\n`;
};

/**
 * What is still open at the end of `markdown`: the line that closes an open code fence, or "",
 * and how many disclosures lack their `</details>`. Follows CommonMark for fences, and counts
 * disclosure tags only outside fenced code, where SQL text could otherwise contain them.
 */
const openBlocks = (markdown: string): { fence: string; details: number } => {
  let active: { indent: string; run: string } | undefined;
  let details = 0;
  for (const line of markdown.split("\n")) {
    const match = /^(\s*)(`{3,}|~{3,})(.*)$/u.exec(line);
    if (match) {
      const [, indent = "", run = "", rest = ""] = match;
      if (!active) {
        active = { indent, run };
      } else if (run[0] === active.run[0] && run.length >= active.run.length && !rest.trim()) {
        active = undefined;
      }
      continue;
    }
    if (!active) {
      // Tags inside a code span are SQL text, not markup.
      const markup = line.replaceAll(/(`+).*?\1/gu, "");
      details +=
        (markup.match(/<details>/gu)?.length ?? 0) - (markup.match(/<\/details>/gu)?.length ?? 0);
    }
  }
  return { fence: active ? `${active.indent}${active.run}` : "", details: Math.max(0, details) };
};

const postReviewPacket = (
  prNumber: number | undefined,
  markdown: string,
  createIfMissing: boolean,
) => {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  if (!repo || !token || !prNumber) {
    throw new Error("Posting requires GITHUB_REPOSITORY, GH_TOKEN, and PR_NUMBER.");
  }
  const result = upsertReviewPacketComment({
    // Posts to the repository named for validation and logging, not one GH_REPO might override.
    client: createGitHubRestClient({
      repoRoot: REPO_ROOT,
      repo: resolveRepoIdentity(REPO_ROOT, { GITHUB_REPOSITORY: repo }),
    }),
    prNumber,
    body: markdown,
    createIfMissing,
  });
  process.stdout.write(`Review Packet comment ${result.action} on ${repo}#${prNumber}.\n`);
};

const runCli = async () => {
  const options = parseReviewPacketArgs(process.argv.slice(2));
  if (skipsExemptAuthor(options.author)) {
    return;
  }

  const diff = readPullRequestDiff(options.baseRef, options.headRef);
  const hasUiChanges = diff.changedFiles.some(
    (file) => file.status !== "deleted" && mayAffectStorybook(file.path),
  );
  appendGitHubFile("GITHUB_OUTPUT", `has_ui_changes=${hasUiChanges ? "true" : "false"}\n`);

  const hasDbChanges = diff.changedFiles.some((file) => isDbPath(file.path));
  const record = readVerificationRecord(REPO_ROOT, options.headRef, options.prNumber);
  const input: ReviewPacketInput = {
    ...diff,
    ...readDatabaseSql(hasDbChanges, diff.mergeBase, options.headRef),
    recordContent: record.content,
    recordFilePath: record.path,
    screenshotManifest: readScreenshotManifest(options.screenshotsManifest),
  };
  const { markdown, hasFindings } = buildReviewPacket(input);
  appendGitHubFile("GITHUB_STEP_SUMMARY", `${markdown}\n`);

  if (options.post) {
    // The summary holds the whole packet only when it was written and is small enough to show.
    const summaryHasAll =
      Boolean(process.env.GITHUB_STEP_SUMMARY) &&
      Buffer.byteLength(markdown) < MAX_STEP_SUMMARY_BYTES;
    postReviewPacket(
      options.prNumber,
      fitCommentBody(markdown, undefined, { summaryHasAll }),
      hasFindings,
    );
  } else {
    process.stdout.write(markdown);
  }
};

if (import.meta.main) {
  await runCli();
}
