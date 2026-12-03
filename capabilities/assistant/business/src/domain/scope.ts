import { publicIdFromRef } from "@merit/db/identifiers";

import type { AssistantPreview } from "./tools";

/**
 * Record-body reads. A list or search of the workspace stays automatic. One of these runs only
 * when its target id is already in the turn's scope; otherwise it waits for approval before any
 * of its contents are sent to the provider.
 */
const bodyReads = {
  get_application: "applicationId",
  get_application_content: "applicationId",
  get_contact: "contactId",
  get_funding_round: "roundId",
  get_funding_round_closure: "roundId",
  get_funding_round_content: "roundId",
  get_reviewer_assignment: "assignmentId",
  read_ai_reviews: "applicationId",
  list_application_reviews: "applicationId",
  list_application_reviewers: "applicationId",
  list_application_history: "applicationId",
  list_contact_applications: "contactId",
  list_funding_round_history: "roundId",
  list_reviewer_history: "assignmentId",
} as const;

/** Singular links on a record already read. Arrays are lists of peers and do not widen scope. */
const relationKeys = new Set([
  "applicationId",
  "roundId",
  "contactId",
  "assignmentId",
  "requestId",
]);

const publicId = /^[0-9a-hjkmnp-tv-z]{12}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const bodyReadLimit = 32;

export type ReadScope = { scope: string[]; bodyReads: number };

export const isBodyRead = (name: string): name is keyof typeof bodyReads =>
  Object.hasOwn(bodyReads, name);

const identifier = (value: string) => {
  const id = value.trim().toLowerCase();
  return publicId.test(id) || uuid.test(id) ? id : undefined;
};

/** Ids the person named in this turn: the question text and the attached page path. */
export const seedIds = (message: string, page?: string) => {
  const ids = new Set<string>();

  const add = (value: string) => {
    const id = identifier(value);
    if (id) {
      ids.add(id);
    }
  };

  const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  for (const match of message.matchAll(uuidPattern)) {
    add(match[0]);
  }
  // A UUID's last group is 12 characters and can look like a public id. Scan the rest only.
  uuidPattern.lastIndex = 0;
  const prose = message.replace(uuidPattern, " ");
  for (const match of prose.matchAll(
    /(?<![0-9a-hjkmnp-tv-z])[0-9a-hjkmnp-tv-z]{12}(?![0-9a-hjkmnp-tv-z])/gi,
  )) {
    add(match[0]);
  }
  if (page) {
    const segments = page.split(/[/?#]/);
    for (const [index, segment] of segments.entries()) {
      add(segment);
      if (segments[index - 1] === "applications" || segments[index - 1] === "rounds") {
        const id = publicIdFromRef(segment);
        if (id) {
          ids.add(id);
        }
      }
    }
  }
  return [...ids];
};

const readTarget = (name: string, input: Record<string, unknown>) => {
  if (!isBodyRead(name)) {
    return undefined;
  }
  const value = input[bodyReads[name]];
  return typeof value === "string" ? identifier(value) : undefined;
};

export type ReadGate = "allow" | "approve" | "limit";

/** Whether this read may run now, must be previewed, or is past the turn's record-body cap. */
export const readGate = (
  state: ReadScope,
  name: string,
  input: Record<string, unknown>,
): ReadGate => {
  if (!isBodyRead(name)) {
    return "allow";
  }
  if (state.bodyReads >= bodyReadLimit) {
    return "limit";
  }
  const id = readTarget(name, input);
  // A call that names no record id cannot select another record. The tool rejects it.
  if (!id) {
    return "allow";
  }
  return state.scope.includes(id) ? "allow" : "approve";
};

const singularRelations = (value: unknown, into: Set<string>, depth: number) => {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 3) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (relationKeys.has(key) && typeof child === "string") {
      const id = identifier(child);
      if (id) {
        into.add(id);
      }
    } else if (child && typeof child === "object" && !Array.isArray(child)) {
      singularRelations(child, into, depth + 1);
    }
  }
};

const admit = (state: ReadScope, id: string | undefined) => {
  if (id && !state.scope.includes(id)) {
    state.scope.push(id);
  }
};

/**
 * A successful record read admits its own target and singular links on that record (its round,
 * its contact). Ids that appear only inside arrays, or only inside text, stay out of scope.
 */
export const noteRead = (
  state: ReadScope,
  name: string,
  input: Record<string, unknown>,
  result: unknown,
) => {
  if (!isBodyRead(name) || !result || typeof result !== "object" || !("status" in result)) {
    return;
  }
  if (result.status !== "ok") {
    return;
  }
  state.bodyReads += 1;
  admit(state, readTarget(name, input));
  const related = new Set<string>();
  singularRelations(result, related, 0);
  for (const id of related) {
    admit(state, id);
  }
};

export const readPreview = (name: string, input: Record<string, unknown>): AssistantPreview => {
  const id = readTarget(name, input) ?? name;
  const kind = isBodyRead(name) ? bodyReads[name].replace(/Id$/, "") : "record";
  return {
    name,
    input: { ...input },
    targets: [{ kind, id, label: id, version: "current" }],
    effects: [`Send ${name.replaceAll("_", " ")} ${id} to the model provider.`],
  };
};

export const readLimitReceipt = () => ({
  result: { status: "read_limit" },
  dependencies: [],
  citations: [],
});
