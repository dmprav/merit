import { existsSync, readFileSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { createGitHubRestClient, resolveRepoIdentity } from "../agents/github.ts";
import { parseCliArgs, parseWholeNumber } from "../cli.ts";
import { runGit } from "../git.ts";
import { REPO_ROOT } from "../paths.ts";
import { classifyChangedPaths } from "./architecture/mechanisms.ts";
import {
  type NumstatEntry,
  type AddedDiffLine,
  summarizeDiffSize,
  parseNumstatZ,
  parseAddedDiffLines,
  mayAffectStorybook,
  isDbPath,
} from "./pr-review/diff.ts";
import {
  REVIEW_PACKET_MARKER,
  upsertReviewPacketComment,
  appendGitHubFile,
  MAX_STEP_SUMMARY_BYTES,
  fitCommentBody,
} from "./pr-review/publish.ts";
import {
  ARCHITECTURE_ALLOWLIST_PATHS,
  renderVerificationIntegritySection,
  renderDbSection,
  renderContractsSection,
  formatSizeBucket,
} from "./pr-review/verification.ts";
import { renderUiSection } from "./pr-review/visual-changes.ts";
import { type PrScreenshotManifest, prScreenshotManifestSchema } from "./pr-screenshots.ts";
import {
  type ChangedFile,
  extractRecordSections,
  recordPath,
  resolvePrRange,
  EXEMPT_AUTHORS,
  readChangedFiles,
} from "./verification-record.ts";

export {
  REVIEW_PACKET_MARKER,
  type ReviewPacketCommentClient,
  upsertReviewPacketComment,
  MAX_STEP_SUMMARY_BYTES,
  fitCommentBody,
} from "./pr-review/publish.ts";
export { summarizePaths } from "./pr-review/verification.ts";
export {
  type NumstatEntry,
  type DiffSizeBucket,
  type DiffSizeSummary,
  type AddedDiffLine,
  mayAffectStorybook,
  parseNumstatZ,
  parseAddedDiffLines,
  summarizeDiffSize,
} from "./pr-review/diff.ts";
export {
  formatChangedPercent,
  describeVisualChangesSummary,
  describeVisualChangesDisclosure,
} from "./pr-review/visual-changes.ts";

export type ReviewPacketInput = {
  changedFiles: readonly ChangedFile[];
  numstat: readonly NumstatEntry[];
  addedLines: readonly AddedDiffLine[];
  architectureAllowlistSources?: Readonly<Record<string, string>>;
  baseMigrationSql: string;
  headMigrationSql: string;
  baseRuntimeGrantsSql?: string;
  headRuntimeGrantsSql?: string;
  recordContent?: string;
  recordFilePath?: string;
  screenshotManifest?: PrScreenshotManifest;
};

/** Builds the packet's sections, most in need of the reviewer's judgment first. */
const reviewPacketBlocks = (input: ReviewPacketInput): string[][] => {
  const paths = [...new Set(input.changedFiles.map((file) => file.path))];
  const recordSections = input.recordContent
    ? extractRecordSections(input.recordContent)
    : new Map<string, string>();
  return [
    renderVerificationIntegritySection(input, recordSections),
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
    architectureAllowlistSources: Object.fromEntries(
      ARCHITECTURE_ALLOWLIST_PATHS.filter((path) =>
        diff.addedLines.some((line) => line.path === path),
      ).map((path) => [path, readGitFileOrEmpty(REPO_ROOT, options.headRef, path)]),
    ),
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
