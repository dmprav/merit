import { statSync } from "node:fs";
import { basename, resolve } from "node:path";

import { parseGitInvocation, unwrapCommand } from "./git-invocation.mjs";
import { tokenizeShell } from "./shell-command.mjs";

const DIRECT_WRITES = new Set(["rm", "rmdir", "tee", "touch", "truncate", "unlink", "shred"]);
const TREE_WRITES = new Set(["rm", "rmdir"]);
const TRANSFERS = new Set(["cp", "mv", "install", "ln"]);
const IN_PLACE_EDITORS = new Set(["sed", "perl"]);
const GIT_WRITES = new Set(["rm", "mv", "restore", "checkout"]);
const PIPE_SEPARATORS = new Set(["|", "|&"]);
const CONDITIONAL_SEPARATORS = new Set(["&&", "||"]);

/** @param {string[]} args */
const operands = (args) => {
  const endOfOptions = args.indexOf("--");
  const options = endOfOptions === -1 ? args : args.slice(0, endOfOptions);
  const literal = endOfOptions === -1 ? [] : args.slice(endOfOptions + 1);
  return [...options.filter((arg) => !arg.startsWith("-")), ...literal];
};

/** @param {string} path */
const isDirectory = (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** @param {string[]} args */
const targetDirectory = (args) => {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "--") {
      break;
    }
    if (arg === "--target-directory" || arg === "-t") {
      return {
        path: args[i + 1] ?? "",
        sources: operands([...args.slice(0, i), ...args.slice(i + 2)]),
      };
    }
    const attached = /^(?:--target-directory=|-t)(.+)$/.exec(arg)?.[1];
    if (attached) {
      return { path: attached, sources: operands(args) };
    }
  }
  return null;
};

/** @param {string[]} args @param {string} cwd */
const transferTargets = (args, cwd) => {
  const directory = targetDirectory(args);
  const paths = directory?.sources ?? operands(args);
  const destination = directory?.path ?? paths.pop();
  if (!destination) {
    return { sources: [], targets: [] };
  }
  const target = resolve(cwd, destination);
  const intoDirectory =
    directory ||
    (isDirectory(target) && !args.some((arg) => /^(-[a-zA-Z]*T|--no-target-directory)$/.test(arg)));
  const targets = intoDirectory ? paths.map((path) => resolve(target, basename(path))) : [target];
  return { sources: paths.map((path) => resolve(cwd, path)), targets };
};

/** @param {string[]} tokens @param {string} cwd */
const gitWriteTargets = (tokens, cwd) => {
  const git = parseGitInvocation(tokens, cwd);
  if (!git || !GIT_WRITES.has(git.subcommand)) {
    return [];
  }
  const { subcommand, subArgs, targetCwd } = git;
  const separator = subArgs.indexOf("--");
  const options = separator === -1 ? subArgs : subArgs.slice(0, separator);
  if (
    (subcommand === "rm" || subcommand === "mv") &&
    options.some((arg) => arg === "--dry-run" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(arg))
  ) {
    return [];
  }
  if (subcommand === "mv") {
    const { sources, targets } = transferTargets(subArgs, targetCwd);
    return [...sources, ...targets].map((path) => ({ path, tree: true }));
  }
  const paths =
    subcommand === "checkout" && separator !== -1
      ? subArgs.slice(separator + 1)
      : operands(subArgs);
  return paths.length ? [{ cwd: targetCwd, pathspecs: paths }] : [];
};

/** @param {string[]} args */
const isInPlace = (args) => {
  for (const arg of args) {
    if (arg === "--") {
      break;
    }
    if (/^(?:--in-place(?:=|$)|-[A-Za-z]*i)/.test(arg)) {
      return true;
    }
  }
  return false;
};

/** @param {string} name @param {string[]} args @param {string} cwd */
const utilityWriteTargets = (name, args, cwd) => {
  if (TRANSFERS.has(name)) {
    const { sources, targets } = transferTargets(args, cwd);
    const paths = name === "mv" ? [...sources, ...targets] : targets;
    return paths.map((path) => ({ path, tree: true }));
  }
  if (DIRECT_WRITES.has(name) || (IN_PLACE_EDITORS.has(name) && isInPlace(args))) {
    return operands(args).map((path) => ({
      path: resolve(cwd, path),
      tree: TREE_WRITES.has(name),
    }));
  }
  if (name === "dd") {
    return args
      .filter((arg) => arg.startsWith("of="))
      .map((arg) => ({
        path: resolve(cwd, arg.slice(3)),
        tree: false,
      }));
  }
  return [];
};

/** @param {string} before @param {string} after */
const keepsDirectoryChange = (before, after) =>
  !PIPE_SEPARATORS.has(before) && !PIPE_SEPARATORS.has(after) && after !== "&";

/** @param {string[]} args @param {string} cwd */
const changeDirectory = (args, cwd) => {
  const [directory] = operands(args);
  const next = directory && resolve(cwd, directory);
  return next && isDirectory(next) ? next : cwd;
};

/** @param {{ tokens: string[]; outputs: string[]; separator: string }} segment @param {string} before @param {Set<string>} directories */
const readSegment = (segment, before, directories) => {
  const { tokens, outputs, separator } = segment;
  const startsBrace = tokens[0] === "{";
  /** @type {Set<string>} */
  const next = new Set();
  const writes = [];
  for (const cwd of directories) {
    writes.push(...outputs.map((output) => ({ path: resolve(cwd, output), tree: false })));
    const unwrapped = unwrapCommand(tokens, cwd);
    const { index, targetCwd } = unwrapped;
    const name = basename(unwrapped.tokens[index] ?? "");
    const args = unwrapped.tokens.slice(index + 1);
    writes.push(
      ...(name === "git"
        ? gitWriteTargets(tokens, cwd)
        : utilityWriteTargets(name, args, targetCwd)),
    );
    const changesDirectory =
      name === "cd" && (startsBrace || keepsDirectoryChange(before, separator));
    next.add(changesDirectory ? changeDirectory(args, cwd) : cwd);
    if (changesDirectory && CONDITIONAL_SEPARATORS.has(before)) {
      next.add(cwd);
    }
  }
  return { writes, next };
};

/** @param {string} command @param {string} cwd */
export const migrationWriteTargets = function* (command, cwd) {
  /** @type {Set<string>[]} */
  const subshells = [];
  /** @type {{ directories: Set<string>; piped: boolean }[]} */
  const braces = [];
  let directories = new Set([cwd]);
  let previousSeparator = "";
  for (const segment of tokenizeShell(command)) {
    const { tokens, separator } = segment;
    if (tokens[0] === "{") {
      braces.push({ directories, piped: PIPE_SEPARATORS.has(previousSeparator) });
    }
    const { writes, next } = readSegment(segment, previousSeparator, directories);
    yield* writes;
    directories = next;
    if (tokens[0] === "}") {
      const scope = braces.pop();
      if (scope && (scope.piped || PIPE_SEPARATORS.has(separator) || separator === "&")) {
        directories = scope.directories;
      }
    }
    if (separator === "(") {
      subshells.push(directories);
    } else if (separator === ")") {
      directories = subshells.pop() ?? directories;
    }
    previousSeparator = separator;
  }
};
