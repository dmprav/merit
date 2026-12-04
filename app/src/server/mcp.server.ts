import { verifyClerkOAuth } from "@merit/auth/clerk-oauth";
import { resolveAccountUser } from "@merit/auth/server";
import type { DatabaseRunner } from "@merit/db";
import { AuthenticationError } from "@merit/identity";
import { handleWorkspaceMcp } from "@merit/mcp";
import { setSpanAttributes, withSpan } from "@merit/telemetry";

import { createAccountDemoServices } from "./demo/demo-workspace.server";
import { createToolOperations, type GrantServiceDependencies } from "./services.server";

type McpConfig = Parameters<typeof verifyClerkOAuth>[1];

export const authenticateMcp = (request: Request, config: McpConfig, database: DatabaseRunner) =>
  withSpan("auth.resolve_mcp_session", async (span) => {
    const verified = await verifyClerkOAuth(request, config);
    const user = await database((db) => resolveAccountUser(db, verified.clerkUserId));
    if (user.status === "disabled") {
      throw new AuthenticationError("disabled");
    }
    setSpanAttributes(span, {
      "merit.mcp.client_id": verified.clientId,
      "merit.auth.status": "authenticated",
    });
    return {
      userId: user.userId,
      provenance: { interface: "mcp" as const, clientId: verified.clientId },
      scopes: verified.scopes,
    };
  });

export const handleMcp = (
  request: Request,
  config: McpConfig,
  dependencies: GrantServiceDependencies & { networkAddress?: string },
) =>
  handleWorkspaceMcp(request, config.resource, {
    captureMcpToolFinished: dependencies.analytics?.captureMcpToolFinished,
    authenticate: () => authenticateMcp(request, config, dependencies.database),
    ...createToolOperations(dependencies, { linkBase: config.resource }),
    demo: createAccountDemoServices(dependencies.database, dependencies.networkAddress),
  });
