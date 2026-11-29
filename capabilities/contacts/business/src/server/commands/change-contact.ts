import type { Actor } from "@merit/auth";
import type { Database, Transaction } from "@merit/db";
import { lockGrantWorkspace } from "@merit/organizations/locks";
import { writeWorkspace } from "@merit/organizations/transactions";

import {
  contactCommandSchema,
  type ContactCommand,
  type SaveContactResult,
} from "../../api/commands";
import { contactDetailsSchema } from "../../domain";
import type { ContactGrantWork } from "../grant-work";
import { saveContactProfile } from "../persistence/commands/contacts";
import { lockContactProfile } from "../persistence/commands/locks";

export const changeWorkspaceContact = async (
  db: Database,
  actor: Actor,
  input: ContactCommand,
  grantWork: ContactGrantWork,
): Promise<SaveContactResult> => {
  const parsed = contactCommandSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid", error: "invalid_contact" };
  }

  const request = parsed.data;

  const changeContactTransaction = async (tx: Transaction): Promise<SaveContactResult> => {
    const workspaceMode = request.action === "update" ? "share" : "update";
    const access = await lockGrantWorkspace(tx, actor.userId, request.workspaceSlug, workspaceMode);
    if (!access) {
      return { status: "not_found" };
    }

    const before = await lockContactProfile(
      tx,
      access.organization.id,
      request.contactId,
      "no key update",
    );
    const target = resolveContactTarget(request, before);
    if ("earlyResult" in target) {
      return target.earlyResult;
    }

    if (target.archived) {
      const outstanding = await grantWork.reviews.outstandingRequests(
        tx,
        access.organization.id,
        request.contactId,
      );
      if (outstanding.length > 0) {
        return { status: "invalid", error: "outstanding_requests", outstanding };
      }
    }

    const after = {
      id: request.contactId,
      organizationId: access.organization.id,
      name: target.details.name,
      email: target.details.email,
      affiliation: target.details.affiliation,
      archived: target.archived,
      revision: before ? before.revision + 1 : 0,
    };
    const contact = await saveContactProfile(tx, before ?? null, after);
    return { status: "ok", contact };
  };

  return writeWorkspace(db, actor.userId, request.workspaceSlug, changeContactTransaction);
};

type LockedContact = Awaited<ReturnType<typeof lockContactProfile>>;

const resolveContactTarget = (
  request: ContactCommand,
  before: LockedContact,
):
  | { earlyResult: SaveContactResult }
  | {
      details: { name: string; email: string; affiliation: string };
      archived: boolean;
    } => {
  if (request.action === "create" && before) {
    return { earlyResult: { status: "ok", contact: before } };
  }
  if (request.action === "update" && !before) {
    return { earlyResult: { status: "not_found" } };
  }
  if (
    (request.action === "archive" || request.action === "restore") &&
    (before?.revision ?? null) !== request.expectedContactRevision
  ) {
    return { earlyResult: { status: "conflict" } };
  }
  if (request.action === "update" && before) {
    const { name, email, affiliation } = before;
    const merged = contactDetailsSchema.safeParse({ name, email, affiliation, ...request.details });
    return merged.success
      ? { details: merged.data, archived: before.archived }
      : { earlyResult: { status: "invalid", error: "invalid_contact" } };
  }
  const details = request.action === "create" ? request.details : before;
  if (!details) {
    return { earlyResult: { status: "not_found" } };
  }
  return { details, archived: request.action === "archive" };
};
