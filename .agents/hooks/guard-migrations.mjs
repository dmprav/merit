import { execFileSync } from "node:child_process";
import { existsSync, globSync, realpathSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import { readHookInput } from "./hook-input.mjs";
import { migrationWriteTargets } from "./migration-write-targets.mjs";

const MIGRATIONS_PREFIX = "foundation/db/database/migrations/";

/** @param {string} value */
const toPosix = (value) => value.replaceAll("\\", "/");

/**
 * @param {string[]} args
 * @param {string} cwd
 */
const git = (args, cwd) => {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
};

/** @param {string} cwd */
const baseRef = (cwd) => {
  for (const ref of ["origin/main", "main", "HEAD"]) {
    if (git(["rev-parse", "--verify", "--quiet", ref], cwd)) {
      return ref;
    }
  }
  return "";
};

/** @param {string} ref @param {string} pathspec @param {string} cwd */
const committedMigrations = (ref, pathspec, cwd) =>
  git(["--literal-pathspecs", "ls-tree", "-rz", "--name-only", ref, "--", pathspec], cwd)
    .split("\0")
    .filter((entry) => entry.endsWith(".sql"));

/** @param {string} path @param {boolean} tree */
const findAppliedMigration = (path, tree) => {
  if (!tree && !path.endsWith(".sql")) {
    return null;
  }
  // Worktrees nest under the primary checkout, so the owning checkout comes from the file, not the cwd.
  let dir = tree && statSync(path, { throwIfNoEntry: false })?.isDirectory() ? path : dirname(path);
  while (!existsSync(dir) && dirname(dir) !== dir) {
    dir = dirname(dir);
  }
  const repoRoot = git(["rev-parse", "--show-toplevel"], dir);
  if (!repoRoot) {
    return null;
  }
  const relPath = toPosix(relative(repoRoot, resolve(realpathSync(dir), relative(dir, path))));
  const inMigrations = relPath.startsWith(MIGRATIONS_PREFIX);
  const coversMigrations = tree && (relPath === "" || MIGRATIONS_PREFIX.startsWith(`${relPath}/`));
  if (!inMigrations && !coversMigrations) {
    return null;
  }
  const ref = baseRef(repoRoot);
  if (!ref) {
    return null;
  }
  const pathspec = inMigrations ? relPath : MIGRATIONS_PREFIX;
  const [applied] = committedMigrations(ref, pathspec, repoRoot);
  return applied ? { path: applied, ref } : null;
};

/** @param {string[]} pathspecs @param {string} cwd */
const findGitAppliedMigration = (pathspecs, cwd) => {
  const repoRoot = git(["rev-parse", "--show-toplevel"], cwd);
  const ref = repoRoot && baseRef(repoRoot);
  if (!ref) {
    return null;
  }
  const matchedPaths = new Set(
    git(["ls-files", "--full-name", `--with-tree=${ref}`, "-z", "--", ...pathspecs], cwd).split(
      "\0",
    ),
  );
  // ls-files includes paths from the index, so confirm the match also exists in the base tree.
  const applied = committedMigrations(ref, MIGRATIONS_PREFIX, repoRoot).find((path) =>
    matchedPaths.has(path),
  );
  return applied ? { path: applied, ref } : null;
};

/** @param {{ path: string; ref: string } | null} applied */
const blockMigration = (applied) => {
  if (!applied) {
    return;
  }
  process.stderr.write(
    `Blocked: "${applied.path}" is an already-committed SQL migration (${applied.ref}). Generate a new migration with Drizzle instead of modifying applied migrations.\n`,
  );
  process.exit(2);
};

/** @param {string} command @param {string} cwd */
const checkBash = (command, cwd) => {
  for (const target of migrationWriteTargets(command, cwd)) {
    if ("pathspecs" in target) {
      blockMigration(findGitAppliedMigration(target.pathspecs, target.cwd));
      continue;
    }
    const { path, tree } = target;
    const paths = /[*?[]/.test(path) ? [path, ...globSync(path)] : [path];
    for (const match of paths) {
      blockMigration(findAppliedMigration(match, tree));
    }
  }
};

const main = () => {
  const { eventCwd, toolInput } = readHookInput();
  const cwd = eventCwd || process.cwd();
  if (typeof toolInput.command === "string") {
    checkBash(toolInput.command, cwd);
    return;
  }
  const path = typeof toolInput.file_path === "string" ? toolInput.file_path : toolInput.path;
  if (typeof path === "string" && path) {
    blockMigration(findAppliedMigration(resolve(cwd, path), false));
  }
};

main();
