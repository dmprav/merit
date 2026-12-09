import { randomUUID } from "node:crypto";

import { assert, expect } from "vite-plus/test";

import { withDatabase } from "@merit/db";
import { createInlineOrganizationService } from "@merit/organizations/server/testing";

import { invitationTest } from "./invitation-test";

const input = { workspaceSlug: "owner-role" };

const it = invitationTest.extend(
  "owner",
  { auto: true },
  async ({ database, runtimeUrl, mail }) => {
    await database.client.query(
      "INSERT INTO app_users(id, clerk_user_id, name) SELECT value, value, value FROM unnest($1::text[]) value",
      [["operator", "owner"]],
    );

    const service = () =>
      createInlineOrganizationService({
        revokeReviewAccess: async () => {},
        database: (operation) => withDatabase(runtimeUrl, operation),
        isOperator: async (actor) => actor.userId === "operator",
        verifiedEmails: async (actor) => [`${actor.userId}@example.test`],
        displayName: async (actor) => actor.userId,
        sendInvitation: mail.sendInvitation,
        invitationUrl: (token) =>
          new URL(`/invitations/${token}`, "https://merit.example.test").href,
      });

    const created = await service().create(
      { userId: "operator" },
      {
        requestId: randomUUID(),
        name: "Owner role",
        slug: input.workspaceSlug,
        email: "owner@example.test",
      },
    );
    assert(created.status === "ok");
    const token = mail.messages.at(-1)!.url.split("/").at(-1)!;
    assert((await service().accept({ userId: "owner" }, { token })).status === "ok");
    return { service };
  },
);

// Team (evaluateMemberAccess, edit_member's owner branch) and the Edit access form let the
// owner choose their own grant role, as docs/workflows/manage-team.md describes. #944's
// memberships_access_check requires an owner to remain a program manager, so the server
// accepts the request and PostgreSQL rejects the write.
it.for(["member", "reviewer"] as const)(
  "answers an owner changing their own grant role to %s without a database error",
  async (role, { owner: { service } }) => {
    const team = await service().team({ userId: "owner" }, input);
    assert(team.status === "ok");
    const self = team.value.members.find((member) => member.userId === "owner")!;
    expect(self).toMatchObject({ administration: "owner", role: "program_manager" });

    const change = service().changeMember(
      { userId: "owner" },
      {
        ...input,
        userId: "owner",
        expectedMembershipId: self.membershipId,
        expectedMembershipVersion: self.version,
        expectedInvitationIds: [],
        administration: "administrator",
        role,
      },
    );

    // Either the change is applied or Team refuses it with a typed result; it must not fail
    // with an unhandled check violation.
    await expect(change).resolves.toHaveProperty("status");
  },
);
