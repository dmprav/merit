import { randomUUID } from "node:crypto";

import { assert, expect } from "vite-plus/test";

import type { Database } from "@merit/db";
import { actor, workspaceTest as it, workspaceSlug } from "@merit/organizations/testing/workspace";
import { publicIdSchema } from "@merit/public-id";

import type { ContactCommand } from "../src/api/commands";
import {
  changeWorkspaceContact,
  getContactDetails,
  getContactProfile,
  listContactSummaries,
  listWorkspaceContacts,
} from "../src/server/index";
import { noContactGrantWork as grantWork } from "./contact-test";

const details = { name: "Sam", email: "sam@example.test", affiliation: "Review panel" };

const setup = async (db: Database) => {
  const address = { workspaceSlug, contactId: randomUUID() };

  const change = (input: ContactCommand) => changeWorkspaceContact(db, actor, input, grantWork);

  const created = await change({ ...address, action: "create", details });
  assert(created.status === "ok");

  const read = () => getContactDetails(db, actor, address);

  return { address, change, created, read };
};

it("gives every contact its own public ID and reads its profile by that ID", async ({ db }) => {
  const first = await setup(db);
  const second = await setup(db);
  const { publicId } = first.created.contact;

  expect(publicIdSchema.parse(publicId)).toBe(publicId);
  expect(second.created.contact.publicId).not.toBe(publicId);
  expect(await getContactProfile(db, actor, { workspaceSlug, publicId })).toEqual({
    status: "ok",
    contact: {
      id: first.address.contactId,
      publicId,
      ...details,
      archived: false,
      revision: 0,
    },
  });
});

it("keeps a contact's public ID through edits, archive, restore, and a retried creation", async ({
  db,
}) => {
  const { address, change, created } = await setup(db);
  const { publicId } = created.contact;

  for (const command of [
    { action: "update", details: { ...details, name: "Samuel" } },
    { action: "archive", expectedContactRevision: 1 },
    { action: "restore", expectedContactRevision: 2 },
    { action: "create", details },
  ] as const) {
    expect(await change({ ...address, ...command })).toMatchObject({
      status: "ok",
      contact: { publicId },
    });
  }
  expect(await getContactProfile(db, actor, { workspaceSlug, publicId })).toMatchObject({
    status: "ok",
    contact: { id: address.contactId, name: "Samuel", revision: 3 },
  });
});

it("rejects any change to a stored public ID", async ({ db, database }) => {
  const { address, created, read } = await setup(db);
  const saved = await read();

  await expect(
    database.client.query("UPDATE contacts SET public_id = merit_public_id() WHERE id = $1", [
      address.contactId,
    ]),
  ).rejects.toThrow("Contact public IDs are immutable");
  expect(await read()).toEqual(saved);
  expect(
    await getContactProfile(db, actor, { workspaceSlug, publicId: created.contact.publicId }),
  ).toMatchObject({ status: "ok", contact: { id: address.contactId } });
});

it("conceals contact profiles that are unknown, in another workspace, or outside program management", async ({
  db,
  database,
}) => {
  const { created } = await setup(db);
  const { publicId } = created.contact;
  const birch = { userId: "birch-manager" };

  expect(await getContactProfile(db, actor, { workspaceSlug, publicId: "000000000000" })).toEqual({
    status: "not_found",
  });
  expect(await getContactProfile(db, birch, { workspaceSlug: "birch", publicId })).toEqual({
    status: "not_found",
  });
  expect(await getContactProfile(db, birch, { workspaceSlug, publicId })).toEqual({
    status: "not_found",
  });

  await database.client.query(
    "UPDATE memberships SET role = 'member', administration = 'administrator' WHERE user_id = 'dana'",
  );
  expect(await getContactProfile(db, actor, { workspaceSlug, publicId })).toEqual({
    status: "not_found",
  });
});

it("returns the current contact when a creation request is retried", async ({ db }) => {
  const { address, change, read } = await setup(db);
  const updated = await change({
    ...address,
    action: "update",
    details: { ...details, name: "Samuel" },
  });
  assert(updated.status === "ok");
  const saved = await read();

  expect(await change({ ...address, action: "create", details })).toEqual(updated);
  expect(await read()).toEqual(saved);
});

it("applies independent profile edits to the current contact and validates the result", async ({
  db,
}) => {
  const { address, change } = await setup(db);

  const update = (patch: Partial<typeof details>) =>
    change({ ...address, action: "update", details: patch });

  await update({ email: "new@example.test" });
  expect(await update({ affiliation: "New panel" })).toMatchObject({
    status: "ok",
    contact: { name: details.name, email: "new@example.test", affiliation: "New panel" },
  });
  await update({ name: "" });
  expect(await update({ email: "" })).toEqual({ status: "invalid", error: "invalid_contact" });
});

it("returns the current contact for an unchanged update without advancing its revision", async ({
  db,
}) => {
  const { address, change, created, read } = await setup(db);
  const initial = await read();

  expect(await change({ ...address, action: "update", details })).toEqual(created);
  expect(await change({ ...address, action: "update", details: {} })).toEqual(created);
  expect(await read()).toEqual(initial);
});

it.for([
  { field: "name", value: "Samuel" },
  { field: "email", value: "samuel@example.test" },
  { field: "affiliation", value: "Community group" },
] as const)(
  "saves the current $field and advances the contact revision",
  async ({ field, value }, { db }) => {
    const { address, change, created } = await setup(db);
    const next = { ...details, [field]: value };

    expect(await change({ ...address, action: "update", details: next })).toEqual({
      status: "ok",
      contact: { ...created.contact, ...next, revision: 1 },
    });
  },
);

it.for([
  { action: "archive", revision: 1, archived: true },
  { action: "restore", revision: 2, archived: false },
] as const)(
  "does not advance the revision when $action is repeated at the current revision",
  async ({ action, revision, archived }, { db }) => {
    const { address, change, read } = await setup(db);
    const archivedResult = await change({
      ...address,
      action: "archive",
      expectedContactRevision: 0,
    });
    expect(archivedResult).toMatchObject({
      status: "ok",
      contact: { ...details, archived: true, revision: 1 },
    });
    const result = await change({ ...address, action, expectedContactRevision: 1 });
    expect(result).toMatchObject({ status: "ok", contact: { ...details, archived, revision } });
    const saved = await read();

    expect(await change({ ...address, action, expectedContactRevision: revision })).toEqual(result);
    expect(await read()).toEqual(saved);
  },
);

it("rejects a stale restore without changing the archived contact", async ({ db }) => {
  const { address, change, read } = await setup(db);
  expect(await change({ ...address, action: "archive", expectedContactRevision: 0 })).toMatchObject(
    { status: "ok", contact: { ...details, archived: true, revision: 1 } },
  );
  const archived = await read();

  expect(await change({ ...address, action: "restore", expectedContactRevision: 0 })).toEqual({
    status: "conflict",
  });
  expect(await read()).toEqual(archived);
});

it.for(["archive", "restore"] as const)(
  "reports an unknown contact as not found when asked to %s it",
  async (action, { db }) => {
    const { change } = await setup(db);

    expect(
      await change({
        workspaceSlug,
        contactId: randomUUID(),
        action,
        expectedContactRevision: 0,
      }),
    ).toEqual({ status: "not_found" });
  },
);

it("refuses a creation id another workspace already uses without changing that contact", async ({
  db,
}) => {
  const { address, read } = await setup(db);
  const saved = await read();
  const birch = { userId: "birch-manager" };
  const birchAddress = { workspaceSlug: "birch", contactId: address.contactId };

  expect(
    await changeWorkspaceContact(
      db,
      birch,
      { ...birchAddress, action: "create", details: { ...details, name: "Rae" } },
      grantWork,
    ),
  ).toEqual({ status: "conflict" });
  expect(await getContactDetails(db, birch, birchAddress)).toEqual({ status: "not_found" });
  expect(await read()).toEqual(saved);
});

it("keeps an archived contact archived through a profile update and restores the updated details", async ({
  db,
}) => {
  const { address, change } = await setup(db);
  await change({ ...address, action: "archive", expectedContactRevision: 0 });
  const renamed = { ...details, name: "Samuel" };

  expect(await change({ ...address, action: "update", details: renamed })).toMatchObject({
    status: "ok",
    contact: { ...renamed, archived: true, revision: 2 },
  });
  expect(await change({ ...address, action: "restore", expectedContactRevision: 2 })).toMatchObject(
    { status: "ok", contact: { ...renamed, archived: false, revision: 3 } },
  );
});

it("lists contact summaries without history, by archive state and page", async ({ db }) => {
  const archived = await setup(db);
  await archived.change({ ...archived.address, action: "archive", expectedContactRevision: 0 });
  const active = [(await setup(db)).address.contactId, (await setup(db)).address.contactId].sort();

  const ids = async (input: { archived?: boolean; after?: string; limit?: number }) => {
    const result = await listContactSummaries(db, actor, { workspaceSlug, ...input });
    assert(result.status === "ok");

    return result;
  };

  expect((await ids({ archived: true })).contacts.map((contact) => contact.contactId)).toEqual([
    archived.address.contactId,
  ]);
  expect((await ids({ archived: false })).contacts.map((contact) => contact.contactId)).toEqual(
    active,
  );

  const first = await ids({ archived: false, limit: 1 });
  expect(first.contacts[0]).not.toHaveProperty("history");
  expect(first.contacts.map((contact) => contact.contactId)).toEqual([active[0]]);
  expect(first.nextCursor).toBe(active[0]);
  const rest = await ids({ archived: false, limit: 1, after: first.nextCursor! });
  expect(rest.contacts.map((contact) => contact.contactId)).toEqual([active[1]]);
  expect(rest.nextCursor).toBeNull();
});

it("conceals contacts from managers of other workspaces", async ({ db }) => {
  const { address, read } = await setup(db);
  const before = await read();
  const birch = { userId: "birch-manager" };
  const guessed = { workspaceSlug: "birch", contactId: address.contactId };

  expect(await getContactDetails(db, birch, address)).toEqual({ status: "not_found" });
  expect(await getContactDetails(db, birch, guessed)).toEqual({ status: "not_found" });
  expect(await listWorkspaceContacts(db, birch, { workspaceSlug }, grantWork)).toEqual({
    status: "not_found",
  });

  const archive = (contactId: string) =>
    changeWorkspaceContact(
      db,
      birch,
      { workspaceSlug: "birch", contactId, action: "archive", expectedContactRevision: 0 },
      grantWork,
    );

  expect(await archive(address.contactId)).toEqual(await archive(randomUUID()));
  expect(await read()).toEqual(before);
});

it("denies contact access to a workspace administrator without program management", async ({
  db,
  database,
}) => {
  const { address, change, read } = await setup(db);
  const before = await read();

  await database.client.query(
    "UPDATE memberships SET role = 'member', administration = 'administrator' WHERE user_id = 'dana'",
  );
  expect(await change({ ...address, action: "archive", expectedContactRevision: 0 })).toEqual({
    status: "not_found",
  });
  expect(await listWorkspaceContacts(db, actor, { workspaceSlug }, grantWork)).toEqual({
    status: "not_found",
  });
  expect(await listContactSummaries(db, actor, { workspaceSlug })).toEqual({
    status: "not_found",
  });

  await database.client.query(
    "UPDATE memberships SET role = 'program_manager', administration = 'none' WHERE user_id = 'dana'",
  );
  expect(await read()).toEqual(before);
});

it("stores only the current profile across creation, edits, archive, and restore", async ({
  db,
  database,
}) => {
  const { address, change } = await setup(db);
  for (const command of [
    { action: "update", details: { ...details, name: "Samuel" } },
    { action: "archive", expectedContactRevision: 1 },
    { action: "restore", expectedContactRevision: 2 },
  ] as const) {
    expect(await change({ ...address, ...command })).toMatchObject({ status: "ok" });
  }
  const events = await database.client.query(
    "SELECT id FROM audit_events WHERE target_type = 'contact' AND target_id = $1",
    [address.contactId],
  );
  expect(events.rows).toEqual([]);
});
