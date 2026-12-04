/**
 * @param {string} command
 * @param {number} index
 */
const escapedCharacter = (command, index) => {
  const next = command[index + 1];
  return next === "\n" ? "" : (next ?? "");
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
  const doubleQuoted = quote === '"';
  let i = startIndex + 1;
  while (i < command.length) {
    const ch = command[i] ?? "";
    if (ch === quote) {
      return { value, nextIndex: i, nested };
    }
    if (doubleQuoted && ch === "\\" && i + 1 < command.length) {
      value += escapedCharacter(command, i);
      i += 2;
      continue;
    }
    if (doubleQuoted && ch === "$" && command[i + 1] === "(") {
      const sub = readParens(command, i + 1);
      nested.push(sub.value);
      i = sub.nextIndex + 1;
      continue;
    }
    if (doubleQuoted && ch === "`") {
      const sub = readBacktick(command, i);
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
 * Find the end of a quote in a parenthesized group without interpreting its contents.
 * @param {string} command
 * @param {number} startIndex
 */
const skipQuote = (command, startIndex) => {
  const quote = command[startIndex];
  for (let i = startIndex + 1; i < command.length; i += 1) {
    const ch = command[i];
    if (quote === '"' && ch === "\\" && i + 1 < command.length) {
      i += 1;
    } else if (ch === quote) {
      return i;
    }
  }
  return command.length;
};

/**
 * Consume a parenthesized group starting at the opening parenthesis.
 * @param {string} command
 * @param {number} startIndex
 * @returns {{ value: string; nextIndex: number }}
 */
const readParens = (command, startIndex) => {
  let depth = 1;
  for (let i = startIndex + 1; i < command.length; i += 1) {
    const ch = command[i];
    if (ch === "'" || ch === '"') {
      i = skipQuote(command, i);
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return { value: command.slice(startIndex + 1, i), nextIndex: i };
      }
    }
  }
  return { value: command.slice(startIndex + 1), nextIndex: command.length };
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
const separatorTailLength = (command, index) => {
  const ch = command[index];
  return (ch === "&" || ch === "|") && ch === command[index + 1] ? 1 : 0;
};

/**
 * Split a shell command into segments of unquoted-boundary-aware argument arrays
 * while preserving quoted values and inspecting nested command substitutions.
 *
 * @param {string} command
 * @returns {string[][]}
 */
export const tokenizeSegments = (command) => {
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
    if (ch === "'" || ch === '"') {
      const quoted = readQuoted(command, i, ch);
      current += quoted.value;
      nestedCommands.push(...quoted.nested);
      inToken = true;
      i = quoted.nextIndex;
    } else if (ch === "`") {
      const sub = readBacktick(command, i);
      nestedCommands.push(sub.value);
      i = sub.nextIndex;
    } else if (ch === "\\" && i + 1 < command.length) {
      const escaped = escapedCharacter(command, i);
      current += escaped;
      inToken ||= escaped !== "";
      i += 1;
    } else if (/[\n;()&|]/.test(ch)) {
      i += separatorTailLength(command, i);
      flushSegment();
    } else if (/\s/.test(ch)) {
      flushToken();
    } else {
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
