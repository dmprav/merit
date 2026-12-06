import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import {
  administrationLevels,
  membershipRoles,
  permits,
  type AccessAction,
  type OrganizationSubject,
} from "@merit/access";
import { accessScope } from "@merit/access/scope";
import { createTestDatabase } from "@merit/test-support/test-database";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(async () => {
  await database?.dispose();
});

it("SQL filtering and in-memory decisions agree across attributes, tenants, and targets", async () => {
  const subjects: OrganizationSubject[] = [];
  for (const active of [true, false]) {
    for (const administration of administrationLevels) {
      for (const role of membershipRoles) {
        subjects.push({ userId: "actor", organizationId: "alder", active, administration, role });
      }
    }
  }

  const cases = subjects.flatMap((subject) =>
    ["alder", "birch"].flatMap((organizationId) =>
      ["actor", "other"].flatMap((userId) =>
        administrationLevels.map((administration) => ({
          subject,
          resource: { organizationId, userId, administration },
        })),
      ),
    ),
  );
  const actions: AccessAction[] = [
    "read_workspace",
    "read_team",
    "assess_grants",
    "configure_assistant",
    "manage_members",
    "edit_member",
    "manage_administrators",
    "work_on_grants",
    "remove_member",
    "change_administration",
    "manage_invitation",
    "administer_organizations",
  ];
  const attributes = {
    "subject.userId": sql`facts.user_id`,
    "subject.organizationId": sql`facts.organization_id`,
    "subject.active": sql`facts.active`,
    "subject.administration": sql`facts.administration`,
    "subject.role": sql`facts.role`,
    "resource.organizationId": sql`facts.target_organization_id`,
    "resource.userId": sql`facts.target_user_id`,
    "resource.administration": sql`facts.target_administration`,
  };
  const values = cases.map(
    ({ subject, resource }, index) => sql`(
    ${index}::integer, ${subject.userId}::text, ${subject.organizationId}::text,
    ${subject.active}::boolean, ${subject.administration}::text, ${subject.role}::text,
    ${resource.organizationId}::text, ${resource.userId}::text, ${resource.administration}::text
  )`,
  );
  const decisions = actions.map(
    (action) => sql`${accessScope(action, attributes)} AS ${sql.identifier(action)}`,
  );
  const result = await drizzle(database.client).execute(sql`
    SELECT facts.id, ${sql.join(decisions, sql`, `)} FROM (VALUES ${sql.join(values, sql`, `)})
    AS facts(id, user_id, organization_id, active, administration, role,
      target_organization_id, target_user_id, target_administration) ORDER BY facts.id
  `);

  expect(result.rows).toHaveLength(cases.length);

  for (const [index, { subject, resource }] of cases.entries()) {
    for (const action of actions) {
      expect(result.rows[index]![action], JSON.stringify({ subject, resource, action })).toBe(
        permits(subject, action, resource),
      );
    }
  }
});

it("SQL denies absent or null facts and unknown actions, and handles operator designation separately", async () => {
  const db = drizzle(database.client);
  for (const action of [
    "read_workspace",
    "read_team",
    "assess_grants",
    "remove_member",
    "missing",
    "constructor",
  ] as AccessAction[]) {
    const result = await db.execute(sql`SELECT ${accessScope(action, {})} AS allowed`);

    expect(result.rows[0]!.allowed).toBe(false);
  }

  const owner = {
    active: true,
    organizationId: "alder",
    administration: "owner",
    userId: "actor",
  } as const;
  const member = { organizationId: "alder", administration: "none" } as const;
  const memberFacts = {
    "subject.active": sql`${owner.active}::boolean`,
    "subject.organizationId": sql`${owner.organizationId}::text`,
    "subject.administration": sql`${owner.administration}::text`,
    "subject.userId": sql`${owner.userId}::text`,
    "resource.organizationId": sql`${member.organizationId}::text`,
    "resource.administration": sql`${member.administration}::text`,
  };
  const canRemove = permits(owner, "remove_member", member);
  expect(canRemove).toBe(false);
  for (const facts of [memberFacts, { ...memberFacts, "resource.userId": sql`null::text` }]) {
    const result = await db.execute(sql`SELECT ${accessScope("remove_member", facts)} AS allowed`);

    expect(result.rows[0]!.allowed).toBe(canRemove);
  }

  const canRead = permits({ active: true }, "read_workspace", {});
  expect(canRead).toBe(false);
  const nullWorkspaces = await db.execute(
    sql`SELECT ${accessScope("read_workspace", {
      "subject.active": sql`true`,
      "subject.organizationId": sql`null::text`,
      "resource.organizationId": sql`null::text`,
    })} AS allowed`,
  );

  expect(nullWorkspaces.rows[0]!.allowed).toBe(canRead);

  for (const operator of [true, false]) {
    const result = await db.execute(
      sql`SELECT ${accessScope("administer_organizations", {
        "subject.operator": sql`${operator}::boolean`,
      })} AS allowed`,
    );

    expect(result.rows[0]!.allowed).toBe(permits({ operator }, "administer_organizations"));
  }
});

it("agrees on reviewer role, workspace, identity, status, account activation, and membership lifetime", async () => {
  const db = drizzle(database.client);
  const reviewer = {
    userId: "sam",
    active: true,
    organizationId: "alder",
    role: "reviewer",
  } as const;
  const assignment = {
    organizationId: "alder",
    reviewerUserId: "sam",
    reviewStatus: "accepted",
    reviewMembershipCurrent: true,
  } as const;
  const reviewStatuses = [
    "invited",
    "accepted",
    "submitted",
    "conflict",
    "cancelled",
    "declined",
  ] as const;
  const cases = [
    ...[true, false].flatMap((active) =>
      ["sam", "other", null].flatMap((reviewerUserId) =>
        reviewStatuses.flatMap((reviewStatus) =>
          [true, false].map((reviewMembershipCurrent) => ({
            subject: { ...reviewer, active },
            resource: { ...assignment, reviewerUserId, reviewStatus, reviewMembershipCurrent },
            expected: undefined,
          })),
        ),
      ),
    ),
    { subject: { ...reviewer, role: "member" }, resource: assignment, expected: false },
    { subject: { ...reviewer, role: "committee_reader" }, resource: assignment, expected: false },
    { subject: reviewer, resource: { ...assignment, organizationId: "birch" }, expected: false },
  ] as const;

  for (const { subject, resource, expected } of cases) {
    const result = await db.execute(
      sql`SELECT ${accessScope("work_on_review", {
        "subject.userId": sql`${subject.userId}::text`,
        "subject.active": sql`${subject.active}::boolean`,
        "subject.organizationId": sql`${subject.organizationId}::text`,
        "subject.role": sql`${subject.role}::text`,
        "resource.organizationId": sql`${resource.organizationId}::text`,
        "resource.reviewerUserId": sql`${resource.reviewerUserId}::text`,
        "resource.reviewStatus": sql`${resource.reviewStatus}::text`,
        "resource.reviewMembershipCurrent": sql`${resource.reviewMembershipCurrent}::boolean`,
      })} AS allowed`,
    );
    const description = JSON.stringify({ subject, resource });
    const allowed = result.rows[0]!.allowed;
    expect(allowed, description).toBe(permits(subject, "work_on_review", resource));
    if (expected !== undefined) {
      expect(allowed, description).toBe(expected);
    }
  }
});
