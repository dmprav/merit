import { readFile } from "node:fs/promises";

import type { Client } from "pg";

const quoteRole = (role: string) => '"' + role.replaceAll('"', '""') + '"';

const applyGrantFile = async (client: Client, file: string, variable: string, role: string) => {
  const grants = await readFile(new URL(file, import.meta.url), "utf8");
  await client.query(grants.replaceAll(`:"${variable}"`, () => quoteRole(role)));
};

/** Table, column, and scope-checked function privileges shared by web and worker. */
export const grantRuntimePrivileges = async (client: Client, role: string) => {
  await applyGrantFile(client, "./runtime-grants.sql", "runtime_role", role);
};

/** Request-only privileges. Grant these only to the web login. */
export const grantWebPrivileges = async (client: Client, role: string) => {
  await applyGrantFile(client, "./web-grants.sql", "web_role", role);
};

/** Cross-tenant reconciliation functions. Grant these only to the worker login. */
export const grantWorkerPrivileges = async (client: Client, role: string) => {
  await applyGrantFile(client, "./worker-grants.sql", "worker_role", role);
};
