type SqlPiece = { kind: "literal" | "identifier" | "comment" | "char"; text: string };

/**
 * End of the quoted run opening at `index`, past doubled quotes and, in an `E'…'` escape string,
 * backslash escapes; an unterminated run goes to the end.
 */
const quotedEnd = (sql: string, index: number, quote: string, backslashes = false): number => {
  let end = index + 1;
  while (end < sql.length) {
    if (backslashes && sql[end] === "\\") {
      end += 2;
    } else if (sql[end] === quote && sql[end + 1] === quote) {
      end += 2;
    } else if (sql[end] === quote) {
      return end + 1;
    } else {
      end += 1;
    }
  }
  return sql.length;
};

/** End of a single-quoted, `E'…'`, or dollar-quoted (`$$`, `$tag$`) literal opening at `index`, or -1. */
const quotedLiteralEnd = (sql: string, index: number): number => {
  // An identifier character before `$` or `E` means it continues a word, not a new token.
  // PostgreSQL allows any non-ASCII character in an unquoted identifier, combining marks included.
  const inWord = index > 0 && /[\w$]|\P{ASCII}/u.test(sql[index - 1] ?? "");
  if (sql[index] === "'") {
    return quotedEnd(sql, index, "'");
  }
  // `E'…'` (any case) at the start of a token is an escape string, where `\'` does not close it.
  // Its prefix belongs to the literal.
  if (/[Ee]/u.test(sql[index] ?? "") && sql[index + 1] === "'" && !inWord) {
    return quotedEnd(sql, index + 1, "'", true);
  }
  // A `$` inside an identifier such as `audit$tag$` does not open a dollar quote. A tag is
  // PostgreSQL's: an ASCII letter, underscore, or any non-ASCII character, then also digits.
  const tag =
    sql[index] === "$" && !inWord
      ? /^\$(?:[A-Za-z_\P{ASCII}][\w\P{ASCII}]*)?\$/u.exec(sql.slice(index))?.[0]
      : undefined;
  if (!tag) {
    return -1;
  }
  const close = sql.indexOf(tag, index + tag.length);
  return close === -1 ? sql.length : close + tag.length;
};

/** End of a `--` or `/* *\/` comment opening at `index`, or -1; an unterminated comment ends the text. */
const commentEnd = (sql: string, index: number): number => {
  if (sql.startsWith("--", index)) {
    const newline = sql.indexOf("\n", index);
    return newline === -1 ? sql.length : newline + 1;
  }
  if (sql.startsWith("/*", index)) {
    // Block comments nest in PostgreSQL, so the comment ends at the `*/` matching its opener.
    let depth = 0;
    for (let at = index; at < sql.length - 1; at += 1) {
      if (sql.startsWith("/*", at)) {
        depth += 1;
        at += 1;
      } else if (sql.startsWith("*/", at)) {
        depth -= 1;
        at += 1;
        if (depth === 0) {
          return at + 1;
        }
      }
    }
    return sql.length;
  }
  return -1;
};

/** The piece of SQL opening at `index`: a comment, a quoted literal or identifier, or one character. */
const readPiece = (sql: string, index: number, comments: boolean): SqlPiece => {
  const commentStop = comments ? commentEnd(sql, index) : -1;
  if (commentStop !== -1) {
    return { kind: "comment", text: sql.slice(index, commentStop) };
  }
  if (sql[index] === '"') {
    return { kind: "identifier", text: sql.slice(index, quotedEnd(sql, index, '"')) };
  }
  const literalStop = quotedLiteralEnd(sql, index);
  return literalStop === -1
    ? { kind: "char", text: sql[index] ?? "" }
    : { kind: "literal", text: sql.slice(index, literalStop) };
};

/** Breaks SQL into quoted literals and identifiers, optionally comments, and characters of code. */
export const readSqlPieces = (sql: string, { comments }: { comments: boolean }): SqlPiece[] => {
  const pieces: SqlPiece[] = [];
  for (let index = 0; index < sql.length;) {
    const piece = readPiece(sql, index, comments);
    pieces.push(piece);
    index += piece.text.length;
  }
  return pieces;
};

const pushTrimmed = (statements: string[], statement: string) => {
  const trimmed = statement.trim();
  if (trimmed) {
    statements.push(trimmed);
  }
};

/**
 * Splits SQL text into top-level statements while respecting comments, quoted strings and
 * identifiers, and PostgreSQL dollar-quoted function bodies (`$$` or `$tag$`).
 */
export const splitSqlStatements = (sqlText: string): string[] => {
  const statements: string[] = [];
  let current = "";
  for (const piece of readSqlPieces(sqlText, { comments: true })) {
    if (piece.kind === "char" && piece.text === ";") {
      pushTrimmed(statements, current);
      current = "";
    } else {
      // A comment separates tokens like whitespace, so `ALTER/**/TABLE` stays two words.
      current += piece.kind === "comment" ? " " : piece.text;
    }
  }
  pushTrimmed(statements, current);
  return statements;
};
