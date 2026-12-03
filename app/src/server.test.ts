import handler from "@tanstack/react-start/server-entry";
import { expect, it, vi } from "vite-plus/test";

import type * as DbModule from "@merit/db";
import type { DatabaseRunner } from "@merit/db";

import type { ApplicationRequestContext } from "./request-context";
import server, { createApplication } from "./server";
import { handleMcp } from "./server/mcp.server";

vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: vi.fn() },
  createServerEntry: <T>(entry: T) => entry,
}));
vi.mock("./server/mcp.server", () => ({ handleMcp: vi.fn() }));
vi.mock("@merit/db", async (original) => ({
  ...(await original<typeof DbModule>()),
  createDatabasePool: () => ({ run: async () => "saved", close: vi.fn() }),
}));

it("lets an MCP tool submit a database operation after the transport has returned its stream", async () => {
  let execute: DatabaseRunner | undefined;
  vi.mocked(handleMcp).mockImplementationOnce(async (_, __, dependencies) => {
    execute = dependencies.database;
    return new Response(": connected\n\n", { headers: { "Content-Type": "text/event-stream" } });
  });
  const response = await server.fetch(new Request("http://localhost:3000/mcp/workspace"), {
    // The MCP path resolves its own runtime services before TanStack is invoked.
    context: {} as ApplicationRequestContext,
  });
  expect(response.status).toBe(200);
  expect(await execute?.(async () => "saved")).toBe("saved");
});

it("uses each runtime's configured origin for host checks and Start middleware", async () => {
  vi.mocked(handler.fetch).mockImplementation(
    async (_request, options) => new Response(options?.context?.appOrigin),
  );

  const database = "postgres://localhost/merit";
  const first = createApplication({ APP_ORIGIN: "https://first.example", DATABASE_URL: database });
  const second = createApplication({
    APP_ORIGIN: "https://second.example",
    DATABASE_URL: database,
  });
  try {
    expect((await first.fetch(new Request("https://second.example"), {} as never)).status).toBe(
      421,
    );
    const response = await second.fetch(new Request("https://second.example"), {} as never);
    expect(await response.text()).toBe("https://second.example");
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});
