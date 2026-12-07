import { randomUUID } from "node:crypto";

import { expect } from "vite-plus/test";

import { selectApplicationContact } from "@merit/applications/server";
import { changeWorkspaceContact } from "@merit/contacts/server";
import { noContactGrantWork } from "@merit/contacts/testing";
import type { Database } from "@merit/db";
import { actor, workspaceSlug } from "@merit/organizations/testing/workspace";

import { applicationTest as it } from "./application-test";
import { readPersistedApplication } from "./persisted-application";

const createContact = async (db: Database, name: string) => {
  const contactId = randomUUID();
  const created = await changeWorkspaceContact(
    db,
    actor,
    {
      workspaceSlug,
      contactId,
      action: "create",
      details: { name, email: `${name.toLowerCase()}@example.test`, affiliation: "" },
    },
    noContactGrantWork,
  );
  expect(created.status).toBe("ok");
  return contactId;
};

it("rejects a stale expectedRevision contact Undo after another change advances the revision", async ({
  db,
  applications,
}) => {
  const address = await applications.createApplication("Lanterns");
  const alex = await createContact(db, "Alex");
  const sam = await createContact(db, "Sam");

  const first = await selectApplicationContact(db, actor, { ...address, contactId: alex });
  expect(first).toEqual({ status: "ok", revision: 1 });

  const concurrent = await selectApplicationContact(db, actor, { ...address, contactId: sam });
  expect(concurrent).toEqual({ status: "ok", revision: 2 });

  // Undo captured revision 1 before seeing Sam's assignment and expects a conflict instead of overwriting Sam.
  const undo = await selectApplicationContact(db, actor, {
    ...address,
    contactId: null,
    expectedRevision: 1,
  });

  expect(undo).toEqual({ status: "conflict" });
  expect((await readPersistedApplication(db, address.publicId))?.application.contactId).toBe(sam);
});
