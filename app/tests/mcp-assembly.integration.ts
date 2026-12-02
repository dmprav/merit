import { createMCPClient } from "@tanstack/ai-mcp";
import { serve } from "srvx/node";
import { afterEach, expect, vi } from "vite-plus/test";

import { verifyClerkOAuth } from "@merit/auth/clerk-oauth";
import { currentAccount } from "@merit/auth/session";
import type { Database } from "@merit/db";
import { workspaceTest as it } from "@merit/organizations/testing/workspace";

import { handleMcp } from "../src/server/mcp.server";

vi.mock("@merit/auth/clerk-oauth", () => ({ verifyClerkOAuth: vi.fn() }));
vi.mock("@merit/auth/session", () => ({ currentAccount: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const endpoint = new URL("https://merit.example/mcp/workspace");
const config = {
  resource: endpoint.href,
  issuer: "https://identity.example",
  publishableKey: "key",
  secretKey: "secret",
  operatorUserIds: "",
};

const dependencies = (db: Database) => ({
  database: async <T>(operation: (db: Database) => Promise<T>) => operation(db),
  startReviewerMessage: async () => true,
  startOrganizationInvitation: async () => true,
});

it("assembles real MCP services with each bearer's workspace and scopes despite browser cookies", async ({
  db,
  onTestFinished,
}) => {
  vi.mocked(verifyClerkOAuth).mockImplementation(async (request) => ({
    clerkUserId: request.headers.get("Authorization")!.slice("Bearer ".length),
    clientId: "integration-client",
    scopes: ["workspace:read"],
  }));

  const server = serve({
    hostname: "127.0.0.1",
    port: 0,
    silent: true,
    fetch: (request) => handleMcp(request, { ...config, resource: request.url }, dependencies(db)),
  });
  onTestFinished(() => server.close(true));
  await server.ready();
  const resource = new URL(endpoint.pathname, server.url);

  const discover = async (subject: string) => {
    const client = await createMCPClient({
      name: "assembly-test",
      transport: {
        type: "http",
        url: resource.href,
        headers: {
          Authorization: `Bearer ${subject}`,
          Cookie: "__session=another-account; merit-demo-session=guest",
        },
      },
    });
    try {
      return (await client.callTool("list_workspaces", {})).structuredContent;
    } finally {
      await client.close();
    }
  };

  expect(await discover("seed_alder")).toMatchObject({
    status: "ok",
    workspaces: [{ slug: "alder", url: `${resource.origin}/app/alder/rounds` }],
    grantedScopes: ["workspace:read"],
  });
  expect(await discover("seed_birch")).toMatchObject({
    status: "ok",
    workspaces: [{ slug: "birch" }],
  });
  expect(currentAccount).not.toHaveBeenCalled();
});

it("rejects a disabled bearer account at the HTTP interface despite browser cookies", async ({
  db,
  database,
}) => {
  const request = new Request(endpoint, {
    headers: { Host: endpoint.host, Cookie: "__session=browser; merit-demo-session=guest" },
  });
  await database.client.query(
    "UPDATE app_users SET active = false WHERE clerk_user_id = 'seed_alder'",
  );
  vi.mocked(verifyClerkOAuth).mockResolvedValueOnce({
    clerkUserId: "seed_alder",
    clientId: "integration-client",
    scopes: ["workspace:read"],
  });
  expect((await handleMcp(request, config, dependencies(db))).status).toBe(403);

  expect(currentAccount).not.toHaveBeenCalled();
});
