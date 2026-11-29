import { resolve } from "node:path";

import { withDatabase } from "@merit/db";
import { seedExampleRounds, seedExampleReviewer } from "@merit/grantmaking/testing";
import { isLoopbackHostname } from "@merit/http";
import { loadEnvLocalFiles } from "@merit/test-support/env";

loadEnvLocalFiles([
  resolve(import.meta.dirname, "../.env.local"),
  resolve(import.meta.dirname, "../../.env.local"),
]);

const [clerkUserId] = process.argv.slice(2);
const connectionString = process.env.DATABASE_URL ?? "postgres://merit:merit@127.0.0.1:55432/merit";
if (!isLoopbackHostname(new URL(connectionString).hostname)) {
  throw new Error("Example seeding is limited to a local database.");
}
if (clerkUserId && !/^user_[a-zA-Z0-9]+$/.test(clerkUserId)) {
  throw new Error("Expected a Clerk development user ID, starting with user_.");
}
await withDatabase(connectionString, async (db) => {
  await seedExampleRounds(db, clerkUserId);
  await seedExampleReviewer(db);
});
console.log("Local example organizations seeded.");
