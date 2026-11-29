/**
 * Net SQL schema changes between two versions of the migrations and runtime grants, and the
 * Review Packet's summary of them. The summary interprets as little as it can: statements are
 * compared whole, sorted by their opening words, and access statements are quoted as written,
 * so it can be noisy but never reports less than the SQL changed.
 */

export type SqlDdlChange = {
  action: "added" | "removed";
  /** `access` changes who can read, write, or run something; `table` names one table. */
  kind: "access" | "table" | "other";
  /** The statement as written for `access`; its opening words for the rest. */
  summary: string;
  /** For `table`: the table the statement changes, in PostgreSQL's spelling of its name. */
  table?: string;
  /** For `table`: the statement's opening words, such as `CREATE TABLE` or `ALTER TABLE`. */
  verb?: string;
  /** For `access`: the statement with its original line breaks, shown when it is long. */
  text?: string;
};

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
const readSqlPieces = (sql: string, { comments }: { comments: boolean }): SqlPiece[] => {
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

const normalizeSqlSummary = (statement: string) => statement.replace(/\s+/gu, " ").trim();

/**
 * Normalizes whitespace only outside quoted literals and identifiers, so literal-only changes
 * (e.g. `'a  b'` vs `'a b'`) stay detectable.
 */
const normalizeSqlForComparison = (statement: string): string => {
  let out = "";
  let pendingSpace = false;
  for (const piece of readSqlPieces(statement, { comments: false })) {
    if (piece.kind === "char" && /\s/u.test(piece.text)) {
      pendingSpace = out.length > 0;
      continue;
    }
    out += pendingSpace ? ` ${piece.text}` : piece.text;
    pendingSpace = false;
  }
  return out.trim();
};

/** The statement's code with literals blanked, so words inside strings and bodies never count. */
const codeOf = (statement: string) =>
  readSqlPieces(statement, { comments: false })
    .map((piece) => (piece.kind === "literal" ? " " : piece.text))
    .join("");

/**
 * Statements that change who can read, write, or run something, decided by their opening words
 * and, for `ALTER TABLE` and routines, by keywords in their code outside literals.
 */
const ACCESS_STATEMENT =
  /^(?:(?:CREATE|ALTER|DROP)\s+(?:POLICY|ROLE|USER|GROUP)\b|GRANT\b|REVOKE\b|DO\b|ALTER\s+DEFAULT\s+PRIVILEGES\b|CREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+|TEMP(?:ORARY)?\s+|RECURSIVE\s+)*VIEW\b|ALTER\s+(?:FUNCTION|PROCEDURE|ROUTINE|(?:MATERIALIZED\s+)?VIEW)\b|DROP\s+TRIGGER\b|ALTER\b[\s\S]*\b(?:ROW\s+LEVEL\s+SECURITY|OWNER\s+TO|SECURITY_(?:INVOKER|BARRIER)|(?:DISABLE|ENABLE)\s+(?:(?:ALWAYS|REPLICA)\s+)?TRIGGER)\b|CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b[\s\S]*\bSECURITY\s+DEFINER\b)/iu;

const ROUTINE = /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b/iu;

/** A routine's declaration with its body replaced by `…`; anything else is quoted whole. */
const accessSummary = (statement: string): string => {
  if (!ROUTINE.test(statement)) {
    return normalizeSqlForComparison(statement);
  }
  // Clauses may follow the body (`AS $$ … $$ LANGUAGE sql SECURITY DEFINER`), so only the body
  // goes: the first literal after `AS`, dollar-quoted or single-quoted.
  let replaced = false;
  let code = "";
  const declaration = readSqlPieces(statement, { comments: false })
    .map((piece) => {
      if (!replaced && piece.kind === "literal" && /\bAS\s*$/iu.test(code)) {
        replaced = true;
        return "…";
      }
      code += piece.kind === "literal" ? " " : piece.text;
      return piece.text;
    })
    .join("");
  return normalizeSqlForComparison(declaration);
};

const NAME_PART = String.raw`(?:"(?:[^"]|"")+"|[^\s(),;".]+)`;
/** A table name, optionally schema-qualified, with quoted or unquoted parts. */
const IDENTIFIER = String.raw`${NAME_PART}(?:\s*\.\s*${NAME_PART})*`;

/** Splits a list of names at commas outside quoted identifiers. */
const splitNames = (names: string): string[] => {
  const parts = [""];
  for (const piece of readSqlPieces(names, { comments: false })) {
    if (piece.kind === "char" && piece.text === ",") {
      parts.push("");
    } else {
      parts[parts.length - 1] += piece.text;
    }
  }
  return parts.map((part) => part.trim()).filter(Boolean);
};

/**
 * Spells a table name as PostgreSQL resolves it: unquoted names fold to lowercase, and quoted
 * names lose their quotes only when they would mean the same thing unquoted.
 */
const tableName = (name: string): string =>
  name
    .split(/\.(?=(?:[^"]*"[^"]*")*[^"]*$)/u)
    .map((raw) => {
      const part = raw.trim();
      if (!part.startsWith('"')) {
        return part.toLowerCase();
      }
      const inner = part.slice(1, -1).replaceAll('""', '"');
      return /^[a-z_][a-z0-9_$]*$/u.test(inner) ? inner : part;
    })
    .join(".");

/** Statements that name the table they change, with the opening words they are counted by. */
const TABLE_STATEMENTS: ReadonlyArray<{ verb: string; pattern: RegExp }> = [
  {
    verb: "CREATE TABLE",
    pattern: new RegExp(
      String.raw`^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${IDENTIFIER})`,
      "iu",
    ),
  },
  {
    verb: "DROP TABLE",
    pattern: new RegExp(
      String.raw`^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?((?:${IDENTIFIER}\s*,\s*)*${IDENTIFIER})`,
      "iu",
    ),
  },
  {
    verb: "ALTER TABLE",
    pattern: new RegExp(
      String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${IDENTIFIER})`,
      "iu",
    ),
  },
  {
    verb: "CREATE INDEX",
    pattern: new RegExp(
      String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:(?!ON\b)${NAME_PART}\s+)?ON\s+(?:ONLY\s+)?(${IDENTIFIER})`,
      "iu",
    ),
  },
  {
    verb: "CREATE TRIGGER",
    pattern: new RegExp(
      String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+${NAME_PART}\s+[\s\S]*?\bON\s+(${IDENTIFIER})`,
      "iu",
    ),
  },
];

const MAX_OTHER_SUMMARY = 120;

/** Sorts one statement by its opening words; a `DROP TABLE` of several tables counts for each. */
const classifySqlStatement = (
  statement: string,
  action: SqlDdlChange["action"],
): SqlDdlChange[] => {
  const code = normalizeSqlSummary(codeOf(statement));
  if (ACCESS_STATEMENT.test(code)) {
    const summary = accessSummary(statement);
    // A routine shows only its declaration; anything else is shown exactly as written.
    const text = ROUTINE.test(code) ? summary : statement.trimEnd();
    return [{ action, kind: "access", summary, text }];
  }
  // Whitespace inside literals is content, so only whitespace in code collapses.
  const flat = normalizeSqlForComparison(statement);
  for (const { verb, pattern } of TABLE_STATEMENTS) {
    const names = pattern.exec(flat)?.[1];
    if (names) {
      return splitNames(names).map((name) => ({
        action,
        kind: "table",
        summary: verb,
        table: tableName(name),
        verb,
      }));
    }
  }
  const summary =
    flat.length > MAX_OTHER_SUMMARY ? `${flat.slice(0, MAX_OTHER_SUMMARY - 1)}…` : flat;
  return [{ action, kind: "other", summary }];
};

/** Length of the shared run at the start of two lists. */
const sharedPrefix = (a: readonly string[], b: readonly string[]): number => {
  let length = 0;
  while (length < a.length && length < b.length && a[length] === b[length]) {
    length += 1;
  }
  return length;
};

/**
 * Indexes of `a` and `b` left out of their longest common subsequence: a line diff, so a
 * statement that keeps its place in the apply order matches and one that moves past another
 * shows as removed and added. Shared ends are trimmed first, so appending migrations stays cheap.
 */
const unmatchedInOrder = (a: readonly string[], b: readonly string[]) => {
  const start = sharedPrefix(a, b);
  const end = sharedPrefix(a.slice(start).reverse(), b.slice(start).reverse());
  const { onlyA, onlyB } = unmatchedInMiddle(
    a.slice(start, a.length - end),
    b.slice(start, b.length - end),
  );
  return { onlyA: onlyA.map((i) => start + i), onlyB: onlyB.map((j) => start + j) };
};

/** Common subsequence lengths, where `at(i, j)` covers `a[i..]` and `b[j..]`. */
const commonLengths = (a: readonly string[], b: readonly string[]) => {
  const width = b.length + 1;
  const lengths = new Uint32Array((a.length + 1) * width);

  const at = (i: number, j: number) => lengths[i * width + j] ?? 0;

  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lengths[i * width + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  return at;
};

/** Walks the common subsequence of `a` and `b`, collecting the indexes it skips on each side. */
const unmatchedInMiddle = (a: readonly string[], b: readonly string[]) => {
  const at = commonLengths(a, b);
  const onlyA: number[] = [];
  const onlyB: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      onlyA.push(i);
      i += 1;
    } else {
      onlyB.push(j);
      j += 1;
    }
  }
  for (; i < a.length; i += 1) {
    onlyA.push(i);
  }
  for (; j < b.length; j += 1) {
    onlyB.push(j);
  }
  return { onlyA, onlyB };
};

/**
 * Compares base and head SQL in apply order, as a line diff does, so squashed migrations report
 * only their net change while a statement that now runs before or after another still shows.
 * A statement edited in place or moved past another is one removed and one added statement.
 */
export const extractSqlDdlDelta = (baseSql: string, headSql: string): SqlDdlChange[] => {
  const base = splitSqlStatements(baseSql);
  const head = splitSqlStatements(headSql);
  const { onlyA, onlyB } = unmatchedInOrder(
    base.map(normalizeSqlForComparison),
    head.map(normalizeSqlForComparison),
  );
  return [
    ...onlyB.flatMap((index) => classifySqlStatement(head[index] ?? "", "added")),
    ...onlyA.flatMap((index) => classifySqlStatement(base[index] ?? "", "removed")),
  ];
};

/** A Markdown code span that stays whole however many backticks the SQL contains. */
const codeSpan = (text: string): string => {
  const longest = Math.max(0, ...[...text.matchAll(/`+/gu)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  return longest === 0 ? `${fence}${text}${fence}` : `${fence} ${text} ${fence}`;
};

const MAX_INLINE_ACCESS = 160;
const LABEL_LENGTH = 80;

/**
 * An access statement as a list item: inline when short, otherwise collapsed under its opening
 * words with the statement in a SQL block, so a long policy loop or grant keeps its layout.
 */
const accessItem = (change: SqlDdlChange): string[] => {
  // A line break inside a literal would break the list, so such statements collapse too.
  if (change.summary.length <= MAX_INLINE_ACCESS && !change.summary.includes("\n")) {
    return [`  - ${mark(change)} ${codeSpan(change.summary)}`];
  }
  const text = change.text ?? change.summary;
  const longest = Math.max(0, ...[...text.matchAll(/`+/gu)].map((run) => run[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  const label = escapeHtml(`${normalizeSqlSummary(change.summary).slice(0, LABEL_LENGTH)}…`);
  return [
    `  - ${mark(change)} <details><summary><code>${label}</code> (${change.summary.length} characters)</summary>`,
    "",
    `    ${fence}sql`,
    ...text.split("\n").map((line) => (line ? `    ${line}` : "")),
    `    ${fence}`,
    "",
    "    </details>",
  ];
};

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const mark = (change: SqlDdlChange) => (change.action === "added" ? "`+`" : "`-`");

const MAX_TABLE_LINES = 12;

/** Groups items by a key, keeping first-seen order. */
const groupBy = <T>(items: readonly T[], key: (item: T) => string): T[][] => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  }
  return [...groups.values()];
};

/**
 * One line per table counting its added and removed statements by opening words. Tables a
 * statement drops come first, then tables a statement creates, then the rest.
 */
const describeTable = (changes: readonly SqlDdlChange[]): { line: string; rank: number } => {
  const counts = groupBy(changes, (change) => change.verb ?? "").map((same) => {
    const added = same.filter((change) => change.action === "added").length;
    const removed = same.length - added;
    const signs = [added > 0 ? `+${added}` : "", removed > 0 ? `-${removed}` : ""];
    return `${same[0]?.verb} ${signs.filter(Boolean).join(" ")}`;
  });

  const adds = (verb: string) =>
    changes.some((change) => change.verb === verb && change.action === "added");

  return {
    line: `${codeSpan(changes[0]?.table ?? "")}: ${counts.join(", ")}`,
    rank: adds("DROP TABLE") ? 0 : adds("CREATE TABLE") ? 1 : 2,
  };
};

/**
 * Renders the schema delta as packet bullets. Access statements are quoted as written and never
 * capped; each table gets one line counting its statements; other statements are listed by their
 * opening words. A statement edited in place shows as removed and added.
 */
export const renderSchemaDelta = ({
  baseSql,
  headSql,
}: {
  baseSql: string;
  headSql: string;
}): string[] => {
  const changes = extractSqlDdlDelta(baseSql, headSql);
  const lines: string[] = [];

  const access = changes.filter((change) => change.kind === "access");
  if (access.length > 0) {
    lines.push("- **Access:**", ...access.flatMap(accessItem));
  }

  const tables = groupBy(
    changes.filter((change) => change.kind === "table"),
    (change) => change.table ?? "",
  )
    .map(describeTable)
    .sort((a, b) => a.rank - b.rank || (a.line < b.line ? -1 : a.line > b.line ? 1 : 0))
    .map(({ line }) => `  - ${line}`);
  if (tables.length > 0) {
    const hidden = tables.length - MAX_TABLE_LINES;
    lines.push(
      "- **Tables:**",
      ...tables.slice(0, MAX_TABLE_LINES),
      ...(hidden > 0 ? [`  - _+${hidden} more ${hidden === 1 ? "table" : "tables"}_`] : []),
    );
  }

  // Statements no pattern recognizes are few and easy to miss, so all of them are listed.
  const others = changes.filter((change) => change.kind === "other");
  if (others.length > 0) {
    lines.push(
      "- **Other statements:**",
      ...others.map((change) => `  - ${mark(change)} ${codeSpan(change.summary)}`),
    );
  }
  return lines.length > 0 ? lines : ["- No net SQL DDL changes detected."];
};
