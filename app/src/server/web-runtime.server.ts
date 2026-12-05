import { randomBytes } from "node:crypto";

import type { ServerEntry } from "@tanstack/react-start/server-entry";

import { createServerAnalytics } from "@merit/analytics/server";
import { createRequestDatabase, type DatabaseRunner } from "@merit/db";
import { mcpResourceMetadata } from "@merit/mcp";
import { providerDisplayName } from "@merit/organizations/domain/provider-attempt";
import { createFileStorage } from "@merit/storage";
import { reportError } from "@merit/telemetry/errors";
import { traceServerRequest } from "@merit/telemetry/server";
import { createWorkflowClient, type WorkflowClient } from "@merit/workflows/client";

import type { ApplicationRequestContext } from "../request-context";
import { createApplicationPdfHttp } from "./application-pdfs/http.server";
import { createAssistantHost } from "./assistant/host.server";
import { handleAssistantHttp } from "./assistant/http.server";
import { createBackgroundWork } from "./background-work.server";
import { createRuntimeDatabasePool } from "./database-pool.server";
import { createDemoServices, demoCookie } from "./demo/demo.server";
import { retireGuestBearer } from "./demo/guest-retirement.server";
import { createFileObjects } from "./file-objects.server";
import { applySecurityHeaders, createDocumentPolicy } from "./http/http-headers.server";
import { createWebAuthentication } from "./http/middleware";
import { validateAndSanitizeRequestHost } from "./http/request-host.server";
import { createClerkWebIdentity, type WebIdentity } from "./identity.server";
import { handleMcp } from "./mcp.server";
import type { readWebRuntimeConfig } from "./runtime-config.server";
import { createPdfRepository, createWebServices } from "./services.server";

type WebTransport = {
  handleStart: ServerEntry["fetch"];
  createLocalIdentity?: (
    request: Request,
    database: DatabaseRunner,
  ) => Promise<WebIdentity | Response>;
};

// TanStack's Vite adapter supplies the socket peer on the request.
const peerAddress = (request: Request) =>
  "ip" in request && typeof request.ip === "string" && request.ip ? request.ip : undefined;

type WebRuntimeConfig = ReturnType<typeof readWebRuntimeConfig>;

type WebServices = Omit<Parameters<typeof createWebServices>[0], "identity">;

type WebRequestAdapter = WebTransport & {
  clerkIdentity: ReturnType<typeof createClerkWebIdentity>;
  applicationPdfs: ReturnType<typeof createApplicationPdfHttp>;
  assistant: ReturnType<typeof createAssistantHost>;
  publicHttps: boolean;
  development: boolean;
  authenticateWeb: ReturnType<typeof createWebAuthentication>;
};

type WebRequest = {
  request: Request;
  requestOrigin: string;
  options: Parameters<ServerEntry["fetch"]>[1];
  nonce?: string;
};

type RuntimeRequestAdapter = {
  database: DatabaseRunner;
  web: WebRequestAdapter;
  services: Omit<WebServices, "database" | "networkAddress">;
  documentPolicy: ReturnType<typeof createDocumentPolicy>;
};

const handleWebRequest = async (
  web: WebRequestAdapter,
  { request, requestOrigin, options, nonce }: WebRequest,
  dependencies: WebServices,
) => {
  const {
    clerkIdentity,
    createLocalIdentity,
    handleStart,
    applicationPdfs,
    assistant,
    publicHttps,
    development,
    authenticateWeb,
  } = web;
  const guestToken = demoCookie(request);
  const identity = createLocalIdentity
    ? await createLocalIdentity(request, dependencies.database)
    : clerkIdentity({ database: dependencies.database, guestToken });
  if (identity instanceof Response) {
    return identity;
  }
  const services = createWebServices({
    ...dependencies,
    identity: identity.organizationIdentity,
  });
  const context: ApplicationRequestContext = {
    applicationPdfs: (request, workspace) =>
      applicationPdfs(
        request,
        workspace,
        requestOrigin,
        identity.currentIdentity,
        createPdfRepository(dependencies.database),
      ),
    assistant: (request, workspace) =>
      handleAssistantHttp(
        request,
        workspace,
        requestOrigin,
        identity.currentIdentity,
        assistant.command,
      ),
    secureCookies: publicHttps,
    ...services,
    currentIdentity: identity.currentIdentity,
    demo: createDemoServices(
      dependencies.database,
      identity.currentIdentity,
      guestToken,
      identity.isGuest,
      development
        ? { enabled: false }
        : { enabled: true, networkAddress: dependencies.networkAddress },
    ),
  };

  return retireGuestBearer(
    await handleStart(request, {
      ...options,
      context: {
        ...options?.context,
        ...context,
        nonce,
        appOrigin: requestOrigin,
        authenticateWeb,
      },
    }),
    {
      guestToken,
      secureCookies: publicHttps,
      identity,
      database: dependencies.database,
    },
  );
};

const createRuntimeFetch =
  (
    { origin, clerk, tracing, cspReportUri }: WebRuntimeConfig,
    { database, web, services, documentPolicy }: RuntimeRequestAdapter,
  ): ServerEntry["fetch"] =>
  async (request, options) => {
    const url = new URL(request.url);
    const requestOrigin = origin.forRequest(url);
    const securityPolicy = {
      publicHttps: web.publicHttps,
      documentPolicy,
      reportUri: cspReportUri,
    };
    const accepted = validateAndSanitizeRequestHost(request, requestOrigin);
    if (accepted instanceof Response) {
      return applySecurityHeaders(accepted, securityPolicy);
    }
    const nonce = web.publicHttps ? randomBytes(16).toString("base64") : undefined;
    const response = await traceServerRequest(accepted, tracing, async () => {
      try {
        if (url.pathname === "/.well-known/oauth-protected-resource/mcp/workspace") {
          return mcpResourceMetadata(clerk);
        }
        const { invitationKey, startOrganizationInvitation, ...grantServices } = services;
        const dependencies = {
          ...grantServices,
          networkAddress: web.development ? "local" : peerAddress(accepted),
        };
        // An MCP response stream can open before its tool runs. Each operation releases
        // its own pool checkout, including operations submitted after the headers are sent.
        if (url.pathname === "/mcp/workspace") {
          return await handleMcp(accepted, clerk, { ...dependencies, database });
        }
        const requestDatabase = createRequestDatabase(database);
        try {
          return await handleWebRequest(
            web,
            { request: accepted, requestOrigin, options, nonce },
            {
              ...dependencies,
              database: requestDatabase.run,
              startOrganizationInvitation,
              invitationKey,
            },
          );
        } finally {
          await requestDatabase.close();
        }
      } catch (error) {
        if (error instanceof Response) {
          return error;
        }
        reportError(error, {
          surface: "server",
          operation: "server.fetch",
          tags: { route: url.pathname, method: accepted.method },
        });
        return new Response("Internal Server Error", {
          status: 500,
          headers: { "Cache-Control": "no-store" },
        });
      }
    });
    return applySecurityHeaders(response, { ...securityPolicy, nonce });
  };

const createWebRequestAdapter = (
  { clerk, development, fileStorageEnv, origin, pdfInspectorPath }: WebRuntimeConfig,
  transport: WebTransport,
  assistant: WebRequestAdapter["assistant"],
): WebRequestAdapter => ({
  ...transport,
  clerkIdentity: createClerkWebIdentity({ clerk, operatorUserIds: clerk.operatorUserIds }),
  applicationPdfs: createApplicationPdfHttp(
    createFileStorage(createFileObjects(fileStorageEnv)),
    pdfInspectorPath,
  ),
  assistant,
  publicHttps: new URL(origin.canonical).protocol === "https:",
  development,
  authenticateWeb: transport.createLocalIdentity
    ? undefined
    : createWebAuthentication(origin.canonical, clerk),
});

export const createWebRuntime = (config: WebRuntimeConfig, transport: WebTransport) => {
  const {
    analytics: analyticsConfig,
    clerk,
    cspReportUri,
    databaseUrl,
    invitationKey,
    modelProvider,
    origin,
    queues,
    reviewProvider,
    temporal,
  } = config;
  const analytics = createServerAnalytics(analyticsConfig);
  const documentPolicy = createDocumentPolicy(
    clerk.issuer,
    analyticsConfig,
    cspReportUri !== undefined,
  );
  const aiReviewProvider =
    reviewProvider.apiKey && reviewProvider.model
      ? { provider: providerDisplayName[reviewProvider.provider], model: reviewProvider.model }
      : undefined;
  const pool = createRuntimeDatabasePool(databaseUrl);
  const database = pool.run;

  // A missing Temporal setting is reported on handoff without blocking the commit.
  let workflowClient: WorkflowClient | undefined;
  const background = createBackgroundWork({
    taskQueue: queues.taskQueue,
    turnTaskQueue: queues.turnTaskQueue,
    client: () => (workflowClient ??= createWorkflowClient(temporal())),
  });

  const grantServices = {
    analytics,
    aiReviewProvider,
    startReviewerMessage: background.startReviewerMessage,
    startReviewWork: background.startReviewWork,
    stopReviewWork: background.stopReviewWork,
  };
  // Requests wake a conversation's workflow. The worker process runs its turns.
  const assistant = createAssistantHost(
    {
      database,
      ...grantServices,
      wakeConversation: background.wakeAssistantConversation,
      notifyConversationStopped: background.notifyAssistantConversationStopped,
      invitationOrigin: origin.canonical,
      aiReviewProvider,
    },
    modelProvider,
  );

  const fetch = createRuntimeFetch(config, {
    database,
    documentPolicy,
    web: createWebRequestAdapter(config, transport, assistant),
    services: {
      ...grantServices,
      startOrganizationInvitation: background.startOrganizationInvitation,
      invitationKey,
    },
  });

  let closing: Promise<unknown> | undefined;
  return {
    fetch,
    origin: origin.canonical,
    verifyDatabase: () => database(async () => undefined),
    async close() {
      await (closing ??= Promise.all([pool.close(), workflowClient?.connection.close()]));
    },
  };
};
