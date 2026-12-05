import { isLoopbackHostname } from "@merit/http";
import type { AiProviderId } from "@merit/organizations/domain/provider-attempt";
import { readInvitationKeyring, readTemporalConfig } from "@merit/workflows/client";

import { readWorkSettings } from "./background-work-config.server";
import { readTracingConfig } from "./tracing-config.server";

type Environment = Readonly<Record<string, string | undefined>>;

type WebBuildSettings = {
  development: boolean;
  localWorkspace: boolean;
  clerkPublishableKey?: string;
  analytics: { apiKey?: string; host?: string };
};

export type AiProviderConfig = {
  provider: AiProviderId;
  anthropicWorkspaceId?: string;
  apiKey: string;
  model: string;
};

/** Server and worker select the same provider independently for chat and saved reviews. */
export const readAiProviderConfig = (
  env: Environment,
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

export const readAppOrigin = (env: Environment, mode: { local: boolean; preview?: boolean }) => {
  const value = env.APP_ORIGIN ?? (mode.local ? "http://localhost:3000" : "");
  const url = URL.parse(value);
  if (!url || url.href !== url.origin + "/") {
    throw new Error("APP_ORIGIN must be the public HTTPS origin.");
  }
  const loopback = isLoopbackHostname(url.hostname);
  if (mode.preview && !loopback) {
    throw new Error("Local preview requires a loopback APP_ORIGIN.");
  }
  if (url.protocol !== "https:" && !(mode.local && loopback && url.protocol === "http:")) {
    throw new Error("APP_ORIGIN must use HTTPS outside local development and loopback preview.");
  }
  return url.origin;
};

export const readWebOrigin = (
  env: Environment,
  { development, localWorkspace }: Pick<WebBuildSettings, "development" | "localWorkspace">,
) => {
  const preview = env.MERIT_LOCAL_PREVIEW === "1";
  const local = development || preview;
  const canonical = readAppOrigin(env, { local, preview });
  const allowRequestOrigin = local && (localWorkspace || env.APP_ORIGIN === undefined);

  const forRequest = (url: URL) =>
    allowRequestOrigin && url.protocol === "http:" && isLoopbackHostname(url.hostname)
      ? url.origin
      : canonical;

  return { canonical, forRequest };
};

export const readCspReportUri = (env: Environment) => {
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

const readDatabaseUrl = (env: Environment, local: boolean) => {
  const url = env.DATABASE_URL ?? (local ? "postgres://merit_web:merit@127.0.0.1:55432/merit" : "");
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

export const readInvitationKey = (env: Environment, local: boolean) =>
  readInvitationKeyring(env.INVITATION_TOKEN_KEY, { local });

export const readWebRuntimeConfig = (environment: Environment, build: WebBuildSettings) => {
  const env = { ...environment };
  const local = build.development || env.MERIT_LOCAL_PREVIEW === "1";
  const origin = readWebOrigin(env, build);
  return {
    origin,
    development: build.development,
    databaseUrl: readDatabaseUrl(env, local),
    cspReportUri: readCspReportUri(env),
    analytics: build.analytics,
    clerk: {
      publishableKey: env.CLERK_PUBLISHABLE_KEY ?? "",
      secretKey: env.CLERK_SECRET_KEY ?? "",
      issuer: env.CLERK_ISSUER ?? "",
      resource: new URL("/mcp/workspace", origin.canonical).href,
      operatorUserIds: env.MERIT_OPERATOR_USER_IDS ?? "",
      browserPublishableKey: build.clerkPublishableKey,
    },
    queues: readWorkSettings(env),
    temporal: () => readTemporalConfig(env, { local }),
    invitationKey: () => readInvitationKey(env, local),
    modelProvider: readAiProviderConfig(env),
    reviewProvider: readAiProviderConfig(env, "ai_review"),
    tracing: readTracingConfig(env),
    fileStorageEnv: env,
    pdfInspectorPath: env.PATH,
  };
};
