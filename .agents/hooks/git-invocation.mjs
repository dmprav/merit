import { basename, resolve } from "node:path";

import { tokenizeSegments } from "./shell-command.mjs";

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

/**
 * Consume a wrapper's options, including the arguments inserted by an env split string.
 * @param {string} wrapper
 * @param {Set<string>} valueFlags
 * @param {string[]} tokens
 * @param {number} index
 * @param {string} entryCwd
 */
const readWrapper = (wrapper, valueFlags, tokens, index, entryCwd) => {
  let targetCwd = entryCwd;
  const isEnv = wrapper === "env";
  while (index < tokens.length && (tokens[index] ?? "").startsWith("-")) {
    const { flag = "", value = "", next } = readWrapperOption(tokens, index, valueFlags);
    if (isEnv && ENV_SPLIT_FLAGS.has(flag)) {
      // Read escaped backslashes before interpreting \_ as an argument separator.
      const words = tokenizeSegments(
        value.replace(/\\\\|\\_/g, (escape) => (escape === "\\_" ? " " : escape)),
      ).flat();
      tokens = [...tokens.slice(0, index), ...words, ...tokens.slice(next)];
      continue;
    }
    if (isEnv && ENV_CHDIR_FLAGS.has(flag)) {
      // Only the last env directory applies, relative to where the wrapper starts.
      targetCwd = resolve(entryCwd, value);
    }
    index = next;
  }
  return { tokens, index, targetCwd };
};

/**
 * @param {string[]} tokens
 * @param {string} targetCwd
 */
export const unwrapCommand = (tokens, targetCwd) => {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    if (token === "{" || SHELL_KEYWORDS.has(token) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      index += 1;
      continue;
    }
    const valueFlags = WRAPPERS.get(token);
    if (!valueFlags) {
      break;
    }
    ({ tokens, index, targetCwd } = readWrapper(token, valueFlags, tokens, index + 1, targetCwd));
  }
  return { tokens, index, targetCwd };
};

/**
 * @param {string[]} tokens
 * @param {number} index
 */
const readGitDirectory = (tokens, index) => {
  const inline = tokens[index]?.slice(2);
  return inline ? { dir: inline, next: index + 1 } : { dir: tokens[index + 1], next: index + 2 };
};

/**
 * Match a long option at or beyond its shortest unambiguous prefix.
 * @param {string} token
 * @param {string} full
 * @param {number} minLength
 */
export const isOption = (token, full, minLength) => {
  const name = token.split("=")[0] ?? "";
  return name.length >= minLength && full.startsWith(name) && name.startsWith("--");
};

/** @param {string} token @param {string} next */
const readConfigKey = (token, next) => {
  const assignment =
    token === "-c" || token === "--config-env" ? next : /^--config-env=(.*)$/.exec(token)?.[1];
  return assignment?.split("=", 1)[0] ?? "";
};

/**
 * Parse a git invocation and resolve its working directory through wrappers and git options.
 * @param {string[]} segment
 * @param {string} cwd
 * @returns {{ subcommand: string; subArgs: string[]; configKeys: string[]; targetCwd: string } | null}
 */
export const parseGitInvocation = (segment, cwd) => {
  const command = unwrapCommand(segment, cwd);
  const { tokens } = command;
  let { index, targetCwd } = command;
  if (basename(tokens[index] ?? "") !== "git") {
    return null;
  }
  index += 1;

  const configKeys = [];
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    if (!token.startsWith("-")) {
      return {
        subcommand: token,
        subArgs: tokens.slice(index + 1),
        configKeys: configKeys.filter(Boolean),
        targetCwd,
      };
    }
    if (!token.startsWith("-C")) {
      configKeys.push(readConfigKey(token, tokens[index + 1] ?? ""));
      index += GLOBAL_VALUE_FLAGS.has(token) ? 2 : 1;
      continue;
    }
    const { dir, next } = readGitDirectory(tokens, index);
    if (dir === undefined) {
      return null;
    }
    targetCwd = resolve(targetCwd, dir);
    index = next;
  }
  return null;
};
