import { env as processEnvironment } from "node:process";

import { isLoopbackHostname } from "@merit/http";
import type { AiProviderId } from "@merit/organizations/domain/provider-attempt";
import { readInvitationKeyring } from "@merit/workflows/client";

type Environment = Readonly<Record<string, string | undefined>>;

const localPreview = (env: Environment) => env.MERIT_LOCAL_PREVIEW === "1";

// The worker runs in Node.js without Vite, so it has no `import.meta.env`; its start-up command
// sets MERIT_LOCAL_WORKER only for development and preview.
const viteDevelopment = () => (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;

const localDefaults = (env: Environment) =>
  viteDevelopment() || localPreview(env) || env.MERIT_LOCAL_WORKER === "1";

export type AiProviderConfig = {
  provider: AiProviderId;
  anthropicWorkspaceId?: string;
  apiKey: string;
  model: string;
};

/** Server and worker select the same provider independently for chat and saved reviews. */
export const readAiProviderConfig = (
  env: Environment = processEnvironment,
  feature: "assistant" | "ai_review" = "assistant",
): AiProviderConfig => {
  const prefix = feature === "assistant" ? "MERIT_AI_CHAT" : "MERIT_AI_REVIEW";
  const anthropicKey = env.MERIT_ANTHROPIC_API_KEY?.trim() ?? "";
  const openAiKey = env.OPENAI_API_KEY?.trim() ?? "";
  const provider =
    env[`${prefix}_PROVIDER`]?.trim().toLowerCase() ||
    (anthropicKey || !openAiKey ? "anthropic" : "openai");
  const model = env[`${prefix}_MODEL`]?.trim();
  if (provider === "anthropic") {
    return {
      provider: "anthropic",
      anthropicWorkspaceId: env.MERIT_ANTHROPIC_WORKSPACE_ID?.trim() || undefined,
      apiKey: anthropicKey,
      model: model || "claude-haiku-5-5",
    };
  }
  if (provider === "openai") {
    return {
      provider: "openai",
      apiKey: openAiKey,
      model: model || env.MERIT_AI_MODEL?.trim() || "",
    };
  }
  throw new Error(`${prefix}_PROVIDER must be anthropic or openai.`);
};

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

/** Only the default local Compose database has a known worker credential. */
export const readWorkerDatabaseUrl = (env: Environment, local: boolean) => {
  const worker =
    env.WORKER_DATABASE_URL ??
    (local && env.DATABASE_URL === undefined
      ? "postgres://merit_worker:merit@127.0.0.1:55432/merit"
      : "");
  if (!worker.trim()) {
    throw new Error("WORKER_DATABASE_URL is required.");
  }
  return worker.trim();
};

export const readInvitationKey = (env: Environment = processEnvironment) =>
  readInvitationKeyring(env.INVITATION_TOKEN_KEY, { local: localDefaults(env) });
