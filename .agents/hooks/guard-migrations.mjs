import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import { readHookInput } from "./hook-input.mjs";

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

const main = () => {
  const { eventCwd, toolInput } = readHookInput();
  const targetPath = typeof toolInput.file_path === "string" ? toolInput.file_path : toolInput.path;
  if (typeof targetPath !== "string" || !targetPath) {
    process.exit(0);
  }

  const cwd = eventCwd || process.cwd();
  const resolved = isAbsolute(targetPath) ? targetPath : resolve(cwd, targetPath);
  // Worktrees nest under the primary checkout, so the owning checkout comes from the file, not the cwd.
  let dir = dirname(resolved);
  while (!existsSync(dir) && dirname(dir) !== dir) {
    dir = dirname(dir);
  }
  const repoRoot = git(["rev-parse", "--show-toplevel"], dir) || cwd;
  const relPath = toPosix(relative(repoRoot, resolved));

  if (!relPath.startsWith(MIGRATIONS_PREFIX) || !relPath.endsWith(".sql")) {
    process.exit(0);
  }

  const ref = baseRef(repoRoot);
  if (!ref) {
    process.exit(0);
  }

  const existing = git(["ls-tree", "-r", "--name-only", ref, "--", relPath], repoRoot);
  if (existing === relPath) {
    process.stderr.write(
      `Blocked: "${relPath}" is an already-committed SQL migration (${ref}). Generate a new migration with Drizzle instead of modifying applied migrations.\n`,
    );
    process.exit(2);
  }
};

main();
