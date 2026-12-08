import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { Client } from "pg";

import { migrate } from "../database/migrate";
import {
  grantRuntimePrivileges,
  grantWebPrivileges,
  grantWorkerPrivileges,
} from "../database/runtime-grants";
import { isLocalComposeOwner } from "./local-compose-owner";

const rootEnvFile = resolve(import.meta.dirname, "../../..", ".env.local");
if (existsSync(rootEnvFile)) {
  process.loadEnvFile(rootEnvFile);
}

const composeDatabase = "postgres://merit:merit@127.0.0.1:55432/merit";
const connectionString = process.env.DATABASE_URL ?? composeDatabase;

const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
try {
  await client.connect();
  await client.query(`DO $$ BEGIN
    EXECUTE format('REVOKE TEMP ON DATABASE %I FROM PUBLIC', current_database());
  END $$`);
  await migrate(client);
  if (isLocalComposeOwner(connectionString)) {
    await client.query(`DO $$ BEGIN
      CREATE ROLE merit_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
      EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END $$`);
    await client.query(`DO $$ BEGIN
      CREATE ROLE merit_web LOGIN PASSWORD 'merit' NOSUPERUSER NOBYPASSRLS;
      EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END $$`);
    await client.query(`DO $$ BEGIN
      CREATE ROLE merit_worker LOGIN PASSWORD 'merit' NOSUPERUSER NOBYPASSRLS;
      EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END $$`);
    await client.query(`GRANT merit_app TO merit_web, merit_worker`);
    await grantRuntimePrivileges(client, "merit_app");
    await grantWebPrivileges(client, "merit_web");
    await grantWorkerPrivileges(client, "merit_worker");
    const previous = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'merit_runtime'");
    if (previous.rowCount) {
      await grantRuntimePrivileges(client, "merit_runtime");
      await grantWebPrivileges(client, "merit_runtime");
    }
  }
  console.log("Database migrations applied.");
} finally {
  await client.end();
}
