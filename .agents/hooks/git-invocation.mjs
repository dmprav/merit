import { basename, resolve } from "node:path";

import { tokenizeSegments, tokenizeShell } from "./shell-command.mjs";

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
const PIPE_SEPARATORS = new Set(["|", "|&"]);

/** @param {string} token */
const isShellPrefix = (token) => token === "{" || SHELL_KEYWORDS.has(token);

/** @param {string} token @returns {[string, string] | null} */
const readAssignment = (token) => {
  const name = /^[A-Za-z_][A-Za-z0-9_]*(?==)/.exec(token)?.[0];
  return name ? [name, token.slice(name.length + 1)] : null;
};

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

/** @param {string} option @param {string} flag @param {string} value @param {Map<string, string>} environment */
const applyEnvOption = (option, flag, value, environment) => {
  // Short flags before a value-taking option can include -i.
  if (option === "-" || option === "--ignore-environment" || /^-[^-uCS]*i/.test(option)) {
    environment.clear();
  }
  if (flag === "-u" || flag === "--unset") {
    environment.delete(value);
  }
};

/**
 * Consume a wrapper's options, including the arguments inserted by an env split string.
 * @param {string} wrapper
 * @param {Set<string>} valueFlags
 * @param {string[]} tokens
 * @param {number} index
 * @param {{ entryCwd: string; environment: Map<string, string> }} context
 */
const readWrapper = (wrapper, valueFlags, tokens, index, { entryCwd, environment }) => {
  let targetCwd = entryCwd;
  const isEnv = wrapper === "env";
  while (index < tokens.length && (tokens[index] ?? "").startsWith("-")) {
    const option = tokens[index] ?? "";
    if (wrapper === "command" && /^-p*[vV][pvV]*$/.test(option)) {
      return { tokens, index: tokens.length, targetCwd };
    }
    const { flag = "", value = "", next } = readWrapperOption(tokens, index, valueFlags);
    if (isEnv) {
      applyEnvOption(option, flag, value, environment);
    }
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
 * @param {ReadonlyMap<string, string>} [inheritedEnvironment]
 */
export const unwrapCommand = (tokens, targetCwd, inheritedEnvironment) => {
  const environment = new Map(inheritedEnvironment);
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    const assignment = readAssignment(token);
    if (assignment) {
      environment.set(...assignment);
    } else if (!isShellPrefix(token)) {
      const valueFlags = WRAPPERS.get(token);
      if (!valueFlags) {
        break;
      }
      ({ tokens, index, targetCwd } = readWrapper(token, valueFlags, tokens, index + 1, {
        entryCwd: targetCwd,
        environment,
      }));
      continue;
    }
    index += 1;
  }
  return { tokens, index, targetCwd, environment };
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
 * @typedef {{
 *   subcommand: string;
 *   subArgs: string[];
 *   configKeys: string[];
 *   targetCwd: string;
 *   environment: Map<string, string>;
 * }} GitInvocation
 */

/**
 * Parse a git invocation and resolve its working directory through wrappers and git options.
 * @param {string[]} segment
 * @param {string} cwd
 * @param {ReadonlyMap<string, string>} [inheritedEnvironment]
 * @returns {GitInvocation | null}
 */
export const parseGitInvocation = (segment, cwd, inheritedEnvironment) => {
  const command = unwrapCommand(segment, cwd, inheritedEnvironment);
  const { tokens, environment } = command;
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
        environment,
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

/** @param {string[]} tokens @param {Map<string, string>} environment */
const updateExportedEnvironment = (tokens, environment) => {
  const start = tokens.findIndex((token) => !isShellPrefix(token));
  if (start === -1) {
    return;
  }
  const command = tokens[start] ?? "";
  const args = tokens.slice(start + 1);
  if (command === "unset" && !args.includes("-f")) {
    for (const name of args) {
      environment.delete(name);
    }
    return;
  }
  const isExport = command === "export";
  const assignments = (isExport ? args : tokens.slice(start)).map(readAssignment);
  if (!isExport && assignments.includes(null)) {
    return;
  }
  for (const assignment of assignments) {
    if (assignment && (isExport || environment.has(assignment[0]))) {
      environment.set(...assignment);
    }
  }
};

/** @param {string} separator */
const isolatesEnvironment = (separator) => PIPE_SEPARATORS.has(separator) || separator === "&";

/** @typedef {{ environment: Map<string, string>; piped: boolean }} BraceScope */

/**
 * @param {{ tokens: string[]; separator: string }} segment
 * @param {string} previousSeparator
 * @param {Map<string, string>} environment
 * @param {BraceScope[]} braces
 */
const readSegmentEnvironment = ({ tokens, separator }, previousSeparator, environment, braces) => {
  const piped = PIPE_SEPARATORS.has(previousSeparator);
  const startsBrace = tokens[0] === "{";
  if (startsBrace) {
    braces.push({ environment, piped });
    environment = new Map(environment);
  }
  if ((startsBrace || !piped) && !isolatesEnvironment(separator)) {
    updateExportedEnvironment(tokens, environment);
  }
  if (tokens[0] === "}") {
    const scope = braces.pop();
    if (scope && (scope.piped || isolatesEnvironment(separator))) {
      return scope.environment;
    }
  }
  return environment;
};

/** @param {string} command @param {string} cwd */
export const parseGitInvocations = function* (command, cwd) {
  /** @type {Map<string, string>[]} */
  const subshells = [];
  /** @type {BraceScope[]} */
  const braces = [];
  /** @type {Map<string, string>} */
  let environment = new Map();
  let previousSeparator = "";
  for (const segment of tokenizeShell(command)) {
    const { tokens, separator } = segment;
    environment = readSegmentEnvironment(segment, previousSeparator, environment, braces);
    const invocation = parseGitInvocation(tokens, cwd, environment);
    if (invocation) {
      yield invocation;
    }
    if (separator === "(") {
      subshells.push(environment);
      environment = new Map(environment);
    } else if (separator === ")") {
      environment = subshells.pop() ?? environment;
    }
    previousSeparator = separator;
  }
};
