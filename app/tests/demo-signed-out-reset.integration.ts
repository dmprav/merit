import { expect } from "vite-plus/test";

import { guestSessions } from "@merit/auth/schema";
import type { DatabaseRunner } from "@merit/db";
import { organizations } from "@merit/organizations/schema";
import { databaseTest as test } from "@merit/test-support/database";

import { createDemoServices } from "../src/server/demo.server";

test("a signed-out reset provisions no guest and sets no cookie", async ({ db }) => {
  const database: DatabaseRunner = (operation) => operation(db);

  // The visitor's guest session expired while the demo page stayed open.
  const web = createDemoServices(
    database,
    async () => ({ status: "signed_out" }),
    "a".repeat(64),
    async () => false,
    "192.0.2.9",
  );

  const result = await web.start({ fresh: true, resetWorkspaceId: crypto.randomUUID() });

  expect(result).toEqual({ state: { status: "expired" } });
  expect(await db.select().from(guestSessions)).toHaveLength(0);
  expect(await db.select().from(organizations)).toHaveLength(0);
});
