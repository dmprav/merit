import { lockContactProfile } from "@merit/contacts/locks";
import type { Database } from "@merit/db";
import type { Actor } from "@merit/identity";
import { writeWorkspace } from "@merit/organizations/transactions";

import {
  selectContactRequestSchema,
  type SelectContactRequest,
} from "../../api/commands/application-contact";
import { withIntakeContact } from "../../domain/intake-recording";
import { findLockedIntakeApplication, recordIntakeChange } from "../persistence/commands/intake";
import { lockOpenApplicationCase } from "../persistence/commands/locks";

export const selectApplicationContact = async (
  db: Database,
  actor: Actor,
  input: SelectContactRequest,
) => {
  const request = selectContactRequestSchema.parse(input);

  return writeWorkspace(db, actor.userId, request.workspaceSlug, async (tx) => {
    const locked = await lockOpenApplicationCase(tx, actor.userId, request);
    if (locked.status !== "ok") {
      return locked;
    }
    const access = locked.identity;
    if (access.withdrawn) {
      return { status: "invalid", error: "application_withdrawn" } as const;
    }

    const row = await findLockedIntakeApplication(access);
    if (!row) {
      return { status: "not_found" } as const;
    }

    if (request.requireCurrentRevision && row.revision !== request.expectedRevision) {
      return { status: "conflict" } as const;
    }

    const contact = request.contactId
      ? await lockContactProfile(tx, access.organizationId, request.contactId, "share")
      : null;
    if (request.contactId && (!contact || contact.archived)) {
      return { status: "invalid", error: "contact_unavailable" } as const;
    }

    if (row.application.contactId === request.contactId) {
      return { status: "ok", revision: row.revision } as const;
    }

    const revision = await recordIntakeChange(
      row,
      {
        application: withIntakeContact(row.application, request.contactId, contact ?? null),
        workingRevision: row.workingRevision,
        action: "contact",
        reason: null,
      },
      actor,
    );
    return { status: "ok", revision } as const;
  });
};
