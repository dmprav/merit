import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

import { isHooksPathKey, writesHooksPath } from "./git-hooks-config.mjs";
import { isOption, parseGitInvocations } from "./git-invocation.mjs";
import { readHookInput } from "./hook-input.mjs";

/** @typedef {import("./git-invocation.mjs").GitInvocation} GitInvocation */

const HOOK_DISABLE_VARIABLES = ["HUSKY", "VP_GIT_HOOKS", "VITE_GIT_HOOKS"];
const PUSH_VALUE_FLAGS = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);
const COMMIT_VALUE_FLAGS = [
  "--author",
  "--cleanup",
  "--date",
  "--file",
  "--fixup",
  "--inter-hunk-context",
  "--message",
  "--pathspec-from-file",
  "--reedit-message",
  "--reuse-message",
  "--squash",
  "--template",
  "--trailer",
  "--unified",
];

/** @param {string} cwd */
const currentBranch = (cwd) => {
  try {
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
};

/** @param {string} cwd */
const checkoutKey = (cwd) => {
  try {
    const gitDir = execFileSync("git", ["rev-parse", "--git-dir"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return gitDir ? resolve(cwd, gitDir) : cwd;
  } catch {
    return cwd;
  }
};

/** @param {string} token */
const isCommitNoVerify = (token) =>
  // These short options take a value, so the rest of their cluster is an argument.
  /^-[^-FcCmtUSu]*n/.test(token);

/** @param {string} token @param {string} subcommand */
const takesNextArgument = (token, subcommand) => {
  if (subcommand === "commit") {
    return (
      /^-[^-FcCmtUSu]*[FcCmtU]$/.test(token) ||
      (!token.includes("=") && COMMIT_VALUE_FLAGS.some((flag) => isOption(token, flag, 3)))
    );
  }
  return (
    /^-[^-o]*o$/.test(token) ||
    (!token.includes("=") &&
      [...PUSH_VALUE_FLAGS, "--recurse-submodules"].some((flag) => isOption(token, flag, 3)))
  );
};

/** @param {string} subcommand @param {string[]} args */
const bypassesHooks = (subcommand, args) => {
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? "";
    if (token === "--") {
      break;
    }
    // Both commands also have --no-verbose, so --no-veri is the first unique prefix.
    if (isOption(token, "--no-verify", 9) || (subcommand === "commit" && isCommitNoVerify(token))) {
      return true;
    }
    if (takesNextArgument(token, subcommand)) {
      i += 1;
    }
  }
  return false;
};

/** @param {GitInvocation} invocation */
const checkHookOptions = ({ subcommand, subArgs, configKeys, environment }) => {
  if (subcommand === "config" && writesHooksPath(subArgs)) {
    return "git config core.hooksPath";
  }
  if (subcommand !== "commit" && subcommand !== "push") {
    return null;
  }
  const disabledBy = HOOK_DISABLE_VARIABLES.find((flag) => environment.get(flag) === "0");
  if (disabledBy) {
    return `git ${subcommand} with ${disabledBy}=0`;
  }
  if (
    configKeys.some(isHooksPathKey) ||
    [...environment].some(
      ([name, key]) => /^GIT_CONFIG_KEY_[0-9]+$/.test(name) && isHooksPathKey(key),
    )
  ) {
    return `git ${subcommand} with core.hooksPath override`;
  }
  return bypassesHooks(subcommand, subArgs) ? `git ${subcommand} --no-verify` : null;
};

/** @param {string[]} tokens */
const hasCleanForceAndDir = (tokens) => {
  let hasForce = false;
  let hasDir = false;
  for (const token of tokens) {
    // `git clean` has a single `--f*` option, so `--f` already resolves to `--force`.
    if (isOption(token, "--force", 3)) {
      hasForce = true;
    } else if (/^-[A-Za-z]+$/.test(token)) {
      if (token.includes("f")) {
        hasForce = true;
      }
      if (token.includes("d")) {
        hasDir = true;
      }
    }
  }
  return hasForce && hasDir;
};

/** @param {string} token */
const isForceFlag = (token) =>
  // `git push` also has --follow-tags, --force-with-lease, and --force-if-includes, so git rejects
  // every abbreviation of --force itself as ambiguous; only the exact spelling or the unique
  // longer prefixes below resolve.
  token === "--force" ||
  /^-[A-Za-z]*f[A-Za-z]*$/.test(token) ||
  isOption(token, "--force-with-lease", 9) ||
  isOption(token, "--force-if-includes", 9);

/**
 * Extract positional arguments to `git push` (skipping flags and option values).
 * @param {string[]} args
 * @returns {string[]}
 */
const extractPushPositionals = (args) => {
  /** @type {string[]} */
  const positionals = [];
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? "";
    if (afterDoubleDash) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (PUSH_VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith("-")) {
      continue;
    }
    positionals.push(token);
  }
  return positionals;
};

const branchCreationFlags = new Set(["-b", "-B", "-c", "-C", "--orphan"]);

/** @param {string[]} subArgs */
const readBranchArgument = (subArgs) => {
  /** @type {string | null} */
  let seenPositional = null;
  let afterDoubleDash = false;
  for (let i = 0; i < subArgs.length; i += 1) {
    const token = subArgs[i] ?? "";
    if (!afterDoubleDash && token === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && branchCreationFlags.has(token)) {
      return subArgs[i + 1] ?? null;
    }
    if (!afterDoubleDash && token.startsWith("-")) {
      continue;
    }
    if (seenPositional !== null) {
      return null;
    }
    seenPositional = token;
  }
  return seenPositional;
};

/**
 * Extract target branch name from git switch or checkout, ignoring checkout pathspecs.
 * @param {string} subcommand
 * @param {string[]} subArgs
 */
const extractSwitchedBranch = (subcommand, subArgs) => {
  if (subcommand !== "switch" && subcommand !== "checkout") {
    return null;
  }
  const hasCreateFlag = subArgs.some((token) => branchCreationFlags.has(token));
  if (subcommand === "checkout" && subArgs.includes("--") && !hasCreateFlag) {
    return null;
  }
  return readBranchArgument(subArgs);
};

/** @param {string} pattern */
const matchesMainGlob = (pattern) => {
  if (!pattern) {
    return false;
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  const regex = new RegExp(`^${escaped}$`);
  return regex.test("main") || regex.test("refs/heads/main");
};

/**
 * @param {string} spec
 * @param {string} branchName
 */
const refspecTargetsMain = (spec, branchName) => {
  const clean = spec.startsWith("+") ? spec.slice(1) : spec;
  if (clean === ":") {
    return true;
  }
  const colon = clean.indexOf(":");
  if (colon !== -1) {
    const dst = clean.slice(colon + 1);
    return matchesMainGlob(dst) || ((dst === "" || dst === "HEAD") && branchName === "main");
  }
  return matchesMainGlob(clean) || (clean === "HEAD" && branchName === "main");
};

/**
 * @param {string[]} refspecs
 * @param {string} branchName
 */
const targetsMain = (refspecs, branchName) => {
  if (refspecs.some((spec) => refspecTargetsMain(spec, branchName))) {
    return true;
  }
  if (refspecs.length === 0) {
    return branchName === "main";
  }
  return false;
};

/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {boolean} mayBeOnMain
 */
const isForcedPushToMain = (args, cwd, mayBeOnMain) => {
  if (args.some((arg) => isOption(arg, "--mirror", 3))) {
    return true;
  }
  const hasForceFlag = args.some(isForceFlag);
  const hasAllOrBranches = args.includes("--all") || args.includes("--branches");
  if (hasForceFlag && hasAllOrBranches) {
    return true;
  }
  const branchName = mayBeOnMain ? "main" : currentBranch(cwd);
  const refspecs = extractPushPositionals(args).slice(1);
  const hasForcedMainRefspec = refspecs.some(
    (spec) => spec.startsWith("+") && refspecTargetsMain(spec, branchName),
  );
  return (hasForceFlag && targetsMain(refspecs, branchName)) || hasForcedMainRefspec;
};

/**
 * @param {GitInvocation} invocation
 * @param {Set<string>} mayBeOnMain
 * @returns {string | null}
 */
const checkInvocation = (invocation, mayBeOnMain) => {
  const { subcommand, subArgs, targetCwd } = invocation;
  const blockedHookOption = checkHookOptions(invocation);
  if (blockedHookOption) {
    return blockedHookOption;
  }
  if (extractSwitchedBranch(subcommand, subArgs) === "main") {
    mayBeOnMain.add(checkoutKey(targetCwd));
  }
  if (subcommand === "reset" && subArgs.some((arg) => isOption(arg, "--hard", 3))) {
    return "git reset --hard";
  }
  if (subcommand === "clean" && hasCleanForceAndDir(subArgs)) {
    return "git clean -fd";
  }
  if (
    subcommand === "push" &&
    isForcedPushToMain(
      subArgs,
      targetCwd,
      mayBeOnMain.size > 0 && mayBeOnMain.has(checkoutKey(targetCwd)),
    )
  ) {
    return "git push --force to main";
  }
  return null;
};

const main = () => {
  if (process.env.MERIT_ALLOW_DESTRUCTIVE_GIT === "1") {
    process.exit(0);
  }
  const { eventCwd, toolInput } = readHookInput();
  const { command } = toolInput;
  if (typeof command !== "string" || !command) {
    process.exit(0);
  }

  const cwd = eventCwd || process.cwd();
  /** @type {Set<string>} */
  const mayBeOnMain = new Set();
  for (const invocation of parseGitInvocations(command, cwd)) {
    const blocked = checkInvocation(invocation, mayBeOnMain);
    if (blocked) {
      process.stderr.write(
        `Blocked destructive git command (${blocked}). Set MERIT_ALLOW_DESTRUCTIVE_GIT=1 to override intentionally.\n`,
      );
      process.exit(2);
    }
  }
};

main();
