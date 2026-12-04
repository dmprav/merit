import {
  hostHeaderValidationResponse,
  originValidationResponse,
  readRequestBody,
  DEFAULT_MAX_REQUEST_BODY_SIZE,
} from "@modelcontextprotocol/server";

import { AuthenticationError } from "@merit/identity";

import type { McpActor } from "../contracts";
import { createWorkspaceServer, type McpDependencies } from "./server";

type Dependencies = McpDependencies & {
  authenticate: (request: Request) => Promise<McpActor>;
};

export const handleWorkspaceMcp = async (
  request: Request,
  resource: string,
  dependencies: Dependencies,
): Promise<Response> => {
  const url = new URL(resource);
  const rejected =
    hostHeaderValidationResponse(request, [url.hostname]) ??
    originValidationResponse(request, [url.hostname]);
  if (rejected) {
    return rejected;
  }
  // The SDK checks hostnames; browser origins must also match the scheme and port.
  if (request.headers.has("Origin") && request.headers.get("Origin") !== url.origin) {
    return Response.json({ error: "Origin not allowed" }, { status: 403 });
  }

  const headers = new Headers({
    "Access-Control-Allow-Origin": url.origin,
    "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID, Mcp-Method, Mcp-Name",
    "Access-Control-Expose-Headers": "WWW-Authenticate, MCP-Session-Id",
    "Cache-Control": "private, no-store",
  });
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }

  let actor: McpActor;
  try {
    actor = await dependencies.authenticate(request);
  } catch (error) {
    return authenticationErrorResponse(error, url, headers);
  }

  // Each request closes over its own verified identity; it is never shared between clients.
  const server = createWorkspaceServer(actor, dependencies);
  let input = request;
  if (request.method === "POST") {
    // Bound the bytes before the transport adapter can clone or parse the body.
    const body = await readRequestBody(request, DEFAULT_MAX_REQUEST_BODY_SIZE).catch(
      () => undefined,
    );
    if (!body) {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: the request body could not be read" },
        },
        { status: 400, headers },
      );
    }
    if (body.tooLarge) {
      void request.body?.cancel().catch(() => undefined);
      return Response.json({ error: "Request body too large" }, { status: 413, headers });
    }
    input = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      signal: request.signal,
      body: body.text,
    });
  }
  const response = await server.handle(input, {
    authInfo: {
      token: request.headers.get("Authorization")?.replace(/^Bearer /i, "") ?? "",
      clientId: actor.provenance.clientId,
      scopes: [...actor.scopes],
      resource: url,
      resourceMetadataUrl: new URL(
        `/.well-known/oauth-protected-resource${url.pathname}`,
        url.origin,
      ).href,
    },
  });
  headers.forEach((value, key) => response.headers.set(key, value));
  return response;
};

const authenticationErrorResponse = (error: unknown, resource: URL, headers: Headers): Response => {
  const statuses = { unauthenticated: 401, disabled: 403, unavailable: 503 } as const;
  const status = error instanceof AuthenticationError ? statuses[error.reason] : 503;
  const messages = {
    401: "Sign in required",
    403: "Account access denied",
    503: "Authentication unavailable",
  } as const;

  if (status === 401) {
    const metadata = new URL(
      `/.well-known/oauth-protected-resource${resource.pathname}`,
      resource.origin,
    ).href;
    headers.set("WWW-Authenticate", `Bearer resource_metadata="${metadata}"`);
  }

  return Response.json({ error: messages[status] }, { status, headers });
};
