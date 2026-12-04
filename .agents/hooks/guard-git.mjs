import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const GLOBAL_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--exec-path",
  "--config-env",
]);

/** Shell keywords that may precede a command in the same segment. */
const SHELL_KEYWORDS = new Set(["if", "then", "do", "else", "elif", "while", "until", "!"]);

/**
 * Wrapper commands that run the following command, each mapped to its flags that consume the
 * next token as a value; their other flags are skipped on their own.
 * @type {Map<string, Set<string>>}
 */
const WRAPPERS = new Map([
  ["env", new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"])],
  ["exec", new Set(["-a"])],
  ["command", new Set()],
  ["nohup", new Set()],
  ["time", new Set(["-f", "--format", "-o", "--output"])],
]);

/** `env` options that run the command in another directory, or split a string into the command. */
const ENV_CHDIR_FLAGS = new Set(["-C", "--chdir"]);
const ENV_SPLIT_FLAGS = new Set(["-S", "--split-string"]);

/**
 * Read the wrapper option at `tokens[index]`. A long option takes its value after `=` or from the
 * next token; in a short cluster such as `-ca`, the first value-taking letter takes the rest of the
 * cluster or, when it ends the cluster, the next token.
 * @param {string[]} tokens
 * @param {number} index
 * @param {Set<string>} valueFlags
 * @returns {{ flag?: string; value?: string; next: number }}
 */
const readWrapperOption = (tokens, index, valueFlags) => {
  const token = tokens[index] ?? "";
  if (token.startsWith("--")) {
    const equals = token.indexOf("=");
    if (equals !== -1) {
      return { flag: token.slice(0, equals), value: token.slice(equals + 1), next: index + 1 };
    }
    return valueFlags.has(token)
      ? { flag: token, value: tokens[index + 1] ?? "", next: index + 2 }
      : { next: index + 1 };
  }
  for (let letter = 1; letter < token.length; letter += 1) {
    const flag = `-${token[letter]}`;
    if (valueFlags.has(flag)) {
      const inline = token.slice(letter + 1);
      return inline
        ? { flag, value: inline, next: index + 1 }
        : { flag, value: tokens[index + 1] ?? "", next: index + 2 };
    }
  }
  return { next: index + 1 };
};

const PUSH_VALUE_FLAGS = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

/** @returns {{ command?: string; eventCwd?: string }} */
const readHookInput = () => {
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (!raw) {
      return {};
    }
    /** @type {unknown} */
    const payload = JSON.parse(raw);
    if (typeof payload !== "object" || payload === null) {
      return {};
    }
    const eventCwd =
      "cwd" in payload && typeof payload.cwd === "string" && payload.cwd.length > 0
        ? payload.cwd
        : undefined;
    if (!("tool_input" in payload)) {
      return { eventCwd };
    }
    const toolInput = payload.tool_input;
    if (typeof toolInput !== "object" || toolInput === null || !("command" in toolInput)) {
      return { eventCwd };
    }
    return {
      command: typeof toolInput.command === "string" ? toolInput.command : undefined,
      eventCwd,
    };
  } catch {
    return {};
  }
};

/**
 * Consume characters inside single or double quotes starting at `startIndex` (the opening quote).
 * @param {string} command
 * @param {number} startIndex
 * @param {string} quote
 * @returns {{ value: string; nextIndex: number; nested: string[] }}
 */
const readQuoted = (command, startIndex, quote) => {
  let value = "";
  /** @type {string[]} */
  const nested = [];
  let i = startIndex + 1;
  while (i < command.length) {
    const ch = command[i] ?? "";
    if (ch === quote) {
      return { value, nextIndex: i, nested };
    }
    if (quote === '"' && ch === "\\" && i + 1 < command.length) {
      if (command[i + 1] === "\n") {
        i += 2;
        continue;
      }
      value += command[i + 1] ?? "";
      i += 2;
      continue;
    }
    const sub = quote === '"' ? readCommandSubstitution(command, i) : null;
    if (sub) {
      nested.push(sub.value);
      i = sub.nextIndex + 1;
      continue;
    }
    value += ch;
    i += 1;
  }
  return { value, nextIndex: i, nested };
};

/**
 * Consume a `(...)` group starting at the opening `(`.
 * @param {string} command
 * @param {number} startIndex
 * @returns {{ value: string; nextIndex: number }}
 */
const readParens = (command, startIndex) => {
  const contentStart = startIndex + 1;
  let depth = 1;
  let quote = "";
  for (let i = contentStart; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    if (quote) {
      if (quote === '"' && ch === "\\" && i + 1 < command.length) {
        i += 1;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    switch (ch) {
      case "'":
      case '"':
        quote = ch;
        break;
      case "(":
        depth += 1;
        break;
      case ")":
        depth -= 1;
        break;
    }
    if (depth === 0) {
      return { value: command.slice(contentStart, i), nextIndex: i };
    }
  }
  return { value: command.slice(contentStart), nextIndex: command.length };
};

/**
 * Consume a `` `...` `` command substitution starting at the opening backtick.
 * @param {string} command
 * @param {number} startIndex
 * @returns {{ value: string; nextIndex: number }}
 */
const readBacktick = (command, startIndex) => {
  let value = "";
  for (let i = startIndex + 1; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    if (ch === "\\" && i + 1 < command.length) {
      value += command[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (ch === "`") {
      return { value, nextIndex: i };
    }
    value += ch;
  }
  return { value, nextIndex: command.length };
};

/**
 * @param {string} command
 * @param {number} index
 */
const readCommandSubstitution = (command, index) => {
  if (command[index] === "$" && command[index + 1] === "(") {
    return readParens(command, index + 1);
  }
  if (command[index] === "`") {
    return readBacktick(command, index);
  }
  return null;
};

/**
 * Split a shell command into segments of unquoted-boundary-aware argument arrays
 * while preserving quoted values and inspecting nested command substitutions.
 *
 * @param {string} command
 * @returns {string[][]}
 */
const tokenizeSegments = (command) => {
  /** @type {string[][]} */
  const segments = [];
  /** @type {string[]} */
  const nestedCommands = [];
  /** @type {string[]} */
  let tokens = [];
  let current = "";
  let inToken = false;

  const flushToken = () => {
    if (inToken) {
      tokens.push(current);
      current = "";
      inToken = false;
    }
  };

  const flushSegment = () => {
    flushToken();
    if (tokens.length > 0) {
      segments.push(tokens);
      tokens = [];
    }
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    switch (ch) {
      case "'":
      case '"': {
        const quoted = readQuoted(command, i, ch);
        current += quoted.value;
        nestedCommands.push(...quoted.nested);
        inToken = true;
        i = quoted.nextIndex;
        break;
      }
      case "`": {
        const sub = readBacktick(command, i);
        nestedCommands.push(sub.value);
        i = sub.nextIndex;
        break;
      }
      case "\\": {
        const escaped = command[i + 1] ?? ch;
        if (escaped !== "\n") {
          current += escaped;
          inToken = true;
        }
        i += 1;
        break;
      }
      case "&":
      case "|":
        if (command[i + 1] === ch) {
          i += 1;
        }
        flushSegment();
        break;
      case "\n":
      case ";":
      case "(":
      case ")":
        flushSegment();
        break;
      default:
        if (/\s/.test(ch)) {
          flushToken();
          break;
        }
        current += ch;
        inToken = true;
    }
  }

  flushSegment();
  for (const sub of nestedCommands) {
    segments.push(...tokenizeSegments(sub));
  }
  return segments;
};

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

/**
 * Whether `token` is `full` or a long-option abbreviation of at least `minLength` characters,
 * which git's option parser resolves to `full` when no other option shares the prefix.
 * @param {string} token
 * @param {string} full
 * @param {number} minLength
 */
const isOption = (token, full, minLength) => {
  const name = token.split("=")[0] ?? "";
  return name.length >= minLength && full.startsWith(name) && name.startsWith("--");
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

const BRANCH_CREATION_FLAGS = new Set(["-b", "-B", "-c", "-C", "--orphan"]);

/**
 * @param {string[]} args
 * @returns {string | null}
 */
const readBranchArgument = (args) => {
  /** @type {string | null} */
  let seenPositional = null;
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? "";
    if (!afterDoubleDash && token === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && BRANCH_CREATION_FLAGS.has(token)) {
      return args[i + 1] ?? null;
    }
    if (afterDoubleDash || !token.startsWith("-")) {
      if (seenPositional !== null) {
        return null;
      }
      seenPositional = token;
    }
  }
  return seenPositional;
};

/**
 * Extract target branch name from `git switch` or `git checkout`, ignoring checkout pathspecs.
 * @param {string} subcommand
 * @param {string[]} subArgs
 * @returns {string | null}
 */
const extractSwitchedBranch = (subcommand, subArgs) => {
  if (subcommand !== "switch" && subcommand !== "checkout") {
    return null;
  }
  const hasCreateFlag = subArgs.some((token) => BRANCH_CREATION_FLAGS.has(token));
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
 * @param {string[]} commandTokens
 * @param {number} startIndex
 * @param {string} wrapper
 * @param {string} cwd
 */
const readWrapperOptions = (commandTokens, startIndex, wrapper, cwd) => {
  const valueFlags = WRAPPERS.get(wrapper) ?? new Set();
  let tokens = commandTokens;
  let index = startIndex;
  let targetCwd = cwd;
  while (index < tokens.length && (tokens[index] ?? "").startsWith("-")) {
    const { flag = "", value = "", next } = readWrapperOption(tokens, index, valueFlags);
    if (wrapper === "env" && ENV_SPLIT_FLAGS.has(flag)) {
      // `env -S` expands into more arguments and can introduce additional options.
      // In its string, `\_` separates arguments and `\\` represents a literal backslash.
      const words = tokenizeSegments(
        value.replace(/\\\\|\\_/g, (escape) => (escape === "\\_" ? " " : escape)),
      ).flat();
      tokens = [...tokens.slice(0, index), ...words, ...tokens.slice(next)];
      continue;
    }
    if (wrapper === "env" && ENV_CHDIR_FLAGS.has(flag)) {
      // Only the last directory applies, relative to where the wrapper starts.
      targetCwd = resolve(cwd, value);
    }
    index = next;
  }
  return { tokens, index, targetCwd };
};

/**
 * @param {string[]} segment
 * @param {string} cwd
 */
const readCommandPrefix = (segment, cwd) => {
  let tokens = segment;
  let targetCwd = cwd;
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    if (token === "{" || SHELL_KEYWORDS.has(token) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      index += 1;
      continue;
    }
    if (!WRAPPERS.has(token)) {
      break;
    }
    ({ tokens, index, targetCwd } = readWrapperOptions(tokens, index + 1, token, targetCwd));
  }
  return { tokens, index, targetCwd };
};

/**
 * Parse global git options before the subcommand so `-C <dir>`, `--git-dir=...`, etc.
 * do not hide the subcommand or use the wrong checkout for branch lookup.
 *
 * @param {string[]} segment
 * @param {string} cwd
 * @returns {{ subcommand: string; subArgs: string[]; targetCwd: string } | null}
 */
const parseGitInvocation = (segment, cwd) => {
  const prefix = readCommandPrefix(segment, cwd);
  const { tokens } = prefix;
  let { index, targetCwd } = prefix;
  if (basename(tokens[index] ?? "") !== "git") {
    return null;
  }
  index += 1;

  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    if (token === "-C") {
      const dir = tokens[index + 1];
      if (dir) {
        targetCwd = resolve(targetCwd, dir);
        index += 2;
        continue;
      }
      break;
    }
    if (token.startsWith("-C")) {
      targetCwd = resolve(targetCwd, token.slice(2));
      index += 1;
      continue;
    }
    if (GLOBAL_VALUE_FLAGS.has(token)) {
      index += 2;
      continue;
    }
    if (token.startsWith("-")) {
      index += 1;
      continue;
    }
    return {
      subcommand: token,
      subArgs: tokens.slice(index + 1),
      targetCwd,
    };
  }
  return null;
};

/**
 * @param {string[]} args
 * @param {string} cwd
 * @param {boolean} mayBeOnMain
 */
const isDestructivePush = (args, cwd, mayBeOnMain) => {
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
 * @param {string[]} tokens
 * @param {string} cwd
 * @param {Set<string>} mayBeOnMain
 * @returns {string | null}
 */
const checkSegment = (tokens, cwd, mayBeOnMain) => {
  const parsed = parseGitInvocation(tokens, cwd);
  if (!parsed) {
    return null;
  }
  const { subcommand, subArgs, targetCwd } = parsed;
  const repoKey = checkoutKey(targetCwd);
  const switchedBranch = extractSwitchedBranch(subcommand, subArgs);
  if (switchedBranch === "main") {
    mayBeOnMain.add(repoKey);
  }
  if (subcommand === "reset" && subArgs.some((arg) => isOption(arg, "--hard", 3))) {
    return "git reset --hard";
  }
  if (subcommand === "clean" && hasCleanForceAndDir(subArgs)) {
    return "git clean -fd";
  }
  if (subcommand === "push" && isDestructivePush(subArgs, targetCwd, mayBeOnMain.has(repoKey))) {
    return "git push --force to main";
  }
  return null;
};

const main = () => {
  if (process.env.MERIT_ALLOW_DESTRUCTIVE_GIT === "1") {
    process.exit(0);
  }
  const { command, eventCwd } = readHookInput();
  if (!command) {
    process.exit(0);
  }

  const cwd = eventCwd || process.cwd();
  const segments = tokenizeSegments(command);
  /** @type {Set<string>} */
  const mayBeOnMain = new Set();
  for (const tokens of segments) {
    const blocked = checkSegment(tokens, cwd, mayBeOnMain);
    if (blocked) {
      process.stderr.write(
        `Blocked destructive git command (${blocked}). Set MERIT_ALLOW_DESTRUCTIVE_GIT=1 to override intentionally.\n`,
      );
      process.exit(2);
    }
  }
};

main();
