import { appendFileSync, existsSync, globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readChangedFiles, touchedPaths } from "./verification-record.ts";

export type WorkspacePackage = {
  name: string;
  dir: string;
  deps: string[];
};

/** The `preflight` job outputs `.github/workflows/verify.yml` reads, named as the workflow spells them. */
export type ChangeClassification = {
  renovate: boolean;
  docs_only: boolean;
  renovate_only: boolean;
  full_run: boolean;
  run_cross_browser: boolean;
  storybook_shards: string[];
  demo_shards: string[];
  workspace_shards: string[];
  run_app: boolean;
  run_storybook: boolean;
  run_release_image: boolean;
  run_tooling: boolean;
  run_package_tests: boolean;
  package_filters: string[];
  dependencies_changed: boolean;
};

/** Pull request label that opts a pull request into the full cross-browser Playwright matrix. */
export const CROSS_BROWSER_LABEL = "ci:cross-browser";

const WORKSPACE_PACKAGE_PATTERNS = [
  "app/package.json",
  "capabilities/access/package.json",
  "interfaces/*/package.json",
  "foundation/*/package.json",
  "capabilities/*/ai/package.json",
  "capabilities/*/business/package.json",
  "capabilities/*/web/package.json",
  "tooling/checkly/package.json",
  "tooling/evals/package.json",
  "tooling/storybook/package.json",
  "tooling/testing/package.json",
];

const ALL_PACKAGES_FILTER = ["@merit/*", "!@merit/storybook"];

const shardList = (count: number) =>
  Array.from({ length: count }, (_, index) => `${index + 1}/${count}`);

// Full cross-browser runs include Firefox and WebKit on @cross-browser journeys; Chromium-only
// PR runs skip those engines and use fewer shards so parallel agent PRs contend less for runners.
const BROWSER_SHARD_COUNTS = {
  full: { storybook: 5, demo: 3, workspace: 6 },
  chromium: { storybook: 4, demo: 2, workspace: 4 },
} as const;

const DOC_FILE_PATTERN =
  /^(docs\/|\.remarkrc\.mjs$|\.github\/pull_request_template\.md$|\.github\/ISSUE_TEMPLATE\/)/;
// Verification records accompany any change, so they never widen its checks.
const RECORD_FILE_PATTERN = /^verifications\//;
const README_OR_ROOT_MD_PATTERN = /(^|\/)README\.md$|^[^/]+\.md$/;

const ROOT_OR_INFRA_PATTERN =
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.node-version|vite\.config\.ts|tsconfig(\.base)?\.json|stylelint\.config\.mjs|\.fallowrc\.jsonc|commitlint\.config\.mjs|compose\.yaml|tooling\/react-compiler\.ts)$/;
const GITHUB_INFRA_PATTERN = /^\.github\/(workflows|actions|rulesets)\//;
// Files that decide which dependency versions are installed, and so what the audit reports.
const DEPENDENCY_FILE_PATTERN = /(^|\/)package\.json$|^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$/;
const RELEASE_IMAGE_INPUT_PATTERN =
  /^(?:Dockerfile$|\.dockerignore$|\.github\/workflows\/verify\.yml$|app\/runtime\/|app\/scripts\/serve\.ts$|tooling\/deploy\/)/;
const WORKSPACE_BROWSER_DIR = "tooling/verification/workspace-browser/";
// Changes to browser matrix config, Playwright containers, or the Verify workflow itself must prove
// all engines before merging.
const CROSS_BROWSER_INFRA_PATTERN =
  /^(?:tooling\/testing\/browser\/|\.github\/workflows\/verify\.yml$)|(?:^|[/.])playwright\.config\.ts$/;

// Storybook loads stories directly from these source trees without declaring them as package.json dependencies.
const STORYBOOK_SOURCE_PATTERN =
  /^(foundation\/(ui|forms|tables)\/src\/|interfaces\/(product|admin)\/src\/|capabilities\/[^/]+\/web\/src\/)/;

const isRecordFile = (file: string) => RECORD_FILE_PATTERN.test(file);

const isDocFile = (file: string) =>
  DOC_FILE_PATTERN.test(file) || README_OR_ROOT_MD_PATTERN.test(file) || isRecordFile(file);

const isRootOrInfraFile = (file: string) =>
  file.startsWith(WORKSPACE_BROWSER_DIR) ||
  ROOT_OR_INFRA_PATTERN.test(file) ||
  GITHUB_INFRA_PATTERN.test(file);

const isCrossBrowserInfraFile = (file: string) =>
  file.startsWith(WORKSPACE_BROWSER_DIR) || CROSS_BROWSER_INFRA_PATTERN.test(file);

type PackageManifest = {
  name?: unknown;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
};

const readPackageManifest = (repoRoot: string, relPath: string) => {
  const parsed: unknown = JSON.parse(readFileSync(join(repoRoot, relPath), "utf8"));
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Invalid package.json at ${relPath}`);
  }
  const manifest = parsed as PackageManifest;
  if (
    typeof manifest.name !== "string" ||
    !/^@merit\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(manifest.name)
  ) {
    throw new Error(`Invalid Merit package name in ${relPath}`);
  }
  return {
    dir: relPath.slice(0, -"/package.json".length),
    name: manifest.name,
    depsMap: { ...manifest.dependencies, ...manifest.devDependencies },
  };
};

export const loadWorkspacePackages = (repoRoot: string): WorkspacePackage[] => {
  const manifestPaths = WORKSPACE_PACKAGE_PATTERNS.flatMap((pattern) =>
    globSync(pattern, { cwd: repoRoot }),
  )
    .map((p) => p.replace(/\\/g, "/"))
    .filter((p) => existsSync(join(repoRoot, p)))
    .sort((a, b) => a.localeCompare(b));

  const manifests = manifestPaths.map((relPath) => readPackageManifest(repoRoot, relPath));
  const workspaceNames = new Set(manifests.map((m) => m.name));

  return manifests.map(({ name, dir, depsMap }) => ({
    name,
    dir,
    deps: Object.keys(depsMap).filter((dep) => workspaceNames.has(dep)),
  }));
};

const reverseDependencies = (workspacePackages: readonly WorkspacePackage[]) => {
  const dependents = new Map<string, Set<string>>(
    workspacePackages.map((p) => [p.name, new Set()]),
  );
  for (const pkg of workspacePackages) {
    for (const dep of pkg.deps) {
      dependents.get(dep)?.add(pkg.name);
    }
  }
  return dependents;
};

/** Adds every package that depends, directly or transitively, on one of `names`. */
const withTransitiveDependents = (
  names: readonly string[],
  dependents: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> => {
  const affected = new Set(names);
  const queue = [...affected];
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const dependent of dependents.get(current) ?? []) {
      if (!affected.has(dependent)) {
        affected.add(dependent);
        queue.push(dependent);
      }
    }
  }
  return affected;
};

/** Finds the packages owning `files` (the deepest package directory wins) and their dependents. */
const findAffectedPackages = (files: string[], workspacePackages: WorkspacePackage[]) => {
  const byLongestDir = workspacePackages.toSorted((a, b) => b.dir.length - a.dir.length);
  const owners = files.flatMap((file) => {
    const owner = byLongestDir.find((p) => file === p.dir || file.startsWith(`${p.dir}/`));
    return owner ? [owner.name] : [];
  });
  return withTransitiveDependents(owners, reverseDependencies(workspacePackages));
};

/** An unknown diff counts as a dependency change, so the audit blocks when in doubt. */
const changesDependencies = (files: string[] | null) =>
  files === null || files.length === 0 || files.some((file) => DEPENDENCY_FILE_PATTERN.test(file));

const APP_PACKAGE = "@merit/app";
const STORYBOOK_PACKAGE = "@merit/storybook";
const TOOLING_PATH_PREFIXES = ["tooling/", ".agents/", ".claude/", ".greptile/", ".vite-hooks/"];

const isToolingFile = (file: string) =>
  TOOLING_PATH_PREFIXES.some((prefix) => file.startsWith(prefix)) ||
  file === ".coderabbit.yaml" ||
  file.endsWith("/vite.config.ts");

/** Which checks a change needs: none beyond the light ones, every check, or the affected areas. */
type ChangeScope =
  | { mode: "skip"; reason: "docs_only" | "renovate_only" }
  | { mode: "full" }
  | {
      mode: "affected";
      runApp: boolean;
      runStorybook: boolean;
      runTooling: boolean;
      /** Workspace packages whose tests run; Storybook runs as its own job. */
      packageFilters: string[];
    };

type ChangePlan = {
  /** Runs the Renovate config check: a manual run, or a pull request that edits renovate.json. */
  renovate: boolean;
  dependenciesChanged: boolean;
  runReleaseImage: boolean;
  runCrossBrowser: boolean;
  scope: ChangeScope;
};

const affectedScope = (files: string[], workspacePackages: WorkspacePackage[]): ChangeScope => {
  const affected = findAffectedPackages(files, workspacePackages);
  // Stories can import runtime values from their host package's transitive dependencies.
  const runStorybook =
    affected.has(STORYBOOK_PACKAGE) ||
    files.some((file) => STORYBOOK_SOURCE_PATTERN.test(file)) ||
    workspacePackages.some(
      (pkg) => affected.has(pkg.name) && STORYBOOK_SOURCE_PATTERN.test(`${pkg.dir}/src/`),
    );
  return {
    mode: "affected",
    runApp: affected.has(APP_PACKAGE),
    runStorybook,
    runTooling: files.some(isToolingFile),
    packageFilters: [...affected]
      .filter((name) => name !== STORYBOOK_PACKAGE)
      .sort((a, b) => a.localeCompare(b)),
  };
};

const pullRequestScope = (files: string[], workspacePackages: WorkspacePackage[]): ChangeScope => {
  if (files.length > 0 && files.every(isDocFile)) {
    return { mode: "skip", reason: "docs_only" };
  }
  if (
    files.includes("renovate.json") &&
    files.every((f) => f === "renovate.json" || isRecordFile(f))
  ) {
    return { mode: "skip", reason: "renovate_only" };
  }
  if (files.length === 0 || files.some(isRootOrInfraFile)) {
    return { mode: "full" };
  }
  return affectedScope(files, workspacePackages);
};

const runsCrossBrowser = (
  eventName: string,
  changedFiles: string[] | null,
  labels: readonly string[],
) =>
  eventName !== "pull_request" ||
  labels.includes(CROSS_BROWSER_LABEL) ||
  changedFiles === null ||
  changedFiles.length === 0 ||
  changedFiles.some(isCrossBrowserInfraFile);

/** Pushes and manual runs check everything; pull requests check what they touch. */
const planChangedChecks = ({
  eventName,
  changedFiles,
  workspacePackages,
  labels = [],
}: {
  eventName: string;
  changedFiles: string[] | null;
  workspacePackages: WorkspacePackage[];
  labels?: readonly string[];
}): ChangePlan => {
  const dependenciesChanged =
    eventName === "workflow_dispatch" || changesDependencies(changedFiles);
  const files = (changedFiles ?? []).filter(Boolean);
  const runReleaseImage =
    dependenciesChanged || files.some((file) => RELEASE_IMAGE_INPUT_PATTERN.test(file));
  const runCrossBrowser = runsCrossBrowser(eventName, changedFiles, labels);
  if (eventName !== "pull_request") {
    return {
      renovate: eventName === "workflow_dispatch",
      dependenciesChanged,
      runReleaseImage,
      runCrossBrowser,
      scope: { mode: "full" },
    };
  }
  return {
    renovate: files.includes("renovate.json"),
    dependenciesChanged,
    runReleaseImage,
    runCrossBrowser,
    scope: pullRequestScope(files, workspacePackages),
  };
};

/** Spells a plan as the step outputs `.github/workflows/verify.yml` reads, keys and values unchanged. */
const toWorkflowOutputs = ({
  renovate,
  dependenciesChanged,
  runReleaseImage,
  runCrossBrowser,
  scope,
}: ChangePlan): ChangeClassification => {
  const full = scope.mode === "full";
  const affected = scope.mode === "affected" ? scope : null;
  const packageFilters = full ? ALL_PACKAGES_FILTER : (affected?.packageFilters ?? []);
  const shardCounts = runCrossBrowser ? BROWSER_SHARD_COUNTS.full : BROWSER_SHARD_COUNTS.chromium;
  return {
    renovate,
    docs_only: scope.mode === "skip" && scope.reason === "docs_only",
    renovate_only: scope.mode === "skip" && scope.reason === "renovate_only",
    full_run: full,
    run_cross_browser: runCrossBrowser,
    storybook_shards: shardList(shardCounts.storybook),
    demo_shards: shardList(shardCounts.demo),
    workspace_shards: shardList(shardCounts.workspace),
    run_app: full || affected?.runApp === true,
    run_storybook: full || affected?.runStorybook === true,
    run_release_image: runReleaseImage,
    run_tooling: full || affected?.runTooling === true,
    run_package_tests: packageFilters.length > 0,
    package_filters: packageFilters,
    dependencies_changed: dependenciesChanged,
  };
};

export const classifyChangedFiles = (input: {
  eventName: string;
  /** Files changed by the pull request or push, or null when the diff is unknown. */
  changedFiles: string[] | null;
  workspacePackages: WorkspacePackage[];
  /** Labels on the pull request, when available. */
  labels?: readonly string[];
}): ChangeClassification => toWorkflowOutputs(planChangedChecks(input));

export const parseLabels = (raw: string | undefined): string[] => {
  if (!raw?.trim()) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
};

// A rename lists the path it left as well as the one it reached, so both packages are affected.
export const diffFiles = (repoRoot: string, diffRange: string) =>
  touchedPaths(readChangedFiles(repoRoot, diffRange));

// git reports a commit this checkout lacks as an invalid range, a bad object or an unknown
// revision. The changes job runs before dependencies install, so this uses no schema library.
const isMissingCommitError = (error: unknown) =>
  error instanceof Error &&
  "stderr" in error &&
  typeof error.stderr === "string" &&
  /Invalid revision range|bad object|unknown revision|bad revision/.test(error.stderr);

// A push compares with the commit before it. A new branch has no such commit,
// and a force push may name one this checkout lacks, so the diff is unknown.
const pushedFiles = (repoRoot: string) => {
  const beforeSha = process.env.BEFORE_SHA;
  if (!beforeSha || /^0+$/.test(beforeSha)) {
    return null;
  }
  try {
    return diffFiles(repoRoot, `${beforeSha}..${process.env.HEAD_SHA || "HEAD"}`);
  } catch (error) {
    if (!isMissingCommitError(error)) {
      throw error;
    }
    return null;
  }
};

// A pull request compares its head with the merge base of its base commit.
const pullRequestFiles = (repoRoot: string) => {
  const baseSha = process.env.PR_BASE_SHA;
  const headSha = process.env.PR_HEAD_SHA || "HEAD";
  return diffFiles(repoRoot, baseSha ? `${baseSha}...${headSha}` : "HEAD^1...HEAD");
};

const runCli = () => {
  const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const eventName = process.env.EVENT_NAME ?? "pull_request";
  const changedFiles =
    eventName === "pull_request" ? pullRequestFiles(repoRoot) : pushedFiles(repoRoot);
  const labels = eventName === "pull_request" ? parseLabels(process.env.PR_LABELS_JSON) : [];
  const workspacePackages = loadWorkspacePackages(repoRoot);
  const result = classifyChangedFiles({ eventName, changedFiles, workspacePackages, labels });

  const lines = Object.entries(result).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  process.stdout.write(`${lines.join("\n")}\n`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
  }
};

if (import.meta.main) {
  runCli();
}
