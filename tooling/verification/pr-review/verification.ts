import { parseSync, Visitor } from "vite-plus";

import { findProtectedPaths } from "../agent-policy.ts";
import type { MatchedMechanism } from "../architecture/mechanisms.ts";
import { coverageRangeHint, coverageNodeHint } from "../coverage.ts";
import type { ReviewPacketInput } from "../pr-review-packet.ts";
import { renderSchemaDelta } from "../schema-delta.ts";
import { type ChangedFile, isNoneSection } from "../verification-record.ts";
import {
  type AddedDiffLine,
  type DiffSizeBucket,
  isDbPath,
  isTestPath,
  isCiOrCoverageConfigPath,
} from "./diff.ts";

const MAX_LIST_ITEMS = 12;

const ARCHITECTURE_SERVER_IMPORTS = "tooling/verification/architecture/server-imports.ts";
const ARCHITECTURE_CONFIG = "tooling/verification/architecture/config.ts";
export const ARCHITECTURE_ALLOWLIST_PATHS = [
  ARCHITECTURE_SERVER_IMPORTS,
  ARCHITECTURE_CONFIG,
] as const;
const FILE_ALLOWLISTS = new Set(["pure", "excludeFiles", "ignorePatterns"]);

const SUPPRESSION_PATTERNS = {
  code: [
    { label: "oxlint-disable", regex: /\boxlint-disable\b/u },
    { label: "eslint-disable", regex: /\beslint-disable\b/u },
    { label: "@ts-ignore", regex: /@ts-ignore\b/u },
    { label: "@ts-expect-error", regex: /@ts-expect-error\b/u },
    { label: "as any", regex: /\bas\s+any\b/u },
    { label: "fallow-ignore", regex: /\bfallow-ignore\b/u },
    { label: "thresholdOverrides", regex: /"thresholdOverrides"/u },
  ],
  css: [{ label: "stylelint-disable", regex: /\bstylelint-disable\b/u }],
};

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

export const formatCappedList = (items: readonly string[], limit = MAX_LIST_ITEMS): string => {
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

export const formatSizeBucket = (label: string, bucket: DiffSizeBucket) =>
  `**${label}:** \`+${bucket.additions}/-${bucket.deletions}\` (${bucket.files} ${bucket.files === 1 ? "file" : "files"})`;

const MIGRATIONS_DIRECTORY = "foundation/db/database/migrations/";

/** Lists changed SQL migrations, or nothing when no `.sql` migration changed. */
const migrationLines = (dbFiles: readonly ChangedFile[]): string[] => {
  const summary = dbFiles
    .filter((file) => file.path.startsWith(MIGRATIONS_DIRECTORY) && file.path.endsWith(".sql"))
    .map((file) => `${file.status} \`${file.path.replace(MIGRATIONS_DIRECTORY, "")}\``);
  return summary.length > 0 ? [`- **Migrations:** ${summary.join(", ")}`] : [];
};

export const renderDbSection = (input: ReviewPacketInput): string[] => {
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

export const renderContractsSection = (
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

const suppressionPatternsForPath = (path: string) => {
  if (path.endsWith(".css")) {
    return SUPPRESSION_PATTERNS.css;
  }
  return isCodePath(path) || path === ".fallowrc.jsonc" ? SUPPRESSION_PATTERNS.code : [];
};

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
    } else {
      suppressions.push(
        ...suppressionPatternsForPath(entry.path)
          .filter(({ regex }) => regex.test(entry.text))
          .map(({ label }) => `${label} at ${location}`),
      );
    }
  }
  return { suppressions, testWeakenings };
};

const addedArchitectureAllowlistEntries = (input: ReviewPacketInput): string[] => {
  const entries = new Set<string>();
  for (const path of ARCHITECTURE_ALLOWLIST_PATHS) {
    const source = input.architectureAllowlistSources?.[path];
    const added = input.addedLines.filter(
      (line) => line.path === path && !/^\s*(?:$|\/\/|\/\*|\*)/u.test(line.text),
    );
    if (!source || added.length === 0) {
      continue;
    }

    // The zero-context diff can omit both the call opener and the file allowlist name.
    const record = (label: string, { start, end }: { start: number; end: number }) => {
      const firstLine = source.slice(0, start).split("\n").length;
      const lastLine = firstLine + source.slice(start, end).split("\n").length - 1;
      const match = added.find(({ line }) => line >= firstLine && line <= lastLine);
      if (match) {
        entries.add(`${label} at ${path}:${match.line}`);
      }
    };

    const { program } = parseSync(path, source);
    new Visitor({
      CallExpression(node) {
        if (
          path === ARCHITECTURE_SERVER_IMPORTS &&
          node.callee.type === "Identifier" &&
          node.callee.name === "permitServer"
        ) {
          record("permitServer", node);
        }
      },
      Property({ key, value }) {
        if (path !== ARCHITECTURE_CONFIG || value.type !== "ArrayExpression") {
          return;
        }
        const name =
          key.type === "Identifier" ? key.name : key.type === "Literal" ? key.value : null;
        if (typeof name === "string" && FILE_ALLOWLISTS.has(name)) {
          for (const entry of value.elements) {
            if (entry) {
              record(name, entry);
            }
          }
        }
      },
    }).visit(program);
  }
  return [...entries];
};

/** Renders a bullet per non-empty list, in the given order. */
const listBullets = (
  rows: ReadonlyArray<readonly [string, readonly string[], (items: readonly string[]) => string]>,
): string[] =>
  rows
    .filter(([, items]) => items.length > 0)
    .map(([label, items, format]) => `- **${label}:** ${format(items)}`);

export const renderVerificationIntegritySection = (
  input: ReviewPacketInput,
  recordSections: Map<string, string>,
): string[] => {
  const { changedFiles, addedLines } = input;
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
    [
      "Added architecture allowlist entries",
      addedArchitectureAllowlistEntries(input),
      formatCappedList,
    ],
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
