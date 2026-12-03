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
});

it("uses the bearer for workspace discovery and member reads despite browser cookies", async ({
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

  const browseAs = async (subject: string) => {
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
      const discovery = await client.callTool("list_workspaces", {});
      const members = await client.callTool("list_team_members", { workspaceSlug: "alder" });
      return { discovery: discovery.structuredContent, members };
    } finally {
      await client.close();
    }
  };

  const alder = await browseAs("seed_alder");
  expect(alder.discovery).toMatchObject({
    status: "ok",
    workspaces: [{ slug: "alder", url: `${resource.origin}/app/alder/rounds` }],
    grantedScopes: ["workspace:read"],
  });
  expect(alder.members.structuredContent).toMatchObject({
    status: "ok",
    members: [{ userId: "dana" }],
  });
  const birch = await browseAs("seed_birch");
  expect(birch.discovery).toMatchObject({
    status: "ok",
    workspaces: [{ slug: "birch" }],
  });
  expect(birch.members).toMatchObject({
    isError: true,
    structuredContent: { status: "forbidden" },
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
