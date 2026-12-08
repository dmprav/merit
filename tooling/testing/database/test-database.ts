import { randomUUID } from "node:crypto";

import { Client } from "pg";

import { migrate as migrateDatabase } from "@merit/db/migrate";
import {
  grantRuntimePrivileges,
  grantWebPrivileges,
  grantWorkerPrivileges,
} from "@merit/db/runtime-grants";

import { loadRepoEnvLocal } from "../env.ts";

export const resetTestDatabase = (client: Client) =>
  client.query(
    "TRUNCATE organizations, app_users, access_request_limits, demo_entry_limits CASCADE",
  );

export const createTestDatabase = async () => {
  loadRepoEnvLocal();
  const url = new URL(
    process.env.TEST_DATABASE_URL ?? "postgres://merit:merit@127.0.0.1:55432/merit",
  );
  const admin = new Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
  const name = `test_${randomUUID().replaceAll("-", "")}`;
  await admin.connect();

  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } catch (error) {
    await admin.end();
    throw error;
  }

  url.pathname = `/${name}`;
  const client = new Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });

  const roles = new Set<string>();

  const migrate = () => migrateDatabase(client);

  const createRuntimeConnection = async (processRole: "web" | "worker" | "runtime" = "runtime") => {
    const role = name + "_" + processRole;
    const password = randomUUID();
    roles.add(role);
    await client.query(`CREATE ROLE "${role}" LOGIN NOBYPASSRLS PASSWORD '${password}'`);
    await grantRuntimePrivileges(client, role);
    if (processRole !== "worker") {
      await grantWebPrivileges(client, role);
    }
    // Single-process integration tests exercise both sets of activities under one runtime.
    if (processRole !== "web") {
      await grantWorkerPrivileges(client, role);
    }
    const runtime = new URL(url);
    runtime.username = role;
    runtime.password = password;
    return runtime.href;
  };

  const dispose = async () => {
    try {
      await client.end();
      // FORCE ends this database's sessions, so an interrupted CREATE ROLE has committed or rolled
      // back by now; drop the role even when its creation was never acknowledged. Skip it when
      // creation never started, because DROP ROLE needs CREATEROLE even when the role is absent.
      await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
      for (const role of roles) {
        await admin.query(`DROP ROLE IF EXISTS "${role}"`);
      }
    } finally {
      await admin.end();
    }
  };

  try {
    await client.connect();
    return { client, connectionString: url.href, migrate, createRuntimeConnection, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
};
