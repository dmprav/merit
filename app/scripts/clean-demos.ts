import { resolve } from "node:path";

import { withDatabase } from "@merit/db";
import { loadEnvLocalFiles } from "@merit/test-support/env";

import { removeExpiredDemoData } from "../src/server/application-pdfs/reclaim.server";
import { expiredDemoCleanup } from "../src/server/demo-cleanup.server";
import { createFileObjects } from "../src/server/file-objects.server";

loadEnvLocalFiles([
  resolve(import.meta.dirname, "../.env.local"),
  resolve(import.meta.dirname, "../../.env.local"),
]);

const connectionString = process.env.DATABASE_URL ?? "postgres://merit:merit@127.0.0.1:55432/merit";
const objects = createFileObjects(process.env);
await withDatabase(connectionString, async (db) => {
  await removeExpiredDemoData(db, objects, expiredDemoCleanup(db));
});
console.log("Expired demo data removed.");
