import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { assert, describe, expect, test, vi } from "vite-plus/test";

import { sha256Hex } from "@merit/crypto";
import { withDatabase } from "@merit/db";
import { createInlineOrganizationService } from "@merit/organizations/server/testing";

import { accessRequests } from "../src/server/persistence/access-request-schema";
import { invitations } from "../src/server/persistence/schema";
import { invitationTest } from "./invitation-test";

test("declares canonical emails for invitations and access requests", () => {
  for (const table of [accessRequests, invitations]) {
    const { name, checks } = getTableConfig(table);
    const normalized = checks.find((check) => check.name === `${name}_email_check`);
    assert(normalized);
    const email = `"${name}"."email"`;
    expect(new PgDialect().sqlToQuery(normalized.value).sql).toBe(
      `${email} = lower(btrim(${email}))`,
    );
  }
});

const it = invitationTest.extend(
  "provisioning",
  { auto: true },
  async ({ database, runtimeUrl, mail }) => {
    await database.client.query(
      "INSERT INTO app_users(id, clerk_user_id, name) SELECT value, value, value FROM unnest($1::text[]) value",
      [["another-recipient", "colleague", "operator", "recipient", "visitor", "wrong"]],
    );

    const service = (emails = ["recipient@example.test"], name?: string | null) =>
      createInlineOrganizationService({
        revokeReviewAccess: async () => {},
        database: (operation) => withDatabase(runtimeUrl, operation),
        isOperator: async (actor) => actor.userId === "operator",
        verifiedEmails: async () => emails,
        displayName: name === undefined ? undefined : async () => name,
        sendInvitation: mail.sendInvitation,
        invitationUrl: (token) =>
          new URL(`/invitations/${token}`, "https://merit.example.test").href,
      });

    const create = async (slug = "new-foundation") => {
      const input = {
        requestId: randomUUID(),
        name: "New Foundation",
        slug,
        email: "recipient@example.test",
      };
      const result = await service().create({ userId: "operator" }, input);

      assert(result.status === "ok", "Could not create the test organization");

      return {
        input,
        organizationId: input.requestId,
        token: mail.messages.at(-1)?.url.split("/").at(-1) ?? "",
      };
    };

    return { service, create };
  },
);

describe("organization provisioning", () => {
  it("delivers a working invitation at the host's configured address", async ({
    runtimeUrl,
    mail,
  }) => {
    const operations = createInlineOrganizationService({
      revokeReviewAccess: async () => {},
      database: (operation) => withDatabase(runtimeUrl, operation),
      isOperator: async () => true,
      verifiedEmails: async () => ["recipient@example.test"],
      sendInvitation: mail.sendInvitation,
      invitationUrl: (token) => `https://merit.example.test/join?code=${token}`,
    });

    const result = await operations.create(
      { userId: "operator" },
      {
        requestId: randomUUID(),
        name: "Alder",
        slug: "alder",
        email: "recipient@example.test",
      },
    );

    expect(result.status).toBe("ok");
    expect(mail.messages).toHaveLength(1);
    assert.isDefined(mail.messages[0]);
    expect(mail.messages[0].to).toBe("recipient@example.test");
    expect(mail.messages[0].url).toMatch(
      /^https:\/\/merit\.example\.test\/join\?code=[a-f0-9]{64}$/,
    );
    const token = new URL(mail.messages[0].url).searchParams.get("code");

    assert(token !== null);
    expect((await operations.accept({ userId: "recipient" }, { token })).status).toBe("ok");
  });

  it.for([false, true])(
    "preserves creation when recording delivery fails (sendingFails=%s)",
    async (fails, { database, mail, provisioning: { service, create } }) => {
      mail.sendingFails = fails;
      await database.client.query(
        "ALTER TABLE organization_invitations ADD CONSTRAINT reject_delivery_test CHECK (delivery = 'pending')",
      );
      try {
        const { input, organizationId } = await create();
        expect(await service().read({ userId: "operator" }, { organizationId })).toMatchObject({
          status: "ok",
          value: { invitation: { delivery: "pending" } },
        });
        expect(await service().create({ userId: "operator" }, input)).toEqual({
          status: "ok",
          value: { organizationId },
        });
        expect(mail.messages).toHaveLength(fails ? 0 : 1);
      } finally {
        await database.client.query(
          "ALTER TABLE organization_invitations DROP CONSTRAINT reject_delivery_test",
        );
      }
    },
  );

  it("retries creation without changing the organization or sending another invitation", async ({
    database,
    mail,
    provisioning: { service, create },
  }) => {
    const { input, organizationId } = await create();
    const before = await service().read({ userId: "operator" }, { organizationId });

    const result = await service().create({ userId: "operator" }, input);

    expect(result).toEqual({
      status: "ok",
      value: { organizationId },
    });
    expect(await service().read({ userId: "operator" }, { organizationId })).toEqual(before);
    expect(mail.messages).toHaveLength(1);
    expect(
      (
        await database.client.query<{ organization_id: string }>(
          "SELECT organization_id FROM organization_invitations",
        )
      ).rows,
    ).toEqual([{ organization_id: organizationId }]);
  });

  it.for([
    { field: "name", change: { name: "Renamed Foundation" } },
    { field: "email", change: { email: "someone-else@example.test" } },
  ] as const)(
    "rejects a creation retry that changes the $field",
    async ({ change }, { mail, provisioning: { service, create } }) => {
      const { input, organizationId } = await create();
      const before = await service().read({ userId: "operator" }, { organizationId });

      expect(await service().create({ userId: "operator" }, { ...input, ...change })).toEqual({
        status: "invalid_input",
      });
      expect(mail.messages).toHaveLength(1);
      expect(await service().read({ userId: "operator" }, { organizationId })).toEqual(before);
    },
  );

  it("rejects creation by a non-operator without creating records or sending an invitation", async ({
    database,
    mail,
    provisioning: { service },
  }) => {
    const result = await service().create(
      { userId: "recipient" },
      {
        requestId: randomUUID(),
        name: "New Foundation",
        slug: "new-foundation",
        email: "recipient@example.test",
      },
    );

    expect(result).toEqual({ status: "forbidden" });
    expect(await service().list({ userId: "operator" })).toEqual({ status: "ok", value: [] });
    expect(
      (await database.client.query<{ id: string }>("SELECT id FROM organization_invitations")).rows,
    ).toEqual([]);
    expect(mail.messages).toEqual([]);
  });

  it("hides the organization directory from non-operators", async ({
    provisioning: { service, create },
  }) => {
    await create();

    expect(await service().list({ userId: "recipient" })).toEqual({ status: "forbidden" });
  });

  it("keeps demo workspaces out of operator provisioning", async ({
    database,
    provisioning: { service, create },
  }) => {
    const demoId = randomUUID();
    await database.client.query(
      `INSERT INTO organizations (id, name, slug, kind, demo_expires_at, demo_seed_version)
       VALUES ($1, 'Alder Foundation', $2, 'demo', now() + interval '7 days', 1)`,
      [demoId, `demo-${demoId}`],
    );
    const { organizationId } = await create();

    const listed = await service().list({ userId: "operator" });
    expect(listed.status).toBe("ok");
    assert(listed.status === "ok");
    expect(listed.value).toMatchObject([
      {
        id: organizationId,
        hasOwner: false,
        invitation: { email: "recipient@example.test" },
      },
    ]);

    const operator = { userId: "operator" };
    expect(await service().read(operator, { organizationId: demoId })).toEqual({
      status: "not_found",
    });
    expect(
      await service().rename(operator, { organizationId: demoId, name: "Renamed demo" }),
    ).toEqual({ status: "not_found" });
    expect(await service().revoke(operator, { organizationId: demoId })).toEqual({
      status: "not_found",
    });
    expect(
      await service().invite(operator, { organizationId: demoId, email: "owner@example.test" }),
    ).toEqual({ status: "not_found" });
    expect(
      (
        await database.client.query<{ name: string }>(
          "SELECT name FROM organizations WHERE id = $1",
          [demoId],
        )
      ).rows,
    ).toEqual([{ name: "Alder Foundation" }]);
    expect(await service().rename(operator, { organizationId, name: "Renamed" })).toMatchObject({
      status: "ok",
    });
    expect(await service().revoke(operator, { organizationId })).toMatchObject({ status: "ok" });
    const afterRevoke = await service().list(operator);
    expect(afterRevoke.status).toBe("ok");
    assert(afterRevoke.status === "ok");
    expect(afterRevoke.value).toEqual([
      expect.objectContaining({ id: organizationId, hasOwner: false, invitation: null }),
    ]);
  });

  it("treats a demo id as an unavailable address when provisioning", async ({
    database,
    provisioning: { service },
  }) => {
    const demoId = randomUUID();
    await database.client.query(
      `INSERT INTO organizations (id, name, slug, kind, demo_expires_at, demo_seed_version)
       VALUES ($1, 'Alder Foundation', $2, 'demo', now() + interval '7 days', 1)`,
      [demoId, `demo-${demoId}`],
    );

    const result = await service().create(
      { userId: "operator" },
      {
        requestId: demoId,
        name: "Other Foundation",
        slug: "other-foundation",
        email: "recipient@example.test",
      },
    );

    expect(result).toEqual({ status: "address_taken" });
    expect(
      (
        await database.client.query<{ name: string; kind: string }>(
          "SELECT name, kind FROM organizations WHERE id = $1",
          [demoId],
        )
      ).rows,
    ).toEqual([{ name: "Alder Foundation", kind: "demo" }]);
  });

  it("rejects a demo inserted through provisioning and still allows demo bootstrap", async ({
    database,
  }) => {
    const provisionId = randomUUID();
    await database.client.query("BEGIN");
    try {
      await database.client.query("SELECT set_config('merit.scope', $1, true)", [
        JSON.stringify({ kind: "provision", organizationId: provisionId }),
      ]);
      await expect(
        database.client.query(
          `INSERT INTO organizations (id, name, slug, kind, demo_expires_at, demo_seed_version)
           VALUES ($1, 'Sneaked demo', $2, 'demo', now() + interval '7 days', 1)`,
          [provisionId, `demo-${provisionId}`],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    } finally {
      await database.client.query("ROLLBACK");
    }

    const demoId = randomUUID();
    await database.client.query("BEGIN");
    try {
      await database.client.query("SELECT set_config('merit.scope', $1, true)", [
        JSON.stringify({ kind: "demo", userId: "visitor", newId: demoId }),
      ]);
      await database.client.query(
        `INSERT INTO organizations (id, name, slug, kind, demo_expires_at, demo_seed_version)
         VALUES ($1, 'Alder Foundation', $2, 'demo', now() + interval '7 days', 1)`,
        [demoId, `demo-${demoId}`],
      );
    } finally {
      await database.client.query("ROLLBACK");
    }

    const standardId = randomUUID();
    await database.client.query("BEGIN");
    try {
      await database.client.query("SELECT set_config('merit.scope', $1, true)", [
        JSON.stringify({ kind: "demo", userId: "visitor", newId: standardId }),
      ]);
      await expect(
        database.client.query(
          `INSERT INTO organizations (id, name, slug, kind)
           VALUES ($1, 'Sneaked standard', $2, 'standard')`,
          [standardId, `standard-${standardId}`],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    } finally {
      await database.client.query("ROLLBACK");
    }
  });

  it("rejects a taken workspace address without changing its organization or invitation", async ({
    database,
    mail,
    provisioning: { service, create },
  }) => {
    const { input, organizationId } = await create();
    const before = await service().read({ userId: "operator" }, { organizationId });

    const result = await service().create(
      { userId: "operator" },
      { ...input, requestId: randomUUID() },
    );

    expect(result).toEqual({ status: "address_taken" });
    expect(await service().read({ userId: "operator" }, { organizationId })).toEqual(before);
    expect(
      (
        await database.client.query<{ organization_id: string }>(
          "SELECT organization_id FROM organization_invitations",
        )
      ).rows,
    ).toEqual([{ organization_id: organizationId }]);
    expect(mail.messages).toHaveLength(1);
  });

  it("creates an invitation without granting membership before acceptance", async ({
    database,
    provisioning: { service, create },
  }) => {
    const { organizationId } = await create();

    expect(await service().read({ userId: "operator" }, { organizationId })).toMatchObject({
      status: "ok",
      value: { hasOwner: false, invitation: { acceptedAt: null } },
    });
    expect(
      (await database.client.query<{ user_id: string }>("SELECT user_id FROM memberships")).rows,
    ).toEqual([]);
  });

  it("keeps the stored invitation hash out of the delivered link", async ({
    database,
    mail,
    provisioning: { create },
  }) => {
    await create();
    const stored = (
      await database.client.query<{ token_hash: string }>(
        "SELECT token_hash FROM organization_invitations",
      )
    ).rows[0]?.token_hash;

    assert.isDefined(stored);
    assert.isDefined(mail.messages[0]);
    expect(mail.messages[0].url).not.toContain(stored);
  });

  it("retains the organization and invitation when email delivery fails", async ({
    mail,
    provisioning: { service, create },
  }) => {
    mail.sendingFails = true;

    const { organizationId } = await create();

    expect(await service().read({ userId: "operator" }, { organizationId })).toMatchObject({
      status: "ok",
      value: { name: "New Foundation", invitation: { delivery: "failed", revokedAt: null } },
    });
    expect(mail.messages).toEqual([]);
  });

  it("preserves the failed invitation when a delivery retry is still in cooldown", async ({
    mail,
    provisioning: { service, create },
  }) => {
    mail.sendingFails = true;
    const { organizationId } = await create();
    const before = await service().read({ userId: "operator" }, { organizationId });
    mail.sendingFails = false;

    const result = await service().invite(
      { userId: "operator" },
      { organizationId, email: "recipient@example.test" },
    );

    expect(result).toEqual({ status: "invitation_cooldown" });
    expect(await service().read({ userId: "operator" }, { organizationId })).toEqual(before);
    expect(mail.messages).toEqual([]);
  });

  it("delivers a working replacement after a failed invitation's cooldown expires", async ({
    database,
    mail,
    provisioning: { service, create },
  }) => {
    mail.sendingFails = true;
    const { organizationId } = await create();
    await database.client.query(
      "UPDATE organization_invitations SET created_at=clock_timestamp()-interval '2 minutes' WHERE organization_id=$1",
      [organizationId],
    );
    mail.sendingFails = false;

    const result = await service().invite(
      { userId: "operator" },
      { organizationId, email: "recipient@example.test" },
    );

    expect(result.status).toBe("ok");
    expect(mail.messages).toHaveLength(1);
    assert.isDefined(mail.messages[0]);
    expect(mail.messages[0].to).toBe("recipient@example.test");
    expect(await service().read({ userId: "operator" }, { organizationId })).toMatchObject({
      status: "ok",
      value: { invitation: { delivery: "sent", revokedAt: null } },
    });
    const token = mail.messages[0].url.split("/").at(-1)!;
    expect((await service().accept({ userId: "recipient" }, { token })).status).toBe("ok");
  });

  it("invalidates the previous link when replacing the invitation recipient", async ({
    mail,
    provisioning: { service, create },
  }) => {
    const { organizationId, token } = await create();

    const result = await service().invite(
      { userId: "operator" },
      { organizationId, email: "replacement@example.test" },
    );

    expect(result.status).toBe("ok");
    expect(await service().accept({ userId: "recipient" }, { token })).toEqual({
      status: "revoked",
    });
    expect(mail.messages).toHaveLength(2);
    expect(mail.messages.at(-1)?.to).toBe("replacement@example.test");
    expect(await service().read({ userId: "operator" }, { organizationId })).toMatchObject({
      status: "ok",
      value: { invitation: { email: "replacement@example.test", revokedAt: null } },
    });
  });

  it("revokes an invitation so its link can no longer grant membership", async ({
    database,
    provisioning: { service, create },
  }) => {
    const { organizationId, token } = await create();

    const result = await service().revoke({ userId: "operator" }, { organizationId });

    expect(result.status).toBe("ok");
    const detail = await service().read({ userId: "operator" }, { organizationId });
    assert(detail.status === "ok");
    expect(detail.value.invitation?.revokedAt).toBeInstanceOf(Date);
    expect(await service().accept({ userId: "recipient" }, { token })).toEqual({
      status: "revoked",
    });
    expect(
      (await database.client.query<{ user_id: string }>("SELECT user_id FROM memberships")).rows,
    ).toEqual([]);
  });

  it("records who created the organization with its address and owner invitation", async ({
    database,
    provisioning: { create },
  }) => {
    const { input, organizationId } = await create();
    const [invitation] = (
      await database.client.query<{ id: string }>("SELECT id FROM organization_invitations")
    ).rows;
    assert.isDefined(invitation);

    expect(
      (
        await database.client.query(
          "SELECT actor_user_id, target_type, target_id, details FROM audit_events WHERE organization_id=$1 AND action='organization.created'",
          [organizationId],
        )
      ).rows,
    ).toEqual([
      {
        actor_user_id: "operator",
        target_type: "organization",
        target_id: organizationId,
        details: { name: input.name, slug: input.slug, invitationId: invitation.id },
      },
    ]);
  });

  it("records a name change without changing the workspace address", async ({
    database,
    provisioning: { service, create },
  }) => {
    const { organizationId } = await create();

    const result = await service().rename(
      { userId: "operator" },
      { organizationId, name: "Renamed" },
    );

    expect(result.status).toBe("ok");
    expect(await service().read({ userId: "operator" }, { organizationId })).toMatchObject({
      status: "ok",
      value: { name: "Renamed", slug: "new-foundation" },
    });
    expect(
      (
        await database.client.query<{ action: string }>(
          "SELECT action FROM audit_events WHERE organization_id=$1",
          [organizationId],
        )
      ).rows.map((row) => row.action),
    ).toContain("organization.renamed");
    await service().rename({ userId: "operator" }, { organizationId, name: "Renamed" });
    expect(
      (
        await database.client.query(
          "SELECT id FROM audit_events WHERE action='organization.renamed'",
        )
      ).rows,
    ).toHaveLength(1);
  });

  it("rejects acceptance by an account without the invited email", async ({
    database,
    provisioning: { service, create },
  }) => {
    const { organizationId, token } = await create();
    const before = await service().read({ userId: "operator" }, { organizationId });

    const result = await service(["wrong@example.test"]).accept({ userId: "wrong" }, { token });

    expect(result).toEqual({ status: "wrong_account" });
    expect(
      (await database.client.query<{ user_id: string }>("SELECT user_id FROM memberships")).rows,
    ).toEqual([]);
    expect(await service().read({ userId: "operator" }, { organizationId })).toEqual(before);
  });

  it.for([
    { name: undefined, storedName: "recipient" },
    { name: null, storedName: "recipient" },
    { name: "", storedName: "recipient" },
    { name: "Dana Reed", storedName: "Dana Reed" },
  ])(
    "grants ownership to the existing recipient identity with display name $name",
    async ({ name, storedName }, { database, provisioning: { service, create } }) => {
      const { organizationId, token } = await create();

      const result = await service(undefined, name).accept({ userId: "recipient" }, { token });

      expect(result).toMatchObject({
        status: "ok",
        value: { id: organizationId, canWorkOnGrants: true },
      });
      expect(
        (
          await database.client.query<{ id: string; clerk_user_id: string; name: string }>(
            "SELECT id, clerk_user_id, name FROM app_users WHERE id='recipient'",
          )
        ).rows,
      ).toEqual([{ id: "recipient", clerk_user_id: "recipient", name: storedName }]);
      expect(await service().workspaces({ userId: "recipient" })).toMatchObject({
        status: "ok",
        value: [{ id: organizationId, administration: "owner", role: "program_manager" }],
      });
      expect(await service().workspaces({ userId: "operator" })).toEqual({
        status: "ok",
        value: [],
      });
    },
  );

  it("retries acceptance without duplicating membership or its audit event", async ({
    database,
    provisioning: { service, create },
  }) => {
    const { token } = await create();
    const accepted = await service(undefined, "Dana Reed").accept(
      { userId: "recipient" },
      { token },
    );
    assert(accepted.status === "ok");
    const before = (
      await database.client.query("SELECT accepted_at, accepted_by FROM organization_invitations")
    ).rows;

    const retried = await service(undefined, "Changed later").accept(
      { userId: "recipient" },
      { token },
    );

    expect(retried).toEqual(accepted);
    expect(
      (await database.client.query("SELECT name FROM app_users WHERE id='recipient'")).rows,
    ).toEqual([{ name: "Dana Reed" }]);
    expect(
      (await database.client.query("SELECT accepted_at, accepted_by FROM organization_invitations"))
        .rows,
    ).toEqual(before);
    expect(
      (await database.client.query<{ user_id: string }>("SELECT user_id FROM memberships")).rows,
    ).toEqual([{ user_id: "recipient" }]);
    expect(
      (
        await database.client.query<{ action: string }>(
          "SELECT action FROM audit_events WHERE action='team_invitation.accepted'",
        )
      ).rows,
    ).toEqual([{ action: "team_invitation.accepted" }]);
  });

  it("adds a second workspace without replacing the recipient's existing membership", async ({
    database,
    provisioning: { service, create },
  }) => {
    const first = await create("first");
    assert(
      (await service().accept({ userId: "recipient" }, { token: first.token })).status === "ok",
    );
    const second = await create("second");

    const result = await service().accept({ userId: "recipient" }, { token: second.token });

    expect(result.status).toBe("ok");
    const workspaces = await service().workspaces({ userId: "recipient" });
    assert(workspaces.status === "ok");
    expect(workspaces.value.map((workspace) => workspace.id).sort()).toEqual(
      [first.organizationId, second.organizationId].sort(),
    );
    expect(
      (
        await database.client.query<{ organization_id: string }>(
          "SELECT organization_id FROM audit_events WHERE action='team_invitation.accepted' ORDER BY organization_id",
        )
      ).rows,
    ).toEqual(
      [first.organizationId, second.organizationId]
        .sort()
        .map((organization_id) => ({ organization_id })),
    );
  });

  it.for(["replace", "revoke"] as const)(
    "cannot %s an invitation after ownership is accepted",
    async (action, { mail, provisioning: { service, create } }) => {
      const { organizationId, token } = await create();
      assert((await service().accept({ userId: "recipient" }, { token })).status === "ok");
      const before = await service().read({ userId: "operator" }, { organizationId });

      const result =
        action === "replace"
          ? await service().invite(
              { userId: "operator" },
              { organizationId, email: "next@example.test" },
            )
          : await service().revoke({ userId: "operator" }, { organizationId });

      expect(result).toEqual({
        status: "already_joined",
      });
      expect(await service().read({ userId: "operator" }, { organizationId })).toEqual(before);
      expect(mail.messages).toHaveLength(1);
    },
  );

  it("rejects an expired invitation without granting membership", async ({
    database,
    provisioning: { service, create },
  }) => {
    const { organizationId, token } = await create();
    await database.client.query(
      "UPDATE organization_invitations SET expires_at=now()-interval '1 second', created_at=now()-interval '8 days'",
    );
    const before = await service().read({ userId: "operator" }, { organizationId });

    const result = await service().accept({ userId: "recipient" }, { token });

    expect(result).toEqual({
      status: "expired",
    });
    expect(
      (await database.client.query<{ user_id: string }>("SELECT user_id FROM memberships")).rows,
    ).toEqual([]);
    expect(await service().read({ userId: "operator" }, { organizationId })).toEqual(before);
  });

  it("returns expired if the token is live at validation but expired at the membership write", async ({
    database,
    provisioning: { service, create },
  }) => {
    const { token } = await create();
    const expiry = new Date(Date.now() - 1000);
    await database.client.query(
      "UPDATE organization_invitations SET expires_at = $1, created_at = $1::timestamptz - interval '7 days'",
      [expiry],
    );
    // Pin application validation just before expiry. PostgreSQL uses its own statement clock.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(expiry.getTime() - 1);
      expect(await service().accept({ userId: "recipient" }, { token })).toEqual({
        status: "expired",
      });
    } finally {
      vi.useRealTimers();
    }
    expect((await database.client.query("SELECT user_id FROM memberships")).rows).toEqual([]);
    expect(
      (await database.client.query("SELECT accepted_at FROM organization_invitations")).rows,
    ).toEqual([{ accepted_at: null }]);
  });

  it("allows only the membership access and email on the live invitation", async ({
    runtimeUrl,
    provisioning: { create, service },
  }) => {
    const { organizationId, token } = await create();
    const scope = JSON.stringify({ kind: "invitation", tokenHash: await sha256Hex(token) });
    for (const [role, administration, email] of [
      ["reviewer", "owner", "recipient@example.test"],
      ["program_manager", "administrator", "recipient@example.test"],
      ["program_manager", "owner", "different@example.test"],
    ]) {
      await expect(
        withDatabase(runtimeUrl, (db) =>
          db.transaction(async (tx) => {
            await tx.execute(sql`select set_config('merit.scope', ${scope}, true)`);
            await tx.execute(sql`
              insert into memberships (organization_id, user_id, role, administration, email)
              values (${organizationId}, 'recipient', ${role}, ${administration}, ${email})
            `);
          }),
        ),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    }
    expect(await service().accept({ userId: "recipient" }, { token })).toMatchObject({
      status: "ok",
    });
  });

  it("records delivery after the token expires and does not accept it", async ({
    database,
    runtimeUrl,
    provisioning: { create },
  }) => {
    const { token } = await create();
    const hash = await sha256Hex(token);
    await database.client.query(
      "UPDATE organization_invitations SET created_at = now() - interval '7 days', expires_at = now() - interval '1 second'",
    );
    const scope = JSON.stringify({ kind: "invitation", tokenHash: hash });
    const delivery = await withDatabase(runtimeUrl, (db) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('merit.scope', ${scope}, true)`);
        return tx.execute(
          sql`update organization_invitations set delivery = 'failed' where token_hash = ${hash}`,
        );
      }),
    );
    expect(delivery.rowCount).toBe(1);

    const accepted = await withDatabase(runtimeUrl, (db) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('merit.scope', ${scope}, true)`);
        return tx.execute(
          sql`update organization_invitations set accepted_at = now(), accepted_by = 'recipient' where token_hash = ${hash}`,
        );
      }),
    ).then(
      (result) => result.rowCount,
      () => 0,
    );

    expect(accepted).toBe(0);
    const filtered = await withDatabase(runtimeUrl, (db) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('merit.scope', ${scope}, true)`);
        return tx.execute(
          sql`update organization_invitations set accepted_at = now(), accepted_by = 'recipient' where token_hash = ${hash} and expires_at > statement_timestamp()`,
        );
      }),
    );
    expect(filtered.rowCount).toBe(0);
    expect(
      (
        await database.client.query<{ delivery: string; accepted_at: Date | null }>(
          "SELECT delivery, accepted_at FROM organization_invitations",
        )
      ).rows,
    ).toEqual([{ delivery: "failed", accepted_at: null }]);
  });

  it("locks the organization during invitation acceptance and cannot change it", async ({
    database,
    runtimeUrl,
    provisioning: { create },
  }) => {
    const { token } = await create();
    const hash = await sha256Hex(token);
    const organizationId = (
      await database.client.query<{ organization_id: string }>(
        "SELECT organization_id FROM organization_invitations WHERE token_hash = $1",
        [hash],
      )
    ).rows[0]?.organization_id;
    const scope = JSON.stringify({ kind: "invitation", tokenHash: hash });
    const locked = await withDatabase(runtimeUrl, (db) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('merit.scope', ${scope}, true)`);
        return tx.execute(sql`select id from organizations for update`);
      }),
    );
    expect(locked.rows).toEqual([{ id: organizationId }]);
    await expect(
      withDatabase(runtimeUrl, (db) =>
        db.transaction(async (tx) => {
          await tx.execute(sql`select set_config('merit.scope', ${scope}, true)`);
          return tx.execute(sql`update organizations set name = name`);
        }),
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  it("replaces an expired invitation with a link the recipient can accept", async ({
    database,
    mail,
    provisioning: { service, create },
  }) => {
    const { organizationId } = await create();
    await database.client.query(
      "UPDATE organization_invitations SET expires_at=now()-interval '1 second', created_at=now()-interval '8 days'",
    );

    const result = await service().invite(
      { userId: "operator" },
      { organizationId, email: "recipient@example.test" },
    );

    expect(result.status).toBe("ok");
    expect(mail.messages).toHaveLength(2);
    const replacement = mail.messages.at(-1);
    assert.isDefined(replacement);
    const token = replacement.url.split("/").at(-1)!;
    expect(await service().accept({ userId: "recipient" }, { token })).toMatchObject({
      status: "ok",
      value: { id: organizationId },
    });
  });

  it("keeps accepted provisioning history outside the pending invitation slot", async ({
    database: { client },
    provisioning: { service, create },
  }) => {
    const { organizationId, token } = await create();
    for (const [change, constraint] of [
      ["accepted_at = now()", "organization_invitations_lifecycle_check"],
      ["accepted_by = 'recipient'", "organization_invitations_lifecycle_check"],
      ["expires_at = created_at", "organization_invitations_expiry_check"],
    ]) {
      await expect(
        client.query(`UPDATE organization_invitations SET ${change}`),
      ).rejects.toMatchObject({
        constraint,
      });
    }

    expect(await service().accept({ userId: "recipient" }, { token })).toMatchObject({
      status: "ok",
    });
    await expect(
      client.query("UPDATE organization_invitations SET revoked_at = now()"),
    ).rejects.toMatchObject({
      constraint: "organization_invitations_lifecycle_check",
    });

    const provision = (email: string) =>
      client.query(
        `INSERT INTO organization_invitations (id, organization_id, email, token_hash, invited_by, expires_at)
       VALUES ($1, $2, $3, $1, 'operator', now() + interval '7 days')`,
        [randomUUID(), organizationId, email],
      );

    await provision("colleague@example.test");
    await expect(provision("another@example.test")).rejects.toMatchObject({
      constraint: "organization_invitations_provisioning_key",
    });
    await expect(
      client.query(
        `INSERT INTO organization_invitations (id, organization_id, email, purpose, administration, role,
        token_hash, invited_by, expires_at)
       VALUES ($1, $2, 'colleague@example.test', 'team', 'none', 'reviewer', $1, 'recipient', now() + interval '7 days')`,
        [randomUUID(), organizationId],
      ),
    ).rejects.toMatchObject({ constraint: "organization_invitations_pending_key" });

    expect(await service().list({ userId: "operator" })).toMatchObject({
      status: "ok",
      value: [
        { id: organizationId, hasOwner: true, invitation: { email: "colleague@example.test" } },
      ],
    });
    expect(await service().read({ userId: "operator" }, { organizationId })).toMatchObject({
      status: "ok",
      value: { invitation: { email: "colleague@example.test" } },
    });
  });

  it("rejects a disabled recipient without accepting their invitation", async ({
    database,
    provisioning: { service, create },
  }) => {
    const { organizationId, token } = await create();
    await database.client.query("UPDATE app_users SET active=false WHERE id='recipient'");
    const before = await service().read({ userId: "operator" }, { organizationId });

    const result = await service().accept({ userId: "recipient" }, { token });

    expect(result).toEqual({
      status: "disabled",
    });
    expect(
      (await database.client.query<{ user_id: string }>("SELECT user_id FROM memberships")).rows,
    ).toEqual([]);
    expect(await service().read({ userId: "operator" }, { organizationId })).toEqual(before);
  });

  it("does not restore removed membership through an already accepted invitation", async ({
    database,
    provisioning: { service, create },
  }) => {
    const { token } = await create();
    assert((await service().accept({ userId: "recipient" }, { token })).status === "ok");
    await database.client.query("DELETE FROM memberships");

    const result = await service().accept({ userId: "recipient" }, { token });

    expect(result).toEqual({
      status: "forbidden",
    });
    expect(
      (await database.client.query<{ user_id: string }>("SELECT user_id FROM memberships")).rows,
    ).toEqual([]);
  });

  it("does not grant membership when an accepted invitation belongs to someone else", async ({
    database,
    provisioning: { service, create },
  }) => {
    const invitation = await create();

    expect(
      (await service().accept({ userId: "recipient" }, { token: invitation.token })).status,
    ).toBe("ok");
    expect(
      await service().accept({ userId: "another-recipient" }, { token: invitation.token }),
    ).toEqual({ status: "forbidden" });
    expect(
      (
        await database.client.query<{ clerk_user_id: string | null }>(
          "SELECT clerk_user_id FROM app_users WHERE id='recipient'",
        )
      ).rows,
    ).toEqual([{ clerk_user_id: "recipient" }]);
    expect(
      (
        await database.client.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM memberships",
        )
      ).rows[0]?.count,
    ).toBe(1);
    expect(
      (
        await database.client.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM audit_events WHERE action='team_invitation.accepted'",
        )
      ).rows[0]?.count,
    ).toBe(1);
  });

  it("rolls back acceptance while preserving the authenticated identity when its audit write fails", async ({
    database,
    provisioning: { service, create },
  }) => {
    const invitation = await create();
    await database.client.query(
      "ALTER TABLE audit_events ADD CONSTRAINT reject_acceptance_test CHECK (action <> 'team_invitation.accepted')",
    );

    try {
      await expect(
        service(undefined, "Dana Reed").accept(
          { userId: "recipient" },
          { token: invitation.token },
        ),
      ).rejects.toThrow();
      expect(
        (
          await database.client.query(
            "SELECT id, clerk_user_id, name FROM app_users WHERE id='recipient'",
          )
        ).rows,
      ).toEqual([{ id: "recipient", clerk_user_id: "recipient", name: "recipient" }]);
      expect((await database.client.query("SELECT user_id FROM memberships")).rows).toEqual([]);
      expect(
        (
          await database.client.query(
            "SELECT accepted_at, accepted_by FROM organization_invitations",
          )
        ).rows,
      ).toEqual([{ accepted_at: null, accepted_by: null }]);
    } finally {
      await database.client.query(
        "ALTER TABLE audit_events DROP CONSTRAINT reject_acceptance_test",
      );
    }

    expect(
      (
        await service(undefined, "Dana Reed").accept(
          { userId: "recipient" },
          { token: invitation.token },
        )
      ).status,
    ).toBe("ok");
    expect(
      (await database.client.query("SELECT name FROM app_users WHERE id='recipient'")).rows,
    ).toEqual([{ name: "Dana Reed" }]);
  });

  it("serializes acceptance against invitation replacement", async ({
    provisioning: { service, create },
  }) => {
    const first = await create();
    const results = await Promise.all([
      service().accept({ userId: "recipient" }, { token: first.token }),
      service().invite(
        { userId: "operator" },
        { organizationId: first.organizationId, email: "replacement@example.test" },
      ),
    ]);

    expect(results.map((result) => result.status)).toEqual(expect.arrayContaining(["ok"]));
    expect(results.filter((result) => result.status === "ok")).toHaveLength(1);
    expect(["revoked", "already_joined"]).toContain(
      results.find((result) => result.status !== "ok")?.status,
    );
  });

  it("accepts concurrent retries with only one membership", async ({
    database,
    provisioning: { service, create },
  }) => {
    const { organizationId, token } = await create();

    const accepted = await Promise.all([
      service().accept({ userId: "recipient" }, { token }),
      service().accept({ userId: "recipient" }, { token }),
    ]);

    expect(accepted.every((result) => result.status === "ok")).toBe(true);
    expect(
      (
        await database.client.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM memberships WHERE organization_id=$1",
          [organizationId],
        )
      ).rows[0]?.count,
    ).toBe(1);
  });

  it("provisions and accepts with the documented restricted runtime grants", async ({
    database,
    mail,
  }) => {
    const role = `provision_test_${randomUUID().replaceAll("-", "")}`;
    const rollback = new Error("Rollback temporary role and records");

    await expect(
      withDatabase(database.connectionString, (db) =>
        db.transaction(async (tx) => {
          await tx.execute(
            sql.raw(
              `CREATE ROLE ${role} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
            ),
          );
          await tx.execute(sql.raw(`GRANT USAGE ON SCHEMA public TO ${role}`));
          await tx.execute(
            sql.raw(
              `GRANT SELECT ON app_users, memberships, organizations, organization_invitations, audit_events TO ${role}`,
            ),
          );
          await tx.execute(
            sql.raw(
              `GRANT INSERT ON app_users, memberships, organizations, organization_invitations, audit_events TO ${role}`,
            ),
          );
          await tx.execute(sql.raw(`GRANT UPDATE (name) ON app_users TO ${role}`));
          await tx.execute(
            sql.raw(`GRANT UPDATE (role, administration, version) ON memberships TO ${role}`),
          );
          await tx.execute(sql.raw(`GRANT UPDATE (name) ON organizations TO ${role}`));
          await tx.execute(sql.raw(`GRANT DELETE ON memberships TO ${role}`));
          await tx.execute(
            sql.raw(
              `GRANT UPDATE (revoked_at, accepted_at, accepted_by, delivery) ON organization_invitations TO ${role}`,
            ),
          );
          // The inline stand-in runs the worker send activity, which releases the envelope.
          await tx.execute(
            sql.raw(
              `GRANT EXECUTE ON FUNCTION merit_acknowledge_invitation_dispatch(text, text) TO ${role}`,
            ),
          );
          await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`));
          let actor = "operator";
          const operations = createInlineOrganizationService({
            revokeReviewAccess: async () => {},
            database: (operation) => operation(tx),
            isOperator: async (identity) => identity.userId === "operator",
            verifiedEmails: async () => [`${actor}@example.test`],
            sendInvitation: mail.sendInvitation,
            invitationUrl: (token) =>
              new URL(`/invitations/${token}`, "https://merit.example.test").href,
          });
          const id = randomUUID();

          expect(
            (
              await operations.create(
                { userId: actor },
                {
                  requestId: id,
                  name: "Restricted",
                  slug: "restricted",
                  email: "original@example.test",
                },
              )
            ).status,
          ).toBe("ok");
          expect((await operations.list({ userId: actor })).status).toBe("ok");
          expect((await operations.read({ userId: actor }, { organizationId: id })).status).toBe(
            "ok",
          );
          expect(
            (await operations.rename({ userId: actor }, { organizationId: id, name: "Renamed" }))
              .status,
          ).toBe("ok");
          expect((await operations.revoke({ userId: actor }, { organizationId: id })).status).toBe(
            "ok",
          );
          expect(
            (
              await operations.invite(
                { userId: actor },
                { organizationId: id, email: "recipient@example.test" },
              )
            ).status,
          ).toBe("ok");

          actor = "recipient";

          expect(
            (
              await operations.accept(
                { userId: actor },
                { token: mail.messages.at(-1)!.url.split("/").at(-1)! },
              )
            ).status,
          ).toBe("ok");
          expect((await operations.workspaces({ userId: actor })).status).toBe("ok");
          expect(
            (
              await operations.inviteMember(
                { userId: actor },
                {
                  workspaceSlug: "restricted",
                  requestId: randomUUID(),
                  email: "colleague@example.test",
                  administration: "none",
                  role: "program_manager",
                },
              )
            ).status,
          ).toBe("ok");

          actor = "colleague";

          expect(
            (
              await operations.accept(
                { userId: actor },
                { token: mail.messages.at(-1)!.url.split("/").at(-1)! },
              )
            ).status,
          ).toBe("ok");

          actor = "recipient";
          const team = await operations.team({ userId: actor }, { workspaceSlug: "restricted" });

          if (team.status !== "ok") {
            throw new Error(team.status);
          }

          const member = team.value.members.find((m) => m.email === "colleague@example.test")!;
          const request = {
            workspaceSlug: "restricted",
            userId: member.userId,
            expectedMembershipId: member.membershipId,
            expectedMembershipVersion: member.version,
            expectedInvitationIds: [],
          };

          expect(
            (
              await operations.changeMember(
                { userId: actor },
                {
                  ...request,
                  administration: "administrator",
                  role: "member",
                },
              )
            ).status,
          ).toBe("ok");
          expect(
            (
              await operations.removeMember(
                { userId: actor },
                {
                  ...request,
                  expectedMembershipId: member.membershipId,
                  expectedMembershipVersion: member.version + 1,
                },
              )
            ).status,
          ).toBe("ok");

          throw rollback;
        }),
      ),
    ).rejects.toBe(rollback);
  });
});
