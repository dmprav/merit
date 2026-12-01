import { env as processEnvironment } from "node:process";

import { isLoopbackHostname } from "@merit/http";
import { readInvitationKeyring } from "@merit/workflows/client";

type Environment = Readonly<Record<string, string | undefined>>;

const localPreview = (env: Environment) => env.MERIT_LOCAL_PREVIEW === "1";

// The worker runs in Node.js without Vite, so it has no `import.meta.env`; its start-up command
// sets MERIT_LOCAL_WORKER only for development and preview.
const viteDevelopment = () => (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;

const localDefaults = (env: Environment) =>
  viteDevelopment() || localPreview(env) || env.MERIT_LOCAL_WORKER === "1";

export const readAppOrigin = (request?: Request, env: Environment = processEnvironment) => {
  if (
    request &&
    localDefaults(env) &&
    (import.meta.env.MERIT_LOCAL_WORKSPACE || env.APP_ORIGIN === undefined)
  ) {
    const local = new URL(request.url);
    if (local.protocol === "http:" && isLoopbackHostname(local.hostname)) {
      return local.origin;
    }
  }
  const value = env.APP_ORIGIN ?? (localDefaults(env) ? "http://localhost:3000" : "");
  const url = URL.parse(value);
  if (!url || url.href !== url.origin + "/") {
    throw new Error("APP_ORIGIN must be the public HTTPS origin.");
  }
  const loopback = isLoopbackHostname(url.hostname);
  if (localPreview(env) && !loopback) {
    throw new Error("Local preview requires a loopback APP_ORIGIN.");
  }
  if (url.protocol !== "https:" && !(localDefaults(env) && loopback && url.protocol === "http:")) {
    throw new Error("APP_ORIGIN must use HTTPS outside local development and loopback preview.");
  }
  return url.origin;
};

export const readCspReportUri = (env: Environment = processEnvironment) => {
  const value = env.MERIT_CSP_REPORT_URI?.trim();
  if (!value) {
    return undefined;
  }
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    /["\\\s]/u.test(url.href)
  ) {
    throw new Error("MERIT_CSP_REPORT_URI must be an https URL.");
  }
  return url.href;
};

export const readDatabaseUrl = (env: Environment = processEnvironment) => {
  const url =
    env.DATABASE_URL ??
    (localDefaults(env) ? "postgres://merit_web:merit@127.0.0.1:55432/merit" : "");
  if (!url.trim()) {
    throw new Error("DATABASE_URL is required.");
  }
  return url;
};

/** The worker login. Production must set it; local development defaults to merit_worker
 * unless DATABASE_URL already names the database, which is how tests share one role.
 * `local` is the worker's own flag. Vite's DEV must not decide it: unit tests run with DEV set. */
export const readWorkerDatabaseUrl = (
  env: Environment = processEnvironment,
  local = localDefaults(env),
) => {
  const worker = env.WORKER_DATABASE_URL?.trim() ?? "";
  if (worker) {
    return worker;
  }
  if (!local) {
    throw new Error("WORKER_DATABASE_URL is required.");
  }
  const shared = env.DATABASE_URL?.trim() ?? "";
  if (shared) {
    return shared;
  }
  if (env.DATABASE_URL !== undefined) {
    throw new Error("DATABASE_URL is required.");
  }
  return "postgres://merit_worker:merit@127.0.0.1:55432/merit";
};

export const readInvitationKey = (env: Environment = processEnvironment) =>
  readInvitationKeyring(env.INVITATION_TOKEN_KEY, { local: localDefaults(env) });
