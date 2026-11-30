import { randomUUID } from "node:crypto";

import { assert, expect } from "vite-plus/test";

import { actor, workspaceTest as it, workspaceSlug } from "@merit/organizations/testing/workspace";

import { changeWorkspaceContact, getContactDetails } from "../src/server/index";
import { noContactGrantWork as grantWork } from "./contact-test";

const details = { name: "Sam", email: "sam@example.test", affiliation: "" };

it.for(["archive", "restore"] as const)(
  "reports an unknown contact as not found when asked to %s it",
  async (action, { db }) => {
    const contactId = randomUUID();

    expect(
      await changeWorkspaceContact(
        db,
        actor,
        { workspaceSlug, contactId, action, expectedContactRevision: 0 },
        grantWork,
      ),
    ).toEqual({ status: "not_found" });
  },
);

it("refuses a creation id another workspace already uses without failing or changing that contact", async ({
  db,
}) => {
  const contactId = randomUUID();
  const created = await changeWorkspaceContact(
    db,
    actor,
    { workspaceSlug, contactId, action: "create", details },
    grantWork,
  );
  assert(created.status === "ok");
  const saved = await getContactDetails(db, actor, { workspaceSlug, contactId });
  const birch = { userId: "birch-manager" };

  const reused = await changeWorkspaceContact(
    db,
    birch,
    { workspaceSlug: "birch", contactId, action: "create", details: { ...details, name: "Rae" } },
    grantWork,
  ).catch((error: unknown) => ({ thrown: String(error).split("\n")[0] }));

  expect(reused).toEqual({ status: "conflict" });
  expect(await getContactDetails(db, birch, { workspaceSlug: "birch", contactId })).toEqual({
    status: "not_found",
  });
  expect(await getContactDetails(db, actor, { workspaceSlug, contactId })).toEqual(saved);
});
