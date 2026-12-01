// This module reaches only Node built-ins, so `prune-verifications.ts` can read the scout state in
// a workflow that runs before dependencies are installed.
import {
  isAgentAuthored,
  TRUSTED_AUTHOR_ASSOCIATIONS,
  withAgentFooter,
} from "../../verification/agent-policy.ts";

/** What the state store reads of an issue comment. */
export type StateCommentRecord = {
  id: number;
  body: string;
  authorAssociation: string;
};

/** One state comment: the state it holds, and the comment it was computed from. */
export type StateLink = {
  id: number;
  /** Counts links from the first; informational, since the chain is ordered by `parent`. */
  seq: number;
  /** The id of the comment this state was computed from, or null for the first link. */
  parent: number | null;
  /** The cursors as stored, before any is validated. */
  state: Record<string, unknown>;
};

const STATE_COMMENT_PATTERN = /<!--\s*merit-scout-state-v2:\s*(\{[\s\S]*?\})\s*-->/;
const STATE_COMMENT_PREFIX = "merit-scout-state-v2:";
/** The opener of a state marker; prose that merely quotes the prefix is not a state candidate. */
const STATE_COMMENT_OPENER = /<!--\s*merit-scout-state-v2:/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isWholeNumber = (value: unknown): value is number => Number.isSafeInteger(value);

const parseEnvelope = (body: string): Omit<StateLink, "id"> | null => {
  const raw = STATE_COMMENT_PATTERN.exec(body)?.[1];
  if (!raw) {
    return null;
  }
  let envelope: unknown;
  try {
    envelope = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !isPlainObject(envelope) ||
    !isWholeNumber(envelope.seq) ||
    !(envelope.parent === null || isWholeNumber(envelope.parent)) ||
    !isPlainObject(envelope.state)
  ) {
    return null;
  }
  return { seq: envelope.seq, parent: envelope.parent, state: envelope.state };
};

/**
 * The comment's state link, or null for an untrusted, unsigned, or unrelated comment. A trusted,
 * agent-footed comment that carries the state prefix but whose envelope does not parse is corrupt,
 * and throws, because it may have been the winning link.
 */
const readLink = (comment: StateCommentRecord): StateLink | null => {
  if (
    !TRUSTED_AUTHOR_ASSOCIATIONS.has(comment.authorAssociation) ||
    !isAgentAuthored(comment.body) ||
    !STATE_COMMENT_OPENER.test(comment.body)
  ) {
    return null;
  }
  const envelope = parseEnvelope(comment.body);
  if (envelope === null) {
    throw new Error(
      `State comment ${comment.id} carries "${STATE_COMMENT_PREFIX}" but its envelope is unreadable ` +
        `(it must be one JSON object with integer "seq", integer or null "parent", and an object "state"). ` +
        `Repair the envelope in place; delete the comment only as a last resort, which rolls the head back to the previous link.`,
    );
  }
  return { id: comment.id, ...envelope };
};

/** Every readable state link among `comments`; throws on a corrupt trusted state comment. */
export const readStateLinks = (comments: readonly StateCommentRecord[]): StateLink[] =>
  comments.flatMap((comment) => readLink(comment) ?? []);

/**
 * The winning chain, from the first link to the head. It starts at the earliest link with no parent,
 * and each next link is the earliest one built on the current link, so a write that lost a race,
 * and any comment an outsider typed, is never on it. Links are indexed by parent once, so the walk
 * is linear.
 */
export const winningChain = (links: readonly StateLink[]): StateLink[] => {
  const earliestByParent = new Map<number | null, StateLink>();
  for (const link of links) {
    const first = earliestByParent.get(link.parent);
    if (!first || link.id < first.id) {
      earliestByParent.set(link.parent, link);
    }
  }
  const chain: StateLink[] = [];
  for (let next = earliestByParent.get(null); next; next = earliestByParent.get(next.id)) {
    chain.push(next);
  }
  return chain;
};

/** The current state: the head of the winning chain. Null while no state comment exists. */
export const readStateHead = (comments: readonly StateCommentRecord[]): StateLink | null =>
  winningChain(readStateLinks(comments)).at(-1) ?? null;

/** JSON stays valid when `<` and `>` become unicode escapes, so `-->` never appears in the payload. */
const escapeForHtmlComment = (json: string): string =>
  json.replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");

/** Starts each summary line that records a finding judged minor and so not filed. */
export const SKIPPED_LINE_PREFIX = "- Skipped (minor): ";

/** Normalizes a skipped-finding line so it stays one summary line and cannot open an HTML comment. */
export const normalizeSkippedLine = (line: string): string =>
  line.replace(/\s+/g, " ").trim().replaceAll("<!--", "<\u200b!--");

/** The skipped-finding lines, without their prefix, that the comments of `links` record. */
export const readSkippedLines = (
  comments: readonly StateCommentRecord[],
  links: readonly StateLink[],
): string[] => {
  const ids = new Set(links.map((link) => link.id));
  return comments
    .filter((comment) => ids.has(comment.id))
    .flatMap((comment) => comment.body.split("\n"))
    .filter((line) => line.startsWith(SKIPPED_LINE_PREFIX))
    .map((line) => line.slice(SKIPPED_LINE_PREFIX.length));
};

/** The comment that records `state` as the successor of `parent`; it ends with the agent footer. */
export const formatStateComment = ({
  seq,
  parent,
  state,
  summary,
}: {
  seq: number;
  parent: number | null;
  state: Record<string, unknown>;
  summary: string;
}): string =>
  withAgentFooter(
    `${summary}\n\n<!-- merit-scout-state-v2: ${escapeForHtmlComment(JSON.stringify({ seq, parent, state }))} -->`,
  );

/** What replaces a comment whose write lost the race; it carries no state, so no reader takes it. */
export const formatSupersededComment = (): string =>
  withAgentFooter("Superseded: another scout write landed first, so this state was discarded.");
