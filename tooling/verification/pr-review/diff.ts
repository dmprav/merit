import { normalizeRepoPath } from "../../cli.ts";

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

export const isTestPath = (path: string) =>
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

export const isDbPath = (path: string) =>
  path.startsWith("foundation/db/database/") ||
  path.startsWith("foundation/db/src/") ||
  /(?:^|\/)(?:[^/]*-)?schema\.ts$/u.test(path);

export const isUiProdPath = (path: string) =>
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

export const isCiOrCoverageConfigPath = (path: string) =>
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
