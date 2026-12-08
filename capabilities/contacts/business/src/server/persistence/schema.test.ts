import { getTableConfig } from "drizzle-orm/pg-core";
import { expect, it } from "vite-plus/test";

import { contacts } from "./schema";

it("keeps each contact's public ID unique and its owner and identity constrained", () => {
  const config = getTableConfig(contacts);

  expect(
    config.uniqueConstraints.map((constraint) => [
      constraint.name,
      constraint.columns.map((column) => column.name),
    ]),
  ).toEqual([
    ["contacts_owner_key", ["organization_id", "id"]],
    ["contacts_public_id_key", ["public_id"]],
  ]);
  expect(config.checks.map((check) => check.name)).toEqual([
    "contacts_identity_check",
    "contacts_email_check",
    "contacts_revision_check",
  ]);
});
