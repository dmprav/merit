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

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isWholeNumber = (value: unknown): value is number => Number.isSafeInteger(value);

/** The comment's state link, or null for an untrusted, unsigned, or unreadable comment. */
const readLink = (comment: StateCommentRecord): StateLink | null => {
  if (
    !TRUSTED_AUTHOR_ASSOCIATIONS.has(comment.authorAssociation) ||
    !isAgentAuthored(comment.body)
  ) {
    return null;
  }
  const raw = STATE_COMMENT_PATTERN.exec(comment.body)?.[1];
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
  return {
    id: comment.id,
    seq: envelope.seq,
    parent: envelope.parent,
    state: envelope.state,
  };
};

/** Every readable state link among `comments`. */
const readLinks = (comments: readonly StateCommentRecord[]): StateLink[] =>
  comments.flatMap((comment) => readLink(comment) ?? []);

const earliestChildOf = (links: readonly StateLink[], parent: number | null): StateLink | null =>
  links
    .filter((link) => link.parent === parent)
    .reduce<StateLink | null>((first, link) => (first && first.id < link.id ? first : link), null);

/** The earliest state link whose parent is `parent` (null for the first link), by comment id. */
export const earliestLinkOf = (
  comments: readonly StateCommentRecord[],
  parent: number | null,
): StateLink | null => earliestChildOf(readLinks(comments), parent);

/**
 * The current state: the head of the winning chain. The chain starts at the earliest link with no
 * parent, and each next link is the earliest one built on the current link, so a write that lost a
 * race, and any comment an outsider typed, is never on it. Null while no state comment exists.
 */
export const readStateHead = (comments: readonly StateCommentRecord[]): StateLink | null => {
  const links = readLinks(comments);
  let head = earliestChildOf(links, null);
  while (head) {
    const next = earliestChildOf(links, head.id);
    if (!next) {
      break;
    }
    head = next;
  }
  return head;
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
    `${summary}\n\n<!-- merit-scout-state-v2: ${JSON.stringify({ seq, parent, state })} -->`,
  );

/** What replaces a comment whose write lost the race; it carries no state, so no reader takes it. */
export const formatSupersededComment = (): string =>
  withAgentFooter("Superseded: another scout write landed first, so this state was discarded.");
