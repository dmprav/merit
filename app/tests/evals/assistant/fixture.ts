import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { materialVersionSchema } from "@merit/applications/domain";
import { createFundingApplication } from "@merit/applications/server";
import { changeWorkspaceContact } from "@merit/contacts/server";
import { withDatabase, type Database } from "@merit/db";
import { contactWork } from "@merit/grantmaking/testing/contact-work";
import { seedWorkspace } from "@merit/organizations/testing";
import { productLinks } from "@merit/product/links";
import type { ReviewerMessage } from "@merit/reviews/api";
import { emptyReviewerDraft, reviewRevisionSchema } from "@merit/reviews/domain";
import { saveApplicationReview } from "@merit/reviews/server";
import { createInlineReviewerService, inlineReviewerDelivery } from "@merit/reviews/testing";
import { criteriaVersionSchema } from "@merit/rounds/domain";
import { createFundingRound } from "@merit/rounds/server";
import type { createTestDatabase } from "@merit/test-support/test-database";

import { applicationTitle, conclusion, email, reviewerName, updatedEmail } from "./cases";

export const workspaceSlug = "alder";
export const manager = { userId: "dana" };
export const reviewer = { userId: "priya" };

export const seedTrial = async (
  {
    client,
    connectionString,
    createRuntimeConnection,
  }: Awaited<ReturnType<typeof createTestDatabase>>,
  observation: boolean,
) => {
  const runtime = await createRuntimeConnection();

  const database = <T>(use: (db: Database) => Promise<T>) => withDatabase(runtime, use);

  const send: Array<Pick<ReviewerMessage, "id" | "to">> = [];
  const invitationOrigin = "https://merit.test";
  const delivery = {
    database,
    reviewerUrl: (slug: string, id: string) =>
      new URL(productLinks.review(slug, id), invitationOrigin).href,
    managerUrl: (slug: string, id: string) =>
      new URL(productLinks.application(slug, id, { tab: "reviews" }), invitationOrigin).href,
    send: async ({ id, to }: ReviewerMessage) => {
      send.push({ id, to });
    },
  };
  const dependencies = {
    database,
    invitationOrigin,
    startReviewerMessage: inlineReviewerDelivery(delivery),
    startOrganizationInvitation: async () => false,
  };
  await withDatabase(connectionString, (db) =>
    seedWorkspace(db, {
      organization: { id: workspaceSlug, slug: workspaceSlug, name: "Alder Foundation" },
      user: { id: manager.userId, clerkUserId: "seed_alder", name: "Dana Reed" },
      membership: { role: "program_manager", administration: "owner", email: "dana@example.test" },
    }),
  );
  await client.query("insert into app_users (id, name, clerk_user_id) values ($1,$2,$1)", [
    reviewer.userId,
    reviewerName,
  ]);
  await client.query(
    "insert into memberships (organization_id, user_id, email, role) values ($1,$2,$3,'reviewer')",
    [workspaceSlug, reviewer.userId, email],
  );
  const round = await database((db) =>
    createFundingRound(db, manager, {
      workspaceSlug,
      requestId: randomUUID(),
      title: "Community grants",
    }),
  );
  assert(round.status === "ok", "Could not seed the eval funding round.");
  const application = await database((db) =>
    createFundingApplication(db, manager, {
      workspaceSlug,
      publicId: round.publicId,
      requestId: randomUUID(),
      title: applicationTitle,
      applicant: "Neighbourhood arts group",
      requested: "80.00",
    }),
  );
  assert(application.status === "ok", "Could not seed the eval application.");
  const address = { workspaceSlug, publicId: application.publicId };
  const contactId = randomUUID();
  const contact = await database((db) =>
    changeWorkspaceContact(
      db,
      manager,
      {
        workspaceSlug,
        contactId,
        action: "create",
        details: { name: reviewerName, email, affiliation: "" },
      },
      contactWork,
    ),
  );
  assert(contact.status === "ok", "Could not seed the eval contact.");
  const requestId = randomUUID();
  const review = await database((db) =>
    saveApplicationReview(db, manager, {
      ...address,
      expectedRevision: reviewRevisionSchema.parse(0),
      expectedApplicationVersion: materialVersionSchema.parse(1),
      expectedCriteriaVersion: criteriaVersionSchema.parse(1),
      change: { action: "request", id: requestId, contactId, replacesId: null },
    }),
  );
  assert(review.status === "ok", "Could not seed the eval review request.");

  const assignmentId = randomUUID();
  if (observation) {
    const service = createInlineReviewerService(delivery);
    const invited = await service.invite(manager, {
      ...address,
      requestId,
      commandId: assignmentId,
      dueDate: null,
    });
    assert(invited.status === "ok", "Could not seed the eval review assignment.");
    const accepted = await service.respond(reviewer, {
      workspaceSlug,
      assignmentId,
      expectedRevision: invited.value.revision,
      commandId: randomUUID(),
      action: "accept",
      note: "",
    });
    assert(accepted.status === "ok", "Could not accept the eval review assignment.");
    // Two-byte characters exceed the model's wire budget within the draft field's character limit.
    const reasoning = `Notes about the workshops. ${"é".repeat(4_300)} ${conclusion} ${"é".repeat(13_700)}`;
    const saved = await service.saveDraft(reviewer, {
      workspaceSlug,
      assignmentId,
      commandId: randomUUID(),
      expectedDraftRevision: 0,
      draft: { ...emptyReviewerDraft(), reasoning },
    });
    assert(saved.status === "ok", "Could not save the eval review draft.");
  }

  return {
    workspaceSlug,
    applicationId: application.publicId,
    assignmentId,
    contactId,
    contactRevision: contact.contact.revision,
    requestId,
    dependencies,
    send,
    changeRecipient: async () => {
      const changed = await database((db) =>
        changeWorkspaceContact(
          db,
          manager,
          {
            workspaceSlug,
            contactId,
            action: "update",
            details: { email: updatedEmail },
          },
          contactWork,
        ),
      );
      assert(changed.status === "ok", "Could not update the eval contact.");
      await client.query(
        "update memberships set email = $3 where organization_id = $1 and user_id = $2",
        [workspaceSlug, reviewer.userId, updatedEmail],
      );
      return changed.contact.revision;
    },
    assignments: () =>
      client.query<{
        id: string;
        case_id: string;
        request_id: string;
        email: string;
        status: string;
      }>("select id, case_id, request_id, email, status from review_assignments"),
    messages: () =>
      client.query<{
        id: string;
        assignment_id: string;
        recipient: string;
        status: string;
        kind: string;
      }>("select id, assignment_id, recipient, status, kind from reviewer_messages"),
    drafts: () => client.query("select * from reviewer_drafts"),
  };
};

export type TrialFixture = Awaited<ReturnType<typeof seedTrial>>;
