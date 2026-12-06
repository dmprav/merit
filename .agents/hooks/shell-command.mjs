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
  const next = command[index + 1];
  return (ch === "&" && next === "&") || (ch === "|" && (next === "|" || next === "&")) ? 1 : 0;
};

/** @param {string} body */
const hereDocSubstitutions = (body) => {
  /** @type {string[]} */
  const nested = [];
  const marker = /\\[\s\S]|\$\(|`/g;
  for (let match = marker.exec(body); match; match = marker.exec(body)) {
    if (match[0].startsWith("\\")) {
      continue;
    }
    const sub =
      match[0] === "`" ? readBacktick(body, match.index) : readParens(body, match.index + 1);
    nested.push(sub.value);
    marker.lastIndex = sub.nextIndex + 1;
  }
  return nested;
};

/** @typedef {{ delimiter: string; stripTabs: boolean; expand: boolean }} HereDoc */

/** @param {string} command @param {number} start @param {HereDoc} hereDoc */
const findHereDocEnd = (command, start, { delimiter, stripTabs }) => {
  let index = start;
  while (index < command.length) {
    const newline = command.indexOf("\n", index + 1);
    const end = newline === -1 ? command.length : newline;
    const line = command.slice(index + 1, end);
    if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) {
      return { bodyEnd: index, end };
    }
    index = end;
  }
  return { bodyEnd: index, end: index };
};

/** @param {string} command @param {number} start @param {HereDoc[]} hereDocs */
const readHereDocs = (command, start, hereDocs) => {
  /** @type {string[]} */
  const nested = [];
  let index = start;
  for (const hereDoc of hereDocs) {
    const { bodyEnd, end } = findHereDocEnd(command, index, hereDoc);
    if (hereDoc.expand) {
      nested.push(...hereDocSubstitutions(command.slice(index + 1, bodyEnd)));
    }
    index = end;
  }
  return { index, nested };
};

/** @param {string} command @param {number} index */
const readSpecialWordPart = (command, index) => {
  const ch = command[index];
  if (ch === "'" || ch === '"') {
    return { ...readQuoted(command, index, ch), quoted: true };
  }
  if (ch === "`") {
    const sub = readBacktick(command, index);
    return { value: "", nextIndex: sub.nextIndex, nested: [sub.value], quoted: false };
  }
  if (ch === "\\" && index + 1 < command.length) {
    const value = escapedCharacter(command, index);
    return { value, nextIndex: index + 1, nested: [], quoted: value !== "" };
  }
  return null;
};

/** @param {string} command */
const collectSegments = (command) => {
  /** @type {{ tokens: string[]; outputs: string[]; separator: string }[]} */
  const segments = [];
  /** @type {string[]} */
  let nestedCommands = [];
  /** @type {HereDoc[]} */
  let hereDocs = [];
  /** @type {string[]} */
  let tokens = [];
  /** @type {string[]} */
  let outputs = [];
  let current = "";
  let inToken = false;
  let quotedToken = false;
  let redirect = "";

  const flushToken = () => {
    if (!inToken) {
      return;
    }
    if (!redirect) {
      tokens.push(current);
    } else if (redirect === "<<" || redirect === "<<-") {
      hereDocs.push({ delimiter: current, stripTabs: redirect === "<<-", expand: !quotedToken });
    } else if (redirect.includes(">") && !(redirect === ">&" && /^([0-9]+|-)$/.test(current))) {
      outputs.push(current);
    }
    current = "";
    inToken = false;
    quotedToken = false;
    redirect = "";
  };

  const flushSegment = (separator = "") => {
    flushToken();
    for (const sub of nestedCommands) {
      segments.push({ tokens: [], outputs: [], separator: "(" }, ...tokenizeShell(sub), {
        tokens: [],
        outputs: [],
        separator: ")",
      });
    }
    nestedCommands = [];
    if (tokens.length > 0 || outputs.length > 0 || separator === "(" || separator === ")") {
      segments.push({ tokens, outputs, separator });
      tokens = [];
      outputs = [];
    }
    redirect = "";
  };

  /** @param {string} operator */
  const startRedirect = (operator) => {
    if (!redirect && !quotedToken && /^\d+$/.test(current)) {
      current = "";
      inToken = false;
    }
    flushToken();
    redirect = operator;
  };

  /** @param {number} index */
  const finishSegment = (index) => {
    const end = index + separatorTailLength(command, index);
    let next = end;
    if (command[index] === "\n") {
      flushToken();
      const hereDoc = readHereDocs(command, end, hereDocs);
      nestedCommands.push(...hereDoc.nested);
      hereDocs = [];
      next = hereDoc.index;
    }
    flushSegment(command.slice(index, end + 1));
    return next;
  };

  /** @param {{ value: string; quoted: boolean; nested: string[] }} part */
  const append = ({ value, quoted, nested }) => {
    current += value;
    nestedCommands.push(...nested);
    inToken ||= quoted || value !== "";
    quotedToken ||= quoted;
  };

  return {
    segments,
    append,
    hasToken: () => inToken,
    flushToken,
    flushSegment,
    startRedirect,
    finishSegment,
  };
};

/**
 * Split a shell command into arguments and output paths, preserving quoted values
 * and inspecting nested command substitutions.
 *
 * @param {string} command
 * @returns {{ tokens: string[]; outputs: string[]; separator: string }[]}
 */
export const tokenizeShell = (command) => {
  const collector = collectSegments(command);
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    const part = readSpecialWordPart(command, i);
    const operator = /^[<>&]/.test(ch)
      ? /^(?:&>>?|>>|>[|&]?|<>|<<<|<<-?|<&?)/.exec(command.slice(i))?.[0]
      : undefined;
    if (part) {
      collector.append(part);
      i = part.nextIndex;
    } else if (operator) {
      collector.startRedirect(operator);
      i += operator.length - 1;
    } else if (ch === "#" && !collector.hasToken()) {
      const newline = command.indexOf("\n", i + 1);
      i = newline === -1 ? command.length : newline - 1;
    } else if (/[\n;()&|]/.test(ch)) {
      i = collector.finishSegment(i);
    } else if (/\s/.test(ch)) {
      collector.flushToken();
    } else {
      collector.append({ value: ch, quoted: false, nested: [] });
    }
  }

  collector.flushSegment();
  return collector.segments;
};

/** @param {string} command */
export const tokenizeSegments = (command) =>
  tokenizeShell(command).flatMap(({ tokens }) => (tokens.length ? [tokens] : []));
