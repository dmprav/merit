import { randomUUID } from "node:crypto";

import { assert, describe, expect, vi } from "vite-plus/test";

import type { TeamAccess } from "@merit/access";
import { sha256Hex } from "@merit/crypto";
import { withDatabase, type DatabaseRunner } from "@merit/db";
import type { InvitationMessage } from "@merit/organizations/api";
import {
  createOrganizationService,
  reconcileOrganizationInvitations,
} from "@merit/organizations/server";
import { createInlineOrganizationService } from "@merit/organizations/server/testing";
import { singleKey } from "@merit/workflows/encryption";

import { invitationTest } from "./invitation-test";

const input = { workspaceSlug: "team" };

const it = invitationTest.extend(
  "members",
  { auto: true },
  async ({ database, runtimeUrl, mail }) => {
    await database.client.query(
      "INSERT INTO app_users(id, clerk_user_id, name) SELECT value, value, value FROM unnest($1::text[]) value",
      [
        [
          "admin",
          "colleague",
          "first",
          "manager",
          "member",
          "operator",
          "other",
          "outsider",
          "owner",
          "peer",
          "recipient",
          "second",
          "waiting",
        ],
      ],
    );

    const service = (emails?: string[]) =>
      createInlineOrganizationService({
        revokeReviewAccess: async () => {},
        database: (operation) => withDatabase(runtimeUrl, operation),
        isOperator: async (actor) => actor.userId === "operator",
        verifiedEmails: async (actor) => emails ?? [`${actor.userId}@example.test`],
        displayName: async (actor) => actor.userId,
        sendInvitation: mail.sendInvitation,
        invitationUrl: (token) =>
          new URL(`/invitations/${token}`, "https://merit.example.test").href,
      });

    const token = () => mail.messages.at(-1)!.url.split("/").at(-1)!;

    const ageInvitations = (email: string) =>
      database.client.query(
        "UPDATE organization_invitations SET created_at=clock_timestamp()-interval '2 minutes' WHERE email=$1",
        [email],
      );

    const team = async (id = "owner") => {
      const result = await service().team({ userId: id }, input);

      if (result.status !== "ok") {
        throw new Error(result.status);
      }

      return result.value;
    };

    const memberRequest = async (name: string) => {
      const data = await team();
      const member = data.members.find((m) => m.name === name)!;

      return {
        ...input,
        userId: member.userId,
        expectedMembershipId: member.membershipId,
        expectedMembershipVersion: member.version,
        expectedInvitationIds: data.invitations
          .filter((i) => i.invitedBy === member.userId)
          .map((i) => i.id),
      };
    };

    const invite = async (
      name: string,
      administration: TeamAccess["administration"] = "none",
      role: TeamAccess["role"] = "program_manager",
      issuer = "owner",
    ) => {
      const requestId = randomUUID();
      const result = await service().inviteMember(
        { userId: issuer },
        {
          ...input,
          requestId,
          email: `${name}@example.test`,
          administration,
          role,
        },
      );
      assert(result.status === "ok", "Could not invite the team member");

      return token();
    };

    const join = async (
      name: string,
      administration: TeamAccess["administration"] = "none",
      role: TeamAccess["role"] = "program_manager",
    ) => {
      const invitation = await invite(name, administration, role);

      const accepted = await service().accept({ userId: name }, { token: invitation });
      assert(accepted.status === "ok", "Could not accept the team invitation");

      return invitation;
    };

    const created = await service().create(
      { userId: "operator" },
      {
        requestId: randomUUID(),
        name: "Team",
        slug: "team",
        email: "owner@example.test",
      },
    );
    assert(created.status === "ok", "Could not create the team workspace");
    const joined = await service().accept({ userId: "owner" }, { token: token() });
    assert(joined.status === "ok", "Could not accept the team owner invitation");

    return { service, token, ageInvitations, team, memberRequest, invite, join };
  },
);

describe("organization team", () => {
  it("rejects an invitation request ID used in another workspace", async ({
    mail,
    members: { service, team, token },
  }) => {
    await service().create(
      { userId: "operator" },
      { requestId: randomUUID(), name: "Other", slug: "other", email: "other@example.test" },
    );
    expect((await service().accept({ userId: "other" }, { token: token() })).status).toBe("ok");
    const request = {
      requestId: randomUUID(),
      email: "waiting@example.test",
      role: "reviewer",
      administration: "none",
    } as const;
    expect(
      (await service().inviteMember({ userId: "other" }, { ...request, workspaceSlug: "other" }))
        .status,
    ).toBe("ok");
    const sent = mail.messages.length;
    expect(await service().inviteMember({ userId: "owner" }, { ...input, ...request })).toEqual({
      status: "invalid_input",
    });
    expect(mail.messages).toHaveLength(sent);
    expect((await team()).invitations).toEqual([]);
  });

  it("keeps organization responsibility separate from grant access", async ({
    members: { service, team, join },
  }) => {
    await join("admin", "administrator", "member");

    expect((await team()).subject).toMatchObject({
      administration: "owner",
      role: "program_manager",
    });
    expect((await team("admin")).subject).toMatchObject({
      administration: "administrator",
      role: "member",
    });
    expect(await service().workspaces({ userId: "admin" })).toMatchObject({
      status: "ok",
      value: [{ slug: "team", administration: "administrator", role: "member" }],
    });
  });

  it("shows program managers the member directory without invitations or invitation authority", async ({
    members: { service, team, invite, join },
  }) => {
    await join("manager");
    await invite("waiting");

    const directory = await team("manager");

    expect(directory.members.map((member) => member.userId).sort()).toEqual(["manager", "owner"]);
    expect(directory.invitations).toEqual([]);
    expect(
      await service().inviteMember(
        { userId: "manager" },
        {
          ...input,
          requestId: randomUUID(),
          email: "no@example.test",
          administration: "none",
          role: "program_manager",
        },
      ),
    ).toEqual({ status: "forbidden" });
  });

  it.for(["operator", "outsider"])(
    "hides the team from the nonmember %s",
    async (userId, { members: { service } }) => {
      for (const workspaceSlug of [input.workspaceSlug, "missing"]) {
        expect(await service().team({ userId }, { workspaceSlug })).toEqual({
          status: "not_found",
        });
      }
    },
  );

  describe("membership authority", () => {
    const appointment = { administration: "administrator", role: "program_manager" } as const;
    const relinquished = { administration: "none", role: "program_manager" } as const;

    it.for([
      {
        rule: "reserves appointing administrators to the owner",
        actor: "admin",
        target: "manager",
        change: appointment,
        status: "forbidden",
      },
      {
        rule: "prevents an administrator from relinquishing their own administration",
        actor: "admin",
        target: "admin",
        change: relinquished,
        status: "self_change",
      },
      {
        rule: "prevents an administrator from removing themselves",
        actor: "admin",
        target: "admin",
        change: null,
        status: "self_change",
      },
      {
        rule: "prevents an administrator from removing a peer administrator",
        actor: "admin",
        target: "peer",
        change: null,
        status: "forbidden",
      },
      {
        rule: "prevents an administrator from removing the owner",
        actor: "admin",
        target: "owner",
        change: null,
        status: "owner_protected",
      },
      {
        rule: "prevents the owner from removing themselves",
        actor: "owner",
        target: "owner",
        change: null,
        status: "owner_protected",
      },
      {
        rule: "prevents the owner from relinquishing ownership",
        actor: "owner",
        target: "owner",
        change: relinquished,
        status: "owner_protected",
      },
    ] as const)(
      "$rule without changing the team",
      async (
        { actor, target, change, status },
        { members: { service, team, memberRequest, join } },
      ) => {
        await join("admin", "administrator", "member");
        await join("peer", "administrator");
        await join("manager");
        const before = await team();
        const request = await memberRequest(target);

        const result =
          change === null
            ? await service().removeMember({ userId: actor }, request)
            : await service().changeMember({ userId: actor }, { ...request, ...change });

        expect(result).toEqual({ status });
        expect(await team()).toEqual(before);
      },
    );

    it("reserves inviting administrators to the owner", async ({
      members: { service, team, join },
    }) => {
      await join("admin", "administrator", "member");

      expect(
        await service().inviteMember(
          { userId: "admin" },
          {
            ...input,
            requestId: randomUUID(),
            email: "new-admin@example.test",
            ...appointment,
          },
        ),
      ).toEqual({ status: "forbidden" });
      expect((await team()).invitations).toEqual([]);
    });

    it("lets an administrator change their own grant access explicitly", async ({
      members: { service, team, memberRequest, join },
    }) => {
      await join("admin", "administrator", "member");

      const result = await service().changeMember(
        { userId: "admin" },
        { ...(await memberRequest("admin")), ...appointment },
      );

      expect(result.status).toBe("ok");
      expect((await team("admin")).subject).toMatchObject(appointment);
    });

    it("lets the owner appoint an administrator", async ({
      members: { service, team, memberRequest, join },
    }) => {
      await join("manager");

      const result = await service().changeMember(
        { userId: "owner" },
        { ...(await memberRequest("manager")), ...appointment },
      );

      expect(result.status).toBe("ok");
      expect((await team("manager")).subject).toMatchObject(appointment);
    });
  });

  describe("issuing team invitations", () => {
    const request = () => ({
      ...input,
      requestId: randomUUID(),
      email: "member@example.test",
      administration: "none" as const,
      role: "program_manager" as const,
    });

    describe("dispatch recovery", () => {
      const owner = { userId: "owner" };
      const dispatchTest = it.extend("dispatch", ({ database, runtimeUrl }) => {
        const run: DatabaseRunner = (operation) => withDatabase(runtimeUrl, operation);

        const invitationKey = () => singleKey(new Uint8Array(32));

        const issue = async (acceptedByTemporal: boolean) => {
          const invitations = createOrganizationService({
            database: run,
            invitationKey,
            revokeReviewAccess: async () => {},
            isOperator: async () => false,
            verifiedEmails: async () => [],
            start: async () => acceptedByTemporal,
            wait: { timeoutMs: 0, intervalMs: 0 },
          });
          const invitation = request();
          const result = await invitations.inviteMember(owner, invitation);
          assert(result.status === "ok", "Could not issue the team invitation");
          return result.value.invitationId;
        };

        const hasEnvelope = async (id: string) => {
          const { rows } = await database.client.query<{ present: boolean }>(
            "SELECT dispatch_ciphertext IS NOT NULL AS present FROM organization_invitations WHERE id = $1",
            [id],
          );
          assert(rows[0]);
          return rows[0].present;
        };

        const reconcile = async () => {
          const start = vi.fn(async () => true);
          const result = await reconcileOrganizationInvitations({
            database: run,
            invitationKey,
            start,
          });
          return { result, start };
        };

        return { issue, hasEnvelope, reconcile };
      });

      dispatchTest(
        "clears a revoked invitation's envelope before a worker scans",
        async ({ members: { service }, dispatch: { issue, hasEnvelope, reconcile } }) => {
          const invitationId = await issue(false);
          expect(await hasEnvelope(invitationId)).toBe(true);
          expect(
            await service().revokeMemberInvitation(owner, { ...input, invitationId }),
          ).toMatchObject({ status: "ok" });
          expect(await hasEnvelope(invitationId)).toBe(false);
          const { result, start } = await reconcile();
          expect(result).toEqual({ listed: 0, handedOff: 0 });
          expect(start).not.toHaveBeenCalled();
        },
      );

      dispatchTest(
        "discards an expired envelope without starting delivery",
        async ({ database, dispatch: { issue, hasEnvelope, reconcile } }) => {
          const id = await issue(false);
          await database.client.query(
            "UPDATE organization_invitations SET expires_at = now() WHERE id = $1",
            [id],
          );
          expect(await hasEnvelope(id)).toBe(true);
          const { result, start } = await reconcile();
          expect(result).toEqual({ listed: 0, handedOff: 0 });
          expect(start).not.toHaveBeenCalled();
          expect(await hasEnvelope(id)).toBe(false);
        },
      );

      dispatchTest(
        "leaves the envelope until the worker confirms an accepted start",
        async ({ database, dispatch: { issue, hasEnvelope, reconcile } }) => {
          const id = await issue(true);
          expect(await hasEnvelope(id)).toBe(true);
          const { result, start } = await reconcile();
          expect(result).toEqual({ listed: 1, handedOff: 1 });
          expect(start).toHaveBeenCalledOnce();
          const [work] = start.mock.calls[0] as unknown as [
            { invitationId: string; token: string },
          ];
          expect(work.invitationId).toBe(id);
          const stored = await database.client.query<{ token_hash: string }>(
            "SELECT token_hash FROM organization_invitations WHERE id = $1",
            [id],
          );
          expect(await sha256Hex(work.token)).toBe(stored.rows[0]?.token_hash);
          expect(await hasEnvelope(id)).toBe(false);
        },
      );
    });

    it("delivers one invitation when the same request is retried", async ({
      mail,
      members: { service, team },
    }) => {
      const invitation = request();
      const before = mail.messages.length;

      expect(await service().inviteMember({ userId: "owner" }, invitation)).toEqual({
        status: "ok",
        value: { invitationId: invitation.requestId },
      });
      expect(await service().inviteMember({ userId: "owner" }, invitation)).toEqual({
        status: "ok",
        value: { invitationId: invitation.requestId },
      });
      expect(mail.messages).toHaveLength(before + 1);
      expect((await team()).invitations.map((pending) => pending.id)).toEqual([
        invitation.requestId,
      ]);
    });

    it.for([
      { field: "email", change: { email: "other@example.test" } },
      { field: "role", change: { role: "reviewer" } },
      { field: "administration", change: { administration: "administrator" } },
    ] as const)(
      "rejects a retried request that changes the $field",
      async ({ change }, { mail, members: { service, team } }) => {
        const invitation = request();
        await service().inviteMember({ userId: "owner" }, invitation);
        const before = mail.messages.length;
        const pending = await team();

        expect(
          await service().inviteMember({ userId: "owner" }, { ...invitation, ...change }),
        ).toEqual({
          status: "invalid_input",
        });
        expect(mail.messages).toHaveLength(before);
        expect(await team()).toEqual(pending);
      },
    );

    it("rejects a retried request from another issuer", async ({
      mail,
      members: { service, team, join },
    }) => {
      await join("admin", "administrator", "member");
      const invitation = request();
      await service().inviteMember({ userId: "admin" }, invitation);
      const sent = mail.messages.length;
      const pending = await team();

      expect(await service().inviteMember({ userId: "owner" }, invitation)).toEqual({
        status: "invalid_input",
      });
      expect(mail.messages).toHaveLength(sent);
      expect(await team()).toEqual(pending);
    });

    it("rejects a second invitation to an address that already has one outstanding", async ({
      members: { service, team },
    }) => {
      const first = request();
      await service().inviteMember({ userId: "owner" }, first);

      expect(
        await service().inviteMember(
          { userId: "owner" },
          { ...request(), email: "MEMBER@example.test" },
        ),
      ).toEqual({ status: "invitation_exists" });
      expect((await team()).invitations.map((pending) => pending.id)).toEqual([first.requestId]);
    });

    it("does not change a current member's access through an invitation", async ({
      members: { service, team, join },
    }) => {
      await join("member");
      const before = await team();

      expect(
        await service().inviteMember(
          { userId: "owner" },
          { ...request(), administration: "administrator" },
        ),
      ).toEqual({ status: "membership_conflict" });
      expect(await team()).toEqual(before);
    });
  });

  it("refuses an administrator changing the grant role of the owner or a peer", async ({
    database,
    members: { service, team, memberRequest, invite, join },
  }) => {
    await join("admin", "administrator", "member");
    await join("peer", "administrator");
    const pending = await invite("waiting");
    const before = await team();
    const ownerRequest = await memberRequest("owner");
    const peerRequest = await memberRequest("peer");

    expect(
      await service().changeMember(
        { userId: "admin" },
        { ...ownerRequest, administration: "administrator", role: "member" },
      ),
    ).toEqual({ status: "forbidden" });
    expect(
      await service().changeMember(
        { userId: "admin" },
        { ...peerRequest, administration: "administrator", role: "member" },
      ),
    ).toEqual({ status: "forbidden" });
    expect(await team()).toEqual(before);

    const { rows } = await database.client.query(
      "SELECT id FROM audit_events WHERE action='membership.access_changed'",
    );
    expect(rows).toEqual([]);
    expect((await service().accept({ userId: "waiting" }, { token: pending })).status).toBe("ok");
  });

  it("lets the owner change a peer administrator's grant role", async ({
    members: { service, team, memberRequest, join },
  }) => {
    await join("peer", "administrator");
    const request = await memberRequest("peer");

    expect(
      await service().changeMember(
        { userId: "owner" },
        { ...request, administration: "administrator", role: "member" },
      ),
    ).toEqual({
      status: "ok",
      value: {
        userId: "peer",
        membershipId: request.expectedMembershipId,
        membershipVersion: request.expectedMembershipVersion + 1,
        removed: false,
      },
    });
    expect((await team("peer")).subject).toMatchObject({
      administration: "administrator",
      role: "member",
    });
  });

  it("delivers the committed team invitation and retains its responsibilities when resending", async ({
    database,
    runtimeUrl,
    members: { service, team, ageInvitations },
  }) => {
    const delivered: InvitationMessage[] = [];
    const invitations = createInlineOrganizationService({
      revokeReviewAccess: async () => {},
      database: (operation) => withDatabase(runtimeUrl, operation),
      isOperator: async () => false,
      verifiedEmails: async () => [],
      invitationUrl: (value) => `https://merit.example.test/invitations/${value}`,
      sendInvitation: async (message) => {
        // A separate connection must see the complete invitation before delivery starts.
        const { rows } = await database.client.query<{
          id: string;
          email: string;
          purpose: string;
          administration: string;
          role: string;
          invited_by: string;
          expires_at: Date;
          workspace: string;
        }>(
          `SELECT i.id, i.email, i.purpose, i.administration, i.role, i.invited_by,
            i.expires_at, o.slug AS workspace
          FROM organization_invitations i JOIN organizations o ON o.id = i.organization_id
          WHERE i.id = $1`,
          [message.id],
        );
        expect(rows).toEqual([
          {
            id: message.id,
            email: message.to,
            purpose: "team",
            administration: message.administration,
            role: message.role,
            invited_by: "owner",
            expires_at: message.expiresAt,
            workspace: "team",
          },
        ]);
        delivered.push(message);
      },
    });
    const request = {
      ...input,
      requestId: randomUUID(),
      email: "recipient@example.test",
      administration: "administrator" as const,
      role: "member" as const,
    };
    expect(await invitations.inviteMember({ userId: "owner" }, request)).toEqual({
      status: "ok",
      value: { invitationId: request.requestId },
    });
    expect(delivered).toHaveLength(1);
    const first = delivered[0] ?? assert.fail("Expected the first invitation delivery");
    expect(first).toMatchObject({
      id: request.requestId,
      to: request.email,
      organizationName: "Team",
      administration: "administrator",
      role: "member",
    });

    expect(await invitations.inviteMember({ userId: "owner" }, request)).toEqual({
      status: "ok",
      value: { invitationId: request.requestId },
    });
    expect(delivered).toHaveLength(1);
    await ageInvitations(request.email);
    const resent = await invitations.resendMemberInvitation(
      { userId: "owner" },
      {
        ...input,
        invitationId: first.id,
      },
    );
    assert(resent.status === "ok");
    expect(delivered).toHaveLength(2);
    const replacement = delivered[1] ?? assert.fail("Expected the replacement delivery");
    expect(replacement).toMatchObject({
      id: resent.value.invitationId,
      to: first.to,
      organizationName: first.organizationName,
      administration: first.administration,
      role: first.role,
    });
    expect(replacement.id).not.toBe(first.id);
    expect(
      await service().accept(
        { userId: "recipient" },
        {
          token: first.url.split("/").at(-1)!,
        },
      ),
    ).toEqual({ status: "revoked" });
    expect(
      (
        await service().accept(
          { userId: "recipient" },
          {
            token: replacement.url.split("/").at(-1)!,
          },
        )
      ).status,
    ).toBe("ok");
    expect((await team("recipient")).subject).toMatchObject({
      administration: "administrator",
      role: "member",
    });
  });

  it.for([
    { step: "acknowledgement", failure: "fails" },
    { step: "acknowledgement", failure: "stalls" },
    { step: "outcome read", failure: "fails" },
  ])(
    "keeps a committed invitation and answers when the $step $failure",
    async ({ step, failure }, { runtimeUrl, members: { team } }) => {
      let postCommitCalls = 0;
      let started = false;
      const reported = vi.fn();
      const flaky = createOrganizationService({
        invitationKey: () => singleKey(new Uint8Array(32)),
        revokeReviewAccess: async () => {},
        database: (operation) => {
          if (started) {
            postCommitCalls += 1;
          }
          if (!started || (step === "outcome read" && postCommitCalls === 1)) {
            return withDatabase(runtimeUrl, operation);
          }
          return failure === "fails"
            ? Promise.reject(new Error("database down"))
            : new Promise(() => {});
        },
        isOperator: async () => false,
        verifiedEmails: async (actor) => [`${actor.userId}@example.test`],
        // The first post-commit database call acknowledges the start, then the request reads the outcome.
        start: async () => {
          started = true;
          return true;
        },
        wait: { timeoutMs: 50, intervalMs: 1 },
        onOutcomeError: reported,
      });
      const requestId = randomUUID();

      expect(
        await flaky.inviteMember(
          { userId: "owner" },
          {
            ...input,
            requestId,
            email: "late@example.test",
            administration: "none",
            role: "program_manager",
          },
        ),
      ).toEqual({ status: "ok", value: { invitationId: requestId } });

      expect(reported).toHaveBeenCalledTimes(failure === "fails" ? 1 : 0);
      expect((await team()).invitations.map((item) => item.email)).toContain("late@example.test");
    },
  );

  it("recovers failed email delivery and replaces one invitation without revoking others", async ({
    mail,
    members: { service, team, invite, token, ageInvitations },
  }) => {
    const first = await invite("first");
    await invite("second");
    const firstInvite = (await team()).invitations.find((i) => i.email === "first@example.test")!;
    mail.sendingFails = true;
    await ageInvitations("first@example.test");

    expect(
      (
        await service().resendMemberInvitation(
          { userId: "owner" },
          { ...input, invitationId: firstInvite.id },
        )
      ).status,
    ).toBe("ok");
    expect(await service().accept({ userId: "first" }, { token: first })).toEqual({
      status: "revoked",
    });

    const pending = (await team()).invitations;

    expect(pending).toHaveLength(2);

    const failed = pending.find((i) => i.email === "first@example.test")!;

    expect(failed.delivery).toBe("failed");

    mail.sendingFails = false;
    await ageInvitations("first@example.test");

    expect(
      (
        await service().resendMemberInvitation(
          { userId: "owner" },
          { ...input, invitationId: failed.id },
        )
      ).status,
    ).toBe("ok");
    expect(mail.messages.at(-1)).toMatchObject({ administration: "none", role: "program_manager" });
    expect((await service().accept({ userId: "first" }, { token: token() })).status).toBe("ok");
  });

  it("removes the membership while keeping the person's account", async ({
    database,
    members: { service, memberRequest, join },
  }) => {
    await join("admin", "administrator");

    expect(
      (await service().removeMember({ userId: "owner" }, await memberRequest("admin"))).status,
    ).toBe("ok");
    expect(await service().workspaces({ userId: "admin" })).toEqual({
      status: "ok",
      value: [],
    });
    expect(
      (await database.client.query("SELECT id FROM app_users WHERE clerk_user_id='admin'")).rows,
    ).toHaveLength(1);
  });

  it("revokes the invitations a removed member issued and records them with the removal", async ({
    database,
    members: { service, memberRequest, invite, join },
  }) => {
    await join("admin", "administrator");
    const pending = await invite("colleague", "none", "program_manager", "admin");
    const request = await memberRequest("admin");

    expect((await service().removeMember({ userId: "owner" }, request)).status).toBe("ok");
    expect(await service().accept({ userId: "colleague" }, { token: pending })).toEqual({
      status: "revoked",
    });
    const event = (
      await database.client.query<{ details: { revokedInvitationIds: string[]; userId: string } }>(
        "SELECT details FROM audit_events WHERE action='membership.removed'",
      )
    ).rows[0];
    assert.isDefined(event);
    expect(request.expectedInvitationIds).toHaveLength(1);
    expect(event.details.revokedInvitationIds).toEqual(request.expectedInvitationIds);
    expect(event.details.userId).toBe("admin");
  });

  it("does not restore a removed membership through the member's accepted link", async ({
    members: { service, memberRequest, join },
  }) => {
    const accepted = await join("admin", "administrator");

    expect(
      (await service().removeMember({ userId: "owner" }, await memberRequest("admin"))).status,
    ).toBe("ok");
    expect(await service().accept({ userId: "admin" }, { token: accepted })).toEqual({
      status: "forbidden",
    });
    expect(await service().workspaces({ userId: "admin" })).toEqual({
      status: "ok",
      value: [],
    });
  });

  it("rejoins a removed administrator with only the access of the new invitation", async ({
    members: { service, team, memberRequest, join, ageInvitations },
  }) => {
    await join("admin", "administrator");
    expect(
      (await service().removeMember({ userId: "owner" }, await memberRequest("admin"))).status,
    ).toBe("ok");
    await ageInvitations("admin@example.test");

    await join("admin");

    expect((await team("admin")).subject.administration).toBe("none");
  });

  it("rejects removal when the administrator issued invitations after the form opened", async ({
    members: { service, team, memberRequest, invite, join },
  }) => {
    await join("admin", "administrator");
    const opened = await memberRequest("admin");
    const link = await invite("colleague", "none", "program_manager", "admin");

    expect(await service().removeMember({ userId: "owner" }, opened)).toEqual({
      status: "conflict",
    });
    expect((await team("admin")).subject.administration).toBe("administrator");
    expect((await service().accept({ userId: "colleague" }, { token: link })).status).toBe("ok");
  });

  it("accepts only one of two concurrent changes to the same membership version", async ({
    members: { service, team, memberRequest, join },
  }) => {
    await join("admin", "administrator");
    const request = await memberRequest("admin");

    const results = await Promise.all([
      service().changeMember(
        { userId: "owner" },
        { ...request, administration: "none", role: "program_manager" },
      ),
      service().changeMember(
        { userId: "owner" },
        { ...request, administration: "administrator", role: "member" },
      ),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual(["conflict", "ok"]);
    const member = (await team()).members.find((m) => m.userId === "admin");
    expect(member?.version).toBe(request.expectedMembershipVersion + 1);
  });

  it("acknowledges an already-applied access change without repeating its effects", async ({
    database,
    members: { service, team, memberRequest, join },
  }) => {
    await join("manager");
    const request = {
      ...(await memberRequest("manager")),
      administration: "none" as const,
      role: "reviewer" as const,
    };

    const change = () => service().changeMember({ userId: "owner" }, request);

    expect(await change()).toMatchObject({ status: "ok" });
    const before = await team();
    const events = (await database.client.query("SELECT * FROM audit_events ORDER BY id")).rows;

    expect(await change()).toMatchObject({
      status: "ok",
      value: { membershipVersion: request.expectedMembershipVersion + 1, unchanged: true },
    });
    expect(await team()).toEqual(before);
    expect((await database.client.query("SELECT * FROM audit_events ORDER BY id")).rows).toEqual(
      events,
    );
    expect(
      await service().changeMember(
        { userId: "owner" },
        { ...request, expectedMembershipVersion: request.expectedMembershipVersion + 2 },
      ),
    ).toEqual({ status: "conflict" });
  });

  it("revokes invitations an administrator issued when they are demoted", async ({
    members: { service, memberRequest, invite, join },
  }) => {
    await join("admin", "administrator");
    const link = await invite("colleague", "none", "program_manager", "admin");

    expect(
      (
        await service().changeMember(
          { userId: "owner" },
          { ...(await memberRequest("admin")), administration: "none", role: "program_manager" },
        )
      ).status,
    ).toBe("ok");
    expect(await service().accept({ userId: "colleague" }, { token: link })).toEqual({
      status: "revoked",
    });
  });

  it("rejects a form opened before removal and reinvitation of the same person", async ({
    members: { service, team, memberRequest, join, ageInvitations },
  }) => {
    await join("manager");
    const old = await memberRequest("manager");

    expect((await service().removeMember({ userId: "owner" }, old)).status).toBe("ok");

    await ageInvitations("manager@example.test");
    await join("manager");

    expect(
      await service().changeMember(
        { userId: "owner" },
        {
          ...old,
          administration: "administrator",
          role: "program_manager",
        },
      ),
    ).toEqual({ status: "conflict" });
    expect(await service().removeMember({ userId: "owner" }, old)).toEqual({
      status: "conflict",
    });
    expect(
      await service().changeMember(
        { userId: "owner" },
        { ...old, administration: "none", role: "program_manager" },
      ),
    ).toEqual({ status: "conflict" });
    expect((await team("manager")).subject.administration).toBe("none");
  });

  it("keeps contact emails and membership scoped to each organization", async ({
    members: { service, team, memberRequest, join, token },
  }) => {
    await join("manager");

    expect(
      (
        await service().create(
          { userId: "operator" },
          {
            requestId: randomUUID(),
            name: "Other",
            slug: "other",
            email: "alternate@example.test",
          },
        )
      ).status,
    ).toBe("ok");
    expect(
      (await service(["alternate@example.test"]).accept({ userId: "manager" }, { token: token() }))
        .status,
    ).toBe("ok");
    expect((await team()).members.find((m) => m.name === "manager")?.email).toBe(
      "manager@example.test",
    );
    expect(
      (await service().removeMember({ userId: "owner" }, await memberRequest("manager"))).status,
    ).toBe("ok");
    expect(await service().workspaces({ userId: "manager" })).toMatchObject({
      status: "ok",
      value: [{ slug: "other", administration: "owner" }],
    });
  });

  it("serializes invitation acceptance against revocation", async ({
    members: { service, team, invite },
  }) => {
    const link = await invite("manager");
    const invitationId = (
      (await team()).invitations[0] ?? assert.fail("Expected (await team()).invitations[0]")
    ).id;
    const results = await Promise.all([
      service().accept({ userId: "manager" }, { token: link }),
      service().revokeMemberInvitation({ userId: "owner" }, { ...input, invitationId }),
    ]);

    expect(results.filter((r) => r.status === "ok")).toHaveLength(1);
    expect(["revoked", "already_joined"]).toContain(results.find((r) => r.status !== "ok")?.status);
  });

  it("keeps the current link when a resend is still in cooldown", async ({
    mail,
    members: { service, team, invite },
  }) => {
    const link = await invite("waiting");
    const invitationId = (
      (await team()).invitations[0] ?? assert.fail("Expected an outstanding invitation")
    ).id;
    const before = mail.messages.length;

    expect(
      await service().resendMemberInvitation({ userId: "owner" }, { ...input, invitationId }),
    ).toEqual({ status: "invitation_cooldown" });
    expect(mail.messages).toHaveLength(before);
    expect((await team()).invitations.map((pending) => pending.id)).toEqual([invitationId]);
    expect((await service().accept({ userId: "waiting" }, { token: link })).status).toBe("ok");
  });

  it.for([
    {
      action: "resend",
      actor: "manager",
      administration: "none",
      subject: "a program manager resending an invitation",
    },
    {
      action: "revoke",
      actor: "manager",
      administration: "none",
      subject: "a program manager revoking an invitation",
    },
    {
      action: "resend",
      actor: "admin",
      administration: "administrator",
      subject: "an administrator resending an owner-issued administrator invitation",
    },
    {
      action: "revoke",
      actor: "admin",
      administration: "administrator",
      subject: "an administrator revoking an owner-issued administrator invitation",
    },
  ] as const)(
    "rejects $subject",
    async (
      { action, actor, administration },
      { mail, members: { service, team, invite, join, ageInvitations } },
    ) => {
      await join("admin", "administrator", "member");
      await join("manager");
      await invite("waiting", administration);
      await ageInvitations("waiting@example.test");
      const before = await team();
      const invitationId = (
        before.invitations[0] ?? assert.fail("Expected an outstanding invitation")
      ).id;
      const sent = mail.messages.length;
      const request = { ...input, invitationId };

      const result =
        action === "resend"
          ? await service().resendMemberInvitation({ userId: actor }, request)
          : await service().revokeMemberInvitation({ userId: actor }, request);

      expect(result).toEqual({ status: "forbidden" });
      expect(mail.messages).toHaveLength(sent);
      expect(await team()).toEqual(before);
    },
  );

  it.for(["accepted", "revoked"] as const)(
    "rejects resending an invitation that is already %s",
    async (state, { mail, members: { service, team, invite, ageInvitations } }) => {
      const link = await invite("waiting");
      const invitationId = (
        (await team()).invitations[0] ?? assert.fail("Expected an outstanding invitation")
      ).id;
      const settled =
        state === "accepted"
          ? await service().accept({ userId: "waiting" }, { token: link })
          : await service().revokeMemberInvitation({ userId: "owner" }, { ...input, invitationId });
      expect(settled.status).toBe("ok");
      await ageInvitations("waiting@example.test");
      const before = await team();
      const sent = mail.messages.length;

      expect(
        await service().resendMemberInvitation({ userId: "owner" }, { ...input, invitationId }),
      ).toEqual({ status: state === "accepted" ? "already_joined" : "revoked" });
      expect(mail.messages).toHaveLength(sent);
      expect(await team()).toEqual(before);
    },
  );

  it("rejects accepting a team invitation after its issuer is disabled", async ({
    database,
    members: { service, team, join, invite },
  }) => {
    await join("admin", "administrator", "member");
    const link = await invite("recipient", "none", "program_manager", "admin");
    await database.client.query("UPDATE app_users SET active=false WHERE id='admin'");
    const before = await team();

    expect(await service().accept({ userId: "recipient" }, { token: link })).toEqual({
      status: "forbidden",
    });
    expect(await team()).toEqual(before);
  });

  it("applies the cooldown to a new invitation after the previous one was revoked", async ({
    mail,
    members: { service, team, invite, ageInvitations },
  }) => {
    await invite("waiting");
    const invitationId = (
      (await team()).invitations[0] ?? assert.fail("Expected an outstanding invitation")
    ).id;
    await service().revokeMemberInvitation({ userId: "owner" }, { ...input, invitationId });
    const before = mail.messages.length;
    const reinvitation = {
      ...input,
      requestId: randomUUID(),
      email: "WAITING@example.test",
      administration: "none" as const,
      role: "program_manager" as const,
    };

    expect(await service().inviteMember({ userId: "owner" }, reinvitation)).toEqual({
      status: "invitation_cooldown",
    });
    expect(mail.messages).toHaveLength(before);

    await ageInvitations("waiting@example.test");

    expect((await service().inviteMember({ userId: "owner" }, reinvitation)).status).toBe("ok");
    expect(mail.messages).toHaveLength(before + 1);
  });

  it("serializes the last hourly slot across callers and counts failed sends", async ({
    database,
    mail,
    members: { service },
  }) => {
    // The accepted owner invitation and these 18 failed, revoked invitations use 19 slots.
    await database.client.query(`
      INSERT INTO organization_invitations
        (id, organization_id, email, token_hash, invited_by, expires_at, revoked_at, delivery)
      SELECT 'hour-' || n, organization_id, 'hour-' || n || '@example.test',
        'hour-hash-' || n, invited_by, expires_at, clock_timestamp(), 'failed'
      FROM organization_invitations CROSS JOIN generate_series(1, 18) n
    `);
    const results = await Promise.all(
      ["one", "two"].map((name) =>
        service().inviteMember(
          { userId: "owner" },
          {
            ...input,
            requestId: randomUUID(),
            email: `${name}@example.test`,
            administration: "none",
            role: "program_manager",
          },
        ),
      ),
    );

    expect(results.map((result) => result.status).sort()).toEqual([
      "invitation_hourly_limit",
      "ok",
    ]);
    expect(mail.messages).toHaveLength(2);
    expect(
      (
        await database.client.query<{ count: number }>(
          "SELECT count(*)::integer AS count FROM organization_invitations",
        )
      ).rows[0]?.count,
    ).toBe(20);
  });

  it("enforces the rolling daily quota and releases it after the window", async ({
    database,
    mail,
    members: { service },
  }) => {
    await database.client.query(`
      INSERT INTO organization_invitations
        (id, organization_id, email, token_hash, invited_by, expires_at, revoked_at, created_at)
      SELECT 'day-' || n, organization_id, 'day-' || n || '@example.test',
        'day-hash-' || n, invited_by, expires_at, clock_timestamp(), clock_timestamp()-interval '2 hours'
      FROM organization_invitations CROSS JOIN generate_series(1, 99) n
    `);
    const request = {
      ...input,
      requestId: randomUUID(),
      email: "next@example.test",
      administration: "none" as const,
      role: "program_manager" as const,
    };

    expect(await service().inviteMember({ userId: "owner" }, request)).toEqual({
      status: "invitation_daily_limit",
    });
    expect(mail.messages).toHaveLength(1);
    // Another organization has its own allowance, even for the same recipient.
    expect(
      (
        await service().create(
          { userId: "operator" },
          {
            requestId: randomUUID(),
            name: "Other",
            slug: "other",
            email: "owner@example.test",
          },
        )
      ).status,
    ).toBe("ok");

    await database.client.query(
      "UPDATE organization_invitations SET created_at=clock_timestamp()-interval '25 hours'",
    );

    expect((await service().inviteMember({ userId: "owner" }, request)).status).toBe("ok");
  });

  it("rejects team changes by a deactivated administrator", async ({
    database,
    members: { service, team, memberRequest, join },
  }) => {
    await join("admin", "administrator");
    await join("manager");
    const member = await memberRequest("manager");
    await database.client.query("UPDATE app_users SET active=false WHERE clerk_user_id='admin'");

    expect(await service().removeMember({ userId: "admin" }, member)).toEqual({
      status: "not_found",
    });
    expect((await team()).members.map((m) => m.name)).toContain("manager");
  });

  it("rejects team changes by another workspace's owner", async ({
    members: { service, team, memberRequest, join, token },
  }) => {
    await join("manager");
    const member = await memberRequest("manager");
    expect(
      (
        await service().create(
          { userId: "operator" },
          {
            requestId: randomUUID(),
            name: "Other",
            slug: "other",
            email: "other@example.test",
          },
        )
      ).status,
    ).toBe("ok");

    expect((await service().accept({ userId: "other" }, { token: token() })).status).toBe("ok");

    for (const workspaceSlug of [member.workspaceSlug, "missing"]) {
      expect(
        await service().removeMember({ userId: "other" }, { ...member, workspaceSlug }),
      ).toEqual({
        status: "not_found",
      });
    }
    expect(
      await service().removeMember({ userId: "other" }, { ...member, workspaceSlug: "other" }),
    ).toEqual({
      status: "not_found",
    });
    expect((await team()).members.map((m) => m.name)).toContain("manager");
  });
});

it("leaves membership and audit unchanged when access is saved unchanged", async ({
  database,
  members: { service, team, memberRequest, join },
}) => {
  await join("manager");
  const request = await memberRequest("manager");
  const before = await team();
  const events = (await database.client.query("SELECT * FROM audit_events ORDER BY id")).rows;
  expect(
    await service().changeMember(
      { userId: "owner" },
      { ...request, role: "program_manager", administration: "none" },
    ),
  ).toMatchObject({
    status: "ok",
    value: { membershipVersion: request.expectedMembershipVersion },
  });
  expect(await team()).toEqual(before);
  expect((await database.client.query("SELECT * FROM audit_events ORDER BY id")).rows).toEqual(
    events,
  );
});

it("keeps a committee reader's role but does not grant it to another member", async ({
  database,
  members: { service, team, memberRequest, join },
}) => {
  await join("member", "none", "reviewer");
  await join("manager");
  await database.client.query(
    "UPDATE memberships SET role = 'committee_reader' WHERE user_id = $1",
    ["member"],
  );
  const keepReading = { administration: "administrator", role: "committee_reader" } as const;

  expect(
    await service().changeMember(
      { userId: "owner" },
      { ...(await memberRequest("member")), ...keepReading },
    ),
  ).toMatchObject({ status: "ok" });
  expect((await team("member")).subject).toMatchObject(keepReading);
  const { rows } = await database.client.query<{ details: unknown }>(
    "SELECT details FROM audit_events WHERE action='membership.access_changed'",
  );
  expect(rows.map((row) => row.details)).toMatchObject([
    {
      before: { administration: "none", role: "committee_reader" },
      after: keepReading,
    },
  ]);

  const before = await team();
  expect(
    await service().changeMember(
      { userId: "owner" },
      { ...(await memberRequest("manager")), administration: "none", role: "committee_reader" },
    ),
  ).toEqual({ status: "invalid_input" });
  expect(await team()).toEqual(before);
});

it("reports a conflict when keeping a committee reader's role after someone changed it", async ({
  database,
  members: { service, team, memberRequest, join },
}) => {
  await join("member", "none", "reviewer");
  await database.client.query(
    "UPDATE memberships SET role = 'committee_reader' WHERE user_id = $1",
    ["member"],
  );
  const stale = await memberRequest("member");
  expect(
    await service().changeMember(
      { userId: "owner" },
      { ...stale, administration: "none", role: "reviewer" },
    ),
  ).toMatchObject({ status: "ok" });
  const before = await team();
  const events = (await database.client.query("SELECT * FROM audit_events ORDER BY id")).rows;

  expect(
    await service().changeMember(
      { userId: "owner" },
      { ...stale, administration: "administrator", role: "committee_reader" },
    ),
  ).toEqual({ status: "conflict" });
  expect(
    await service().changeMember(
      { userId: "owner" },
      {
        ...(await memberRequest("member")),
        expectedMembershipId: randomUUID(),
        administration: "none",
        role: "committee_reader",
      },
    ),
  ).toEqual({ status: "conflict" });
  expect(await team()).toEqual(before);
  expect((await database.client.query("SELECT * FROM audit_events ORDER BY id")).rows).toEqual(
    events,
  );
});

it("lets an administrator invite a reviewer without granting grant or directory access", async ({
  members: { service, invite, join },
}) => {
  await join("admin", "administrator", "member");
  const invitation = await invite("recipient", "none", "reviewer", "admin");
  expect(await service().accept({ userId: "wrong" }, { token: invitation })).toEqual({
    status: "wrong_account",
  });
  expect(await service().accept({ userId: "recipient" }, { token: invitation })).toMatchObject({
    status: "ok",
  });
  expect(await service().team({ userId: "recipient" }, input)).toEqual({ status: "forbidden" });
  const workspace = await service().workspaces({ userId: "recipient" });
  expect(workspace).toMatchObject({
    status: "ok",
    value: [
      {
        role: "reviewer",
        administration: "none",
        canWorkOnGrants: false,
        canViewTeam: false,
        canAssessGrants: true,
      },
    ],
  });
});

it.for([
  ["administrator", "member", false],
  ["none", "reviewer", true],
  ["none", "program_manager", true],
] as const)(
  "lists whether a %s/%s may assess grants",
  async ([administration, role, canAssessGrants], { members: { service, join } }) => {
    await join("recipient", administration, role);
    expect(await service().workspaces({ userId: "recipient" })).toMatchObject({
      status: "ok",
      value: [{ role, canAssessGrants }],
    });
  },
);

it.for([
  ["administrator", "member", false, true],
  ["none", "reviewer", false, false],
  ["none", "program_manager", true, true],
] as const)(
  "returns canonical home permissions after accepting %s/%s membership and on retry",
  async (
    [administration, role, canWorkOnGrants, canViewTeam],
    { members: { service, invite } },
  ) => {
    const invitation = await invite("recipient", administration, role);
    for (const attempt of ["accept", "retry"]) {
      expect(
        await service().accept({ userId: "recipient" }, { token: invitation }),
        attempt,
      ).toMatchObject({ status: "ok", value: { slug: "team", canWorkOnGrants, canViewTeam } });
    }
  },
);
