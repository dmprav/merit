import { expect, test } from "@playwright/test";

import { workspacePort } from "./ports.ts";

test.skip(({ isMobile }) => isMobile, "HTTP responses are independent of the viewport.");

test("workspace rejects a foreign request origin", async ({ request }) => {
  const denied = await request.get("/app", { headers: { Origin: "https://foreign.example" } });
  expect(denied.status()).toBe(403);
});

test("workspace MCP requires authentication or reports an unavailable service", async ({
  request,
}) => {
  // MCP's configured local resource uses localhost, independently of the web fixture origin.
  const mcp = await request.post("/mcp/workspace", {
    headers: { Host: `localhost:${workspacePort}` },
  });
  expect([401, 503]).toContain(mcp.status());
});
